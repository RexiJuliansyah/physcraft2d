import { describe, expect, it } from 'vitest';
import { AutoDirectorCamera } from '../src/camera/AutoDirectorCamera';
import {
  DEFAULT_SIM_CONFIG,
  FIXED_DT,
  createDefaultRuleStack,
  encodeBlackHoleMode,
} from '../src/engine/constants';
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

  it('interpolates drifting BlackHoleViewState smoothly and snaps coords across onsetTime boundary (Guardrail #3)', async () => {
    const cfg: SimConfig = {
      ...DEFAULT_SIM_CONFIG,
      seed: 9421,
      count: 30,
      appendages: { legged: false, miniWheel: false, wings: false },
      rules: createDefaultRuleStack().map((r) => {
        if (r.id === 'blackHole') {
          return {
            ...r,
            enabled: true,
            params: {
              onsetTime: 1.0,
              pullRadius: 280,
              pullStrength: 2.0,
              coreRadius: 32,
              mode: encodeBlackHoleMode('eventHorizon'),
              drift: 1,
            },
          };
        }
        return { ...r, enabled: false };
      }),
    };

    const engine = await SimulationEngine.create(buildProceduralTrack, cfg, new RuleRegistry());
    try {
      const entityMeta = extractEntityMeta(engine.entities);
      const baseEvents = engine.cloneTimelineEvents();
      const cache = new ScrubCache({
        seed: engine.seed,
        entityCount: engine.entities.length,
        kinematicCount: engine.arena.kinematics.length,
        survivalRanking: false,
      });
      const builder = new ScrubChunkBuilder(
        engine.entities.length,
        engine.arena.kinematics.length,
        30,
      );

      // Capture every 12 ticks (0.20s) for 4.0s (crosses onsetTime = 1.0s)
      builder.captureFrame(engine);
      let snapAt3s = engine.blackHole;
      for (let t = 1; t <= 240; t++) {
        engine.stepFixed();
        if (t % SCRUB_SAMPLE_STRIDE_TICKS === 0) {
          builder.captureFrame(engine);
        }
        if (t === 180) snapAt3s = engine.blackHole;
      }
      const chunk = builder.flush();
      expect(chunk).not.toBeNull();
      if (chunk) {
        const xfers = collectChunkTransferables(chunk);
        expect(xfers).toContain(chunk.blackHoleData.buffer);
        expect(xfers).toContain(chunk.blackHoleMode.buffer);
        cache.appendChunk(chunk);
      }

      const scratch = cache.createScratch(engine.arena, entityMeta, baseEvents);

      // 1. Before onsetTime (0.6s): Black Hole is null
      const preView = cache.materializeSimulationView(0.6, scratch);
      expect(preView?.blackHole).toBeNull();

      // 2. Crossing onset boundary between 0.80s (inactive) and 1.00s / 1.20s (active):
      // Verify scrubbing across an inactive -> active pair snaps (x, y, radii) to f1 and lerps intensity only (Guardrail #3)
      const fBefore = cache.materializeSimulationView(0.8, scratch);
      expect(fBefore?.blackHole).toBeNull();
      const fAfter = cache.materializeSimulationView(1.2, scratch);
      expect(fAfter?.blackHole?.active).toBe(true);
      const targetX = fAfter?.blackHole?.x ?? 0;
      const targetY = fAfter?.blackHole?.y ?? 0;
      expect(targetX).toBeGreaterThan(5);
      expect(targetY).toBeGreaterThan(5);

      const boundaryView = cache.materializeSimulationView(0.9, scratch);
      if (boundaryView?.blackHole) {
        expect(boundaryView.blackHole.x).toBeGreaterThan(5);
        expect(boundaryView.blackHole.y).toBeGreaterThan(5);
      }

      // Direct synthetic inactive (t=0) -> active (t=1) pair check for exact Guardrail #3 semantics
      const synthCache = new ScrubCache({
        seed: 1,
        entityCount: 0,
        kinematicCount: 0,
        survivalRanking: false,
      });
      synthCache.appendChunk({
        frameCount: 2,
        entityCount: 0,
        kinematicCount: 0,
        pistonCount: 0,
        sawbladeCount: 0,
        sawbladeMeta: [],
        windZoneCount: 0,
        windZoneMeta: [],
        closingWallCount: 0,
        closingWallMeta: [],
        ticks: new Int32Array([0, 60]),
        simTimes: new Float32Array([0, 1]),
        entityData: new Float32Array(0),
        spinnerAngles: new Float32Array(0),
        pistonPositions: new Float32Array(0),
        sawbladeState: new Uint8Array(0),
        sawbladePos: new Float32Array(0),
        windZoneIntensity: new Uint8Array(0),
        closingWallState: new Uint8Array(0),
        closingWallPos: new Float32Array(0),
        gateData: new Float32Array(2 * 10),
        blackHoleData: new Float32Array([
          0, 0, 0, 0, 0, 0,
          1, 24.5, 42.25, 6.5, 0.7, 0.8,
        ]),
        blackHoleMode: new Uint8Array([0, 1]),
        gravityFlipPhase: new Uint8Array([0, 0]),
        gravityFlipData: new Float32Array(2 * 4),
        laserPhase: new Uint8Array([0, 0]),
        laserMeta: new Uint8Array([0, 0]),
        laserData: new Float32Array(2 * 10),
        lavaY: new Float32Array([Number.NaN, Number.NaN]),
        lavaDirection: new Uint8Array([0, 0]),
        lavaStage: new Uint8Array([0, 0]),
        aliveCounts: new Uint16Array([0, 0]),
        infectedCounts: new Uint16Array([0, 0]),
        top3Ids: new Int32Array([-1, -1, -1, -1, -1, -1]),
        bannerIndices: new Int16Array([-1, -1]),
        bannerTable: [],
      });
      const synthScratch = synthCache.createScratch(engine.arena, [], []);
      const halfOnset = synthCache.materializeSimulationView(0.5, synthScratch);
      expect(halfOnset?.blackHole?.active).toBe(true);
      expect(halfOnset?.blackHole?.x).toBe(24.5);
      expect(halfOnset?.blackHole?.y).toBe(42.25);
      expect(halfOnset?.blackHole?.pullRadius).toBe(6.5);
      expect(halfOnset?.blackHole?.coreRadius).toBeCloseTo(0.7, 5);
      expect(halfOnset?.blackHole?.intensity).toBeCloseTo(0.4, 5);
      expect(halfOnset?.blackHole?.mode).toBe('eventHorizon');

      // 3. Exact sampled parity at 3.0s
      const at3s = cache.materializeSimulationView(3.0, scratch);
      expect(at3s?.blackHole?.active).toBe(true);
      expect(at3s?.blackHole?.mode).toBe('eventHorizon');
      expect(at3s?.blackHole?.x).toBeCloseTo(snapAt3s?.x ?? 0, 3);
      expect(at3s?.blackHole?.y).toBeCloseTo(snapAt3s?.y ?? 0, 3);
      expect(at3s?.blackHole?.pullRadius).toBeCloseTo(snapAt3s?.pullRadius ?? 0, 3);
      expect(at3s?.blackHole?.coreRadius).toBeCloseTo(snapAt3s?.coreRadius ?? 0, 3);
      expect(at3s?.blackHole?.intensity).toBeCloseTo(1, 3);

      // 4. Midpoint drift interpolation between 3.0s and 3.2s (capture x0/y0 before scratch reuse)
      const x0 = at3s?.blackHole?.x ?? 0;
      const y0 = at3s?.blackHole?.y ?? 0;
      const at32s = cache.materializeSimulationView(3.2, scratch);
      const x1 = at32s?.blackHole?.x ?? 0;
      const y1 = at32s?.blackHole?.y ?? 0;
      const mid = cache.materializeSimulationView(3.1, scratch);
      expect(mid?.blackHole?.x).toBeCloseTo((x0 + x1) * 0.5, 3);
      expect(mid?.blackHole?.y).toBeCloseTo((y0 + y1) * 0.5, 3);
    } finally {
      engine.dispose();
    }
  });

  it('round-trips GravityFlipViewState in ScrubCache across normal -> warning -> flipped -> normal and backward scrub', async () => {
    const cfg: SimConfig = {
      ...DEFAULT_SIM_CONFIG,
      seed: 9421,
      count: 25,
      gravity: 12.0,
      appendages: { legged: false, miniWheel: false, wings: false },
      rules: createDefaultRuleStack().map((r) => {
        if (r.id === 'gravityFlip') {
          return {
            ...r,
            enabled: true,
            params: {
              onsetTime: 3.0,
              intervalSec: 8.0,
              flipDurationSec: 2.5,
              warningSec: 1.5,
              flipStrength: 1.2,
            },
          };
        }
        return { ...r, enabled: false };
      }),
    };

    const engine = await SimulationEngine.create(buildProceduralTrack, cfg, new RuleRegistry());
    try {
      const entityMeta = extractEntityMeta(engine.entities);
      const baseEvents = engine.cloneTimelineEvents();
      const cache = new ScrubCache({
        seed: engine.seed,
        entityCount: engine.entities.length,
        kinematicCount: engine.arena.kinematics.length,
        survivalRanking: false,
      });
      const builder = new ScrubChunkBuilder(
        engine.entities.length,
        engine.arena.kinematics.length,
        50,
      );

      // Capture every 12 ticks (0.2s) for 7.0s (covers normal [0..1.5), warning [1.5..3.0), flipped [3.0..5.5), normal [5.5..7.0))
      builder.captureFrame(engine);
      for (let t = 1; t <= 420; t++) {
        engine.stepFixed();
        if (t % SCRUB_SAMPLE_STRIDE_TICKS === 0) {
          builder.captureFrame(engine);
        }
      }
      const chunk = builder.flush();
      expect(chunk).not.toBeNull();
      if (chunk) {
        const xfers = collectChunkTransferables(chunk);
        expect(xfers).toContain(chunk.gravityFlipPhase.buffer);
        expect(xfers).toContain(chunk.gravityFlipData.buffer);
        cache.appendChunk(chunk);
      }

      const scratch = cache.createScratch(engine.arena, entityMeta, baseEvents);

      // 1. Warning phase at 2.2s
      const warnView = cache.materializeSimulationView(2.2, scratch);
      expect(warnView?.gravityFlip?.active).toBe(true);
      expect(warnView?.gravityFlip?.phase).toBe('warning');
      expect(warnView?.gravityFlip?.effectiveGravityY).toBeCloseTo(12.0, 2);

      // 2. Flipped phase at 4.1s (midpoint interpolation between 4.0s and 4.2s)
      const flippedView = cache.materializeSimulationView(4.1, scratch);
      expect(flippedView?.gravityFlip?.active).toBe(true);
      expect(flippedView?.gravityFlip?.phase).toBe('flipped');
      expect(flippedView?.gravityFlip?.effectiveGravityY).toBeCloseTo(-14.4, 2);
      expect(flippedView?.gravityFlip?.countdownSec).toBeCloseTo(1.4, 1);

      // 3. Guardrail #5: scrubbing backward from flipped to normal (0.8s) cleanly returns 'normal'
      const backNormal = cache.materializeSimulationView(0.8, scratch);
      expect(backNormal?.gravityFlip?.active).toBe(true);
      expect(backNormal?.gravityFlip?.phase).toBe('normal');
      expect(backNormal?.gravityFlip?.effectiveGravityY).toBeCloseTo(12.0, 2);
    } finally {
      engine.dispose();
    }
  });

  it('round-trips & linearly interpolates Kinetic Piston positions in ScrubCache and skips zero-byte buffers when pistonCount === 0', async () => {
    const cfg: SimConfig = {
      ...DEFAULT_SIM_CONFIG,
      seed: 9421,
      count: 30,
      presetId: 'hydraulic-crusher',
      appendages: { legged: false, miniWheel: false, wings: false },
      rules: createDefaultRuleStack().map((r) => ({ ...r, enabled: false })),
    };

    const engine = await SimulationEngine.create(buildProceduralTrack, cfg, new RuleRegistry());
    try {
      expect(engine.pistons.length).toBeGreaterThanOrEqual(6);
      const entityMeta = extractEntityMeta(engine.entities);
      const baseEvents = engine.cloneTimelineEvents();

      const cache = new ScrubCache({
        seed: engine.seed,
        entityCount: engine.entities.length,
        kinematicCount: engine.arena.kinematics.length,
        pistonCount: engine.pistons.length,
        survivalRanking: false,
      });
      const builder = new ScrubChunkBuilder(
        engine.entities.length,
        engine.arena.kinematics.length,
        40,
        engine.pistons.length,
      );

      builder.captureFrame(engine);
      let snapAt2s: readonly { x: number; y: number }[] = [];
      for (let t = 1; t <= 180; t++) {
        engine.stepFixed();
        if (t % SCRUB_SAMPLE_STRIDE_TICKS === 0) {
          builder.captureFrame(engine);
        }
        if (t === 120) {
          snapAt2s = engine.pistons.map((p) => ({ x: p.x, y: p.y }));
        }
      }
      const chunk = builder.flush();
      expect(chunk).not.toBeNull();
      if (chunk) {
        expect(chunk.pistonCount).toBe(engine.pistons.length);
        const xfers = collectChunkTransferables(chunk);
        expect(xfers).toContain(chunk.pistonPositions.buffer);
        cache.appendChunk(chunk);
      }

      const scratch = cache.createScratch(engine.arena, entityMeta, baseEvents);

      // 1. Exact sampled parity at t = 2.0s + horizontal progressScore + zero-RAM phase01/inCrushWindow parity (Guardrail #3)
      const at2s = cache.materializeSimulationView(2.0, scratch);
      expect(at2s?.arena.orientation).toBe('horizontal');
      expect(at2s?.pistons.length).toBe(engine.pistons.length);
      const p0s = at2s?.pistons.map((p) => ({ x: p.x, y: p.y, phase01: p.phase01 })) ?? [];
      for (let i = 0; i < snapAt2s.length; i++) {
        expect(p0s[i]?.x).toBeCloseTo(snapAt2s[i]?.x ?? 0, 3);
        expect(p0s[i]?.y).toBeCloseTo(snapAt2s[i]?.y ?? 0, 3);
        expect(p0s[i]?.phase01).toBeGreaterThanOrEqual(0);
        expect(p0s[i]?.phase01).toBeLessThan(1);
      }
      // Alive entities use horizontal x as progressScore
      const firstAlive = at2s?.entities.find((e) => e.alive);
      if (firstAlive) {
        expect(firstAlive.progressScore).toBeCloseTo(firstAlive.x, 4);
      }

      // 2. Midpoint linear interpolation between 2.0s and 2.2s (capture p0s/p1s before scratch reuse)
      const at22s = cache.materializeSimulationView(2.2, scratch);
      const p1s = at22s?.pistons.map((p) => ({ x: p.x, y: p.y })) ?? [];
      const mid = cache.materializeSimulationView(2.1, scratch);
      for (let i = 0; i < p0s.length; i++) {
        const expX = ((p0s[i]?.x ?? 0) + (p1s[i]?.x ?? 0)) * 0.5;
        const expY = ((p0s[i]?.y ?? 0) + (p1s[i]?.y ?? 0)) * 0.5;
        expect(mid?.pistons[i]?.x).toBeCloseTo(expX, 3);
        expect(mid?.pistons[i]?.y).toBeCloseTo(expY, 3);
        expect(mid?.pistons[i]?.prevX).toBeCloseTo(expX, 3);
      }

      // 3. Guardrail #5: pistonCount === 0 skips zero-byte pistonPositions buffer
      const emptyBuilder = new ScrubChunkBuilder(0, 0, 4, 0);
      emptyBuilder.captureFrame(engine);
      const zeroChunk = emptyBuilder.flush();
      expect(zeroChunk).not.toBeNull();
      if (zeroChunk) {
        expect(zeroChunk.pistonPositions.byteLength).toBe(0);
        const xfers = collectChunkTransferables(zeroChunk);
        expect(xfers).not.toContain(zeroChunk.pistonPositions.buffer);
      }
    } finally {
      engine.dispose();
    }
  });

  it('forwards Gravity Chamber boostPads cleanly onto materialized SimulationView with zero extra RAM', async () => {
    const cfg: SimConfig = {
      ...DEFAULT_SIM_CONFIG,
      seed: 9421,
      count: 25,
      presetId: 'gravity-chamber',
      appendages: { legged: false, miniWheel: false, wings: false },
      rules: createDefaultRuleStack().map((r) => ({ ...r, enabled: false })),
    };
    const engine = await SimulationEngine.create(buildProceduralTrack, cfg, new RuleRegistry());
    try {
      expect(engine.boostPads.length).toBeGreaterThanOrEqual(6);
      const entityMeta = extractEntityMeta(engine.entities);
      const baseEvents = engine.cloneTimelineEvents();
      const cache = new ScrubCache({
        seed: engine.seed,
        entityCount: engine.entities.length,
        kinematicCount: engine.arena.kinematics.length,
        pistonCount: engine.pistons.length,
        survivalRanking: false,
      });
      const builder = new ScrubChunkBuilder(
        engine.entities.length,
        engine.arena.kinematics.length,
        12,
        engine.pistons.length,
      );
      builder.captureFrame(engine);
      engine.stepFixedBatch(SCRUB_SAMPLE_STRIDE_TICKS);
      builder.captureFrame(engine);
      const chunk = builder.flush();
      if (chunk) cache.appendChunk(chunk);

      const scratch = cache.createScratch(engine.arena, entityMeta, baseEvents);
      const view = cache.materializeSimulationView(0.1, scratch);
      expect(view?.boostPads).toBe(engine.arena.boostPads);
      expect(view?.arena.boostPads.length).toBe(engine.boostPads.length);
    } finally {
      engine.dispose();
    }
  });

  it('captures & interpolates Industrial Laser Sweeper beams with recomputed beam.angle parity (Guardrail #4)', async () => {
    const cfg: SimConfig = {
      ...DEFAULT_SIM_CONFIG,
      seed: 9421,
      count: 40,
      presetId: 'abyssal-plunge',
      appendages: { legged: false, miniWheel: false, wings: false },
      rules: createDefaultRuleStack().map((r) =>
        r.id === 'laserSweeper'
          ? {
              ...r,
              enabled: true,
              params: {
                onsetTime: 2,
                intervalSec: 8,
                chargeSec: 1.0,
                sweepDurationSec: 3.0,
                beamWidth: 12,
                mode: 0,
                dualEmitter: 1,
              },
            }
          : { ...r, enabled: false },
      ),
    };
    const engine = await SimulationEngine.create(buildProceduralTrack, cfg, new RuleRegistry());
    try {
      const entityMeta = extractEntityMeta(engine.entities);
      const baseEvents = engine.cloneTimelineEvents();
      const cache = new ScrubCache({
        seed: engine.seed,
        entityCount: engine.entities.length,
        kinematicCount: engine.arena.kinematics.length,
        pistonCount: engine.pistons.length,
        survivalRanking: false,
      });
      const builder = new ScrubChunkBuilder(
        engine.entities.length,
        engine.arena.kinematics.length,
        64,
        engine.pistons.length,
      );

      builder.captureFrame(engine);
      for (let i = 0; i < 30; i++) {
        engine.stepFixedBatch(SCRUB_SAMPLE_STRIDE_TICKS);
        builder.captureFrame(engine);
      }
      const chunk = builder.flush();
      expect(chunk).not.toBeNull();
      if (chunk) {
        const xfers = collectChunkTransferables(chunk);
        expect(xfers).toContain(chunk.laserPhase.buffer);
        expect(xfers).toContain(chunk.laserMeta.buffer);
        expect(xfers).toContain(chunk.laserData.buffer);
        cache.appendChunk(chunk);
      }

      const scratch = cache.createScratch(engine.arena, entityMeta, baseEvents);

      // Idle before charging (t=0.4s) -> null
      expect(cache.materializeSimulationView(0.4, scratch)?.laserSweeper).toBeNull();

      // Charging at t=1.4s -> 2 beams in charging phase
      const chargingView = cache.materializeSimulationView(1.4, scratch);
      expect(chargingView?.laserSweeper?.phase).toBe('charging');
      expect(chargingView?.laserSweeper?.beams.length).toBe(2);

      // Midpoint interpolation during firing (t=2.5s between 2.4s and 2.6s): angle matches atan2(dy, dx)
      const firingMid = cache.materializeSimulationView(2.5, scratch);
      expect(firingMid?.laserSweeper?.phase).toBe('firing');
      expect(firingMid?.laserSweeper?.beams.length).toBe(2);
      for (const b of firingMid?.laserSweeper?.beams ?? []) {
        const expectedAngle = Math.atan2(b.endY - b.originY, b.endX - b.originX);
        expect(b.angle).toBeCloseTo(expectedAngle, 5);
      }

      // Idle again after sweep finishes (t=5.4s) -> null
      expect(cache.materializeSimulationView(5.4, scratch)?.laserSweeper).toBeNull();
    } finally {
      engine.dispose();
    }
  });

  it('captures & interpolates horizontal Left-to-Right lava fronts and never blends mismatched directions (Guardrail #5)', async () => {
    const cfg: SimConfig = {
      ...DEFAULT_SIM_CONFIG,
      seed: 9421,
      count: 30,
      presetId: 'hydraulic-crusher',
      appendages: { legged: false, miniWheel: false, wings: false },
      rules: createDefaultRuleStack().map((r) =>
        r.id === 'rising-lava'
          ? { ...r, enabled: true, params: { baseSpeed: 6.0, onsetTime: 1, direction: 0 } }
          : { ...r, enabled: false },
      ),
    };
    const engine = await SimulationEngine.create(buildProceduralTrack, cfg, new RuleRegistry());
    try {
      const entityMeta = extractEntityMeta(engine.entities);
      const baseEvents = engine.cloneTimelineEvents();
      const cache = new ScrubCache({
        seed: engine.seed,
        entityCount: engine.entities.length,
        kinematicCount: engine.arena.kinematics.length,
        pistonCount: engine.pistons.length,
        survivalRanking: false,
      });
      const builder = new ScrubChunkBuilder(
        engine.entities.length,
        engine.arena.kinematics.length,
        32,
        engine.pistons.length,
      );
      builder.captureFrame(engine);
      for (let i = 0; i < 15; i++) {
        engine.stepFixedBatch(SCRUB_SAMPLE_STRIDE_TICKS);
        builder.captureFrame(engine);
      }
      const chunk = builder.flush();
      expect(chunk).not.toBeNull();
      if (chunk) {
        const xfers = collectChunkTransferables(chunk);
        expect(xfers).toContain(chunk.lavaDirection.buffer);
        cache.appendChunk(chunk);
        expect(cache.estimatedBytes).toBeGreaterThanOrEqual(chunk.lavaDirection.byteLength);
      }

      const scratch = cache.createScratch(engine.arena, entityMeta, baseEvents);
      // Before onset (t=0.4s) -> inactive
      const pre = cache.materializeSimulationView(0.4, scratch);
      expect(pre?.hazards.lavaActive).toBe(false);
      expect(pre?.hazards.lavaFront).toBeNull();

      // Active left->right sweep at t=2.0s and t=2.2s -> midpoint 2.1s smoothly interpolated, lavaY === null
      const f0 = cache.materializeSimulationView(2.0, scratch)?.hazards.lavaFront ?? 0;
      const f1 = cache.materializeSimulationView(2.2, scratch)?.hazards.lavaFront ?? 0;
      const mid = cache.materializeSimulationView(2.1, scratch);
      expect(mid?.hazards.lavaActive).toBe(true);
      expect(mid?.hazards.lavaDirection).toBe('left');
      expect(mid?.hazards.lavaY).toBeNull();
      expect(mid?.hazards.lavaFront).toBeCloseTo((f0 + f1) * 0.5, 4);

      // Guardrail #5: mismatched direction frames (left=2 -> bottom=1) snap cleanly without blending X & Y
      const synth = new ScrubCache({ seed: 1, entityCount: 0, kinematicCount: 0, survivalRanking: false });
      synth.appendChunk({
        frameCount: 2,
        entityCount: 0,
        kinematicCount: 0,
        pistonCount: 0,
        sawbladeCount: 0,
        sawbladeMeta: [],
        windZoneCount: 0,
        windZoneMeta: [],
        closingWallCount: 0,
        closingWallMeta: [],
        ticks: new Int32Array([0, 60]),
        simTimes: new Float32Array([0, 1]),
        entityData: new Float32Array(0),
        spinnerAngles: new Float32Array(0),
        pistonPositions: new Float32Array(0),
        sawbladeState: new Uint8Array(0),
        sawbladePos: new Float32Array(0),
        windZoneIntensity: new Uint8Array(0),
        closingWallState: new Uint8Array(0),
        closingWallPos: new Float32Array(0),
        gateData: new Float32Array(2 * 10),
        blackHoleData: new Float32Array(2 * 6),
        blackHoleMode: new Uint8Array([0, 0]),
        gravityFlipPhase: new Uint8Array([0, 0]),
        gravityFlipData: new Float32Array(2 * 4),
        laserPhase: new Uint8Array([0, 0]),
        laserMeta: new Uint8Array([0, 0]),
        laserData: new Float32Array(2 * 10),
        lavaY: new Float32Array([15.0, 90.0]),
        lavaDirection: new Uint8Array([2, 1]),
        lavaStage: new Uint8Array([1, 1]),
        aliveCounts: new Uint16Array([0, 0]),
        infectedCounts: new Uint16Array([0, 0]),
        top3Ids: new Int32Array([-1, -1, -1, -1, -1, -1]),
        bannerIndices: new Int16Array([-1, -1]),
        bannerTable: [],
      });
      const sScratch = synth.createScratch(engine.arena, [], []);
      const at04 = synth.materializeSimulationView(0.4, sScratch);
      expect(at04?.hazards.lavaDirection).toBe('left');
      expect(at04?.hazards.lavaFront).toBe(15.0);
      expect(at04?.hazards.lavaY).toBeNull();

      const at06 = synth.materializeSimulationView(0.6, sScratch);
      expect(at06?.hazards.lavaDirection).toBe('bottom');
      expect(at06?.hazards.lavaFront).toBe(90.0);
      expect(at06?.hazards.lavaY).toBe(90.0);

      // Guardrail #5: SCRUB_GRAVITY_FLIP_STRIDE = 4 preserves effectiveGravityX/Y & snaps across normal <-> flipped
      const gfSynth = new ScrubCache({ seed: 2, entityCount: 0, kinematicCount: 0, survivalRanking: false });
      gfSynth.appendChunk({
        frameCount: 2,
        entityCount: 0,
        kinematicCount: 0,
        pistonCount: 0,
        sawbladeCount: 0,
        sawbladeMeta: [],
        windZoneCount: 0,
        windZoneMeta: [],
        closingWallCount: 0,
        closingWallMeta: [],
        ticks: new Int32Array([0, 60]),
        simTimes: new Float32Array([0, 1]),
        entityData: new Float32Array(0),
        spinnerAngles: new Float32Array(0),
        pistonPositions: new Float32Array(0),
        sawbladeState: new Uint8Array(0),
        sawbladePos: new Float32Array(0),
        windZoneIntensity: new Uint8Array(0),
        closingWallState: new Uint8Array(0),
        closingWallPos: new Float32Array(0),
        gateData: new Float32Array(2 * 10),
        blackHoleData: new Float32Array(2 * 6),
        blackHoleMode: new Uint8Array([0, 0]),
        gravityFlipPhase: new Uint8Array([1, 3]), // normal (1) -> flipped (3)
        gravityFlipData: new Float32Array([
          0.9, 0.2, 0.0, 12.0,
          0.1, 3.8, -14.4, 3.0,
        ]),
        laserPhase: new Uint8Array([0, 0]),
        laserMeta: new Uint8Array([0, 0]),
        laserData: new Float32Array(2 * 10),
        lavaY: new Float32Array([Number.NaN, Number.NaN]),
        lavaDirection: new Uint8Array([0, 0]),
        lavaStage: new Uint8Array([0, 0]),
        aliveCounts: new Uint16Array([0, 0]),
        infectedCounts: new Uint16Array([0, 0]),
        top3Ids: new Int32Array([-1, -1, -1, -1, -1, -1]),
        bannerIndices: new Int16Array([-1, -1]),
        bannerTable: [],
      });
      const gfScratch = gfSynth.createScratch(engine.arena, [], []);
      const preFlip = gfSynth.materializeSimulationView(0.4, gfScratch);
      expect(preFlip?.gravityFlip?.phase).toBe('normal');
      expect(preFlip?.gravityFlip?.effectiveGravityX).toBe(0);
      expect(preFlip?.gravityFlip?.effectiveGravityY).toBe(12.0);

      const postFlip = gfSynth.materializeSimulationView(0.6, gfScratch);
      expect(postFlip?.gravityFlip?.phase).toBe('flipped');
      expect(postFlip?.gravityFlip?.effectiveGravityX).toBeCloseTo(-14.4, 4);
      expect(postFlip?.gravityFlip?.effectiveGravityY).toBeCloseTo(3.0, 4);
    } finally {
      engine.dispose();
    }
  });

  it('incurs 0 extra bytes when sawblades disabled and interpolates sawblade (x, y, monotonic angle) cleanly across matching frames', async () => {
    // 1. Disabled sawblades -> 0 bytes allocated & skipped in collectChunkTransferables
    const disabledCfg: SimConfig = {
      ...DEFAULT_SIM_CONFIG,
      seed: 101,
      count: 10,
      appendages: { legged: false, miniWheel: false, wings: false },
    };
    const engOff = await SimulationEngine.create(buildProceduralTrack, disabledCfg, new RuleRegistry());
    try {
      const builderOff = new ScrubChunkBuilder(engOff.entities.length, engOff.arena.kinematics.length, 4, 0, 0);
      builderOff.captureFrame(engOff);
      const chunkOff = builderOff.flush();
      expect(chunkOff).not.toBeNull();
      if (!chunkOff) return;
      expect(chunkOff.sawbladeCount).toBe(0);
      expect(chunkOff.sawbladeState.byteLength).toBe(0);
      expect(chunkOff.sawbladePos.byteLength).toBe(0);
      const transfersOff = collectChunkTransferables(chunkOff);
      expect(transfersOff).not.toContain(chunkOff.sawbladeState.buffer);
      expect(transfersOff).not.toContain(chunkOff.sawbladePos.buffer);
    } finally {
      engOff.dispose();
    }

    // 2. Enabled sawblades -> prebake captures sawbladeMeta, smoothly interpolates active patrol & monotonic spin,
    //    populates prevX/prevY/prevAngle, and snaps across state changes.
    const enabledCfg: SimConfig = {
      ...DEFAULT_SIM_CONFIG,
      seed: 9421,
      count: 20,
      presetId: 'gravity-chamber',
      appendages: { legged: false, miniWheel: false, wings: false },
      rules: createDefaultRuleStack().map((r) =>
        r.id === 'sawblades'
          ? {
              ...r,
              enabled: true,
              params: {
                count: 3,
                onsetTime: 2,
                radiusPx: 36,
                patrolSpeed: 2.0,
                railSpan: 0.5,
                orientation: 0,
              },
            }
          : { ...r, enabled: false },
      ),
    };

    const msgs: PrebakeWorkerResponse[] = [];
    await runPrebakeJob(
      { type: 'start', jobId: 77, simConfig: enabledCfg, maxTicks: 240, sampleStrideTicks: 12 },
      (m) => msgs.push(m),
    );
    const initMsg = msgs.find((m) => m.type === 'init');
    expect(initMsg?.type).toBe('init');
    if (initMsg?.type !== 'init') return;
    expect(initMsg.sawbladeCount).toBe(3);
    expect(initMsg.sawbladeMeta).toHaveLength(3);

    const cache = new ScrubCache({
      seed: initMsg.seed,
      entityCount: initMsg.entityCount,
      kinematicCount: initMsg.kinematicCount,
      pistonCount: initMsg.pistonCount,
      sawbladeCount: initMsg.sawbladeCount,
      sawbladeMeta: initMsg.sawbladeMeta,
      survivalRanking: initMsg.survivalRanking,
    });
    for (const m of msgs) {
      if (m.type === 'chunk') cache.appendChunk(m.chunk);
    }

    const engOn = await SimulationEngine.create(buildProceduralTrack, enabledCfg, new RuleRegistry());
    try {
      const scratch = cache.createScratch(
        engOn.arena,
        extractEntityMeta(engOn.entities),
        engOn.cloneTimelineEvents(),
      );

      // Before deploy (t = 0.4s) -> inactive
      const pre = cache.materializeSimulationView(0.4, scratch);
      expect(pre?.sawblades).toHaveLength(3);
      expect(pre?.sawblades[0]?.state).toBe('inactive');

      // Deploying telegraph (t = 1.6s) -> deploying
      const dep = cache.materializeSimulationView(1.6, scratch);
      expect(dep?.sawblades[0]?.state).toBe('deploying');

      // Active frames (t = 2.4s & t = 2.6s) -> midpoint 2.5s interpolates (x, y, monotonic angle) + sets prev*
      const v0 = cache.materializeSimulationView(2.4, scratch);
      const x0 = v0?.sawblades[0]?.x ?? 0;
      const a0 = v0?.sawblades[0]?.angle ?? 0;
      const v1 = cache.materializeSimulationView(2.6, scratch);
      const x1 = v1?.sawblades[0]?.x ?? 0;
      const a1 = v1?.sawblades[0]?.angle ?? 0;
      const mid = cache.materializeSimulationView(2.5, scratch);
      const midSaw = mid?.sawblades[0];
      expect(midSaw?.state).toBe('active');
      expect(midSaw?.x).toBeCloseTo((x0 + x1) * 0.5, 4);
      expect(midSaw?.angle).toBeCloseTo((a0 + a1) * 0.5, 4);
      expect(midSaw?.prevX).toBe(midSaw?.x);
      expect(midSaw?.prevY).toBe(midSaw?.y);
      expect(midSaw?.prevAngle).toBe(midSaw?.angle);
      // Monotonic angle increased by ~2.8 rad over 0.2s (14 rad/s) with zero wrap glitch
      expect(Math.abs(a1 - a0)).toBeGreaterThan(2.0);
    } finally {
      engOn.dispose();
    }
  });

  it('incurs 0 extra bytes when windZones disabled, counts windZoneIntensity bytes when enabled, interpolates active intensity, and snaps cleanly across 0 <-> >=1 + pulsing OFF trough (code === 1)', async () => {
    // 1. Disabled windZones -> 0 bytes allocated & skipped in collectChunkTransferables
    const disabledCfg: SimConfig = {
      ...DEFAULT_SIM_CONFIG,
      seed: 101,
      count: 10,
      appendages: { legged: false, miniWheel: false, wings: false },
    };
    const engOff = await SimulationEngine.create(buildProceduralTrack, disabledCfg, new RuleRegistry());
    try {
      const builderOff = new ScrubChunkBuilder(
        engOff.entities.length,
        engOff.arena.kinematics.length,
        4,
        0,
        0,
        0,
      );
      builderOff.captureFrame(engOff);
      const chunkOff = builderOff.flush();
      expect(chunkOff).not.toBeNull();
      if (!chunkOff) return;
      expect(chunkOff.windZoneCount).toBe(0);
      expect(chunkOff.windZoneIntensity.byteLength).toBe(0);
      const transfersOff = collectChunkTransferables(chunkOff);
      expect(transfersOff).not.toContain(chunkOff.windZoneIntensity.buffer);
    } finally {
      engOff.dispose();
    }

    // 2. Enabled pulsing windZones -> prebake captures windZoneMeta, accounts byteLength, and preserves
    //    deployed === false (pre-onset), deployed === true && intensity === 0 (pulsing OFF trough), and smooth interpolation.
    const enabledCfg: SimConfig = {
      ...DEFAULT_SIM_CONFIG,
      seed: 9421,
      count: 16,
      presetId: 'gravity-chamber',
      appendages: { legged: false, miniWheel: false, wings: false },
      rules: createDefaultRuleStack().map((r) =>
        r.id === 'windZones'
          ? {
              ...r,
              enabled: true,
              params: {
                count: 3,
                onsetTime: 1,
                strength: 24,
                pulseSec: 2.0,
                jetSpan: 0.5,
                direction: 0,
              },
            }
          : { ...r, enabled: false },
      ),
    };

    const msgs: PrebakeWorkerResponse[] = [];
    await runPrebakeJob(
      { type: 'start', jobId: 88, simConfig: enabledCfg, maxTicks: 240, sampleStrideTicks: 12 },
      (m) => msgs.push(m),
    );
    const initMsg = msgs.find((m) => m.type === 'init');
    expect(initMsg?.type).toBe('init');
    if (initMsg?.type !== 'init') return;
    expect(initMsg.windZoneCount).toBe(3);
    expect(initMsg.windZoneMeta).toHaveLength(3);

    const cache = new ScrubCache({
      seed: initMsg.seed,
      entityCount: initMsg.entityCount,
      kinematicCount: initMsg.kinematicCount,
      pistonCount: initMsg.pistonCount,
      sawbladeCount: initMsg.sawbladeCount,
      sawbladeMeta: initMsg.sawbladeMeta,
      windZoneCount: initMsg.windZoneCount,
      windZoneMeta: initMsg.windZoneMeta,
      survivalRanking: initMsg.survivalRanking,
    });
    let windByteTotal = 0;
    for (const m of msgs) {
      if (m.type === 'chunk') {
        windByteTotal += m.chunk.windZoneIntensity.byteLength;
        const xfers = collectChunkTransferables(m.chunk);
        expect(xfers).toContain(m.chunk.windZoneIntensity.buffer);
        cache.appendChunk(m.chunk);
      }
    }
    expect(windByteTotal).toBeGreaterThan(0);
    expect(cache.estimatedBytes).toBeGreaterThanOrEqual(windByteTotal);

    const engOn = await SimulationEngine.create(buildProceduralTrack, enabledCfg, new RuleRegistry());
    try {
      const scratch = cache.createScratch(
        engOn.arena,
        extractEntityMeta(engOn.entities),
        engOn.cloneTimelineEvents(),
      );

      // Before onset (t = 0.4s) -> deployed: false, intensity: 0
      const pre = cache.materializeSimulationView(0.4, scratch);
      expect(pre?.windZones).toHaveLength(3);
      expect(pre?.windZones[0]?.deployed).toBe(false);
      expect(pre?.windZones[0]?.intensity).toBe(0);

      // Active ramp / ON phase (t = 1.4s & 1.6s) -> deployed: true, positive intensity
      const activeView = cache.materializeSimulationView(1.5, scratch);
      expect(activeView?.windZones[0]?.deployed).toBe(true);
      expect(activeView?.windZones[0]?.intensity ?? 0).toBeGreaterThan(0.5);

      // Guardrail #1: synthetic 3-frame check: 0 (hidden) -> 1 (deployed idle) -> 255 (full)
      const synth = new ScrubCache({
        seed: 3,
        entityCount: 0,
        kinematicCount: 0,
        windZoneCount: 1,
        windZoneMeta: [
          {
            id: 1,
            x: 10,
            y: 20,
            width: 8,
            height: 2,
            dirX: 1,
            dirY: 0,
            angle: 0,
            accel: 22,
            pulseIntervalSec: 3,
            dutyCycle: 0.6,
            phaseOffset: 0,
          },
        ],
        survivalRanking: false,
      });
      synth.appendChunk({
        frameCount: 3,
        entityCount: 0,
        kinematicCount: 0,
        pistonCount: 0,
        sawbladeCount: 0,
        sawbladeMeta: [],
        windZoneCount: 1,
        windZoneMeta: [
          {
            id: 1,
            x: 10,
            y: 20,
            width: 8,
            height: 2,
            dirX: 1,
            dirY: 0,
            angle: 0,
            accel: 22,
            pulseIntervalSec: 3,
            dutyCycle: 0.6,
            phaseOffset: 0,
          },
        ],
        closingWallCount: 0,
        closingWallMeta: [],
        ticks: new Int32Array([0, 60, 120]),
        simTimes: new Float32Array([0, 1, 2]),
        entityData: new Float32Array(0),
        spinnerAngles: new Float32Array(0),
        pistonPositions: new Float32Array(0),
        sawbladeState: new Uint8Array(0),
        sawbladePos: new Float32Array(0),
        windZoneIntensity: new Uint8Array([0, 1, 255]),
        closingWallState: new Uint8Array(0),
        closingWallPos: new Float32Array(0),
        gateData: new Float32Array(3 * 10),
        blackHoleData: new Float32Array(3 * 6),
        blackHoleMode: new Uint8Array([0, 0, 0]),
        gravityFlipPhase: new Uint8Array([0, 0, 0]),
        gravityFlipData: new Float32Array(3 * 4),
        laserPhase: new Uint8Array([0, 0, 0]),
        laserMeta: new Uint8Array([0, 0, 0]),
        laserData: new Float32Array(3 * 10),
        lavaY: new Float32Array([Number.NaN, Number.NaN, Number.NaN]),
        lavaDirection: new Uint8Array([0, 0, 0]),
        lavaStage: new Uint8Array([0, 0, 0]),
        aliveCounts: new Uint16Array([0, 0, 0]),
        infectedCounts: new Uint16Array([0, 0, 0]),
        top3Ids: new Int32Array([-1, -1, -1, -1, -1, -1, -1, -1, -1]),
        bannerIndices: new Int16Array([-1, -1, -1]),
        bannerTable: [],
      });
      const sScratch = synth.createScratch(engOn.arena, [], []);
      // Across 0 -> 1 boundary: t=0.4 snaps to hidden (0), t=0.6 snaps to deployed idle (1)
      const at04 = synth.materializeSimulationView(0.4, sScratch);
      expect(at04?.windZones[0]?.deployed).toBe(false);
      expect(at04?.windZones[0]?.intensity).toBe(0);
      const at06 = synth.materializeSimulationView(0.6, sScratch);
      expect(at06?.windZones[0]?.deployed).toBe(true);
      expect(at06?.windZones[0]?.intensity).toBe(0);
      // Across 1 (idle 0.0) -> 255 (full 1.0): t=1.5 smoothly interpolates intensity = 0.5 with deployed = true
      const at15 = synth.materializeSimulationView(1.5, sScratch);
      expect(at15?.windZones[0]?.deployed).toBe(true);
      expect(at15?.windZones[0]?.intensity).toBeCloseTo(0.5, 4);
    } finally {
      engOn.dispose();
    }
  });

  it('incurs 0 extra bytes when closingWalls disabled, stores park-free origin coords when inactive, smoothly interpolates advancing walls, and snaps cleanly across 0 <-> >=1', async () => {
    // 1. Disabled closingWalls -> 0 bytes allocated & skipped in collectChunkTransferables
    const disabledCfg: SimConfig = {
      ...DEFAULT_SIM_CONFIG,
      seed: 101,
      count: 10,
      appendages: { legged: false, miniWheel: false, wings: false },
    };
    const engOff = await SimulationEngine.create(buildProceduralTrack, disabledCfg, new RuleRegistry());
    try {
      const builderOff = new ScrubChunkBuilder(
        engOff.entities.length,
        engOff.arena.kinematics.length,
        4,
        0,
        0,
        0,
        0,
      );
      builderOff.captureFrame(engOff);
      const chunkOff = builderOff.flush();
      expect(chunkOff).not.toBeNull();
      if (!chunkOff) return;
      expect(chunkOff.closingWallCount).toBe(0);
      expect(chunkOff.closingWallState.byteLength).toBe(0);
      expect(chunkOff.closingWallPos.byteLength).toBe(0);
      const transfersOff = collectChunkTransferables(chunkOff);
      expect(transfersOff).not.toContain(chunkOff.closingWallState.buffer);
      expect(transfersOff).not.toContain(chunkOff.closingWallPos.buffer);
    } finally {
      engOff.dispose();
    }

    // 2. Enabled closingWalls -> prebake captures closingWallMeta, stores park-free origin coords when inactive,
    //    smoothly interpolates closing (x, y, travel), and snaps cleanly across 0 <-> >=1 boundary (Guardrail #5).
    const enabledCfg: SimConfig = {
      ...DEFAULT_SIM_CONFIG,
      seed: 9421,
      count: 16,
      presetId: 'gravity-chamber',
      appendages: { legged: false, miniWheel: false, wings: false },
      rules: createDefaultRuleStack().map((r) =>
        r.id === 'closingWalls'
          ? {
              ...r,
              enabled: true,
              params: {
                onsetTime: 2,
                closeSpeedPx: 80,
                minGapRatio: 0.1,
                axis: 1, // horizontal (2 walls)
                mode: 1, // spiked
              },
            }
          : { ...r, enabled: false },
      ),
    };

    const msgs: PrebakeWorkerResponse[] = [];
    await runPrebakeJob(
      { type: 'start', jobId: 99, simConfig: enabledCfg, maxTicks: 240, sampleStrideTicks: 12 },
      (m) => msgs.push(m),
    );
    const initMsg = msgs.find((m) => m.type === 'init');
    expect(initMsg?.type).toBe('init');
    if (initMsg?.type !== 'init') return;
    expect(initMsg.closingWallCount).toBe(2);
    expect(initMsg.closingWallMeta).toHaveLength(2);

    const cache = new ScrubCache({
      seed: initMsg.seed,
      entityCount: initMsg.entityCount,
      kinematicCount: initMsg.kinematicCount,
      pistonCount: initMsg.pistonCount,
      sawbladeCount: initMsg.sawbladeCount,
      sawbladeMeta: initMsg.sawbladeMeta,
      windZoneCount: initMsg.windZoneCount,
      windZoneMeta: initMsg.windZoneMeta,
      closingWallCount: initMsg.closingWallCount,
      closingWallMeta: initMsg.closingWallMeta,
      survivalRanking: initMsg.survivalRanking,
    });
    let cwBytes = 0;
    for (const m of msgs) {
      if (m.type === 'chunk') {
        cwBytes += m.chunk.closingWallState.byteLength + m.chunk.closingWallPos.byteLength;
        const xfers = collectChunkTransferables(m.chunk);
        expect(xfers).toContain(m.chunk.closingWallState.buffer);
        expect(xfers).toContain(m.chunk.closingWallPos.buffer);
        // Guardrail #5: zero parked (-200, -200) coordinates stored in closingWallPos
        for (let k = 0; k < m.chunk.closingWallPos.length; k++) {
          expect(m.chunk.closingWallPos[k]).toBeGreaterThan(-50);
        }
        cache.appendChunk(m.chunk);
      }
    }
    expect(cwBytes).toBeGreaterThan(0);
    expect(cache.estimatedBytes).toBeGreaterThanOrEqual(cwBytes);

    const engOn = await SimulationEngine.create(buildProceduralTrack, enabledCfg, new RuleRegistry());
    try {
      const scratch = cache.createScratch(
        engOn.arena,
        extractEntityMeta(engOn.entities),
        engOn.cloneTimelineEvents(),
      );

      // Inactive at t = 0.2s -> state 'inactive', x === originX, travel === 0
      const pre = cache.materializeSimulationView(0.2, scratch);
      expect(pre?.closingWalls).toHaveLength(2);
      expect(pre?.closingWalls[0]?.state).toBe('inactive');
      expect(pre?.closingWalls[0]?.x).toBeCloseTo(pre?.closingWalls[0]?.originX ?? 0, 5);
      expect(pre?.closingWalls[0]?.travel).toBe(0);

      // Warning at t = 1.4s -> state 'warning', travel === 0
      const warn = cache.materializeSimulationView(1.4, scratch);
      expect(warn?.closingWalls[0]?.state).toBe('warning');
      expect(warn?.closingWalls[0]?.travel).toBe(0);

      // Closing frames (t = 2.4s & t = 2.6s) -> midpoint 2.5s interpolates (x, y, travel) smoothly
      const v0 = cache.materializeSimulationView(2.4, scratch);
      const x0 = v0?.closingWalls[0]?.x ?? 0;
      const tr0 = v0?.closingWalls[0]?.travel ?? 0;
      const v1 = cache.materializeSimulationView(2.6, scratch);
      const x1 = v1?.closingWalls[0]?.x ?? 0;
      const tr1 = v1?.closingWalls[0]?.travel ?? 0;
      const mid = cache.materializeSimulationView(2.5, scratch);
      const midW = mid?.closingWalls[0];
      expect(midW?.state).toBe('closing');
      expect(midW?.x).toBeCloseTo((x0 + x1) * 0.5, 4);
      expect(midW?.travel).toBeCloseTo((tr0 + tr1) * 0.5, 4);
      expect(midW?.prevX).toBe(midW?.x);
      expect(midW?.prevTravel).toBe(midW?.travel);
      expect(tr1).toBeGreaterThan(tr0);
    } finally {
      engOn.dispose();
    }
  });
});
