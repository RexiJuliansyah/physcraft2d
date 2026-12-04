import { describe, expect, it } from 'vitest';
import { AutoDirectorCamera } from '../src/camera/AutoDirectorCamera';
import {
  DEFAULT_SIM_CONFIG,
  STAGE_BLUEPRINT_VERSION,
  STAGE_LIMITS,
  createDefaultRuleStack,
  getPistonLocalDims,
} from '../src/engine/constants';
import { SimulationEngine } from '../src/engine/SimulationEngine';
import type { ObstaclePresetId, SimConfig } from '../src/engine/types';
import { buildProceduralTrack } from '../src/obstacles/ProceduralTrackGen';
import {
  canonicalizeConveyorOrientation,
  deserializeStageBlueprint,
  sanitizeStageBlueprint,
  serializeStageBlueprint,
  type StageBlueprint,
} from '../src/obstacles/StageBlueprint';
import { exportArenaToStageBlueprint } from '../src/obstacles/StageBuilder';
import { RuleRegistry } from '../src/rules/RulePlugin';
import {
  createDefaultExportBundle,
  parseStudioConfigJson,
  serializeStudioConfig,
} from '../src/store/configSchema';
import { useStudioStore } from '../src/store/studioStore';
import {
  ScrubCache,
  ScrubChunkBuilder,
  extractClosingWallMeta,
  extractEntityMeta,
  extractSawbladeMeta,
  extractWindZoneMeta,
} from '../src/timeline/ScrubCache';

function makeSimConfig(overrides: Partial<SimConfig> = {}): SimConfig {
  return {
    ...DEFAULT_SIM_CONFIG,
    seed: 9421,
    count: 24,
    appendages: { legged: false, miniWheel: false, wings: false },
    rules: createDefaultRuleStack().map((r) => ({ ...r, enabled: false })),
    ...overrides,
  };
}

function makeRichCustomStage(): StageBlueprint {
  return {
    version: STAGE_BLUEPRINT_VERSION,
    id: 'phase-b-showcase',
    name: 'Phase B Test Gauntlet',
    orientation: 'horizontal',
    width: 60,
    height: 24,
    spawnZones: [
      { minX: 2, minY: 2, maxX: 8, maxY: 8 },
      { minX: 2, minY: 12, maxX: 8, maxY: 18 },
    ],
    finishGates: [{ id: 1, x: 54, y: 12, width: 3, height: 18, angle: 0, label: 'FINISH' }],
    conveyorSpeed: 0,
    finishLineX: null,
    gateZoneY: 12,
    staticObstacles: [
      {
        id: 1,
        kind: 'ramp',
        points: [
          { x: 1, y: 9 },
          { x: 11, y: 11 },
          { x: 11, y: 11.8 },
          { x: 1, y: 9.8 },
        ],
      },
    ],
    spinners: [{ id: 1, centerX: 24, centerY: 11, radius: 2.6, omega: 2.2, blades: 3, phase: 0.4 }],
    pistons: [
      {
        id: 1,
        originX: 32,
        originY: 16,
        width: 2.6,
        height: 4.0,
        axisX: 1,
        axisY: 0,
        travel: 6,
        speedRadPerSec: 2.2,
        phaseOffset: 0,
        restitution: 0.4,
        motionProfile: 'crusher',
        crushesOrbs: true,
        crushEnabled: true,
        anvilPos: 40,
      },
      {
        id: 2,
        originX: 46,
        originY: 16,
        width: 2.6,
        height: 4.0,
        axisX: -1,
        axisY: 0,
        travel: 5,
        speedRadPerSec: 2.2,
        phaseOffset: 0.5,
        restitution: 0.4,
        motionProfile: 'crusher',
        crushesOrbs: true,
        crushEnabled: true,
      },
    ],
    boostPads: [
      {
        id: 1,
        kind: 'boostPad',
        x: 49,
        y: 19,
        width: 4.0,
        height: 1.6,
        dirX: 1,
        dirY: 0,
        angle: 0,
        boostSpeed: 19,
        cooldownTicks: 18,
      },
    ],
    conveyorBelts: [
      {
        id: 1,
        kind: 'conveyorBelt',
        x: 16,
        y: 19,
        width: 14,
        height: 1.0,
        dirX: 0.98,
        dirY: 0.199,
        angle: Math.atan2(0.199, 0.98),
        speed: 7.5,
      },
      {
        id: 2,
        kind: 'conveyorBelt',
        x: 34,
        y: 21,
        width: 14,
        height: 1.0,
        dirX: -1,
        dirY: 0,
        angle: Math.PI,
        speed: -6.5, // Leftward dirX=-1 + negative speed -> canonicalizes to dirX=+1, speed=+6.5
      },
    ],
    sawblades: [
      {
        id: 1,
        originX: 28,
        originY: 6,
        axisX: 0,
        axisY: 1,
        travel: 5,
        patrolSpeed: 1.8,
        phaseOffset: 0,
        radius: 0.85,
        spinRadPerSec: 14,
      },
    ],
    windZones: [
      {
        id: 1,
        x: 18,
        y: 7,
        width: 8,
        height: 4,
        dirX: 1,
        dirY: 0,
        angle: 0,
        accel: 16,
        pulseIntervalSec: 0,
        dutyCycle: 1,
        phaseOffset: 0,
      },
    ],
    closingWalls: [
      {
        id: 1,
        originX: 0.75,
        originY: 12,
        width: 1.5,
        height: 24,
        axisX: 1,
        axisY: 0,
        maxTravel: 18,
        closeSpeed: 1.4,
        lethalOnTouch: false,
        onsetTime: 2.0,
      },
    ],
  };
}

describe('Phase B: StageBlueprint, StageBuilder, Multi-Axis Crush Pistons & Conveyor Belts', () => {
  it('sanitizes, clamps, canonicalizes conveyors (Guardrail #1), and round-trips StageBlueprint JSON', () => {
    // Guardrail #1: leftward conveyor negates (dirX, dirY) AND negates speed, keeping dirX >= 0
    const leftFwd = canonicalizeConveyorOrientation(-1, 0, 8);
    expect(leftFwd.dirX).toBe(1);
    expect(leftFwd.dirY).toBe(0);
    expect(leftFwd.angle).toBe(0);
    expect(leftFwd.speed).toBe(-8);

    const diagLeft = canonicalizeConveyorOrientation(-0.6, 0.8, 10);
    expect(diagLeft.dirX).toBeCloseTo(0.6, 6);
    expect(diagLeft.dirY).toBeCloseTo(-0.8, 6);
    expect(diagLeft.angle).toBeCloseTo(Math.atan2(-0.8, 0.6), 6);
    expect(diagLeft.speed).toBe(-10);

    // Rejects invalid JSON / unsupported versions
    expect(deserializeStageBlueprint('{bad').ok).toBe(false);
    expect(deserializeStageBlueprint(JSON.stringify({ version: 99 })).ok).toBe(false);

    // Clamps out-of-range dimensions, speeds, and array caps
    const overRaw = {
      version: STAGE_BLUEPRINT_VERSION,
      id: 'clamped',
      name: 'Clamped',
      orientation: 'vertical',
      width: 999,
      height: 2,
      spawnZones: [],
      finishGates: Array.from({ length: 10 }, (_, i) => ({
        id: i + 1,
        x: 50,
        y: 10,
        width: 2,
        height: 2,
        angle: 0,
      })),
      staticObstacles: [],
      spinners: [],
      pistons: Array.from({ length: 50 }, (_, i) => ({
        id: i + 1,
        originX: 10,
        originY: 10,
        width: 2,
        height: 2,
        axisX: 1,
        axisY: 0,
        travel: 4,
        speedRadPerSec: 1.5,
        phaseOffset: 0,
        restitution: 0.4,
        motionProfile: 'sine',
        crushesOrbs: false,
      })),
      boostPads: [],
      conveyorBelts: [
        {
          id: 1,
          kind: 'conveyorBelt',
          x: 20,
          y: 10,
          width: 10,
          height: 1,
          dirX: -1,
          dirY: 0,
          speed: 99,
        },
      ],
      sawblades: [],
      windZones: [],
      closingWalls: [],
    };
    const sanitized = sanitizeStageBlueprint(overRaw);
    expect(sanitized).not.toBeNull();
    if (!sanitized) throw new Error('expected sanitized blueprint');
    expect(sanitized.width).toBe(STAGE_LIMITS.width.max);
    expect(sanitized.height).toBe(STAGE_LIMITS.height.min);
    expect(sanitized.spawnZones.length).toBe(1);
    expect(sanitized.finishGates.length).toBe(STAGE_LIMITS.maxFinishGates);
    expect(sanitized.pistons.length).toBe(STAGE_LIMITS.maxPistons);
    expect(sanitized.conveyorBelts[0]?.dirX).toBe(1);
    expect(sanitized.conveyorBelts[0]?.speed).toBe(-15);

    // Lossless JSON round-trip
    const bp = sanitizeStageBlueprint(makeRichCustomStage());
    if (!bp) throw new Error('expected rich stage blueprint');
    const json = serializeStageBlueprint(bp);
    const parsed = deserializeStageBlueprint(json);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.blueprint).toEqual(bp);
    }
  });

  it('losslessly exports all 5 built-in presets to StageBlueprint and rebuilds with ZERO duplicate outer walls (Guardrail #3)', async () => {
    const presets: ObstaclePresetId[] = [
      'abyssal-plunge',
      'spinner-gauntlet',
      'pinball-drop',
      'hydraulic-crusher',
      'gravity-chamber',
    ];

    for (const presetId of presets) {
      const origEng = await SimulationEngine.create(
        buildProceduralTrack,
        makeSimConfig({ presetId, count: 20 }),
        new RuleRegistry(),
      );
      const origArena = origEng.arena;
      const exported = exportArenaToStageBlueprint(origArena);

      // Guardrail #3: outer 4 enclosure walls must be excluded from exported staticObstacles
      expect(exported.staticObstacles.length).toBe(origArena.statics.length - 4);
      expect(exported.spinners.length).toBe(origArena.kinematics.length);
      expect(exported.pistons.length).toBe(origArena.pistons.length);
      expect(exported.boostPads.length).toBe(origArena.boostPads.length);

      // Rebuild from exported JSON blueprint and verify identical total static count (zero duplicate walls!)
      const clonedEng = await SimulationEngine.create(
        buildProceduralTrack,
        makeSimConfig({ presetId, count: 20, customStage: exported }),
        new RuleRegistry(),
      );
      expect(clonedEng.arena.statics.length).toBe(origArena.statics.length);
      expect(clonedEng.arena.kinematics.length).toBe(origArena.kinematics.length);
      expect(clonedEng.arena.pistons.length).toBe(origArena.pistons.length);
      expect(clonedEng.arena.boostPads.length).toBe(origArena.boostPads.length);

      clonedEng.stepFixedBatch(90);
      for (const e of clonedEng.entities) {
        expect(Number.isFinite(e.x)).toBe(true);
        expect(Number.isFinite(e.y)).toBe(true);
      }

      origEng.dispose();
      clonedEng.dispose();
    }
  });

  it('supports multi-axis crush pistons: horizontal wall pinch, upward ceiling pinch, 45-deg canonical dims (Guardrail #2), and head-to-head opposing piston pinch', async () => {
    // Guardrail #2: shared canonical dims check on cardinal & 45-deg axes
    const dDown = getPistonLocalDims({ width: 3.0, height: 3.4, axisX: 0, axisY: 1 });
    expect(dDown.depth).toBe(3.4);
    expect(dDown.span).toBe(3.0);
    expect(dDown.angle).toBeCloseTo(Math.PI / 2, 6);

    const dRight = getPistonLocalDims({ width: 3.4, height: 2.6, axisX: 1, axisY: 0 });
    expect(dRight.depth).toBe(3.4);
    expect(dRight.span).toBe(2.6);
    expect(dRight.angle).toBe(0);

    const dDiag = getPistonLocalDims({
      width: 3.2,
      height: 2.2,
      axisX: Math.SQRT1_2,
      axisY: Math.SQRT1_2,
    });
    expect(dDiag.depth).toBe(3.2);
    expect(dDiag.span).toBe(2.2);
    expect(dDiag.angle).toBeCloseTo(Math.PI / 4, 6);

    // 1. Horizontal rightward piston crushing orbs against right arena boundary (x = 20)
    const horizCrushStage: StageBlueprint = {
      version: STAGE_BLUEPRINT_VERSION,
      id: 'horiz-crush',
      name: 'Horizontal Wall Crush',
      orientation: 'horizontal',
      width: 20,
      height: 15,
      spawnZones: [{ minX: 16.5, minY: 4, maxX: 19.2, maxY: 11 }],
      finishGates: [],
      staticObstacles: [],
      spinners: [],
      pistons: [
        {
          id: 1,
          originX: 11,
          originY: 7.5,
          width: 3.0,
          height: 11.0,
          axisX: 1,
          axisY: 0,
          travel: 7.45,
          speedRadPerSec: 2.8,
          phaseOffset: 2.4,
          restitution: 0.2,
          motionProfile: 'crusher',
          crushesOrbs: true,
          crushEnabled: true,
          anvilPos: 20,
        },
      ],
      boostPads: [],
      conveyorBelts: [],
      sawblades: [],
      windZones: [],
      closingWalls: [],
    };
    const engH = await SimulationEngine.create(
      buildProceduralTrack,
      makeSimConfig({ count: 16, gravity: 0, customStage: horizCrushStage }),
      new RuleRegistry(),
    );
    const crushedReasonsH: string[] = [];
    engH.events.on('eliminated', (ev) => crushedReasonsH.push(ev.reason));
    engH.stepFixedBatch(240);
    expect(crushedReasonsH.filter((r) => r === 'crushed').length).toBeGreaterThan(0);
    engH.dispose();

    // 2. Upward piston crushing orbs against top ceiling (y = 0)
    const upCrushStage: StageBlueprint = {
      version: STAGE_BLUEPRINT_VERSION,
      id: 'up-crush',
      name: 'Upward Ceiling Crush',
      orientation: 'vertical',
      width: 20,
      height: 15,
      spawnZones: [{ minX: 5, minY: 0.6, maxX: 15, maxY: 3.6 }],
      finishGates: [],
      staticObstacles: [],
      spinners: [],
      pistons: [
        {
          id: 1,
          originX: 10,
          originY: 9,
          width: 14.0,
          height: 3.0,
          axisX: 0,
          axisY: -1,
          travel: 7.45,
          speedRadPerSec: 2.8,
          phaseOffset: 2.4,
          restitution: 0.2,
          motionProfile: 'crusher',
          crushesOrbs: true,
          crushEnabled: true,
          anvilPos: 0,
        },
      ],
      boostPads: [],
      conveyorBelts: [],
      sawblades: [],
      windZones: [],
      closingWalls: [],
    };
    const engU = await SimulationEngine.create(
      buildProceduralTrack,
      makeSimConfig({ count: 14, gravity: 0, customStage: upCrushStage }),
      new RuleRegistry(),
    );
    const crushedReasonsU: string[] = [];
    engU.events.on('eliminated', (ev) => crushedReasonsU.push(ev.reason));
    engU.stepFixedBatch(240);
    expect(crushedReasonsU.filter((r) => r === 'crushed').length).toBeGreaterThan(0);
    engU.dispose();

    // 3. Head-to-head opposing horizontal pistons pinching orbs in the middle
    const opposingStage: StageBlueprint = {
      version: STAGE_BLUEPRINT_VERSION,
      id: 'opposing-crush',
      name: 'Opposing Piston Crush',
      orientation: 'horizontal',
      width: 24,
      height: 15,
      spawnZones: [{ minX: 10, minY: 4, maxX: 14, maxY: 11 }],
      finishGates: [],
      staticObstacles: [],
      spinners: [],
      pistons: [
        {
          id: 1,
          originX: 5,
          originY: 7.5,
          width: 3.0,
          height: 10.0,
          axisX: 1,
          axisY: 0,
          travel: 5.4,
          speedRadPerSec: 2.8,
          phaseOffset: 2.4,
          restitution: 0.2,
          motionProfile: 'crusher',
          crushesOrbs: true,
          crushEnabled: true,
        },
        {
          id: 2,
          originX: 19,
          originY: 7.5,
          width: 3.0,
          height: 10.0,
          axisX: -1,
          axisY: 0,
          travel: 5.4,
          speedRadPerSec: 2.8,
          phaseOffset: 2.4,
          restitution: 0.2,
          motionProfile: 'crusher',
          crushesOrbs: true,
          crushEnabled: true,
        },
      ],
      boostPads: [],
      conveyorBelts: [],
      sawblades: [],
      windZones: [],
      closingWalls: [],
    };
    const engOpp = await SimulationEngine.create(
      buildProceduralTrack,
      makeSimConfig({ count: 14, gravity: 0, customStage: opposingStage }),
      new RuleRegistry(),
    );
    const crushedOpp: string[] = [];
    engOpp.events.on('eliminated', (ev) => crushedOpp.push(ev.reason));
    engOpp.stepFixedBatch(240);
    expect(crushedOpp.filter((r) => r === 'crushed').length).toBeGreaterThan(0);
    engOpp.dispose();
  });

  it('drives orbs on ConveyorBeltObstacle top deck (forward & reverse), ignores underside, and yields to Gravity Flip', async () => {
    // 1. Forward (+8 m/s) belt drives orbs right; reverse (dirX=-1, speed=+8 -> canonical speed=-8) drives orbs left
    const beltStage: StageBlueprint = {
      version: STAGE_BLUEPRINT_VERSION,
      id: 'belt-test',
      name: 'Belt Test',
      orientation: 'horizontal',
      width: 40,
      height: 20,
      spawnZones: [
        { minX: 6, minY: 4, maxX: 10, maxY: 6 },
        { minX: 28, minY: 4, maxX: 32, maxY: 6 },
      ],
      finishGates: [],
      staticObstacles: [],
      spinners: [],
      pistons: [],
      boostPads: [],
      conveyorBelts: [
        {
          id: 1,
          kind: 'conveyorBelt',
          x: 11,
          y: 9,
          width: 16,
          height: 1.0,
          dirX: 1,
          dirY: 0,
          angle: 0,
          speed: 9,
        },
        {
          id: 2,
          kind: 'conveyorBelt',
          x: 29,
          y: 9,
          width: 16,
          height: 1.0,
          dirX: -1,
          dirY: 0,
          angle: Math.PI,
          speed: 9, // canonicalizes to dirX=+1, speed=-9 (drives left)
        },
      ],
      sawblades: [],
      windZones: [],
      closingWalls: [],
    };
    const eng = await SimulationEngine.create(
      buildProceduralTrack,
      makeSimConfig({ count: 16, gravity: 14, elasticity: 0.15, customStage: beltStage }),
      new RuleRegistry(),
    );
    expect(eng.conveyorBelts.length).toBe(2);
    expect(eng.conveyorBelts[1]?.dirX).toBe(1);
    expect(eng.conveyorBelts[1]?.speed).toBe(-9);

    const initX = eng.entities.map((e) => e.x);
    eng.stepFixedBatch(100);
    let movedRight = 0;
    let movedLeft = 0;
    for (let i = 0; i < eng.entities.length; i++) {
      const e = eng.entities[i];
      if (!e) continue;
      expect(Number.isFinite(e.vx)).toBe(true);
      expect(e.speed).toBeLessThanOrEqual(30.01);
      // Even ids spawned in zone 0 (left belt -> moves right), odd ids in zone 1 (right belt -> moves left)
      if (i % 2 === 0 && e.x > (initX[i] ?? 0) + 3) movedRight += 1;
      if (i % 2 === 1 && e.x < (initX[i] ?? 0) - 3) movedLeft += 1;
    }
    expect(movedRight).toBeGreaterThanOrEqual(6);
    expect(movedLeft).toBeGreaterThanOrEqual(6);
    eng.dispose();

    // 2. Underside contact NEVER pulls orbs (spawn right under belt with anti-gravity pushing orbs into underside)
    const underStage: StageBlueprint = {
      version: STAGE_BLUEPRINT_VERSION,
      id: 'under-belt',
      name: 'Underside Test',
      orientation: 'horizontal',
      width: 30,
      height: 18,
      spawnZones: [{ minX: 12, minY: 10.2, maxX: 18, maxY: 12.2 }],
      finishGates: [],
      staticObstacles: [],
      spinners: [],
      pistons: [],
      boostPads: [],
      conveyorBelts: [
        {
          id: 1,
          kind: 'conveyorBelt',
          x: 15,
          y: 9,
          width: 20,
          height: 1.0,
          dirX: 1,
          dirY: 0,
          angle: 0,
          speed: 14,
        },
      ],
      sawblades: [],
      windZones: [],
      closingWalls: [],
    };
    const engUnder = await SimulationEngine.create(
      buildProceduralTrack,
      makeSimConfig({
        count: 10,
        gravity: 10,
        rules: createDefaultRuleStack().map((r) =>
          r.id === 'gravityFlip'
            ? {
                ...r,
                enabled: true,
                params: {
                  ...r.params,
                  onsetTime: 0,
                  intervalSec: 12,
                  flipDurationSec: 6,
                  warningSec: 1,
                  flipStrength: 1.2,
                  shiftDir: 0,
                },
              }
            : { ...r, enabled: false },
        ),
        customStage: underStage,
      }),
      new RuleRegistry(),
    );
    engUnder.stepFixedBatch(120);
    // During flipped anti-gravity, orbs hit the belt underside and must NOT be pulled rightward at +14 m/s
    const avgVxUnder =
      engUnder.entities.reduce((s, e) => s + e.vx, 0) / Math.max(1, engUnder.entities.length);
    expect(Math.abs(avgVxUnder)).toBeLessThan(2.5);
    engUnder.dispose();
  });

  it('supports multi-spawnZones round-robin, oriented finishGates winner crowning, stage closingWalls onsetTime (Guardrail #4), and 1x vs 8x bit-identical determinism', async () => {
    const bp = makeRichCustomStage();
    const cfg = makeSimConfig({ count: 20, seed: 7777, customStage: bp });

    const eng1 = await SimulationEngine.create(buildProceduralTrack, cfg, new RuleRegistry());
    const eng8 = await SimulationEngine.create(buildProceduralTrack, cfg, new RuleRegistry());

    // Multi-spawnZones round-robin distribution: even ids in zone 0 (y<=8), odd ids in zone 1 (y>=12)
    expect(eng1.entities[0]?.y ?? 99).toBeLessThanOrEqual(8.5);
    expect(eng1.entities[1]?.y ?? 0).toBeGreaterThanOrEqual(11.5);

    // Guardrail #4: stage-placed closingWall with onsetTime=2.0 stays inactive before onset and closes after
    expect(eng1.closingWalls.length).toBe(1);
    expect(eng1.closingWalls[0]?.state).toBe('inactive');

    // Run 300 ticks (5s): 1x vs 8x batching must be 100% bit-identical
    for (let i = 0; i < 300; i++) eng1.stepFixed();
    for (let i = 0; i < 37; i++) eng8.stepFixedBatch(8);
    eng8.stepFixedBatch(4);

    expect(eng1.closingWalls[0]?.state).toBe('closing');
    expect(eng1.closingWalls[0]?.travel ?? 0).toBeGreaterThan(1.0);
    expect(eng1.entities.length).toBe(eng8.entities.length);
    for (let i = 0; i < eng1.entities.length; i++) {
      const a = eng1.entities[i];
      const b = eng8.entities[i];
      expect(a).toBeDefined();
      expect(b).toBeDefined();
      if (!a || !b) continue;
      expect(a.x).toBe(b.x);
      expect(a.y).toBe(b.y);
      expect(a.alive).toBe(b.alive);
      expect(a.eliminatedAtTick).toBe(b.eliminatedAtTick);
    }

    // Oriented finishGate crowns winner when orb crosses gate
    const gateStage: StageBlueprint = {
      version: STAGE_BLUEPRINT_VERSION,
      id: 'gate-race',
      name: 'Finish Gate Race',
      orientation: 'vertical',
      width: 24,
      height: 20,
      spawnZones: [{ minX: 8, minY: 2, maxX: 16, maxY: 6 }],
      finishGates: [{ id: 1, x: 12, y: 15, width: 16, height: 2.5, angle: 0, label: 'GOAL' }],
      staticObstacles: [],
      spinners: [],
      pistons: [],
      boostPads: [],
      conveyorBelts: [],
      sawblades: [],
      windZones: [],
      closingWalls: [],
    };
    const gateEng = await SimulationEngine.create(
      buildProceduralTrack,
      makeSimConfig({ count: 12, gravity: 15, customStage: gateStage }),
      new RuleRegistry(),
    );
    gateEng.fastForwardTo(5.0);
    expect(gateEng.winner).not.toBeNull();
    gateEng.dispose();

    eng1.dispose();
    eng8.dispose();
  });

  it('handles ScrubCache up to 32 pistons/32 spinners, forwards conveyorBelts/finishGates, frames custom bounds in AutoDirectorCamera (Guardrail #5), and round-trips customStage in configSchema + store', async () => {
    // 1. Guardrail #5: ScrubCache dynamic caps up to 32 pistons & 32 spinners + conveyorBelts/finishGates forwarding
    const heavyBp: StageBlueprint = {
      version: STAGE_BLUEPRINT_VERSION,
      id: 'heavy-32',
      name: 'Heavy 32x32 Stage',
      orientation: 'horizontal',
      width: 140,
      height: 80,
      spawnZones: [{ minX: 4, minY: 4, maxX: 16, maxY: 16 }],
      finishGates: [{ id: 1, x: 132, y: 40, width: 4, height: 24, angle: 0 }],
      staticObstacles: [],
      spinners: Array.from({ length: 32 }, (_, i) => ({
        id: i + 1,
        centerX: 20 + (i % 8) * 14,
        centerY: 14 + Math.floor(i / 8) * 16,
        radius: 2.0,
        omega: 1.5,
        blades: 3,
        phase: i * 0.2,
      })),
      pistons: Array.from({ length: 32 }, (_, i) => ({
        id: i + 1,
        originX: 24 + (i % 8) * 14,
        originY: 8 + Math.floor(i / 8) * 18,
        width: 2.2,
        height: 2.2,
        axisX: i % 2 === 0 ? 1 : 0,
        axisY: i % 2 === 0 ? 0 : 1,
        travel: 3.0,
        speedRadPerSec: 1.6,
        phaseOffset: i * 0.3,
        restitution: 0.4,
        motionProfile: 'sine',
        crushesOrbs: false,
      })),
      boostPads: [],
      conveyorBelts: [
        {
          id: 1,
          kind: 'conveyorBelt',
          x: 50,
          y: 72,
          width: 40,
          height: 1.2,
          dirX: 1,
          dirY: 0,
          angle: 0,
          speed: 8,
        },
      ],
      sawblades: [],
      windZones: [],
      closingWalls: [],
    };
    const eng = await SimulationEngine.create(
      buildProceduralTrack,
      makeSimConfig({ count: 16, customStage: heavyBp }),
      new RuleRegistry(),
    );
    expect(eng.arena.kinematics.length).toBe(32);
    expect(eng.arena.pistons.length).toBe(32);

    const builder = new ScrubChunkBuilder(
      eng.entities.length,
      eng.arena.kinematics.length,
      4,
      eng.arena.pistons.length,
      eng.sawblades.length,
      eng.windZones.length,
      eng.closingWalls.length,
    );
    builder.captureFrame(eng);
    eng.stepFixedBatch(12);
    builder.captureFrame(eng);
    const chunk = builder.flush();
    expect(chunk).not.toBeNull();
    if (!chunk) throw new Error('expected non-null chunk');
    expect(chunk.kinematicCount).toBe(32);
    expect(chunk.pistonCount).toBe(32);

    const cache = new ScrubCache({
      seed: eng.seed,
      entityCount: eng.entities.length,
      kinematicCount: eng.arena.kinematics.length,
      pistonCount: eng.arena.pistons.length,
      sawbladeCount: eng.sawblades.length,
      sawbladeMeta: extractSawbladeMeta(eng.sawblades),
      windZoneCount: eng.windZones.length,
      windZoneMeta: extractWindZoneMeta(eng.windZones),
      closingWallCount: eng.closingWalls.length,
      closingWallMeta: extractClosingWallMeta(eng.closingWalls),
      survivalRanking: false,
    });
    cache.appendChunk(chunk);
    const scratch = cache.createScratch(
      eng.arena,
      extractEntityMeta(eng.entities),
      eng.timelineEvents,
    );
    const view = cache.materializeSimulationView(0.1, scratch);
    expect(view).not.toBeNull();
    if (!view) throw new Error('expected materialized view');
    expect(view.arena.pistons.length).toBe(32);
    expect(view.arena.kinematics.length).toBe(32);
    expect(view.conveyorBelts.length).toBe(1);
    expect(view.arena.finishGates.length).toBe(1);

    // Guardrail #5: AutoDirectorCamera frames wide & tall custom horizontal stage cleanly in 16:9 and 9:16
    const cam = new AutoDirectorCamera();
    cam.reset(view, 1920, 1080);
    expect(Number.isFinite(cam.x)).toBe(true);
    expect(Number.isFinite(cam.y)).toBe(true);
    expect(cam.zoom).toBeGreaterThan(0.1);
    expect(cam.zoom).toBeLessThan(1.6);

    cam.reset(view, 1080, 1920);
    expect(Number.isFinite(cam.x)).toBe(true);
    expect(Number.isFinite(cam.y)).toBe(true);
    expect(cam.zoom).toBeGreaterThan(0.1);
    expect(cam.zoom).toBeLessThan(2.5);
    eng.dispose();

    // 2. Config JSON round-trip with customStage + store setPresetId clears customStage
    const bundle = createDefaultExportBundle();
    const rich = sanitizeStageBlueprint(makeRichCustomStage());
    if (!rich) throw new Error('expected rich stage');
    bundle.simConfig.customStage = rich;
    const json = serializeStudioConfig(bundle);
    const parsed = parseStudioConfigJson(json);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.bundle.simConfig.customStage).toEqual(bundle.simConfig.customStage);
      useStudioStore.getState().applyImportedBundle(parsed.bundle);
      expect(useStudioStore.getState().simConfig.customStage?.id).toBe('phase-b-showcase');
      useStudioStore.getState().setPresetId('pinball-drop');
      expect(useStudioStore.getState().simConfig.customStage).toBeUndefined();
      expect(useStudioStore.getState().isDirty).toBe(true);
    }
  });
});
