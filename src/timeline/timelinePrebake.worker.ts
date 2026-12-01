/**
 * Dedicated ES Module Web Worker for Background Timeline Pre-Bake.
 *
 * Runs a headless `SimulationEngine` with the active committed `SimConfig` (zero collision
 * listener allocations), streams zero-copy `Transferable` `ScrubCacheChunk` frames every
 * ~10s of simulated time, and locks total duration to the seed's actual `winnerFound` tick.
 *
 * Guardrail: Always calls `engine.dispose()` inside `finally` (zero WASM memory leaks) and
 * wraps every job in `try / catch` so the main-thread coordinator never hangs.
 */
import { SimulationEngine } from '../engine/SimulationEngine';
import type { SimConfig, WinnerRecord } from '../engine/types';
import { buildProceduralTrack } from '../obstacles/ProceduralTrackGen';
import { RuleRegistry } from '../rules/RulePlugin';
import {
  SCRUB_CHUNK_FRAMES,
  SCRUB_MAX_TICKS,
  SCRUB_SAMPLE_STRIDE_TICKS,
  ScrubChunkBuilder,
  collectChunkTransferables,
  extractClosingWallMeta,
  extractSawbladeMeta,
  extractWindZoneMeta,
  type ScrubCacheChunk,
  type ScrubClosingWallMeta,
  type ScrubSawbladeMeta,
  type ScrubWindZoneMeta,
} from './ScrubCache';

export interface PrebakeStartRequest {
  readonly type: 'start';
  readonly jobId: number;
  readonly simConfig: SimConfig;
  readonly maxTicks?: number;
  readonly sampleStrideTicks?: number;
}

export interface PrebakeCancelRequest {
  readonly type: 'cancel';
  readonly jobId: number;
}

export type PrebakeWorkerRequest = PrebakeStartRequest | PrebakeCancelRequest;

export type PrebakeWorkerResponse =
  | {
      readonly type: 'init';
      readonly jobId: number;
      readonly seed: number;
      readonly entityCount: number;
      readonly kinematicCount: number;
      readonly pistonCount: number;
      readonly sawbladeCount: number;
      readonly sawbladeMeta: readonly ScrubSawbladeMeta[];
      readonly windZoneCount: number;
      readonly windZoneMeta: readonly ScrubWindZoneMeta[];
      readonly closingWallCount: number;
      readonly closingWallMeta: readonly ScrubClosingWallMeta[];
      readonly survivalRanking: boolean;
    }
  | {
      readonly type: 'chunk';
      readonly jobId: number;
      readonly chunk: ScrubCacheChunk;
      readonly bufferedSec: number;
    }
  | {
      readonly type: 'done';
      readonly jobId: number;
      readonly actualDurationSec: number;
      readonly hasWinner: boolean;
      readonly winner: WinnerRecord | null;
      readonly totalTicks: number;
    }
  | {
      readonly type: 'error';
      readonly jobId: number;
      readonly message: string;
    };

interface WorkerScopeLike {
  addEventListener(type: 'message', listener: (ev: MessageEvent<PrebakeWorkerRequest>) => void): void;
  postMessage(message: PrebakeWorkerResponse, transfer?: Transferable[]): void;
}

const workerScope = globalThis as unknown as WorkerScopeLike;

let activeJobId = 0;

/**
 * Pure async bake runner (also reusable in headless Vitest suites without spawning a browser Worker).
 */
export async function runPrebakeJob(
  req: PrebakeStartRequest,
  emit: (msg: PrebakeWorkerResponse, transfer?: Transferable[]) => void,
  isCancelled: () => boolean = () => false,
): Promise<void> {
  const maxTicks = Math.max(1, Math.min(SCRUB_MAX_TICKS, req.maxTicks ?? SCRUB_MAX_TICKS));
  const stride = Math.max(1, req.sampleStrideTicks ?? SCRUB_SAMPLE_STRIDE_TICKS);

  let engine: SimulationEngine | null = null;
  try {
    // No 'collision' EventBus listeners attached -> SimulationEngine skips collision event allocations.
    engine = await SimulationEngine.create(buildProceduralTrack, req.simConfig, new RuleRegistry());
    if (isCancelled()) return;

    const entityCount = engine.entities.length;
    const kinematicCount = engine.arena.kinematics.length;
    const pistonCount = engine.arena.pistons.length;
    const sawbladeMeta = extractSawbladeMeta(engine.sawblades);
    const sawbladeCount = sawbladeMeta.length;
    const windZoneMeta = extractWindZoneMeta(engine.windZones);
    const windZoneCount = windZoneMeta.length;
    const closingWallMeta = extractClosingWallMeta(engine.closingWalls);
    const closingWallCount = closingWallMeta.length;
    const survivalRanking =
      engine.config.rules.find((r) => r.id === 'rising-lava')?.enabled ?? false;

    emit({
      type: 'init',
      jobId: req.jobId,
      seed: engine.seed,
      entityCount,
      kinematicCount,
      pistonCount,
      sawbladeCount,
      sawbladeMeta,
      windZoneCount,
      windZoneMeta,
      closingWallCount,
      closingWallMeta,
      survivalRanking,
    });

    const builder = new ScrubChunkBuilder(
      entityCount,
      kinematicCount,
      SCRUB_CHUNK_FRAMES,
      pistonCount,
      sawbladeCount,
      windZoneCount,
      closingWallCount,
    );

    const flushBuilder = (): void => {
      const chunk = builder.flush();
      if (!chunk) return;
      const bufferedSec = chunk.simTimes[chunk.frameCount - 1] ?? 0;
      const transferables = collectChunkTransferables(chunk);
      emit(
        {
          type: 'chunk',
          jobId: req.jobId,
          chunk,
          bufferedSec,
        },
        transferables,
      );
    };

    // Always capture tick 0
    builder.captureFrame(engine);
    let lastCapturedTick = 0;

    for (let tick = 1; tick <= maxTicks; tick++) {
      if (isCancelled()) return;
      engine.stepFixed();

      const hasWinner = engine.winner !== null;
      const isSampleTick = tick % stride === 0;
      const isFinalCapTick = tick === maxTicks;

      if (isSampleTick || hasWinner || isFinalCapTick) {
        if (engine.tick !== lastCapturedTick) {
          builder.captureFrame(engine);
          lastCapturedTick = engine.tick;
        }
        if (builder.isFull) {
          flushBuilder();
        }
      }

      if (hasWinner) {
        break;
      }
    }

    if (isCancelled()) return;
    flushBuilder();

    const winner: WinnerRecord | null = engine.winner ? { ...engine.winner } : null;
    emit({
      type: 'done',
      jobId: req.jobId,
      actualDurationSec: engine.simTime,
      hasWinner: winner !== null,
      winner,
      totalTicks: engine.tick,
    });
  } catch (err: unknown) {
    if (!isCancelled()) {
      const message = err instanceof Error ? err.message : String(err);
      emit({
        type: 'error',
        jobId: req.jobId,
        message,
      });
    }
  } finally {
    // Guaranteed WASM memory cleanup on completion, error, or cancellation
    engine?.dispose();
  }
}

// Guard against attaching worker listeners when imported directly in Node/Vitest
if (typeof workerScope.addEventListener === 'function' && !('document' in globalThis)) {
  workerScope.addEventListener('message', (ev: MessageEvent<PrebakeWorkerRequest>) => {
    const req = ev.data;
    if (!req) return;
    if (req.type === 'cancel') {
      if (req.jobId === activeJobId) {
        activeJobId += 1;
      }
      return;
    }
    if (req.type !== 'start') return;

    const jobId = req.jobId;
    activeJobId = jobId;

    void runPrebakeJob(
      req,
      (msg, transfer) => {
        if (activeJobId !== jobId) return;
        if (transfer && transfer.length > 0) {
          workerScope.postMessage(msg, transfer);
        } else {
          workerScope.postMessage(msg);
        }
      },
      () => activeJobId !== jobId,
    );
  });
}
