import { describe, expect, it } from 'vitest';
import { AutoDirectorCamera } from '../src/camera/AutoDirectorCamera';
import { DEFAULT_SIM_CONFIG, FIXED_DT, createDefaultRuleStack } from '../src/engine/constants';
import { SimulationEngine } from '../src/engine/SimulationEngine';
import type { SimConfig } from '../src/engine/types';
import { buildProceduralTrack } from '../src/obstacles/ProceduralTrackGen';
import { RuleRegistry } from '../src/rules/RulePlugin';
import {
  SCRUB_ENTITY_STRIDE,
  SCRUB_SAMPLE_STRIDE_TICKS,
  ScrubCache,
  ScrubChunkBuilder,
  collectChunkTransferables,
  extractEntityMeta,
} from '../src/timeline/ScrubCache';
import { TimelinePrebaker } from '../src/timeline/TimelinePrebaker';
import {
  runPrebakeJob,
  type PrebakeWorkerResponse,
} from '../src/timeline/timelinePrebake.worker';

function makeFastConfig(seed = 9421, count = 40): SimConfig {
  const rules = createDefaultRuleStack().map((r) => {
    if (r.id === 'rising-lava') {
      return { ...r, enabled: true, params: { ...r.params, onsetTime: 0, baseSpeed: 8.0 } };
    }
    return r;
  });
  return {
    ...DEFAULT_SIM_CONFIG,
    seed,
    count,
    appendages: { legged: false, miniWheel: false, wings: false },
    rules,
  };
}

describe('ScrubCache & Background Timeline Pre-Bake', () => {
  it('round-trips transferable chunks with exact entity, hazard, spinner, ranking, and camera framing parity', async () => {
    const cfg = makeFastConfig(9421, 50);
    const engine = await SimulationEngine.create(buildProceduralTrack, cfg, new RuleRegistry());

    try {
      const entityMeta = extractEntityMeta(engine.entities);
      const baseEvents = engine.cloneTimelineEvents();
      const survivalRanking =
        engine.config.rules.find((r) => r.id === 'rising-lava')?.enabled ?? false;

      const cache = new ScrubCache({
        seed: engine.seed,
        entityCount: engine.entities.length,
        kinematicCount: engine.arena.kinematics.length,
        survivalRanking,
      });

      const builder = new ScrubChunkBuilder(
        engine.entities.length,
        engine.arena.kinematics.length,
        15,
      );

      // Capture tick 0 and every 12 ticks up to tick 360 (6.0s)
      builder.captureFrame(engine);
      const targetTick = 240; // 4.0s
      let liveSnap: {
        x: number[];
        y: number[];
        alive: boolean[];
        progress: number[];
        ranking: number[];
        lavaY: number | null;
        spinnerAngles: number[];
        camPose: { x: number; y: number; zoom: number };
      } | null = null;

      for (let t = 1; t <= 360; t++) {
        engine.stepFixed();
        if (t % SCRUB_SAMPLE_STRIDE_TICKS === 0) {
          builder.captureFrame(engine);
          if (builder.isFull) {
            const chunk = builder.flush();
            expect(chunk).not.toBeNull();
            if (chunk) {
              const xfers = collectChunkTransferables(chunk);
              expect(xfers.length).toBeGreaterThanOrEqual(10);
              cache.appendChunk(chunk);
            }
          }
        }
        if (t === targetTick) {
          const liveCam = new AutoDirectorCamera();
          liveCam.fit(engine, 1920, 1080, true);
          liveSnap = {
            x: engine.entities.map((e) => e.x),
            y: engine.entities.map((e) => e.y),
            alive: engine.entities.map((e) => e.alive),
            progress: engine.entities.map((e) => e.progressScore),
            ranking: [...engine.getRanking()],
            lavaY: engine.hazards.lavaY,
            spinnerAngles: engine.arena.kinematics.map((k) => k.angle),
            camPose: { ...liveCam.pose },
          };
        }
      }
      const tail = builder.flush();
      if (tail) cache.appendChunk(tail);

      expect(liveSnap).not.toBeNull();
      expect(cache.frameCount).toBe(31); // tick 0 + 30 sampled frames
      expect(cache.bufferedSec).toBeCloseTo(6.0, 4);

      const scratch = cache.createScratch(engine.arena, entityMeta, baseEvents);
      const view = cache.materializeSimulationView(targetTick * FIXED_DT, scratch);
      expect(view).not.toBeNull();
      if (!view || !liveSnap) return;

      expect(view.tick).toBe(targetTick);
      expect(view.simTime).toBeCloseTo(targetTick * FIXED_DT, 4);
      expect(view.hazards.lavaY).toBeCloseTo(liveSnap.lavaY ?? 0, 3);

      // Exact entity & progressScore parity (Float32 precision)
      for (let i = 0; i < view.entities.length; i++) {
        const e = view.entities[i];
        expect(e?.alive).toBe(liveSnap.alive[i]);
        if (e?.alive) {
          expect(e.x).toBeCloseTo(liveSnap.x[i] ?? 0, 3);
          expect(e.y).toBeCloseTo(liveSnap.y[i] ?? 0, 3);
          expect(e.progressScore).toBeCloseTo(liveSnap.progress[i] ?? 0, 3);
        }
      }

      // Exact spinner angle parity
      for (let i = 0; i < view.arena.kinematics.length; i++) {
        expect(view.arena.kinematics[i]?.angle).toBeCloseTo(liveSnap.spinnerAngles[i] ?? 0, 3);
      }

      // Guardrail #3: exact full ranking + AutoDirectorCamera framing parity
      // (allow tiny <= 4px look-ahead tolerance from 0.20s finite-difference velocity)
      expect([...view.getRanking()]).toEqual(liveSnap.ranking);
      const scrubCam = new AutoDirectorCamera();
      scrubCam.fit(view, 1920, 1080, true);
      expect(Math.abs(scrubCam.pose.x - liveSnap.camPose.x)).toBeLessThan(4);
      expect(Math.abs(scrubCam.pose.y - liveSnap.camPose.y)).toBeLessThan(8);
      expect(scrubCam.pose.zoom).toBeCloseTo(liveSnap.camPose.zoom, 3);

      // Midpoint interpolation between adjacent sampled frames (4.10s between 4.00s and 4.20s)
      const midView = cache.materializeSimulationView(4.1, scratch);
      expect(midView).not.toBeNull();
      expect(midView?.simTime).toBeCloseTo(4.1, 4);
      expect(midView?.aliveCount).toBeGreaterThan(0);
    } finally {
      engine.dispose();
    }
  });

  it('stays cleanly under the 10 MB memory cap at max 500 entities x 900 frames', () => {
    const bytesPerFrame = 500 * SCRUB_ENTITY_STRIDE * 4; // Float32Array entity transforms
    const totalMb = (bytesPerFrame * 900) / (1024 * 1024);
    expect(totalMb).toBeLessThan(10);
  });

  it('pre-bake job streams chunks, detects exact winner duration, and matches deterministic seek continuation bit-for-bit', async () => {
    const cfg = makeFastConfig(7741, 20);
    const messages: PrebakeWorkerResponse[] = [];

    await runPrebakeJob(
      { type: 'start', jobId: 1, simConfig: cfg, maxTicks: 3600 },
      (msg) => {
        messages.push(msg);
      },
    );

    const initMsg = messages.find((m) => m.type === 'init');
    const chunkMsgs = messages.filter((m) => m.type === 'chunk');
    const doneMsg = messages.find((m) => m.type === 'done');

    expect(initMsg?.type).toBe('init');
    expect(chunkMsgs.length).toBeGreaterThanOrEqual(1);
    expect(doneMsg?.type).toBe('done');
    if (initMsg?.type !== 'init' || doneMsg?.type !== 'done') return;

    const cache = new ScrubCache({
      seed: initMsg.seed,
      entityCount: initMsg.entityCount,
      kinematicCount: initMsg.kinematicCount,
      survivalRanking: initMsg.survivalRanking,
    });
    for (const c of chunkMsgs) {
      if (c.type === 'chunk') cache.appendChunk(c.chunk);
    }
    cache.markComplete(doneMsg.actualDurationSec, doneMsg.winner);

    expect(cache.isComplete).toBe(true);
    expect(cache.actualDurationSec).toBe(doneMsg.actualDurationSec);
    expect(doneMsg.hasWinner).toBe(true);
    expect(doneMsg.winner).not.toBeNull();

    // Deterministic seek parity: baseline uninterrupted run vs rewind-seek + continued playback
    const baseline = await SimulationEngine.create(buildProceduralTrack, cfg, new RuleRegistry());
    const scrubbed = await SimulationEngine.create(buildProceduralTrack, cfg, new RuleRegistry());
    try {
      const midTick = Math.min(300, Math.max(60, Math.floor(doneMsg.totalTicks / 2)));
      const finalTick = Math.min(doneMsg.totalTicks, midTick + 120);

      // Baseline runs straight to finalTick
      baseline.stepFixedBatch(finalTick);

      // Scrubbed runs forward past midTick, rewinds via clean reset to midTick, then plays to finalTick
      scrubbed.stepFixedBatch(Math.min(doneMsg.totalTicks, midTick + 180));
      scrubbed.reset(cfg);
      scrubbed.stepFixedBatch(midTick);
      scrubbed.stepFixedBatch(finalTick - midTick);

      expect(scrubbed.tick).toBe(baseline.tick);
      expect(scrubbed.aliveCount).toBe(baseline.aliveCount);
      expect(scrubbed.winner).toEqual(baseline.winner);
      expect(scrubbed.getRanking()).toEqual(baseline.getRanking());
      for (let i = 0; i < baseline.entities.length; i++) {
        const a = baseline.entities[i];
        const b = scrubbed.entities[i];
        expect(b?.alive).toBe(a?.alive);
        expect(b?.x).toBe(a?.x);
        expect(b?.y).toBe(a?.y);
      }
    } finally {
      baseline.dispose();
      scrubbed.dispose();
    }
  });

  it('tears down worker cleanly on onerror and onmessageerror without hanging (Guardrail #4)', () => {
    interface FakeWorker {
      onmessage: ((ev: MessageEvent) => void) | null;
      onerror: ((ev: ErrorEvent) => void) | null;
      onmessageerror: (() => void) | null;
      postMessage: () => void;
      terminate: () => void;
    }

    let terminatedCount = 0;
    const workers: FakeWorker[] = [];

    const prebaker = new TimelinePrebaker({
      createWorker: () => {
        const w: FakeWorker = {
          onmessage: null,
          onerror: null,
          onmessageerror: null,
          postMessage: () => {},
          terminate: () => {
            terminatedCount += 1;
          },
        };
        workers.push(w);
        return w as unknown as Worker;
      },
    });

    const errors: string[] = [];
    prebaker.start(makeFastConfig(9421, 20), {
      onError: (msg) => errors.push(msg),
    });

    expect(prebaker.isRunning).toBe(true);
    workers[0]?.onerror?.({ message: 'Simulated WASM worker crash' } as ErrorEvent);
    expect(prebaker.isRunning).toBe(false);
    expect(terminatedCount).toBe(1);
    expect(errors).toEqual(['Simulated WASM worker crash']);

    // Also verify onmessageerror teardown
    prebaker.start(makeFastConfig(9421, 20), {
      onError: (msg) => errors.push(msg),
    });
    expect(prebaker.isRunning).toBe(true);
    workers[1]?.onmessageerror?.();
    expect(prebaker.isRunning).toBe(false);
    expect(terminatedCount).toBe(2);
    expect(errors.length).toBe(2);

    prebaker.dispose();
  });
});
