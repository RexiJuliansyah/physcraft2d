/**
 * Timed Appearance & Disappearance tests: schedule helpers, schema round-trip +
 * v1 backward compatibility, editor patch flow, and deterministic engine gating.
 */
import { describe, expect, it } from 'vitest';
import { SimulationEngine } from '../src/engine/SimulationEngine';
import {
  DEFAULT_SIM_CONFIG,
  STAGE_BLUEPRINT_VERSION,
} from '../src/engine/constants';
import {
  isScheduledActive,
  schedulePhase,
} from '../src/engine/ObjectSchedule';
import { buildProceduralTrack } from '../src/obstacles/ProceduralTrackGen';
import { stepLavaZonePose } from '../src/obstacles/StageHazards';
import type { LavaZoneObstacle } from '../src/engine/types';
import type { SimConfig } from '../src/engine/types';
import type { StageBlueprint } from '../src/obstacles/StageBlueprint';
import { RuleRegistry } from '../src/rules/RulePlugin';
import {
  createStarterStageBlueprint,
  duplicateStageObject,
  getStageObjectSchedule,
  moveStageObject,
  updateStageObject,
} from '../src/editor/stageEditorOps';
import {
  deserializeStageBlueprint,
  serializeStageBlueprint,
} from '../src/obstacles/StageBlueprint';

function makeTimedStage(): StageBlueprint {
  const base = createStarterStageBlueprint('horizontal');
  return {
    ...base,
    pistons: [
      {
        id: 300,
        originX: 60,
        originY: 2,
        width: 3,
        height: 2.4,
        axisX: 0,
        axisY: 1,
        travel: 6,
        speedRadPerSec: 1.8,
        phaseOffset: 0,
        restitution: 0.35,
        motionProfile: 'crusher',
        crushesOrbs: true,
        crushEnabled: true,
        anvilY: 24,
        anvilPos: 24,
        appearAtSec: 4,
      },
    ],
    staticObstacles: [
      {
        id: 900,
        kind: 'wall',
        points: [
          { x: 20, y: 10 },
          { x: 28, y: 10 },
          { x: 28, y: 11.4 },
          { x: 20, y: 11.4 },
        ],
        appearAtSec: 5,
        disappearAtSec: null,
      },
    ],
    spawnZones: [
      { minX: 2, minY: 2, maxX: 10, maxY: 6 },
      { minX: 40, minY: 2, maxX: 50, maxY: 6, appearAtSec: 3 },
    ],
    finishGates: [
      {
        id: 1,
        x: 70,
        y: 12,
        width: 2.5,
        height: 18,
        angle: 0,
        label: 'FINISH',
        appearAtSec: 20,
      },
    ],
  };
}

describe('ObjectSchedule pure helpers', () => {
  it('treats unscheduled objects as always active', () => {
    expect(isScheduledActive(undefined, 0)).toBe(true);
    expect(isScheduledActive(undefined, 1234)).toBe(true);
    expect(isScheduledActive(null, 5)).toBe(true);
    expect(isScheduledActive({}, 5)).toBe(true);
  });

  it('gates the active window [appearAtSec, disappearAtSec) deterministically', () => {
    const s = { appearAtSec: 5, disappearAtSec: 10, telegraphSec: 1 };
    expect(isScheduledActive(s, 4.99)).toBe(false);
    expect(isScheduledActive(s, 5)).toBe(true);
    expect(isScheduledActive(s, 9.99)).toBe(true);
    expect(isScheduledActive(s, 10)).toBe(false);
  });

  it('resolves disappearAtSec <= appearAtSec as predictably never visible (no crash)', () => {
    const s = { appearAtSec: 10, disappearAtSec: 5, telegraphSec: 1 };
    expect(isScheduledActive(s, 4)).toBe(false);
    expect(isScheduledActive(s, 10)).toBe(false);
    expect(isScheduledActive(s, 50)).toBe(false);
    expect(schedulePhase(s, 9.5)).toBe('telegraph');
    expect(schedulePhase(s, 10)).toBe('gone');
  });

  it('walks the full lifecycle inactive -> telegraph -> appearing -> active -> gone', () => {
    const s = { appearAtSec: 5, disappearAtSec: 12, telegraphSec: 1 };
    expect(schedulePhase(s, 3)).toBe('inactive');
    expect(schedulePhase(s, 4.5)).toBe('telegraph');
    expect(schedulePhase(s, 5.1)).toBe('appearing');
    expect(schedulePhase(s, 6)).toBe('active');
    expect(schedulePhase(s, 12)).toBe('gone');
  });
});

describe('Timed schedule schema & serialization', () => {
  it('round-trips schedule fields bit-identically through serialize/deserialize', () => {
    const bp = makeTimedStage();
    const json = serializeStageBlueprint(bp);
    const parsed = deserializeStageBlueprint(json);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.blueprint).toEqual(bp);
    }
  });

  it('accepts legacy v1 stages without schedule fields (absent stays absent)', () => {
    const bp = makeTimedStage();
    const legacy = JSON.parse(serializeStageBlueprint(bp)) as Record<string, unknown>;
    legacy['version'] = 1;
    const statics = legacy['staticObstacles'] as Record<string, unknown>[];
    delete statics[0]?.['appearAtSec'];
    delete statics[0]?.['disappearAtSec'];
    const parsed = deserializeStageBlueprint(JSON.stringify(legacy));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.blueprint.staticObstacles[0]?.appearAtSec).toBeUndefined();
      expect(parsed.blueprint.staticObstacles[0]?.disappearAtSec).toBeUndefined();
      expect(parsed.blueprint.version).toBe(STAGE_BLUEPRINT_VERSION);
    }
  });

  it('clamps out-of-range schedule values and preserves authored empty windows', () => {
    const bp = makeTimedStage();
    const patched = updateStageObject(bp, { kind: 'wall', id: 900 }, {
      appearAtSec: 999,
      disappearAtSec: 2,
      telegraphSec: 42,
    });
    const wall = patched.staticObstacles[0];
    expect(wall?.appearAtSec).toBe(180);
    expect(wall?.disappearAtSec).toBe(2); // empty window preserved as authored
    expect(wall?.telegraphSec).toBe(5);
    expect(isScheduledActive(wall ?? undefined, 100)).toBe(false);
  });
});

describe('Stage Editor schedule patch flow', () => {
  it('applies schedule patches to a wall, preserves them through moves, and clears on 0', () => {
    let bp = makeTimedStage();
    bp = updateStageObject(bp, { kind: 'wall', id: 900 }, { appearAtSec: 5, disappearAtSec: 40 });
    expect(bp.staticObstacles[0]?.appearAtSec).toBe(5);
    expect(bp.staticObstacles[0]?.disappearAtSec).toBe(40);

    const moved = moveStageObject(bp, { kind: 'wall', id: 900 }, 24, 12);
    expect(moved.staticObstacles[0]?.appearAtSec).toBe(5);
    expect(moved.staticObstacles[0]?.disappearAtSec).toBe(40);

    const cleared = updateStageObject(bp, { kind: 'wall', id: 900 }, { appearAtSec: 0 });
    expect(cleared.staticObstacles[0]?.appearAtSec).toBeUndefined();
    expect(cleared.staticObstacles[0]?.disappearAtSec).toBe(40);

    const never = updateStageObject(bp, { kind: 'wall', id: 900 }, { disappearAtSec: null });
    expect(never.staticObstacles[0]?.disappearAtSec).toBeNull();
  });

  it('schedules pistons, spawn zones & reads schedule via getStageObjectSchedule', () => {
    let bp = makeTimedStage();
    bp = updateStageObject(bp, { kind: 'piston', id: 300 }, { telegraphSec: 2 });
    expect(bp.pistons[0]?.telegraphSec).toBe(2);
    expect(getStageObjectSchedule(bp, { kind: 'piston', id: 300 })?.appearAtSec).toBe(4);

    bp = updateStageObject(bp, { kind: 'spawnZone', id: 2 }, { appearAtSec: 7 });
    expect(bp.spawnZones[1]?.appearAtSec).toBe(7);
    expect(getStageObjectSchedule(bp, { kind: 'spawnZone', id: 2 })?.appearAtSec).toBe(7);

    const dup = duplicateStageObject(bp, { kind: 'wall', id: 900 }, 2);
    const clone = dup.blueprint.staticObstacles.find((o) => o.id !== 900);
    expect(clone?.appearAtSec).toBe(5);
    expect(clone?.disappearAtSec).toBeNull();
  });
});

describe('Deterministic engine gating with timed objects', () => {
  const TIMED_CONFIG: SimConfig = {
    ...DEFAULT_SIM_CONFIG,
    seed: 9421,
    count: 24,
    appendages: { legged: false, miniWheel: false, wings: false },
    rules: [],
    customStage: makeTimedStage(),
  };

  it('holds scheduled spawn-zone entities dormant until appearAtSec crosses', async () => {
    const engine = await SimulationEngine.create(
      buildProceduralTrack,
      TIMED_CONFIG,
      new RuleRegistry(),
    );
    expect(engine.entities.length).toBe(24);
    // Zone 1 untimed (12 orbs), zone 2 scheduled at 3s (12 dormant)
    expect(engine.aliveCount).toBe(12);
    engine.stepFixedBatch(100); // t ≈ 1.67s
    expect(engine.aliveCount).toBe(12);
    engine.stepFixedBatch(120); // t ≈ 3.67s — past the 3s spawn crossing
    expect(engine.aliveCount).toBe(24);
    engine.dispose();
  });

  it('never declares a winner while scheduled spawns are still pending', async () => {
    const engine = await SimulationEngine.create(
      buildProceduralTrack,
      TIMED_CONFIG,
      new RuleRegistry(),
    );
    engine.stepFixedBatch(150); // t ≈ 2.5s — before the 3s spawn crossing
    expect(engine.winner).toBeNull();
    engine.dispose();
  });

  it('parks scheduled pistons at their mount until appearAtSec, then drives them', async () => {
    const engine = await SimulationEngine.create(
      buildProceduralTrack,
      TIMED_CONFIG,
      new RuleRegistry(),
    );
    engine.stepFixedBatch(180); // t = 3.0s — before the 4s piston appear
    const parked = engine.pistons[0];
    expect(parked).toBeDefined();
    expect(parked?.y).toBe(parked?.originY);
    expect(parked?.inCrushWindow).toBe(false);

    let maxDisplacement = 0;
    for (let i = 0; i < 180; i++) {
      engine.stepFixed();
      const p = engine.pistons[0];
      if (!p) continue;
      maxDisplacement = Math.max(maxDisplacement, Math.abs(p.y - p.originY));
    }
    // t 3.0s -> 6.0s: crusher cycle must extend the ram at least once (appear = 4s)
    expect(maxDisplacement).toBeGreaterThan(0.05);
    engine.dispose();
  });

  it('produces bit-identical 1x vs 8x replays with scheduled objects', async () => {
    const a = await SimulationEngine.create(
      buildProceduralTrack,
      TIMED_CONFIG,
      new RuleRegistry(),
    );
    const b = await SimulationEngine.create(
      buildProceduralTrack,
      TIMED_CONFIG,
      new RuleRegistry(),
    );
    for (let i = 0; i < 600; i++) {
      a.stepFixed();
    }
    b.stepFixedBatch(8);
    for (let i = 0; i < 74; i++) {
      b.stepFixedBatch(8);
    }
    // 600 ticks each
    expect(b.tick).toBe(a.tick);
    for (let i = 0; i < a.entities.length; i++) {
      const ea = a.entities[i];
      const eb = b.entities[i];
      expect(eb?.x).toBeCloseTo(ea?.x ?? 0, 10);
      expect(eb?.y).toBeCloseTo(ea?.y ?? 0, 10);
      expect(eb?.alive).toBe(ea?.alive);
    }
    const pa = a.pistons[0];
    const pb = b.pistons[0];
    expect(pb?.x).toBe(pa?.x);
    expect(pb?.y).toBe(pa?.y);
    expect(pb?.inCrushWindow).toBe(pa?.inCrushWindow);
    a.dispose();
    b.dispose();
  });

  it('re-derives scheduled lava zone active windows via the pure stepper (scrub parity)', () => {
    const zone: LavaZoneObstacle = {
      id: 1,
      kind: 'lavaZone',
      x: 30,
      y: 22,
      width: 12,
      height: 3,
      mode: 'static',
      direction: 'up',
      riseSpeed: 1,
      maxRise: 0,
      onsetTime: 0,
      active: true,
      currentRise: 0,
      curMinX: 24,
      curMaxX: 36,
      curMinY: 20.5,
      curMaxY: 23.5,
      appearAtSec: 5,
      disappearAtSec: 12,
    };
    stepLavaZonePose(zone, 4);
    expect(zone.active).toBe(false);
    stepLavaZonePose(zone, 5.5);
    expect(zone.active).toBe(true);
    stepLavaZonePose(zone, 11.9);
    expect(zone.active).toBe(true);
    stepLavaZonePose(zone, 12);
    expect(zone.active).toBe(false);
  });
});
