/**
 * Dedicated ES Module Web Worker for Batch Seed Hunter.
 * Initializes Rapier2D WASM once per worker and evaluates candidate seeds via `DramaScorer`.
 * Guardrail #2: wraps every job in `try / catch` and always posts a structured reply so the pool never hangs.
 */
import type { SimConfig } from '../engine/types';
import {
  evaluateCandidateSeed,
  type DramaScoringOptions,
  type SeedHuntResult,
} from './DramaScorer';

export interface WorkerEvalRequest {
  readonly type: 'eval';
  readonly jobId: number;
  readonly seed: number;
  readonly simConfig: SimConfig;
  readonly options: DramaScoringOptions;
}

export type WorkerEvalResponse =
  | {
      readonly type: 'result';
      readonly jobId: number;
      readonly result: SeedHuntResult;
    }
  | {
      readonly type: 'error';
      readonly jobId: number;
      readonly seed: number;
      readonly message: string;
    };

interface WorkerScopeLike {
  addEventListener(type: 'message', listener: (ev: MessageEvent<WorkerEvalRequest>) => void): void;
  postMessage(message: WorkerEvalResponse): void;
}

const workerScope = globalThis as unknown as WorkerScopeLike;

workerScope.addEventListener('message', (ev: MessageEvent<WorkerEvalRequest>) => {
  const req = ev.data;
  if (req?.type !== 'eval') return;

  void (async () => {
    try {
      const result = await evaluateCandidateSeed(req.simConfig, req.seed, req.options);
      workerScope.postMessage({
        type: 'result',
        jobId: req.jobId,
        result,
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      workerScope.postMessage({
        type: 'error',
        jobId: req.jobId,
        seed: req.seed,
        message,
      });
    }
  })();
});
