/**
 * Batch Seed Hunter — Bounded ES Module Web Worker Pool & Progress Coordinator.
 *
 * - Runs 1–4 parallel headless Rapier2D workers using a work-stealing queue so fast early-winner
 *   seeds never stall behind long runs.
 * - Strictly caps leaderboard to Top 10 (Guardrail #5) and tags progress with a SimConfig
 *   fingerprint (Guardrail #4).
 * - Handles worker `error` / `messageerror` / structured failure replies cleanly (Guardrail #2)
 *   and always terminates every worker in `finally` on completion or `AbortSignal` cancellation.
 */
import { clamp, sanitizeConfig } from '../engine/constants';
import type { SimConfig } from '../engine/types';
import {
  compareHuntResults,
  computeSimConfigFingerprint,
  generateCandidateSeeds,
  normalizeScoringOptions,
  type DramaScoringOptions,
  type SeedHuntResult,
} from './DramaScorer';
import type { WorkerEvalRequest, WorkerEvalResponse } from './seedHunter.worker';

export const MAX_TOP_RESULTS = 10;

export type SeedHuntPhase = 'hunting' | 'done' | 'cancelled' | 'error';

export interface SeedHuntRequest {
  readonly baseSeed: number;
  readonly batchSize: number;
  readonly simConfig: SimConfig;
  readonly scoring: DramaScoringOptions;
  readonly maxWorkers?: number;
}

export interface SeedHuntProgressSnapshot {
  readonly phase: SeedHuntPhase;
  readonly completed: number;
  readonly total: number;
  readonly failedCount: number;
  readonly workerCount: number;
  readonly bestScore: number;
  readonly elapsedSec: number;
  readonly etaSec: number | null;
  readonly configFingerprint: string;
  readonly topResults: readonly SeedHuntResult[];
  readonly error: string | null;
}

export interface SeedHunterDependencies {
  /** Optional injectable single-seed runner for deterministic Node/Vitest pool testing. */
  readonly executeSeed?: (
    simConfig: SimConfig,
    seed: number,
    options: DramaScoringOptions,
  ) => Promise<SeedHuntResult>;
  /** Optional custom worker factory (defaults to Vite ES module Worker). */
  readonly createWorker?: () => Worker;
}

function defaultWorkerCount(batchSize: number, requested?: number): number {
  const hw =
    typeof navigator !== 'undefined' && typeof navigator.hardwareConcurrency === 'number'
      ? navigator.hardwareConcurrency
      : 4;
  const auto = Math.max(1, Math.min(4, hw - 1));
  const desired = requested !== undefined ? requested : auto;
  return clamp(Math.min(batchSize, Math.round(desired)), 1, 4);
}

function createModuleWorker(): Worker {
  return new Worker(new URL('./seedHunter.worker.ts', import.meta.url), { type: 'module' });
}

function insertTopResult(list: SeedHuntResult[], next: SeedHuntResult): void {
  list.push(next);
  list.sort(compareHuntResults);
  if (list.length > MAX_TOP_RESULTS) {
    list.length = MAX_TOP_RESULTS;
  }
}

/**
 * Runs a deterministic multi-seed batch hunt across a bounded Web Worker pool (or injected runner).
 * Resolves with the final `SeedHuntProgressSnapshot` and guarantees all workers are terminated.
 */
export async function runBatchSeedHunt(
  req: SeedHuntRequest,
  signal: AbortSignal,
  onProgress: (snap: SeedHuntProgressSnapshot) => void,
  deps: SeedHunterDependencies = {},
): Promise<SeedHuntProgressSnapshot> {
  const scoring = normalizeScoringOptions(req.scoring);
  const simSnapshot = sanitizeConfig({
    ...req.simConfig,
    appendages: { ...req.simConfig.appendages },
    rules: req.simConfig.rules.map((r) => ({
      id: r.id,
      enabled: r.enabled,
      params: { ...r.params },
    })),
  });
  const configFingerprint = computeSimConfigFingerprint(simSnapshot);
  const seeds = generateCandidateSeeds(req.baseSeed, req.batchSize);
  const total = seeds.length;
  const workerCount = defaultWorkerCount(total, req.maxWorkers);
  const startedAtMs = performance.now();

  const topResults: SeedHuntResult[] = [];
  let completed = 0;
  let failedCount = 0;
  let lastError: string | null = null;

  const buildSnapshot = (phase: SeedHuntPhase): SeedHuntProgressSnapshot => {
    const elapsedSec = Math.max(0.001, (performance.now() - startedAtMs) / 1000);
    const processed = completed + failedCount;
    const etaSec =
      phase === 'hunting' && processed >= 2 && total > processed
        ? ((total - processed) / processed) * elapsedSec
        : null;
    return {
      phase,
      completed,
      total,
      failedCount,
      workerCount,
      bestScore: topResults[0]?.dramaScore ?? 0,
      elapsedSec,
      etaSec,
      configFingerprint,
      topResults: [...topResults],
      error: lastError,
    };
  };

  if (signal.aborted) {
    const cancelled = buildSnapshot('cancelled');
    onProgress(cancelled);
    return cancelled;
  }

  onProgress(buildSnapshot('hunting'));

  // ---- Injectable async executor path (Node/Vitest unit testing) ----
  if (deps.executeSeed) {
    const runOne = deps.executeSeed;
    let nextIndex = 0;

    const runLane = async (): Promise<void> => {
      while (!signal.aborted) {
        const idx = nextIndex;
        if (idx >= total) break;
        nextIndex += 1;
        const seed = seeds[idx] as number;
        try {
          const res = await runOne(simSnapshot, seed, scoring);
          if (signal.aborted) break;
          insertTopResult(topResults, res);
          completed += 1;
        } catch (err: unknown) {
          failedCount += 1;
          lastError = err instanceof Error ? err.message : String(err);
        }
        if (!signal.aborted) {
          onProgress(buildSnapshot('hunting'));
        }
      }
    };

    await Promise.all(Array.from({ length: workerCount }, () => runLane()));
    const finalPhase: SeedHuntPhase = signal.aborted
      ? 'cancelled'
      : completed === 0 && failedCount > 0
        ? 'error'
        : 'done';
    const finalSnap = buildSnapshot(finalPhase);
    onProgress(finalSnap);
    return finalSnap;
  }

  // ---- Browser ES Module Web Worker Pool ----
  const makeWorker = deps.createWorker ?? createModuleWorker;

  return await new Promise<SeedHuntProgressSnapshot>((resolve) => {
    const workers: Worker[] = [];
    const activeJobSeed = new Map<Worker, number>();
    let nextIndex = 0;
    let nextJobId = 1;
    let liveWorkers = 0;
    let settled = false;

    const cleanupWorkers = (): void => {
      for (const w of workers) {
        w.onmessage = null;
        w.onerror = null;
        w.onmessageerror = null;
        try {
          w.terminate();
        } catch {
          // Ignore already terminated worker
        }
      }
      workers.length = 0;
      activeJobSeed.clear();
    };

    const finish = (phase: SeedHuntPhase): void => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      cleanupWorkers();
      const snap = buildSnapshot(phase);
      onProgress(snap);
      resolve(snap);
    };

    const onAbort = (): void => {
      finish('cancelled');
    };
    signal.addEventListener('abort', onAbort, { once: true });

    const checkDone = (): void => {
      if (settled) return;
      if (completed + failedCount >= total) {
        finish(completed === 0 && failedCount > 0 ? 'error' : 'done');
      } else if (liveWorkers <= 0) {
        lastError = lastError ?? 'All seed hunter workers terminated unexpectedly.';
        finish('error');
      }
    };

    const dispatchNext = (worker: Worker): void => {
      if (settled || signal.aborted) return;
      if (nextIndex >= total) {
        checkDone();
        return;
      }
      const seed = seeds[nextIndex] as number;
      nextIndex += 1;
      const jobId = nextJobId++;
      activeJobSeed.set(worker, seed);
      const payload: WorkerEvalRequest = {
        type: 'eval',
        jobId,
        seed,
        simConfig: simSnapshot,
        options: scoring,
      };
      try {
        worker.postMessage(payload);
      } catch (err: unknown) {
        activeJobSeed.delete(worker);
        failedCount += 1;
        lastError = err instanceof Error ? err.message : String(err);
        liveWorkers -= 1;
        onProgress(buildSnapshot('hunting'));
        checkDone();
      }
    };

    const retireFailedWorker = (worker: Worker, reason: string): void => {
      if (settled) return;
      if (activeJobSeed.has(worker)) {
        activeJobSeed.delete(worker);
        failedCount += 1;
      }
      lastError = reason;
      worker.onmessage = null;
      worker.onerror = null;
      worker.onmessageerror = null;
      try {
        worker.terminate();
      } catch {
        // Ignore terminate error
      }
      liveWorkers -= 1;
      onProgress(buildSnapshot('hunting'));
      checkDone();
    };

    try {
      for (let i = 0; i < workerCount; i++) {
        const w = makeWorker();
        workers.push(w);
        liveWorkers += 1;

        w.onmessage = (ev: MessageEvent<WorkerEvalResponse>) => {
          if (settled || signal.aborted) return;
          activeJobSeed.delete(w);
          const msg = ev.data;
          if (msg?.type === 'result') {
            insertTopResult(topResults, msg.result);
            completed += 1;
          } else if (msg?.type === 'error') {
            failedCount += 1;
            lastError = msg.message;
          } else {
            failedCount += 1;
            lastError = 'Received unexpected worker reply.';
          }
          onProgress(buildSnapshot('hunting'));
          if (completed + failedCount >= total) {
            checkDone();
          } else {
            dispatchNext(w);
          }
        };

        // Guardrail #2: wire onerror & onmessageerror so worker crashes never hang the pool
        w.onerror = (ev: ErrorEvent) => {
          ev.preventDefault();
          const msg = ev.message || 'Seed hunter worker crashed unexpectedly.';
          retireFailedWorker(w, msg);
        };

        w.onmessageerror = () => {
          retireFailedWorker(w, 'Failed to deserialize seed hunter worker message.');
        };
      }

      for (const w of workers) {
        dispatchNext(w);
      }
    } catch (err: unknown) {
      lastError = err instanceof Error ? err.message : String(err);
      finish('error');
    }
  });
}
