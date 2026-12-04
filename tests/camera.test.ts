import { describe, expect, it } from 'vitest';
import { AutoDirectorCamera } from '../src/camera/AutoDirectorCamera';
import {
  DEFAULT_CAMERA_CONFIG,
  DEFAULT_SIM_CONFIG,
  FIXED_DT,
  PIXELS_PER_METER,
} from '../src/engine/constants';
import { SimulationEngine } from '../src/engine/SimulationEngine';
import type {
  Arena,
  CameraKeyframe,
  EntityRecord,
  FollowWeightKey,
  HazardRenderState,
  SawbladeObstacle,
  SimulationView,
  WinnerRecord,
} from '../src/engine/types';
import { buildProceduralTrack } from '../src/obstacles/ProceduralTrackGen';
import { RuleRegistry } from '../src/rules/RulePlugin';

const PPM = PIXELS_PER_METER;

function makeMockEntity(
  id: number,
  overrides: Partial<EntityRecord> = {},
): EntityRecord {
  const x = overrides.x ?? 16;
  const y = overrides.y ?? 80;
  return {
    id,
    name: `Orb #${id + 1}`,
    colorHex: 0x00f0ff,
    bodyHandle: id,
    colliderHandle: id,
    appendageBodyHandles: [],
    appendageJointHandles: [],
    appendageParts: [],
    hasWings: false,
    wingOffsetTicks: 0,
    phaseOffset: 0,
    alive: true,
    spawnAtSec: 0,
    infected: false,
    isPanicking: false,
    radius: 0.3,
    lastGrowthTick: -100,
    idleTicks: 0,
    eliminatedAtTick: null,
    eliminatedBy: null,
    prevX: x,
    prevY: y,
    prevAngle: 0,
    x,
    y,
    angle: 0,
    vx: 0,
    vy: 0,
    speed: 0,
    progressScore: 280 - y,
    ...overrides,
  };
}

function makeMockView(opts: {
  entities: EntityRecord[];
  ranking?: number[];
  simTime?: number;
  hazards?: Partial<HazardRenderState>;
  winner?: WinnerRecord | null;
  orientation?: 'vertical' | 'horizontal';
  bounds?: { minX: number; minY: number; maxX: number; maxY: number };
  finishLineX?: number | null;
  sawblades?: SawbladeObstacle[];
}): SimulationView {
  const orientation = opts.orientation ?? 'vertical';
  const arena: Arena = {
    presetId: orientation === 'horizontal' ? 'hydraulic-crusher' : 'abyssal-plunge',
    label: orientation === 'horizontal' ? 'Horizontal Mock Arena' : 'Mock Arena',
    orientation,
    conveyorSpeed: orientation === 'horizontal' ? 5.0 : 0,
    finishLineX: opts.finishLineX ?? (orientation === 'horizontal' ? 55 : null),
    bounds:
      opts.bounds ??
      (orientation === 'horizontal'
        ? { minX: 0, minY: 0, maxX: 60, maxY: 19 }
        : { minX: 0, minY: 0, maxX: 32, maxY: 280 }),
    spawn: { minX: 4, minY: 4, maxX: 28, maxY: 16 },
    spawnZones: [{ minX: 4, minY: 4, maxX: 28, maxY: 16 }],
    finishGates: [],
    gateZoneY: 140,
    statics: [],
    kinematics: [],
    pistons: [],
    boostPads: [],
    conveyorBelts: [],
    sawblades: opts.sawblades ?? [],
    windZones: [],
    closingWalls: [],
    preStep() {},
  };
  const aliveCount = opts.entities.filter((e) => e.alive).length;
  const ranking =
    opts.ranking ??
    opts.entities
      .filter((e) => e.alive)
      .sort((a, b) => b.progressScore - a.progressScore || a.id - b.id)
      .map((e) => e.id);

  return {
    entities: opts.entities,
    arena,
    pistons: arena.pistons,
    boostPads: arena.boostPads,
    conveyorBelts: arena.conveyorBelts,
    sawblades: opts.sawblades ?? [],
    windZones: [],
    closingWalls: [],
    tick: Math.round((opts.simTime ?? 10) * 60),
    simTime: opts.simTime ?? 10,
    seed: 9421,
    aliveCount,
    infectedCount: 0,
    hazards: {
      lavaActive: false,
      lavaDirection: 'bottom',
      lavaFront: opts.hazards?.lavaFront ?? opts.hazards?.lavaY ?? null,
      lavaY: null,
      lavaStage: 0,
      bannerText: null,
      suddenDeathGate: null,
      blackHole: null,
      gravityFlip: null,
      laserSweeper: null,
      ...opts.hazards,
    },
    blackHole: opts.hazards?.blackHole ?? null,
    gravityFlip: opts.hazards?.gravityFlip ?? null,
    laserSweeper: opts.hazards?.laserSweeper ?? null,
    winner: opts.winner ?? null,
    timelineEvents: [],
    getRanking: () => ranking,
  };
}

describe('Camera System v2 — Smart Auto-Director', () => {
  it('replays bit-identical trajectories and zeroes spring velocities on reset()', async () => {
    const engine = await SimulationEngine.create(
      buildProceduralTrack,
      { ...DEFAULT_SIM_CONFIG, count: 60, appendages: { legged: false, miniWheel: false, wings: false } },
      new RuleRegistry(),
    );

    const camA = new AutoDirectorCamera();
    const camB = new AutoDirectorCamera();
    camA.setConfig({ ...DEFAULT_CAMERA_CONFIG, mode: 'smartDirector' });
    camB.setConfig({ ...DEFAULT_CAMERA_CONFIG, mode: 'smartDirector' });
    camA.reset(engine, 1920, 1080);
    camB.reset(engine, 1920, 1080);

    // Frame 0 starts snapped with zero velocity
    expect(camA.velocity).toEqual({ vx: 0, vy: 0, vZoom: 0 });
    const pose0 = camA.pose;
    // Stepping once at Frame 0 before physics advances keeps pose locked (zero sweep-in drift)
    camA.update(engine, 1920, 1080, FIXED_DT);
    camB.update(engine, 1920, 1080, FIXED_DT);
    expect(camA.x).toBeCloseTo(pose0.x, 4);
    expect(camA.y).toBeCloseTo(pose0.y, 4);

    for (let i = 0; i < 180; i++) {
      engine.stepFixed();
      camA.update(engine, 1920, 1080, FIXED_DT);
      camB.update(engine, 1920, 1080, FIXED_DT);
      expect(camA.x).toBe(camB.x);
      expect(camA.y).toBe(camB.y);
      expect(camA.zoom).toBe(camB.zoom);
    }

    // Resetting zeroes velocities cleanly
    camA.reset(engine, 1920, 1080);
    expect(camA.velocity).toEqual({ vx: 0, vy: 0, vZoom: 0 });
    engine.dispose();
  });

  it('converges monotonically without overshoot across all 4 Follow Weight settings', () => {
    const weights: FollowWeightKey[] = ['low', 'medium', 'high', 'locked'];
    const yAtFrame15: Record<FollowWeightKey, number> = {
      low: 0,
      medium: 0,
      high: 0,
      locked: 0,
    };

    for (const w of weights) {
      const cam = new AutoDirectorCamera();
      cam.setConfig({ ...DEFAULT_CAMERA_CONFIG, mode: 'followLeader', followWeight: w });
      const orb = makeMockEntity(0, { x: 16, y: 50, progressScore: 230 });
      const viewStart = makeMockView({ entities: [orb], simTime: 10 });
      cam.reset(viewStart, 1920, 1080);

      // Step target downward by 30m (1200 world px)
      orb.y = 80;
      orb.progressScore = 200;
      const targetY = 80 * PPM;
      let prevY = cam.y;

      for (let f = 0; f < 300; f++) {
        cam.update(viewStart, 1920, 1080, FIXED_DT);
        expect(Number.isFinite(cam.x)).toBe(true);
        expect(Number.isFinite(cam.y)).toBe(true);
        expect(Number.isFinite(cam.zoom)).toBe(true);
        // Critically damped spring must approach target monotonically without overshooting past targetY
        expect(cam.y).toBeGreaterThanOrEqual(prevY - 1e-6);
        expect(cam.y).toBeLessThanOrEqual(targetY + 0.5);
        prevY = cam.y;
        if (f === 14) yAtFrame15[w] = cam.y;
      }
      expect(Math.abs(cam.y - targetY)).toBeLessThan(1.0);
    }

    // Higher Follow Weights converge strictly faster
    expect(yAtFrame15.locked).toBeGreaterThan(yAtFrame15.high);
    expect(yAtFrame15.high).toBeGreaterThan(yAtFrame15.medium);
    expect(yAtFrame15.medium).toBeGreaterThan(yAtFrame15.low);
  });

  it('prevents leader ping-pong via anti-whip hysteresis and switches immediately on elimination', () => {
    const cam = new AutoDirectorCamera();
    cam.setConfig({ ...DEFAULT_CAMERA_CONFIG, mode: 'followLeader', autoSlowMo: false });

    const a = makeMockEntity(0, { x: 14, y: 100, progressScore: 180 });
    const b = makeMockEntity(1, { x: 18, y: 100.5, progressScore: 179.5 });
    const view = makeMockView({ entities: [a, b], ranking: [0, 1], simTime: 15 });
    cam.reset(view, 1920, 1080);
    expect(cam.trackedLeaderId).toBe(0);

    // Small lead margin (< 1.5m) trading back and forth must NOT switch focus
    b.progressScore = 181.0; // margin 1.0m <= 1.5m
    const viewClose = makeMockView({ entities: [a, b], ranking: [1, 0], simTime: 16 });
    for (let i = 0; i < 60; i++) {
      cam.update(viewClose, 1920, 1080, FIXED_DT);
    }
    expect(cam.trackedLeaderId).toBe(0);

    // Margin > 1.5m held for 0.5s (< 0.75s dwell) still holds #0
    b.progressScore = 182.2; // margin 2.2m
    const viewLead = makeMockView({ entities: [a, b], ranking: [1, 0], simTime: 17 });
    for (let i = 0; i < 30; i++) {
      cam.update(viewLead, 1920, 1080, FIXED_DT);
    }
    expect(cam.trackedLeaderId).toBe(0);

    // Holding another 0.35s (>= 0.75s total dwell) transitions cleanly to #1
    for (let i = 0; i < 21; i++) {
      cam.update(viewLead, 1920, 1080, FIXED_DT);
    }
    expect(cam.trackedLeaderId).toBe(1);

    // Eliminating locked leader #1 switches immediately on the next tick (zero delay)
    b.alive = false;
    const viewElim = makeMockView({ entities: [a, b], ranking: [0], simTime: 18 });
    cam.update(viewElim, 1920, 1080, FIXED_DT);
    expect(cam.trackedLeaderId).toBe(0);
  });

  it('gives Slow-Mo Zoom Punch priority over Milestone Beat Pull-Back (Guardrail #1)', () => {
    const cam = new AutoDirectorCamera();
    cam.setConfig({ ...DEFAULT_CAMERA_CONFIG, mode: 'smartDirector', smoothZoom: 0.2, autoSlowMo: true });
    const entities = Array.from({ length: 12 }, (_, i) =>
      makeMockEntity(i, { x: 12 + (i % 4) * 2, y: 120 + (i % 3) * 2, progressScore: 160 - i }),
    );
    const view = makeMockView({ entities, simTime: 25 });
    cam.reset(view, 1920, 1080);
    const baseZoom = cam.zoom;

    // Non-slow-mo milestone cue (Lava Onset) activates pull-back (zooms out slightly)
    cam.notifyStageCue(1, false);
    expect(cam.isMilestonePullbackActive).toBe(true);
    for (let i = 0; i < 45; i++) cam.update(view, 1920, 1080, FIXED_DT);
    expect(cam.zoom).toBeLessThan(baseZoom * 0.96);

    // Heavy slow-mo cue (Hazard Max / Showdown) gives Slow-Mo Zoom Punch priority (+14%)
    cam.notifyStageCue(3, true);
    cam.triggerSlowMo();
    expect(cam.isSlowMoActive).toBe(true);
    expect(cam.isMilestonePullbackActive).toBe(false);
    for (let i = 0; i < 60; i++) cam.update(view, 1920, 1080, FIXED_DT);
    expect(cam.zoom).toBeGreaterThan(baseZoom * 1.08);
  });

  it('frames contiguous Showdown finalists (ignoring distant straggler) and keeps rising lava visible', () => {
    const cam = new AutoDirectorCamera();
    cam.setConfig({ ...DEFAULT_CAMERA_CONFIG, mode: 'smartDirector', autoSlowMo: false });

    // 3 close finalists around y = 140..152m + 1 lone stuck straggler at y = 20m (120m away)
    const finalists = [
      makeMockEntity(0, { x: 8, y: 140, progressScore: 140 }),
      makeMockEntity(1, { x: 24, y: 146, progressScore: 134 }),
      makeMockEntity(2, { x: 16, y: 152, progressScore: 128 }),
      makeMockEntity(3, { x: 16, y: 20, progressScore: 100 }),
    ];
    const view = makeMockView({
      entities: finalists,
      ranking: [0, 1, 2, 3],
      simTime: 90,
    });
    cam.reset(view, 1920, 1080);

    // All 3 contiguous finalists must fit cleanly inside the 1920x1080 screen
    for (let i = 0; i < 3; i++) {
      const f = finalists[i] as EntityRecord;
      const pt = cam.worldToScreen(f.x * PPM, f.y * PPM, 1920, 1080);
      expect(pt.x).toBeGreaterThan(20);
      expect(pt.x).toBeLessThan(1900);
      expect(pt.y).toBeGreaterThan(20);
      expect(pt.y).toBeLessThan(1060);
    }

    const noLavaZoom = cam.zoom;
    const noLavaY = cam.y;

    // Activate Rising Lava 8m below lowest contender (y = 160m)
    const viewLava = makeMockView({
      entities: finalists,
      ranking: [0, 1, 2, 3],
      simTime: 95,
      hazards: { lavaActive: true, lavaY: 160, lavaStage: 2 },
    });
    cam.snapToTarget(viewLava, 1920, 1080);
    expect(cam.zoom).toBeLessThan(noLavaZoom);
    expect(cam.y).toBeGreaterThanOrEqual(noLavaY);
    const lavaScreen = cam.worldToScreen(16 * PPM, 160 * PPM, 1920, 1080);
    expect(lavaScreen.y).toBeLessThanOrEqual(1080);
  });

  it('keeps winning orb clear of centered Winner Showcase + Custom End-Card in 16:9 and 9:16 (Guardrail #2)', () => {
    const cases = [
      { w: 1920, h: 1080, s: 1, orbY: 120 },
      { w: 1080, h: 1920, s: 1, orbY: 120 },
      { w: 1920, h: 1080, s: 1, orbY: 274 }, // Near bottom basin
      { w: 1080, h: 1920, s: 1, orbY: 274 }, // Near bottom basin in 9:16
    ];

    for (const c of cases) {
      const cam = new AutoDirectorCamera();
      cam.setConfig({ ...DEFAULT_CAMERA_CONFIG, mode: 'smartDirector' });
      const orb = makeMockEntity(0, { x: 16, y: c.orbY, progressScore: 280 - c.orbY });
      const view = makeMockView({
        entities: [orb],
        ranking: [0],
        simTime: 105,
        winner: { id: 0, name: orb.name, colorHex: orb.colorHex, timeSec: 105, seed: 9421 },
      });
      cam.snapToTarget(view, c.w, c.h);

      const pt = cam.worldToScreen(orb.x * PPM, orb.y * PPM, c.w, c.h);
      const cardTop = c.h * 0.46 - 190 * c.s;
      const cardBottom = c.h * 0.46 + 190 * c.s;
      const clearAbove = pt.y <= cardTop - 20 * c.s;
      const clearBelow = pt.y >= cardBottom + 20 * c.s;
      expect(clearAbove || clearBelow).toBe(true);
    }
  });

  it('applies 9:16 optical center bias (44% Y) with 1:1 worldToScreen parity and safe clamp fallback (Guardrail #3)', () => {
    const cam = new AutoDirectorCamera();
    expect(cam.getOpticalCenterY(1920, 1080)).toBeCloseTo(1080 * 0.5, 6);
    expect(cam.getOpticalCenterY(1080, 1920)).toBeCloseTo(1920 * 0.44, 6);

    const orb = makeMockEntity(0, { x: 12, y: 95 });
    const view = makeMockView({ entities: [orb], simTime: 20 });
    cam.setConfig({ ...DEFAULT_CAMERA_CONFIG, mode: 'smartDirector' });
    cam.snapToTarget(view, 1080, 1920);

    // Verify worldToScreen matches PixiRenderer.applyCamera() transform identically
    const wx = orb.x * PPM;
    const wy = orb.y * PPM;
    const screen = cam.worldToScreen(wx, wy, 1080, 1920);
    const rendererPosX = 1080 * 0.5 - cam.x * cam.zoom;
    const rendererPosY = cam.getOpticalCenterY(1080, 1920) - cam.y * cam.zoom;
    expect(screen.x).toBeCloseTo(wx * cam.zoom + rendererPosX, 9);
    expect(screen.y).toBeCloseTo(wy * cam.zoom + rendererPosY, 9);

    // Guardrail #3: Full Arena in 16:9 has visibleWorldSpan > arenaSpan — must center cleanly without NaN
    cam.setConfig({ ...DEFAULT_CAMERA_CONFIG, mode: 'fullArena' });
    cam.snapToTarget(view, 1920, 1080);
    expect(Number.isFinite(cam.x)).toBe(true);
    expect(Number.isFinite(cam.y)).toBe(true);
    expect(cam.x).toBeCloseTo(16 * PPM, 3);
    expect(cam.y).toBeCloseTo(140 * PPM, 3);
  });

  it('round-trips screenToWorld <-> worldToScreen and frames Draw Zoom Box accurately in 16:9 and 9:16 (Guardrail #3)', () => {
    const view = makeMockView({
      entities: [makeMockEntity(0, { x: 16, y: 110 })],
      simTime: 10,
    });

    const viewports = [
      { w: 1920, h: 1080 },
      { w: 1080, h: 1920 },
    ];

    for (const vp of viewports) {
      const cam = new AutoDirectorCamera();
      cam.setConfig({ ...DEFAULT_CAMERA_CONFIG, mode: 'smartDirector', baseZoom: 1.4 });
      cam.reset(view, vp.w, vp.h);

      // 1. Exact algebraic round-trip across corners & center
      const samplePts = [
        { x: 0, y: 0 },
        { x: vp.w * 0.5, y: vp.h * 0.44 },
        { x: vp.w * 0.25, y: vp.h * 0.72 },
        { x: vp.w, y: vp.h },
      ];
      for (const spt of samplePts) {
        const wpt = cam.screenToWorld(spt.x, spt.y, vp.w, vp.h);
        const back = cam.worldToScreen(wpt.x, wpt.y, vp.w, vp.h);
        expect(back.x).toBeCloseTo(spt.x, 6);
        expect(back.y).toBeCloseTo(spt.y, 6);
      }

      // 2. Draw Zoom Box in the middle of the arena (slightly non-exact pixel height to verify Guardrail #3 min ratio)
      const sx0 = vp.w * 0.3;
      const sx1 = vp.w * 0.7;
      const sy0 = vp.h * 0.28;
      const sy1 = vp.h * 0.7; // slightly taller aspect ratio than exact 0.40 span
      const worldTL = cam.screenToWorld(sx0, sy0, vp.w, vp.h);
      const worldBR = cam.screenToWorld(sx1, sy1, vp.w, vp.h);
      const framed = cam.computeBoxFraming(view, sx0, sy0, sx1, sy1, vp.w, vp.h);

      expect(framed.zoomMultiplier).toBeGreaterThan(1.4);
      expect(framed.zoomMultiplier).toBeLessThanOrEqual(5.0);

      // Snap camera to resulting manual keyframe and verify BOTH drawn world corners fit strictly inside [0..w, 0..h]
      cam.setKeyframes([
        {
          id: 'box-1',
          timeSec: 0,
          type: 'manual',
          worldX: framed.worldX,
          worldY: framed.worldY,
          zoomMultiplier: framed.zoomMultiplier,
          transition: 'cut',
        },
      ]);
      cam.snapToTarget(view, vp.w, vp.h);

      const projTL = cam.worldToScreen(worldTL.x, worldTL.y, vp.w, vp.h);
      const projBR = cam.worldToScreen(worldBR.x, worldBR.y, vp.w, vp.h);
      expect(projTL.x).toBeGreaterThanOrEqual(-2);
      expect(projTL.y).toBeGreaterThanOrEqual(-2);
      expect(projBR.x).toBeLessThanOrEqual(vp.w + 2);
      expect(projBR.y).toBeLessThanOrEqual(vp.h + 2);
      // Drawn box geometric center lands at canvas center (w/2, h/2) even with 9:16's 44% optical center!
      expect((projTL.x + projBR.x) * 0.5).toBeCloseTo(vp.w * 0.5, 0);
      expect((projTL.y + projBR.y) * 0.5).toBeCloseTo(vp.h * 0.5, 0);
    }
  });

  it('scales Auto-Director zoom by baseZoom (0.8–3.5) and supports 5.0x close-up headroom within arena bounds', () => {
    const orb = makeMockEntity(0, { x: 16, y: 120 });
    const view = makeMockView({ entities: [orb], simTime: 15 });

    const cam1 = new AutoDirectorCamera();
    cam1.setConfig({ ...DEFAULT_CAMERA_CONFIG, mode: 'followLeader', baseZoom: 1.0, autoSlowMo: false });
    cam1.reset(view, 1080, 1920);

    const cam25 = new AutoDirectorCamera();
    cam25.setConfig({ ...DEFAULT_CAMERA_CONFIG, mode: 'followLeader', baseZoom: 2.5, autoSlowMo: false });
    cam25.reset(view, 1080, 1920);
    expect(cam25.zoom).toBeCloseTo(cam1.zoom * 2.5, 4);

    // 5.0x manual close-up near left wall clamps cleanly inside arena walls
    const fitW = cam25.getFitWidthZoom(view, 1080);
    cam25.setKeyframes([
      {
        id: 'tight',
        timeSec: 0,
        type: 'manual',
        worldX: -500, // deliberately outside left arena wall
        worldY: 120 * PPM,
        zoomMultiplier: 5.0,
        transition: 'cut',
      },
    ]);
    cam25.snapToTarget(view, 1080, 1920);
    expect(cam25.zoom).toBeCloseTo(fitW * 5.0, 4);
    const leftEdgeWorld = cam25.screenToWorld(0, 960, 1080, 1920).x;
    expect(leftEdgeWorld).toBeGreaterThanOrEqual(-36.5);
  });

  it('evaluates manual keyframes with exact arrival, suppresses auto modifiers, eases entry from Auto-Director, and fires cuts/zero-span safely (Guardrails #1 & #2)', () => {
    const orbs = Array.from({ length: 12 }, (_, i) =>
      makeMockEntity(i, { x: 16, y: 100 + (i % 3), progressScore: 180 - i }),
    );
    const fitCam = new AutoDirectorCamera();
    const baseView = makeMockView({ entities: orbs, simTime: 0 });
    const fitW = fitCam.getFitWidthZoom(baseView, 1080);

    // 1. manual -> manual linear interpolation arrives EXACTLY on timestamp even with followWeight = 'low',
    //    AND suppresses Lava Tension / Slow-Mo Zoom Punch / Milestone Pull-Back (Guardrail #1)
    const cam = new AutoDirectorCamera();
    cam.setConfig({ ...DEFAULT_CAMERA_CONFIG, mode: 'smartDirector', followWeight: 'low', autoSlowMo: true });
    const kfs: CameraKeyframe[] = [
      { id: 'k1', timeSec: 0, type: 'manual', worldX: 12 * PPM, worldY: 80 * PPM, zoomMultiplier: 1.5, transition: 'cut' },
      { id: 'k2', timeSec: 2, type: 'manual', worldX: 20 * PPM, worldY: 140 * PPM, zoomMultiplier: 3.5, transition: 'linear' },
      { id: 'k3', timeSec: 4, type: 'manual', worldX: 16 * PPM, worldY: 200 * PPM, zoomMultiplier: 2.0, transition: 'cut' },
      { id: 'k4', timeSec: 6, type: 'auto', autoMode: 'followLeader', zoomMultiplier: 1.2, transition: 'smooth' },
    ];
    cam.setKeyframes(kfs);
    cam.reset(baseView, 1080, 1920);
    cam.triggerSlowMo(); // Must be suppressed on pure manual keyframes!
    cam.notifyStageCue(1, false);

    // Midpoint at t = 1.0s (u = 0.5 linear) with rising lava right underneath
    const viewMid = makeMockView({
      entities: orbs,
      simTime: 1.0,
      hazards: { lavaActive: true, lavaY: 104, lavaStage: 3 },
    });
    cam.update(viewMid, 1080, 1920, FIXED_DT, 1);
    expect(cam.x).toBeCloseTo(16 * PPM, 2);
    expect(cam.y).toBeCloseTo(110 * PPM, 2);
    expect(cam.zoom).toBeCloseTo(fitW * 2.5, 4);
    expect(cam.velocity).toEqual({ vx: 0, vy: 0, vZoom: 0 });

    // Visual alpha interpolation during 0.25x slow-mo produces distinct smooth intermediate poses
    const viewMidStep = makeMockView({ entities: orbs, simTime: 1.0 + FIXED_DT });
    cam.update(viewMidStep, 1080, 1920, FIXED_DT, 0.25);
    const yAtAlpha25 = cam.y;
    cam.update(viewMidStep, 1080, 1920, FIXED_DT, 0.75);
    const yAtAlpha75 = cam.y;
    expect(yAtAlpha75).toBeGreaterThan(yAtAlpha25);

    // Exact arrival at t = 2.0s
    const viewK2 = makeMockView({ entities: orbs, simTime: 2.0 });
    cam.update(viewK2, 1080, 1920, FIXED_DT, 1);
    expect(cam.x).toBeCloseTo(20 * PPM, 2);
    expect(cam.y).toBeCloseTo(140 * PPM, 2);
    expect(cam.zoom).toBeCloseTo(fitW * 3.5, 4);
    expect(cam.velocity).toEqual({ vx: 0, vy: 0, vZoom: 0 });

    // Hold k2 steady at t = 3.9s before cut k3 at t = 4.0s
    cam.update(makeMockView({ entities: orbs, simTime: 3.9 }), 1080, 1920, FIXED_DT, 1);
    expect(cam.y).toBeCloseTo(140 * PPM, 2);
    expect(cam.zoom).toBeCloseTo(fitW * 3.5, 4);

    // Hard cut fires cleanly at t = 4.0s with zero velocities (Guardrail #2)
    cam.update(makeMockView({ entities: orbs, simTime: 4.0 }), 1080, 1920, FIXED_DT, 1);
    expect(cam.x).toBeCloseTo(16 * PPM, 2);
    expect(cam.y).toBeCloseTo(200 * PPM, 2);
    expect(cam.zoom).toBeCloseTo(fitW * 2.0, 4);
    expect(cam.velocity).toEqual({ vx: 0, vy: 0, vZoom: 0 });

    // 2. Single manual keyframe at t = 5.0s with transition = 'smooth' eases smoothly from Auto-Director (no hard snap)
    const camEase = new AutoDirectorCamera();
    camEase.setConfig({ ...DEFAULT_CAMERA_CONFIG, mode: 'smartDirector', followWeight: 'medium', autoSlowMo: false });
    camEase.setKeyframes([
      { id: 'late', timeSec: 5.0, type: 'manual', worldX: 16 * PPM, worldY: 220 * PPM, zoomMultiplier: 3.0, transition: 'smooth' },
    ]);
    camEase.reset(makeMockView({ entities: orbs, simTime: 0 }), 1080, 1920);
    camEase.update(makeMockView({ entities: orbs, simTime: 4.95 }), 1080, 1920, FIXED_DT, 1);
    const yBeforeEntry = camEase.y;
    // First tick at t = 5.0s must move smoothly via spring (NOT teleport straight to 220 * PPM!)
    camEase.update(makeMockView({ entities: orbs, simTime: 5.0 }), 1080, 1920, FIXED_DT, 1);
    expect(camEase.y).toBeGreaterThan(yBeforeEntry);
    expect(camEase.y).toBeLessThan(220 * PPM - 100);
    // After ~2s of frames, it converges cleanly onto the pinned pose
    for (let f = 1; f <= 180; f++) {
      camEase.update(makeMockView({ entities: orbs, simTime: 5.0 + f * FIXED_DT }), 1080, 1920, FIXED_DT, 1);
    }
    expect(camEase.y).toBeCloseTo(220 * PPM, 0);
    expect(camEase.zoom).toBeCloseTo(fitW * 3.0, 3);

    // 3. Zero-span safety: identical timestamps must never produce NaN (Guardrail #2)
    const camDup = new AutoDirectorCamera();
    camDup.setKeyframes([
      { id: 'd1', timeSec: 3.0, type: 'manual', worldX: 14 * PPM, worldY: 100 * PPM, zoomMultiplier: 1.5, transition: 'smooth' },
      { id: 'd2', timeSec: 3.0, type: 'manual', worldX: 18 * PPM, worldY: 160 * PPM, zoomMultiplier: 2.5, transition: 'linear' },
    ]);
    camDup.reset(makeMockView({ entities: orbs, simTime: 3.0 }), 1080, 1920);
    camDup.update(makeMockView({ entities: orbs, simTime: 3.0 }), 1080, 1920, FIXED_DT, 1);
    expect(Number.isFinite(camDup.x)).toBe(true);
    expect(Number.isFinite(camDup.y)).toBe(true);
    expect(Number.isFinite(camDup.zoom)).toBe(true);
  });

  it('pans horizontally left-to-right across the 108m corridor with ~12–16m 9:16 window and clean edge clamping (Guardrail #4)', () => {
    const camShorts = new AutoDirectorCamera();
    camShorts.setConfig({ ...DEFAULT_CAMERA_CONFIG, mode: 'smartDirector', autoSlowMo: false });
    const bounds108 = { minX: 0, minY: 1, maxX: 106.5, maxY: 18 };

    const earlyOrbs = Array.from({ length: 12 }, (_, i) =>
      makeMockEntity(i, {
        x: 12 + (i % 4) * 0.8,
        y: 16.5,
        vx: 2.65,
        progressScore: 12 + (i % 4) * 0.8,
      }),
    );
    const lateOrbs = Array.from({ length: 12 }, (_, i) =>
      makeMockEntity(i, {
        x: 92 + (i % 4) * 0.8,
        y: 16.5,
        vx: 2.65,
        progressScore: 92 + (i % 4) * 0.8,
      }),
    );

    const earlyView = makeMockView({
      entities: earlyOrbs,
      simTime: 5,
      orientation: 'horizontal',
      bounds: bounds108,
      finishLineX: 100,
    });
    const lateView = makeMockView({
      entities: lateOrbs,
      simTime: 34,
      orientation: 'horizontal',
      bounds: bounds108,
      finishLineX: 100,
    });

    camShorts.reset(earlyView, 1080, 1920);
    const xEarly = camShorts.x;
    // 9:16 Shorts window must be ~12–16m (visibleW = 1080 / zoom / 40)
    const visibleWindowM = 1080 / camShorts.zoom / PPM;
    expect(visibleWindowM).toBeGreaterThanOrEqual(11.5);
    expect(visibleWindowM).toBeLessThanOrEqual(16.5);

    for (let f = 0; f < 240; f++) {
      camShorts.update(lateView, 1080, 1920, FIXED_DT, 1);
    }
    // Camera panned smoothly rightward across the 108m corridor without exceeding right arena clamp
    expect(camShorts.x).toBeGreaterThan(xEarly + 2800);
    expect(camShorts.x).toBeLessThanOrEqual(106.5 * PPM + 36 - 1080 / camShorts.zoom / 2 + 1);

    // 16:9 Full Arena mode centers cleanly on the 108m x 19m horizontal corridor
    const camFull = new AutoDirectorCamera();
    camFull.setConfig({ ...DEFAULT_CAMERA_CONFIG, mode: 'fullArena', autoSlowMo: false });
    camFull.reset(earlyView, 1920, 1080);
    expect(camFull.x).toBeCloseTo(53.25 * PPM, 1);
    expect(camFull.y).toBeCloseTo(9.5 * PPM, 1);

    // 16:9 Smart Auto-Director also pans smoothly left-to-right across 108m
    const cam16 = new AutoDirectorCamera();
    cam16.setConfig({ ...DEFAULT_CAMERA_CONFIG, mode: 'smartDirector', autoSlowMo: false });
    cam16.reset(earlyView, 1920, 1080);
    const x16Early = cam16.x;
    for (let f = 0; f < 240; f++) {
      cam16.update(lateView, 1920, 1080, FIXED_DT, 1);
    }
    expect(cam16.x).toBeGreaterThan(x16Early + 2000);
    expect(cam16.x).toBeLessThanOrEqual(106.5 * PPM + 36 - 1920 / cam16.zoom / 2 + 1);
  });

  it('frames horizontal left-to-right lava tension cleanly without vertical drift (Guardrail #1)', () => {
    const ents = [
      makeMockEntity(0, { x: 42, y: 16, progressScore: 42, vx: 2.5 }),
      makeMockEntity(1, { x: 44, y: 15, progressScore: 44, vx: 2.6 }),
      makeMockEntity(2, { x: 46, y: 16, progressScore: 46, vx: 2.4 }),
      makeMockEntity(3, { x: 45, y: 14, progressScore: 45, vx: 2.5 }),
      makeMockEntity(4, { x: 43, y: 15, progressScore: 43, vx: 2.5 }),
      makeMockEntity(5, { x: 47, y: 15, progressScore: 47, vx: 2.5 }),
    ];
    const noLavaView = makeMockView({
      orientation: 'horizontal',
      bounds: { minX: 0, minY: 1, maxX: 108, maxY: 18 },
      entities: ents,
      simTime: 10,
    });
    const leftLavaView = makeMockView({
      orientation: 'horizontal',
      bounds: { minX: 0, minY: 1, maxX: 108, maxY: 18 },
      entities: ents,
      simTime: 10,
      hazards: {
        lavaActive: true,
        lavaDirection: 'left',
        lavaFront: 34, // 8m behind pack in zoomed 9:16 Shorts window (~14m wide)
        lavaY: null,
        lavaStage: 1,
        bannerText: null,
        suddenDeathGate: null,
        blackHole: null,
        gravityFlip: null,
        laserSweeper: null,
      },
    });

    const camNoLava = new AutoDirectorCamera();
    camNoLava.snapToTarget(noLavaView, 1080, 1920);

    const camLeftLava = new AutoDirectorCamera();
    camLeftLava.snapToTarget(leftLavaView, 1080, 1920);

    expect(camLeftLava.x).toBeLessThan(camNoLava.x);
    expect(camLeftLava.zoom).toBeLessThan(camNoLava.zoom);
  });

  it('triggers Auto Slow-Mo on Hazard when the #1 leader brushes an active sawblade', () => {
    const leader = makeMockEntity(0, { x: 16, y: 40, progressScore: 100 });
    const others = [1, 2, 3, 4, 5].map((id) =>
      makeMockEntity(id, { x: 12 + id, y: 30, progressScore: 50 - id }),
    );
    const deployingSaw: SawbladeObstacle = {
      id: 1000,
      kind: 'sawblade',
      originX: 16,
      originY: 41.2,
      axisX: 1,
      axisY: 0,
      travel: 4,
      patrolSpeed: 1.6,
      phaseOffset: 0,
      radius: 0.8,
      spinRadPerSec: 14,
      x: 16,
      y: 41.2,
      prevX: 16,
      prevY: 41.2,
      angle: 0,
      prevAngle: 0,
      state: 'deploying',
    };

    const cam = new AutoDirectorCamera();
    cam.setConfig({ ...DEFAULT_CAMERA_CONFIG, autoSlowMo: true });
    const deployView = makeMockView({
      entities: [leader, ...others],
      simTime: 3.5,
      sawblades: [deployingSaw],
    });
    cam.reset(deployView, 1920, 1080);
    cam.update(deployView, 1920, 1080, FIXED_DT, 1);
    expect(cam.isSlowMoActive).toBe(false);

    const activeSaw: SawbladeObstacle = { ...deployingSaw, state: 'active' };
    const activeView = makeMockView({
      entities: [leader, ...others],
      simTime: 4.2,
      sawblades: [activeSaw],
    });
    cam.update(activeView, 1920, 1080, FIXED_DT, 1);
    expect(cam.isSlowMoActive).toBe(true);
    expect(cam.visualTimeScale).toBe(0.25);
  });
});
