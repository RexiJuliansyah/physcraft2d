/**
 * Background Timeline Pre-Bake Coordinator (Main Thread).
 *
 * Spawns 1 dedicated ES Module Web Worker per committed `SimConfig`, streams zero-copy
 * `ScrubCacheChunk` buffers into a `ScrubCache`, and immediately terminates the worker
 * on seed/config reset, `unmount()`, `Batch Seed Hunter`, or `WebCodecsExporter`.
 *
 * Guardrail #4: Wires `worker.onerror` and `worker.onmessageerror` cleanup so the
 * coordinator never leaks workers or leaves dangling promises/state.
 */
import { sanitizeConfig } from '../engine/constants';
import type { SimConfig, WinnerRecord } from '../engine/types';
import { cloneStageBlueprint } from '../obstacles/StageBlueprint';
import { ScrubCache } from './ScrubCache';
import type { PrebakeWorkerRequest, PrebakeWorkerResponse } from './timelinePrebake.worker';

export interface TimelinePrebakeCallbacks {
  readonly onProgress?: (bufferedSec: number, actualDurationSec: number | null) => void;
  readonly onComplete?: (
    actualDurationSec: number,
    hasWinner: boolean,
    winner: WinnerRecord | null,
  ) => void;
  readonly onError?: (message: string) => void;
}

export interface TimelinePrebakerDeps {
  readonly createWorker?: () => Worker;
}

function createModuleWorker(): Worker {
  return new Worker(new URL('./timelinePrebake.worker.ts', import.meta.url), { type: 'module' });
}

function cloneCommittedConfig(cfg: SimConfig): SimConfig {
  return sanitizeConfig({
    ...cfg,
    appendages: { ...cfg.appendages },
    rules: cfg.rules.map((r) => ({
      id: r.id,
      enabled: r.enabled,
      params: { ...r.params },
    })),
    ...(cfg.customStage ? { customStage: cloneStageBlueprint(cfg.customStage) } : {}),
  });
}

export class TimelinePrebaker {
  private readonly createWorker: () => Worker;
  private worker: Worker | null = null;
  private cache: ScrubCache | null = null;
  private generation = 0;
  private running = false;

  constructor(deps: TimelinePrebakerDeps = {}) {
    this.createWorker = deps.createWorker ?? createModuleWorker;
  }

  getCache(): ScrubCache | null {
    return this.cache;
  }

  get isRunning(): boolean {
    return this.running;
  }

  /**
   * Cancels any previous pre-bake worker and starts baking the committed `SimConfig`.
   * Zero-copy chunks stream directly into `this.cache` as they arrive.
   */
  start(simConfig: SimConfig, callbacks: TimelinePrebakeCallbacks = {}): void {
    this.cancel();
    const jobId = ++this.generation;
    const committed = cloneCommittedConfig(simConfig);

    let worker: Worker;
    try {
      worker = this.createWorker();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      callbacks.onError?.(message);
      return;
    }

    this.worker = worker;
    this.running = true;

    const teardownWorker = (): void => {
      if (this.worker === worker) {
        this.worker = null;
      }
      this.running = false;
      worker.onmessage = null;
      worker.onerror = null;
      worker.onmessageerror = null;
      try {
        worker.terminate();
      } catch {
        // Ignore termination errors on already-closed workers
      }
    };

    worker.onmessage = (ev: MessageEvent<PrebakeWorkerResponse>) => {
      if (jobId !== this.generation) return;
      const msg = ev.data;
      if (!msg || msg.jobId !== jobId) return;

      switch (msg.type) {
        case 'init': {
          this.cache = new ScrubCache({
            seed: msg.seed,
            entityCount: msg.entityCount,
            kinematicCount: msg.kinematicCount,
            pistonCount: msg.pistonCount,
            sawbladeCount: msg.sawbladeCount,
            sawbladeMeta: msg.sawbladeMeta,
            windZoneCount: msg.windZoneCount,
            windZoneMeta: msg.windZoneMeta,
            closingWallCount: msg.closingWallCount,
            closingWallMeta: msg.closingWallMeta,
            survivalRanking: msg.survivalRanking,
          });
          break;
        }
        case 'chunk': {
          if (!this.cache) return;
          this.cache.appendChunk(msg.chunk);
          callbacks.onProgress?.(this.cache.bufferedSec, this.cache.actualDurationSec);
          break;
        }
        case 'done': {
          if (this.cache) {
            this.cache.markComplete(msg.actualDurationSec, msg.winner);
          }
          teardownWorker();
          callbacks.onProgress?.(
            this.cache?.bufferedSec ?? msg.actualDurationSec,
            msg.actualDurationSec,
          );
          callbacks.onComplete?.(msg.actualDurationSec, msg.hasWinner, msg.winner);
          break;
        }
        case 'error': {
          teardownWorker();
          callbacks.onError?.(msg.message);
          break;
        }
      }
    };

    // Guardrail #4: always tear down worker cleanly on unhandled runtime or deserialization errors
    worker.onerror = (ev: ErrorEvent) => {
      if (jobId !== this.generation) return;
      teardownWorker();
      callbacks.onError?.(ev.message || 'Timeline pre-bake worker error');
    };

    worker.onmessageerror = () => {
      if (jobId !== this.generation) return;
      teardownWorker();
      callbacks.onError?.('Timeline pre-bake worker message deserialization error');
    };

    const req: PrebakeWorkerRequest = {
      type: 'start',
      jobId,
      simConfig: committed,
    };
    worker.postMessage(req);
  }

  /** Immediately cancels and terminates any active worker, preserving or clearing cache as requested. */
  cancel(clearCache = true): void {
    this.generation += 1;
    this.running = false;
    if (this.worker) {
      const w = this.worker;
      this.worker = null;
      w.onmessage = null;
      w.onerror = null;
      w.onmessageerror = null;
      try {
        w.terminate();
      } catch {
        // Ignore already-terminated worker
      }
    }
    if (clearCache) {
      this.cache = null;
    }
  }

  dispose(): void {
    this.cancel(true);
  }
}
