import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SIM_CONFIG,
  MAX_BLACK_HOLES,
  MAX_LASER_BEAMS,
  MAX_LAVA_ZONES,
  MAX_SUDDEN_DEATH_GATES,
  STAGE_BLUEPRINT_VERSION,
  createDefaultRuleStack,
} from '../src/engine/constants';
import { SimulationEngine } from '../src/engine/SimulationEngine';
import type {
  BlackHoleObstacle,
  LaserBeamObstacle,
  LavaZoneObstacle,
  SimConfig,
  SuddenDeathGateObstacle,
} from '../src/engine/types';
import { buildProceduralTrack } from '../src/obstacles/ProceduralTrackGen';
import {
  deserializeStageBlueprint,
  sanitizeStageBlueprint,
  serializeStageBlueprint,
  type StageBlueprint,
  type StageGlobalRulesSpec,
} from '../src/obstacles/StageBlueprint';
import {
  stageRulesToRuleStack,
  stepBlackHoleObstacle,
  stepLaserBeamObstacle,
  stepLavaZonePose,
  stepSuddenDeathGateObstacle,
} from '../src/obstacles/StageHazards';
import { RuleRegistry } from '../src/rules/RulePlugin';
import { useStudioStore } from '../src/store/studioStore';

function makeSimConfig(overrides: Partial<SimConfig> = {}): SimConfig {
  return {
    ...DEFAULT_SIM_CONFIG,
    seed: 4242,
    count: 4,
    appendages: { legged: false, miniWheel: false, wings: false },
    rules: createDefaultRuleStack().map((r) => ({ ...r, enabled: false })),
    ...overrides,
  };
}

function makeBaseStage(overrides: Partial<StageBlueprint> = {}): StageBlueprint {
  return {
    version: STAGE_BLUEPRINT_VERSION,
    id: 'hazard-test',
    name: 'Hazard Test Stage',
    orientation: 'horizontal',
    width: 40,
    height: 30,
    spawnZones: [{ minX: 18, minY: 14.5, maxX: 22, maxY: 15.5 }],
    finishGates: [],
    staticObstacles: [],
    spinners: [],
    pistons: [],
    boostPads: [],
    conveyorBelts: [],
    sawblades: [],
    windZones: [],
    closingWalls: [],
    ...overrides,
  };
}

function makeLavaZone(overrides: Partial<LavaZoneObstacle> = {}): LavaZoneObstacle {
  return {
    id: 1,
    kind: 'lavaZone',
    x: 10,
    y: 10,
    width: 8,
    height: 4,
    mode: 'static',
    direction: 'up',
    riseSpeed: 2,
    maxRise: 5,
    onsetTime: 0,
    active: false,
    currentRise: 0,
    curMinX: 6,
    curMaxX: 14,
    curMinY: 8,
    curMaxY: 12,
    ...overrides,
  };
}

function makeBlackHole(overrides: Partial<BlackHoleObstacle> = {}): BlackHoleObstacle {
  return {
    id: 2,
    kind: 'blackHole',
    centerX: 10,
    centerY: 10,
    pullRadius: 8,
    killRadius: 1.2,
    strength: 1.8,
    onsetTime: 0,
    active: false,
    intensity: 0,
    ...overrides,
  };
}

function makeLaserBeam(overrides: Partial<LaserBeamObstacle> = {}): LaserBeamObstacle {
  return {
    id: 3,
    kind: 'laserBeam',
    originX: 0,
    originY: 0,
    angle: 0,
    length: 100,
    sweepAngle: 0,
    sweepSpeed: 0,
    onsetTime: 0,
    pulseIntervalSec: 0,
    dutyCycle: 1,
    phase: 'idle',
    currentAngle: 0,
    endX: 0,
    endY: 0,
    ...overrides,
  };
}

function makeSuddenDeathGate(
  overrides: Partial<SuddenDeathGateObstacle> = {},
): SuddenDeathGateObstacle {
  return {
    id: 4,
    kind: 'suddenDeathGate',
    x: 20,
    y: 15,
    width: 14,
    height: 1.8,
    angle: 0,
    onsetTime: 5,
    closeDuration: 2,
    active: false,
    progress: 0,
    ...overrides,
  };
}

describe('Stage hazards: blueprint arrays, pose evaluators & engine integration', () => {
  it('sanitizes, caps, and losslessly round-trips all four stage hazard arrays', () => {
    const raw = {
      ...makeBaseStage(),
      lavaZones: Array.from({ length: MAX_LAVA_ZONES + 4 }, (_, i) => ({
        id: i + 1,
        x: 12,
        y: 20,
        width: 10,
        height: 3,
        mode: i === 0 ? 'rising' : 'static',
        direction: 'right',
        riseSpeed: 4,
        maxRise: 8,
        onsetTime: 3,
      })),
      blackHoles: Array.from({ length: MAX_BLACK_HOLES + 3 }, (_, i) => ({
        id: i + 1,
        centerX: 10,
        centerY: 10,
        pullRadius: 7,
        killRadius: 1.1,
        strength: 2.2,
        onsetTime: 2,
      })),
      laserBeams: Array.from({ length: MAX_LASER_BEAMS + 4 }, (_, i) => ({
        id: i + 1,
        originX: 0,
        originY: 4,
        angle: 0,
        length: 25,
        sweepAngle: 1.2,
        sweepSpeed: 2.4,
        onsetTime: 1,
        pulseIntervalSec: 3,
        dutyCycle: 0.6,
      })),
      suddenDeathGates: Array.from({ length: MAX_SUDDEN_DEATH_GATES + 2 }, (_, i) => ({
        id: i + 1,
        x: 20,
        y: 15,
        width: 12,
        height: 1.6,
        angle: 0,
        onsetTime: 6,
        closeDuration: 9,
      })),
    };

    const bp = sanitizeStageBlueprint(raw);
    expect(bp).not.toBeNull();
    if (!bp) throw new Error('expected sanitized hazard blueprint');

    expect(bp.lavaZones?.length).toBe(MAX_LAVA_ZONES);
    expect(bp.blackHoles?.length).toBe(MAX_BLACK_HOLES);
    expect(bp.laserBeams?.length).toBe(MAX_LASER_BEAMS);
    expect(bp.suddenDeathGates?.length).toBe(MAX_SUDDEN_DEATH_GATES);

    expect(bp.lavaZones?.[0]?.mode).toBe('rising');
    expect(bp.lavaZones?.[0]?.direction).toBe('right');
    expect(bp.lavaZones?.[1]?.mode).toBe('static');
    expect(bp.laserBeams?.[0]?.sweepAngle).toBeCloseTo(1.2, 6);
    expect(bp.suddenDeathGates?.[0]?.closeDuration).toBe(9);

    const roundTripped = deserializeStageBlueprint(serializeStageBlueprint(bp));
    expect(roundTripped.ok).toBe(true);
    if (roundTripped.ok) {
      expect(roundTripped.blueprint).toEqual(bp);
    }
  });

  it('keeps static lava lethal from t=0 and evaluates rising lava, black hole, laser & gate poses deterministically', () => {
    // Static pools ignore onsetTime entirely (spec: stays fixed from t=0).
    const staticLava = makeLavaZone({ onsetTime: 60, mode: 'static' });
    stepLavaZonePose(staticLava, 0);
    expect(staticLava.active).toBe(true);
    expect(staticLava.currentRise).toBe(0);
    expect(staticLava.curMinX).toBeCloseTo(6, 6);
    expect(staticLava.curMaxX).toBeCloseTo(14, 6);
    expect(staticLava.curMinY).toBeCloseTo(8, 6);
    expect(staticLava.curMaxY).toBeCloseTo(12, 6);

    // Rising front activates exactly at onsetTime and expands upward, clamped to maxRise.
    const rising = makeLavaZone({
      mode: 'rising',
      direction: 'up',
      onsetTime: 4,
      riseSpeed: 2,
      maxRise: 5,
    });
    stepLavaZonePose(rising, 3.9);
    expect(rising.active).toBe(false);
    expect(rising.currentRise).toBe(0);
    stepLavaZonePose(rising, 6);
    expect(rising.active).toBe(true);
    expect(rising.currentRise).toBeCloseTo(4, 6);
    expect(rising.curMinY).toBeCloseTo(8 - 4, 6);
    expect(rising.curMaxY).toBeCloseTo(12, 6);
    stepLavaZonePose(rising, 100);
    expect(rising.currentRise).toBeCloseTo(5, 6);

    // Rising right expands along +X.
    const risingRight = makeLavaZone({
      mode: 'rising',
      direction: 'right',
      onsetTime: 0,
      riseSpeed: 1,
      maxRise: 3,
    });
    stepLavaZonePose(risingRight, 2);
    expect(risingRight.curMaxX).toBeCloseTo(14 + 2, 6);
    expect(risingRight.curMinY).toBeCloseTo(8, 6);

    // Black hole ramps intensity after onset.
    const hole = makeBlackHole({ onsetTime: 2 });
    stepBlackHoleObstacle(hole, 1.9);
    expect(hole.active).toBe(false);
    expect(hole.intensity).toBe(0);
    stepBlackHoleObstacle(hole, 2);
    expect(hole.active).toBe(true);
    expect(hole.intensity).toBeCloseTo(0.25, 6);
    stepBlackHoleObstacle(hole, 3);
    expect(hole.intensity).toBeCloseTo(1, 6);

    // Laser sweeps sinusoidally, clips to bounds and honours pulse duty cycle.
    const bounds = { minX: 0, minY: 0, maxX: 20, maxY: 20 };
    const laser = makeLaserBeam({ sweepAngle: Math.PI / 4, sweepSpeed: 2 });
    stepLaserBeamObstacle(laser, 0, bounds);
    expect(laser.phase).toBe('firing');
    expect(laser.currentAngle).toBeCloseTo(0, 6);
    expect(laser.endX).toBeCloseTo(20, 6);
    expect(laser.endY).toBeCloseTo(0, 6);
    stepLaserBeamObstacle(laser, Math.PI / 4, bounds);
    expect(laser.currentAngle).toBeCloseTo(Math.PI / 4, 6);

    const pulsed = makeLaserBeam({ pulseIntervalSec: 2, dutyCycle: 0.5 });
    stepLaserBeamObstacle(pulsed, 0.5, bounds);
    expect(pulsed.phase).toBe('firing');
    stepLaserBeamObstacle(pulsed, 1.2, bounds);
    expect(pulsed.phase).toBe('idle');
    stepLaserBeamObstacle(pulsed, 1.8, bounds);
    expect(pulsed.phase).toBe('charging');

    // Sudden Death Gate stays open until onset, then closes over closeDuration.
    const gate = makeSuddenDeathGate({ onsetTime: 5, closeDuration: 2 });
    stepSuddenDeathGateObstacle(gate, 4.9);
    expect(gate.active).toBe(false);
    expect(gate.progress).toBe(0);
    stepSuddenDeathGateObstacle(gate, 6);
    expect(gate.active).toBe(true);
    expect(gate.progress).toBeCloseTo(0.5, 6);
    stepSuddenDeathGateObstacle(gate, 7);
    expect(gate.progress).toBe(1);
  });

  it('persists stageRules in JSON and converts them to a global-only rule stack', () => {
    const stageRules: StageGlobalRulesSpec = {
      infection: { enabled: true, initialInfected: 3, speedBoost: 1.25 },
      sizeGrowth: { enabled: true, growthPerBounce: 0.7, maxRadius: 36, cooldownMs: 200 },
      gravityFlip: {
        enabled: true,
        onsetTime: 20,
        intervalSec: 16,
        flipDurationSec: 5,
        warningSec: 1.5,
        flipStrength: 1.2,
        shiftDir: 'left',
      },
    };

    const bp = sanitizeStageBlueprint({
      ...makeBaseStage(),
      stageRules,
    });
    expect(bp).not.toBeNull();
    if (!bp) throw new Error('expected sanitized stage rules blueprint');
    expect(bp.stageRules).toEqual(stageRules);

    const roundTripped = deserializeStageBlueprint(serializeStageBlueprint(bp));
    expect(roundTripped.ok).toBe(true);
    if (roundTripped.ok) {
      expect(roundTripped.blueprint.stageRules).toEqual(stageRules);
    }

    expect(stageRulesToRuleStack(undefined)).toEqual([]);
    const stack = stageRulesToRuleStack(stageRules);
    expect(stack.map((rule) => rule.id)).toEqual(['infection', 'size-growth', 'gravityFlip']);
    expect(stack.every((rule) => rule.enabled)).toBe(true);
    expect(stack[0]?.params.initialInfected).toBe(3);
    expect(stack[0]?.params.speedBoost).toBeCloseTo(1.25, 6);
    expect(stack[1]?.params.growthPerBounce).toBeCloseTo(0.7, 6);
    expect(stack[1]?.params.maxRadius).toBe(36);
    expect(stack[1]?.params.cooldownMs).toBe(200);
    expect(stack[2]?.params.onsetTime).toBe(20);
    expect(stack[2]?.params.shiftDir).toBe(1); // 'left' -> 1

    // JSON import path (`applyStageRules = false`) applies persisted stageRules automatically.
    useStudioStore.getState().setCustomStage(bp);
    expect(useStudioStore.getState().simConfig.rules.map((rule) => rule.id)).toEqual([
      'infection',
      'size-growth',
      'gravityFlip',
    ]);
  });

  it('eliminates orbs with stage-placed lava, black holes and firing lasers, and closes sudden death gates', async () => {
    const lavaStage = makeBaseStage({
      lavaZones: [{ id: 1, x: 20, y: 15, width: 30, height: 12, mode: 'static' }],
    });
    const lavaEng = await SimulationEngine.create(
      buildProceduralTrack,
      makeSimConfig({ customStage: lavaStage }),
      new RuleRegistry(),
    );
    const lavaReasons: string[] = [];
    lavaEng.events.on('eliminated', (ev) => lavaReasons.push(ev.reason));
    expect(lavaEng.lavaZones[0]?.active).toBe(true);
    lavaEng.stepFixed();
    expect(lavaReasons.length).toBe(lavaEng.entities.length);
    expect(lavaReasons.every((reason) => reason === 'Lava')).toBe(true);
    lavaEng.dispose();

    const holeStage = makeBaseStage({
      blackHoles: [
        { id: 1, centerX: 20, centerY: 15, pullRadius: 9, killRadius: 3, strength: 2, onsetTime: 0 },
      ],
    });
    const holeEng = await SimulationEngine.create(
      buildProceduralTrack,
      makeSimConfig({ customStage: holeStage }),
      new RuleRegistry(),
    );
    const holeReasons: string[] = [];
    holeEng.events.on('eliminated', (ev) => holeReasons.push(ev.reason));
    expect(holeEng.blackHoles[0]?.active).toBe(true);
    holeEng.stepFixed();
    expect(holeReasons.length).toBe(holeEng.entities.length);
    expect(holeReasons.every((reason) => reason === 'blackHole')).toBe(true);
    holeEng.dispose();

    const laserStage = makeBaseStage({
      laserBeams: [
        { id: 1, originX: 0, originY: 15, angle: 0, length: 39, onsetTime: 0 },
      ],
    });
    const laserEng = await SimulationEngine.create(
      buildProceduralTrack,
      makeSimConfig({ customStage: laserStage }),
      new RuleRegistry(),
    );
    const laserReasons: string[] = [];
    laserEng.events.on('eliminated', (ev) => laserReasons.push(ev.reason));
    expect(laserEng.laserBeams[0]?.phase).toBe('firing');
    laserEng.stepFixed();
    expect(laserReasons.length).toBe(laserEng.entities.length);
    expect(laserReasons.every((reason) => reason === 'laser')).toBe(true);
    laserEng.dispose();

    const gateStage = makeBaseStage({
      suddenDeathGates: [
        { id: 1, x: 20, y: 15, width: 14, height: 1.8, angle: 0, onsetTime: 0.25, closeDuration: 1 },
      ],
    });
    const gateEng = await SimulationEngine.create(
      buildProceduralTrack,
      makeSimConfig({ customStage: gateStage }),
      new RuleRegistry(),
    );
    expect(gateEng.suddenDeathGates[0]?.active).toBe(false);
    gateEng.stepFixedBatch(90);
    expect(gateEng.suddenDeathGates[0]?.active).toBe(true);
    expect(gateEng.suddenDeathGates[0]?.progress).toBe(1);
    gateEng.dispose();
  });
});
