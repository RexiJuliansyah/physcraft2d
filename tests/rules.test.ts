import { describe, expect, it } from 'vitest';
import { SimulationEngine } from '../src/engine/SimulationEngine';
import {
  DEFAULT_SIM_CONFIG,
  PIXELS_PER_METER,
  STAGE_BLUEPRINT_VERSION,
  createDefaultRuleEntry,
  createDefaultRuleStack,
  encodeBlackHoleMode,
  encodeClosingWallAxis,
  encodeClosingWallMode,
  encodeGravityShiftDir,
  encodeLaserMountSetting,
  encodeLaserSweeperMode,
  encodeLavaDirectionSetting,
  encodeSawbladeOrientation,
  encodeWindDirection,
} from '../src/engine/constants';
import { buildProceduralTrack } from '../src/obstacles/ProceduralTrackGen';
import type { StageBlueprint } from '../src/obstacles/StageBlueprint';
import {
  clipRayToBounds,
  evaluateLaserSweeperCycle,
} from '../src/rules/LaserSweeperRule';
import { evaluateSawbladeState, stepSawbladePose } from '../src/rules/SawbladesRule';
import { evaluateWindZoneIntensity } from '../src/rules/WindZonesRule';
import { evaluateClosingWallStep } from '../src/rules/ClosingWallsRule';
import { RuleRegistry } from '../src/rules/RulePlugin';
import type { RuleId, SawbladeObstacle, SimConfig } from '../src/engine/types';

function makeConfig(
  enabledRules: RuleId[],
  overrides: Partial<SimConfig> = {},
  paramOverrides: Partial<Record<RuleId, Record<string, number>>> = {},
): SimConfig {
  const rules = createDefaultRuleStack().map((r) => {
    const enabled = enabledRules.includes(r.id);
    const extra = paramOverrides[r.id];
    return {
      ...r,
      enabled,
      params: extra ? { ...r.params, ...extra } : { ...r.params },
    };
  });
  return {
    ...DEFAULT_SIM_CONFIG,
    count: 60,
    seed: 9421,
    ...overrides,
    rules,
  };
}

describe('Modular Rule Stack (AC-2)', () => {
  it('RisingLavaRule eliminates creatures after onsetTime and escalates stages', async () => {
    const cfg = makeConfig(['rising-lava'], { count: 40 }, {
      'rising-lava': { onsetTime: 5, baseSpeed: 6.0 },
    });
    const engine = await SimulationEngine.create(buildProceduralTrack, cfg, new RuleRegistry());
    const eliminated: number[] = [];
    engine.events.on('eliminated', (ev) => eliminated.push(ev.entityId));

    // Before onsetTime (4s): lava inactive, 0 eliminations.
    engine.fastForwardTo(4);
    expect(engine.hazards.lavaActive).toBe(false);
    expect(eliminated.length).toBe(0);

    // Run until winner found.
    engine.fastForwardTo(120);
    expect(engine.hazards.lavaActive).toBe(true);
    expect(eliminated.length).toBeGreaterThanOrEqual(39);
    expect(engine.winner).not.toBeNull();
    engine.dispose();
  });

  it('InfectionRule deterministically infects initial creatures and spreads on contact', async () => {
    const cfg = makeConfig(['infection'], { count: 80 }, {
      infection: { initialInfected: 3, speedBoost: 1.25 },
    });
    const engine = await SimulationEngine.create(buildProceduralTrack, cfg, new RuleRegistry());
    expect(engine.infectedCount).toBe(3);

    engine.fastForwardTo(12);
    expect(engine.infectedCount).toBeGreaterThan(3);
    engine.dispose();
  });

  it('SizeGrowthRule grows on real bounces, respects px→m <= 48px cap, and ignores resting piles', async () => {
    const maxRadiusPx = 28;
    const cfg = makeConfig(['size-growth'], { count: 60, baseRadiusPx: 12 }, {
      'size-growth': { growthPerBounce: 1.5, maxRadius: maxRadiusPx, cooldownMs: 100 },
    });
    const engine = await SimulationEngine.create(buildProceduralTrack, cfg, new RuleRegistry());
    const initialR = 12 / PIXELS_PER_METER;
    const maxAllowedR = maxRadiusPx / PIXELS_PER_METER;

    // 10s of active bouncing through the track: real bounces must trigger growth.
    engine.fastForwardTo(10);
    const grownCount = engine.entities.filter((e) => e.radius > initialR + 1e-4).length;
    expect(grownCount).toBeGreaterThan(5);

    for (const e of engine.entities) {
      expect(e.radius).toBeLessThanOrEqual(maxAllowedR + 1e-5);
      expect(e.radius).toBeLessThanOrEqual(48 / PIXELS_PER_METER + 1e-5);
    }

    // Resting-pile check on a flat closed box (no spinners): creatures settle and MUST NOT inflate while resting.
    const flatBoxArena = ({ world, rapier }: Parameters<typeof buildProceduralTrack>[0]) => {
      const fixed = world.createRigidBody(rapier.RigidBodyDesc.fixed());
      world.createCollider(rapier.ColliderDesc.cuboid(12, 1).setTranslation(12, 10), fixed);
      world.createCollider(rapier.ColliderDesc.cuboid(1, 8).setTranslation(-1, 5), fixed);
      world.createCollider(rapier.ColliderDesc.cuboid(1, 8).setTranslation(25, 5), fixed);
      return {
        presetId: 'abyssal-plunge' as const,
        label: 'Flat Box Test',
        orientation: 'vertical' as const,
        conveyorSpeed: 0,
        finishLineX: null,
        bounds: { minX: 0, minY: 0, maxX: 24, maxY: 9 },
        spawn: { minX: 2, minY: 5, maxX: 22, maxY: 8.4 },
        gateZoneY: 4,
        statics: [],
        kinematics: [],
        pistons: [],
        boostPads: [],
        conveyorBelts: [],
        spawnZones: [],
        finishGates: [],
        sawblades: [],
        windZones: [],
        closingWalls: [],
        preStep() {},
      };
    };
    const restCfg = makeConfig(['size-growth'], { count: 25, gravity: 12.0, elasticity: 0.1 }, {
      'size-growth': { growthPerBounce: 1.0, maxRadius: 48, cooldownMs: 50 },
    });
    const restEngine = await SimulationEngine.create(flatBoxArena, restCfg, new RuleRegistry());
    // Settle for 4s, then verify zero growth over the next 4s while resting in a pile.
    restEngine.fastForwardTo(4);
    const sumBefore = restEngine.entities.reduce((acc, e) => acc + e.radius, 0);
    restEngine.fastForwardTo(8);
    const sumAfter = restEngine.entities.reduce((acc, e) => acc + e.radius, 0);
    expect(sumAfter).toBe(sumBefore);

    engine.dispose();
    restEngine.dispose();
  });

  it('SuddenDeathGateRule activates and closes crusher walls at triggerTime', async () => {
    const cfg = makeConfig(['sudden-death-gate'], { count: 50 }, {
      'sudden-death-gate': { triggerTime: 30, closeDuration: 10 },
    });
    const engine = await SimulationEngine.create(buildProceduralTrack, cfg, new RuleRegistry());

    engine.fastForwardTo(25);
    expect(engine.hazards.suddenDeathGate?.active).toBe(false);
    expect(engine.hazards.suddenDeathGate?.progress).toBe(0);

    engine.fastForwardTo(40);
    expect(engine.hazards.suddenDeathGate?.active).toBe(true);
    expect(engine.hazards.suddenDeathGate?.progress).toBeCloseTo(1, 2);
    engine.dispose();
  });

  it('stacks all 5 rules together without Rapier mutation panics and resolves cleanly', async () => {
    const cfg: SimConfig = {
      ...DEFAULT_SIM_CONFIG,
      count: 100,
      seed: 9421,
      rules: [
        { ...createDefaultRuleEntry('rising-lava'), params: { baseSpeed: 5.5, onsetTime: 10 } },
        createDefaultRuleEntry('infection'),
        createDefaultRuleEntry('size-growth'),
        { ...createDefaultRuleEntry('sudden-death-gate'), params: { triggerTime: 30, closeDuration: 10 } },
        {
          ...createDefaultRuleEntry('blackHole', true),
          params: {
            onsetTime: 5,
            pullRadius: 280,
            pullStrength: 2.2,
            coreRadius: 32,
            mode: encodeBlackHoleMode('slingshot'),
            drift: 1,
          },
        },
      ],
    };
    const engine = await SimulationEngine.create(buildProceduralTrack, cfg, new RuleRegistry());
    engine.fastForwardTo(140);
    expect(engine.winner).not.toBeNull();
    engine.dispose();
  });

  it('BlackHoleRule slingshot mode ramps smoothly, emits banner once, enforces 36-tick cooldown, guards d=0 NaN, and toggles off cleanly', async () => {
    // Compact closed box arena so orbs pass directly across the center singularity
    const boxArena = ({ world, rapier }: Parameters<typeof buildProceduralTrack>[0]) => {
      const fixed = world.createRigidBody(rapier.RigidBodyDesc.fixed());
      world.createCollider(rapier.ColliderDesc.cuboid(12, 1).setTranslation(12, 13), fixed);
      world.createCollider(rapier.ColliderDesc.cuboid(12, 1).setTranslation(12, -1), fixed);
      world.createCollider(rapier.ColliderDesc.cuboid(1, 8).setTranslation(-1, 6), fixed);
      world.createCollider(rapier.ColliderDesc.cuboid(1, 8).setTranslation(25, 6), fixed);
      return {
        presetId: 'abyssal-plunge' as const,
        label: 'BlackHole Box',
        orientation: 'vertical' as const,
        conveyorSpeed: 0,
        finishLineX: null,
        bounds: { minX: 0, minY: 0, maxX: 24, maxY: 12 },
        spawn: { minX: 8, minY: 3, maxX: 16, maxY: 9 },
        gateZoneY: 6,
        statics: [],
        kinematics: [],
        pistons: [],
        boostPads: [],
        conveyorBelts: [],
        spawnZones: [],
        finishGates: [],
        sawblades: [],
        windZones: [],
        closingWalls: [],
        preStep() {},
      };
    };

    const cfg = makeConfig(
      ['blackHole'],
      { count: 20, gravity: 0, appendages: { legged: false, miniWheel: false, wings: false } },
      {
        blackHole: {
          onsetTime: 1,
          pullRadius: 480,
          pullStrength: 3.5,
          coreRadius: 44,
          mode: encodeBlackHoleMode('slingshot'),
          drift: 0,
        },
      },
    );

    const engine = await SimulationEngine.create(boxArena, cfg, new RuleRegistry());
    const banners: string[] = [];
    const slingshots = new Map<number, number[]>();
    engine.events.on('stageChanged', (ev) => banners.push(ev.label));
    engine.events.on('blackHoleSlingshot', (ev) => {
      const list = slingshots.get(ev.entityId) ?? [];
      list.push(engine.tick);
      slingshots.set(ev.entityId, list);
    });

    // Before onsetTime (0.5s): inactive & null
    engine.fastForwardTo(0.5);
    expect(engine.blackHole).toBeNull();
    expect(engine.hazards.blackHole).toBeNull();

    // Halfway through 1.5s ramp (1.75s): intensity ~0.5
    engine.fastForwardTo(1.75);
    expect(engine.blackHole?.active).toBe(true);
    expect(engine.blackHole?.intensity ?? 0).toBeGreaterThan(0.4);
    expect(engine.blackHole?.intensity ?? 1).toBeLessThan(0.6);
    expect(banners.filter((b) => b === 'BLACK HOLE SINGULARITY ACTIVE')).toHaveLength(1);

    // Run to 8s: orbs get pulled in and slingshotted cleanly with zero NaN & zero eliminations
    engine.fastForwardTo(8);
    expect(engine.blackHole?.intensity).toBe(1);
    expect(engine.aliveCount).toBe(20);
    expect(slingshots.size).toBeGreaterThan(0);

    // Verify 36-tick per-entity cooldown and zero NaN / wall tunneling
    for (const ticks of slingshots.values()) {
      for (let i = 1; i < ticks.length; i++) {
        expect((ticks[i] as number) - (ticks[i - 1] as number)).toBeGreaterThanOrEqual(36);
      }
    }
    for (const e of engine.entities) {
      expect(Number.isFinite(e.x)).toBe(true);
      expect(Number.isFinite(e.y)).toBe(true);
      expect(Number.isFinite(e.vx)).toBe(true);
      expect(Number.isFinite(e.vy)).toBe(true);
      expect(e.speed).toBeLessThanOrEqual(33);
      expect(e.x).toBeGreaterThanOrEqual(-0.5);
      expect(e.x).toBeLessThanOrEqual(24.5);
      expect(e.y).toBeGreaterThanOrEqual(-0.5);
      expect(e.y).toBeLessThanOrEqual(12.5);
    }

    // Guardrail #5: live toggle-off immediately clears hazards.blackHole
    engine.syncRules(cfg.rules.map((r) => (r.id === 'blackHole' ? { ...r, enabled: false } : r)));
    expect(engine.hazards.blackHole).toBeNull();
    expect(engine.blackHole).toBeNull();

    engine.dispose();
  });

  it('BlackHoleRule guards exact zero-distance (d = 0) entity without NaN and launches cleanly outward', async () => {
    // Spawn 10 orbs right around arena center (12, 6) where drift=false BlackHole sits
    const centerArena = ({ world, rapier }: Parameters<typeof buildProceduralTrack>[0]) => {
      const fixed = world.createRigidBody(rapier.RigidBodyDesc.fixed());
      world.createCollider(rapier.ColliderDesc.cuboid(12, 1).setTranslation(12, 13), fixed);
      world.createCollider(rapier.ColliderDesc.cuboid(12, 1).setTranslation(12, -1), fixed);
      world.createCollider(rapier.ColliderDesc.cuboid(1, 8).setTranslation(-1, 6), fixed);
      world.createCollider(rapier.ColliderDesc.cuboid(1, 8).setTranslation(25, 6), fixed);
      return {
        presetId: 'abyssal-plunge' as const,
        label: 'ZeroDist Box',
        orientation: 'vertical' as const,
        conveyorSpeed: 0,
        finishLineX: null,
        bounds: { minX: 0, minY: 0, maxX: 24, maxY: 12 },
        spawn: { minX: 9.5, minY: 3.5, maxX: 14.5, maxY: 8.5 },
        gateZoneY: 6,
        statics: [],
        kinematics: [],
        pistons: [],
        boostPads: [],
        conveyorBelts: [],
        spawnZones: [],
        finishGates: [],
        sawblades: [],
        windZones: [],
        closingWalls: [],
        preStep() {},
      };
    };

    const cfg = makeConfig(
      ['blackHole'],
      { count: 10, gravity: 0, appendages: { legged: false, miniWheel: false, wings: false } },
      {
        blackHole: {
          onsetTime: 0,
          pullRadius: 260,
          pullStrength: 3.0,
          coreRadius: 32,
          mode: encodeBlackHoleMode('slingshot'),
          drift: 0,
        },
      },
    );

    const engine = await SimulationEngine.create(centerArena, cfg, new RuleRegistry());
    engine.stepFixedBatch(180);
    for (const orb of engine.entities) {
      expect(Number.isFinite(orb.x)).toBe(true);
      expect(Number.isFinite(orb.y)).toBe(true);
      expect(Number.isFinite(orb.vx)).toBe(true);
      expect(Number.isFinite(orb.vy)).toBe(true);
    }

    // Direct exact d === 0 check against BlackHoleRule with entity positioned at exact singularity center
    const { BlackHoleRule } = await import('../src/rules/BlackHoleRule');
    const rule = new BlackHoleRule(true, {
      onsetTime: 0,
      pullRadius: 260,
      pullStrength: 2.5,
      coreRadius: 28,
      mode: encodeBlackHoleMode('slingshot'),
      drift: 0,
    });
    let appliedVel: { x: number; y: number } | null = null;
    const mockCtx = {
      arena: { bounds: { minX: 0, minY: 0, maxX: 24, maxY: 12 } },
      world: {
        getRigidBody: () => ({
          linvel: () => ({ x: 0, y: 0 }),
          setLinvel: (v: { x: number; y: number }) => {
            appliedVel = v;
          },
        }),
      },
      entities: {
        all: [{ id: 7, alive: true, x: 12, y: 6, radius: 0.3, bodyHandle: 1, colorHex: 0x22d3ee }],
      },
      simTime: 2.0,
      tick: 120,
      dt: 1 / 60,
      emit: () => {},
      queueEntityRemoval: () => {},
      queueRadiusUpdate: () => {},
    } as unknown as Parameters<typeof rule.onPreStep>[0];
    rule.onInit(mockCtx);
    rule.onPreStep(mockCtx);
    expect(appliedVel).not.toBeNull();
    const vel = appliedVel as unknown as { x: number; y: number };
    expect(Number.isFinite(vel.x)).toBe(true);
    expect(Number.isFinite(vel.y)).toBe(true);
    expect(Math.hypot(vel.x, vel.y)).toBeGreaterThan(5);
    expect(Math.hypot(vel.x, vel.y)).toBeLessThanOrEqual(28.01);

    engine.dispose();
  });

  it('BlackHoleRule eventHorizon mode eliminates orbs via deferred queue, clamps drift inside wall margin, and crowns winner', async () => {
    const boxArena = ({ world, rapier }: Parameters<typeof buildProceduralTrack>[0]) => {
      const fixed = world.createRigidBody(rapier.RigidBodyDesc.fixed());
      world.createCollider(rapier.ColliderDesc.cuboid(12, 1).setTranslation(12, 13), fixed);
      world.createCollider(rapier.ColliderDesc.cuboid(12, 1).setTranslation(12, -1), fixed);
      world.createCollider(rapier.ColliderDesc.cuboid(1, 8).setTranslation(-1, 6), fixed);
      world.createCollider(rapier.ColliderDesc.cuboid(1, 8).setTranslation(25, 6), fixed);
      return {
        presetId: 'abyssal-plunge' as const,
        label: 'EventHorizon Box',
        orientation: 'vertical' as const,
        conveyorSpeed: 0,
        finishLineX: null,
        bounds: { minX: 0, minY: 0, maxX: 24, maxY: 12 },
        spawn: { minX: 4, minY: 2, maxX: 20, maxY: 10 },
        gateZoneY: 6,
        statics: [],
        kinematics: [],
        pistons: [],
        boostPads: [],
        conveyorBelts: [],
        spawnZones: [],
        finishGates: [],
        sawblades: [],
        windZones: [],
        closingWalls: [],
        preStep() {},
      };
    };

    const coreRadiusPx = 48;
    const expectedMarginM = coreRadiusPx / PIXELS_PER_METER + 60 / PIXELS_PER_METER;
    const cfg = makeConfig(
      ['blackHole'],
      { count: 16, gravity: 0, appendages: { legged: false, miniWheel: false, wings: false } },
      {
        blackHole: {
          onsetTime: 0,
          pullRadius: 480,
          pullStrength: 4.0,
          coreRadius: coreRadiusPx,
          mode: encodeBlackHoleMode('eventHorizon'),
          drift: 1,
        },
      },
    );

    const engine = await SimulationEngine.create(boxArena, cfg, new RuleRegistry());
    const elimReasons: string[] = [];
    engine.events.on('eliminated', (ev) => elimReasons.push(ev.reason));

    let minBhX = Infinity;
    let maxBhX = -Infinity;
    let minBhY = Infinity;
    let maxBhY = -Infinity;
    for (let t = 0; t < 1800 && engine.winner === null; t++) {
      engine.stepFixed();
      const bh = engine.blackHole;
      if (bh?.active) {
        minBhX = Math.min(minBhX, bh.x);
        maxBhX = Math.max(maxBhX, bh.x);
        minBhY = Math.min(minBhY, bh.y);
        maxBhY = Math.max(maxBhY, bh.y);
      }
    }

    expect(elimReasons.length).toBeGreaterThan(0);
    expect(elimReasons.every((r) => r === 'blackHole')).toBe(true);
    expect(engine.winner).not.toBeNull();
    // Guardrail #1: drift stays strictly inside arena walls with coreRadiusM + 60/40 margin
    expect(minBhX).toBeGreaterThanOrEqual(expectedMarginM - 1e-4);
    expect(maxBhX).toBeLessThanOrEqual(24 - expectedMarginM + 1e-4);
    expect(minBhY).toBeGreaterThanOrEqual(expectedMarginM - 1e-4);
    expect(maxBhY).toBeLessThanOrEqual(12 - expectedMarginM + 1e-4);

    engine.dispose();
  });

  it('GravityFlipRule cycles normal -> warning -> flipped -> normal, lifts resting orbs upward, syncs live gravity slider, and restores cleanly on disable/reset', async () => {
    const { evaluateGravityFlipCycle } = await import('../src/rules/GravityFlipRule');

    // Guardrail #1: explicit pre-onset branch for onsetTime = 0 and onsetTime < warningSec (zero negative modulo)
    const atZeroOnset = evaluateGravityFlipCycle(0, {
      onsetTime: 0,
      intervalSec: 10,
      flipDurationSec: 3,
      warningSec: 2,
      flipStrength: 1.0,
      shiftDir: 'up',
    });
    expect(atZeroOnset.phase).toBe('flipped');
    expect(atZeroOnset.countdownSec).toBeCloseTo(3, 4);

    const shortOnset = evaluateGravityFlipCycle(0.2, {
      onsetTime: 1.0,
      intervalSec: 10,
      flipDurationSec: 3,
      warningSec: 2,
      flipStrength: 1.0,
      shiftDir: 'up',
    });
    expect(shortOnset.phase).toBe('warning');
    expect(shortOnset.countdownSec).toBeCloseTo(0.8, 4);

    // Closed box arena so orbs settle onto the floor, then lift upward cleanly when flipped
    const boxArena = ({ world, rapier }: Parameters<typeof buildProceduralTrack>[0]) => {
      const fixed = world.createRigidBody(rapier.RigidBodyDesc.fixed());
      world.createCollider(rapier.ColliderDesc.cuboid(12, 1).setTranslation(12, 13), fixed);
      world.createCollider(rapier.ColliderDesc.cuboid(12, 1).setTranslation(12, -1), fixed);
      world.createCollider(rapier.ColliderDesc.cuboid(1, 8).setTranslation(-1, 6), fixed);
      world.createCollider(rapier.ColliderDesc.cuboid(1, 8).setTranslation(25, 6), fixed);
      return {
        presetId: 'abyssal-plunge' as const,
        label: 'GravityFlip Box',
        orientation: 'vertical' as const,
        conveyorSpeed: 0,
        finishLineX: null,
        bounds: { minX: 0, minY: 0, maxX: 24, maxY: 12 },
        spawn: { minX: 4, minY: 6, maxX: 20, maxY: 11 },
        gateZoneY: 6,
        statics: [],
        kinematics: [],
        pistons: [],
        boostPads: [],
        conveyorBelts: [],
        spawnZones: [],
        finishGates: [],
        sawblades: [],
        windZones: [],
        closingWalls: [],
        preStep() {},
      };
    };

    const cfg = makeConfig(
      ['gravityFlip'],
      { count: 16, gravity: 12.0, appendages: { legged: false, miniWheel: false, wings: false } },
      {
        gravityFlip: {
          onsetTime: 5,
          intervalSec: 10,
          flipDurationSec: 3,
          warningSec: 2,
          flipStrength: 1.2,
        },
      },
    );

    const engine = await SimulationEngine.create(boxArena, cfg, new RuleRegistry());
    const phaseTransitions: string[] = [];
    const banners: string[] = [];
    engine.events.on('gravityFlipPhaseChanged', (ev) => {
      phaseTransitions.push(`${ev.prevPhase}->${ev.phase}`);
    });
    engine.events.on('stageChanged', (ev) => banners.push(ev.label));

    // Guardrail #2: tick 0..1s starts in 'normal' with ZERO transition events or 'GRAVITY RESTORED' banner
    engine.fastForwardTo(1.5);
    expect(engine.gravityFlip?.phase).toBe('normal');
    expect(engine.activeWorldGravityY).toBeCloseTo(12.0, 4);
    expect(phaseTransitions).toEqual([]);
    expect(banners).toEqual([]);

    // Warning phase [3s, 5s)
    engine.fastForwardTo(3.5);
    expect(engine.gravityFlip?.phase).toBe('warning');
    expect(engine.activeWorldGravityY).toBeCloseTo(12.0, 4);
    expect(phaseTransitions).toEqual(['normal->warning']);
    expect(banners).toEqual(['GRAVITY FLIP IN 2s']);

    // Record resting orb average Y just before flip (settled near floor ~11.7m)
    engine.fastForwardTo(4.9);
    const avgYBeforeFlip =
      engine.entities.reduce((acc, e) => acc + e.y, 0) / engine.entities.length;

    // Enter flipped phase [5s, 8s): inverted gravity = -12 * 1.2 = -14.4, orbs lift upward
    engine.fastForwardTo(6.2);
    expect(engine.gravityFlip?.phase).toBe('flipped');
    expect(engine.activeWorldGravityY).toBeCloseTo(-14.4, 4);
    expect(phaseTransitions).toEqual(['normal->warning', 'warning->flipped']);
    expect(banners).toEqual(['GRAVITY FLIP IN 2s', 'ANTI-GRAVITY ACTIVE']);

    const avgYDuringFlip =
      engine.entities.reduce((acc, e) => acc + e.y, 0) / engine.entities.length;
    expect(avgYDuringFlip).toBeLessThan(avgYBeforeFlip - 2.0);

    // Guardrail #3: dragging live Gravity slider while in 'flipped' immediately recomputes inverted gravity
    engine.setGravity(20.0);
    expect(engine.activeWorldGravityY).toBeCloseTo(-24.0, 4);
    expect(engine.gravityFlip?.effectiveGravityY).toBeCloseTo(-24.0, 4);
    expect(engine.config.gravity).toBe(20.0);

    // Return to normal at t = 8.2s: gravity restored to updated baseGravity (+20.0)
    engine.fastForwardTo(8.2);
    expect(engine.gravityFlip?.phase).toBe('normal');
    expect(engine.activeWorldGravityY).toBeCloseTo(20.0, 4);
    expect(phaseTransitions).toEqual(['normal->warning', 'warning->flipped', 'flipped->normal']);
    expect(banners).toEqual(['GRAVITY FLIP IN 2s', 'ANTI-GRAVITY ACTIVE', 'GRAVITY RESTORED']);

    // Advance into second flip at t = 15.5s, then toggle gravityFlip OFF live -> immediately restores baseGravity & clears state
    engine.fastForwardTo(15.5);
    expect(engine.gravityFlip?.phase).toBe('flipped');
    expect(engine.activeWorldGravityY).toBeCloseTo(-24.0, 4);

    engine.syncRules(cfg.rules.map((r) => (r.id === 'gravityFlip' ? { ...r, enabled: false } : r)));
    expect(engine.gravityFlip).toBeNull();
    expect(engine.hazards.gravityFlip).toBeNull();
    expect(engine.activeWorldGravityY).toBeCloseTo(20.0, 4);

    // Reset restores clean baseGravity & normal phase
    engine.reset(cfg);
    expect(engine.activeWorldGravityY).toBeCloseTo(12.0, 4);
    expect(engine.gravityFlip?.phase).toBe('normal');

    engine.dispose();
  });

  it('Industrial Laser Sweeper enforces targetCycleIdx alignment, exit-wall ray clipping, eliminate/deflect modes, lava clearance & instant toggle-off', async () => {
    // 1. Guardrail #1: Pure phase evaluator — pre-onset (targetCycleIdx=0), firing (cycleIdx), post-onset charging (cycleIdx+1), onsetTime=0
    const p = {
      onsetTime: 10,
      intervalSec: 10,
      chargeSec: 2,
      sweepDurationSec: 3,
      beamWidth: 12,
      mode: 'eliminate' as const,
      dualEmitter: false,
      mountWall: 'auto' as const,
      anchorPos: 0,
    };
    expect(evaluateLaserSweeperCycle(0, p)).toEqual({
      phase: 'idle',
      phaseProgress: 0,
      targetCycleIdx: 0,
    });
    const preCharge = evaluateLaserSweeperCycle(9.0, p);
    expect(preCharge.phase).toBe('charging');
    expect(preCharge.targetCycleIdx).toBe(0);
    expect(preCharge.phaseProgress).toBeCloseTo(0.5, 4);

    const fire0 = evaluateLaserSweeperCycle(10.0, p);
    expect(fire0.phase).toBe('firing');
    expect(fire0.targetCycleIdx).toBe(0);
    expect(fire0.phaseProgress).toBeCloseTo(0, 4);

    const postIdle = evaluateLaserSweeperCycle(14.5, p);
    expect(postIdle.phase).toBe('idle');
    expect(postIdle.targetCycleIdx).toBe(1);

    const postCharge = evaluateLaserSweeperCycle(19.0, p);
    expect(postCharge.phase).toBe('charging');
    expect(postCharge.targetCycleIdx).toBe(1);
    expect(postCharge.phaseProgress).toBeCloseTo(0.5, 4);

    const fire1 = evaluateLaserSweeperCycle(20.0, p);
    expect(fire1.phase).toBe('firing');
    expect(fire1.targetCycleIdx).toBe(1);

    // Guardrail #5: onsetTime === 0 starts immediately in firing at t=0
    const onsetZero = evaluateLaserSweeperCycle(0, { ...p, onsetTime: 0 });
    expect(onsetZero.phase).toBe('firing');
    expect(onsetZero.targetCycleIdx).toBe(0);

    // 2. Guardrail #3: Exit-wall-only clipRayToBounds() from wall/ceiling origins never clips at t=0
    const bounds = { minX: 0, minY: 0, maxX: 32, maxY: 120 };
    const fromLeft = clipRayToBounds(0, 50, 1, 0, bounds);
    expect(fromLeft.endX).toBeCloseTo(32, 4);
    expect(fromLeft.endY).toBeCloseTo(50, 4);

    const fromRight = clipRayToBounds(32, 50, -1, 0, bounds);
    expect(fromRight.endX).toBeCloseTo(0, 4);
    expect(fromRight.endY).toBeCloseTo(50, 4);

    const fromCeiling = clipRayToBounds(40, 1, 0, 1, { minX: 0, minY: 1, maxX: 108, maxY: 18 });
    expect(fromCeiling.endX).toBeCloseTo(40, 4);
    expect(fromCeiling.endY).toBeCloseTo(18, 4);

    // 3. Eliminate mode (dual emitter on vertical arena + locked anchor + zero angle snap + live toggle-off)
    const elimCfg = makeConfig(
      ['laserSweeper'],
      { count: 50, seed: 4242, appendages: { legged: false, miniWheel: false, wings: false } },
      {
        laserSweeper: {
          onsetTime: 3,
          intervalSec: 8,
          chargeSec: 1.5,
          sweepDurationSec: 3.0,
          beamWidth: 16,
          mode: encodeLaserSweeperMode('eliminate'),
          dualEmitter: 1,
        },
      },
    );
    const elimEngine = await SimulationEngine.create(buildProceduralTrack, elimCfg, new RuleRegistry());
    const phaseLog: string[] = [];
    const laserElims: string[] = [];
    elimEngine.events.on('laserPhaseChanged', (ev) => phaseLog.push(`${ev.prevPhase}->${ev.phase}`));
    elimEngine.events.on('eliminated', (ev) => laserElims.push(ev.reason));

    // Pre-charge idle (t=1.0s): no bogus idle events
    elimEngine.fastForwardTo(1.0);
    expect(elimEngine.laserSweeper).toBeNull();
    expect(phaseLog).toEqual([]);

    // Charging phase (t=2.2s): 2 beams, capture anchor & angle right before ignition
    elimEngine.fastForwardTo(2.2);
    expect(elimEngine.laserSweeper?.phase).toBe('charging');
    expect(elimEngine.laserSweeper?.beams.length).toBe(2);
    const chargeAnchorY = elimEngine.laserSweeper?.beams[0]?.originY ?? -1;
    const chargeAngle0 = elimEngine.laserSweeper?.beams[0]?.angle ?? 0;

    // Right at ignition (tick 180, simTime=3.00s): anchor stays bolted (Guardrail #2) & angle matches sightline (Guardrail #1)
    elimEngine.fastForwardTo(3.0);
    elimEngine.stepFixed();
    expect(elimEngine.laserSweeper?.phase).toBe('firing');
    expect(elimEngine.laserSweeper?.beams[0]?.originY).toBeCloseTo(chargeAnchorY, 5);
    expect(Math.abs((elimEngine.laserSweeper?.beams[0]?.angle ?? 0) - chargeAngle0)).toBeLessThan(0.06);

    // Sweep through pack: eliminates orbs cleanly with reason 'laser'
    elimEngine.fastForwardTo(5.8);
    expect(phaseLog).toContain('idle->charging');
    expect(phaseLog).toContain('charging->firing');
    expect(laserElims.length).toBeGreaterThan(0);
    expect(laserElims.every((r) => r === 'laser')).toBe(true);

    // Guardrail #5: live toggle OFF immediately clears hazards.laserSweeper
    elimEngine.syncRules(
      elimCfg.rules.map((r) => (r.id === 'laserSweeper' ? { ...r, enabled: false } : r)),
    );
    expect(elimEngine.laserSweeper).toBeNull();
    expect(elimEngine.hazards.laserSweeper).toBeNull();
    elimEngine.dispose();

    // 4. Deflect mode on horizontal arena: zero laser eliminations, bounded <= 30 m/s impulses, 24-tick cooldown
    const deflectCfg = makeConfig(
      ['laserSweeper'],
      {
        count: 35,
        seed: 777,
        presetId: 'hydraulic-crusher',
        appendages: { legged: false, miniWheel: false, wings: false },
      },
      {
        laserSweeper: {
          onsetTime: 2,
          intervalSec: 7,
          chargeSec: 1.0,
          sweepDurationSec: 3.5,
          beamWidth: 16,
          mode: encodeLaserSweeperMode('deflect'),
          dualEmitter: 1,
        },
      },
    );
    const deflectEngine = await SimulationEngine.create(
      buildProceduralTrack,
      deflectCfg,
      new RuleRegistry(),
    );
    let deflectCount = 0;
    let maxDeflectSpeed = 0;
    let laserElimCount = 0;
    deflectEngine.events.on('laserDeflect', (ev) => {
      deflectCount += 1;
      const orb = deflectEngine.entities[ev.entityId];
      if (orb) maxDeflectSpeed = Math.max(maxDeflectSpeed, orb.speed);
    });
    deflectEngine.events.on('eliminated', (ev) => {
      if (ev.reason === 'laser') laserElimCount += 1;
    });

    deflectEngine.fastForwardTo(2.4);
    expect(deflectEngine.laserSweeper?.phase).toBe('firing');
    expect(deflectEngine.laserSweeper?.beams.length).toBe(2);
    // Horizontal emitters mounted on ceiling girder (`originY === bounds.minY`)
    expect(deflectEngine.laserSweeper?.beams[0]?.originY).toBeCloseTo(
      deflectEngine.arena.bounds.minY,
      4,
    );

    deflectEngine.fastForwardTo(5.6);
    expect(laserElimCount).toBe(0);
    expect(deflectCount).toBeGreaterThan(0);
    expect(maxDeflectSpeed).toBeLessThanOrEqual(30.001);
    for (const e of deflectEngine.entities) {
      expect(Number.isFinite(e.x)).toBe(true);
      expect(Number.isFinite(e.y)).toBe(true);
    }
    deflectEngine.dispose();
  });

  it('Multi-Direction Rising Lava supports auto/left/right/top/bottom, respects onsetTime on live direction toggle, and updates panic eyes', async () => {
    // 1. Horizontal Hydraulic Crusher + Rising Lava Auto -> resolves to 'left' (left->right chase), lavaY === null
    const horizAutoCfg = makeConfig(
      ['rising-lava'],
      {
        count: 30,
        seed: 9421,
        presetId: 'hydraulic-crusher',
        appendages: { legged: false, miniWheel: false, wings: false },
      },
      {
        'rising-lava': {
          baseSpeed: 8.0,
          onsetTime: 3,
          direction: encodeLavaDirectionSetting('auto'),
        },
      },
    );
    const hEng = await SimulationEngine.create(buildProceduralTrack, horizAutoCfg, new RuleRegistry());
    // Guardrail #2: live direction switch BEFORE onsetTime stays inactive (lavaFront === null)
    hEng.fastForwardTo(1.5);
    expect(hEng.hazards.lavaActive).toBe(false);
    expect(hEng.hazards.lavaFront).toBeNull();
    expect(hEng.hazards.lavaDirection).toBe('left');

    hEng.syncRules(
      horizAutoCfg.rules.map((r) =>
        r.id === 'rising-lava'
          ? { ...r, params: { ...r.params, direction: encodeLavaDirectionSetting('right') } }
          : r,
      ),
    );
    hEng.stepFixed();
    expect(hEng.hazards.lavaActive).toBe(false);
    expect(hEng.hazards.lavaFront).toBeNull();
    expect(hEng.hazards.lavaDirection).toBe('right');

    // Switch back to Auto ('left') before onset, advance past onset -> sweeps +X and eliminates orbs!
    hEng.syncRules(horizAutoCfg.rules);
    let lavaElims = 0;
    hEng.events.on('eliminated', (ev) => {
      if (ev.reason === 'Lava') lavaElims += 1;
    });
    hEng.fastForwardTo(3.5);
    expect(hEng.hazards.lavaActive).toBe(true);
    expect(hEng.hazards.lavaDirection).toBe('left');
    expect(hEng.hazards.lavaY).toBeNull();
    const front1 = hEng.hazards.lavaFront ?? -1;
    expect(front1).toBeGreaterThan(hEng.arena.bounds.minX);

    hEng.fastForwardTo(7.0);
    expect((hEng.hazards.lavaFront ?? 0) > front1).toBe(true);
    expect(lavaElims).toBeGreaterThan(0);

    // Live direction toggle AFTER onset resets cleanly to new wall ('top')
    hEng.syncRules(
      horizAutoCfg.rules.map((r) =>
        r.id === 'rising-lava'
          ? { ...r, params: { ...r.params, direction: encodeLavaDirectionSetting('top') } }
          : r,
      ),
    );
    hEng.stepFixed();
    expect(hEng.hazards.lavaDirection).toBe('top');
    expect(hEng.hazards.lavaFront).toBeCloseTo(hEng.arena.bounds.minY, 0);
    hEng.dispose();

    // 2. Test 'top' and 'right' eliminations on a compact vertical box
    for (const dir of ['top', 'right'] as const) {
      const cfg = makeConfig(
        ['rising-lava'],
        { count: 20, seed: 101, appendages: { legged: false, miniWheel: false, wings: false } },
        {
          'rising-lava': {
            baseSpeed: 8.0,
            onsetTime: 0,
            direction: encodeLavaDirectionSetting(dir),
          },
        },
      );
      const eng = await SimulationEngine.create(buildProceduralTrack, cfg, new RuleRegistry());
      let countElim = 0;
      eng.events.on('eliminated', (ev) => {
        if (ev.reason === 'Lava') countElim += 1;
      });
      eng.fastForwardTo(6.0);
      expect(eng.hazards.lavaDirection).toBe(dir);
      expect(eng.hazards.lavaActive).toBe(true);
      expect(countElim).toBeGreaterThan(0);
      eng.dispose();
    }
  });

  it('Horizontal multi-tier custom stage with Rising Lava set to bottom-up (Up) rises cleanly from bottom without sweeping left-side finish gate, and syncRules updates immediately while paused', async () => {
    const horizontalSerpentineStage: StageBlueprint = {
      version: STAGE_BLUEPRINT_VERSION,
      id: 'test-horiz-serpentine',
      name: 'Horizontal Serpentine Test',
      orientation: 'horizontal',
      width: 100,
      height: 60,
      spawnZones: [
        // Upper-left shelf orbs near left wall (x = 4..14, y = 4..10)
        { minX: 4, minY: 4, maxX: 14, maxY: 10 },
        // Bottom-floor orbs (x = 45..65, y = 50..57)
        { minX: 45, minY: 50, maxX: 65, maxY: 57 },
      ],
      finishGates: [{ id: 1, x: 8, y: 30, width: 8, height: 8, angle: 0 }],
      conveyorSpeed: 0,
      finishLineX: null,
      gateZoneY: 30,
      staticObstacles: [
        // Shelf holding upper-left orbs safely above the lower half
        {
          id: 1,
          kind: 'wall',
          points: [
            { x: 0, y: 16 },
            { x: 26, y: 16 },
            { x: 26, y: 18 },
            { x: 0, y: 18 },
          ],
        },
        // Right lip on shelf so upper-left orbs stay trapped near left edge
        {
          id: 2,
          kind: 'wall',
          points: [
            { x: 24, y: 2 },
            { x: 26, y: 2 },
            { x: 26, y: 18 },
            { x: 24, y: 18 },
          ],
        },
      ],
      spinners: [],
      pistons: [],
      boostPads: [],
      conveyorBelts: [],
      sawblades: [],
      windZones: [],
      closingWalls: [],
    };

    // Start in 'auto' (resolves to 'left' on horizontal stages), then live-switch to 'bottom' while paused
    const cfg = makeConfig(
      ['rising-lava'],
      {
        count: 20,
        seed: 777,
        appendages: { legged: false, miniWheel: false, wings: false },
        customStage: horizontalSerpentineStage,
      },
      {
        'rising-lava': {
          baseSpeed: 6.0,
          onsetTime: 0,
          direction: encodeLavaDirectionSetting('auto'),
        },
      },
    );

    const eng = await SimulationEngine.create(buildProceduralTrack, cfg, new RuleRegistry());
    expect(eng.arena.orientation).toBe('horizontal');
    expect(eng.hazards.lavaDirection).toBe('left');

    // Live switch to bottom-up ('bottom') BEFORE stepping -> updates immediately via onConfigSync
    const bottomUpRules = cfg.rules.map((r) =>
      r.id === 'rising-lava'
        ? { ...r, params: { ...r.params, direction: encodeLavaDirectionSetting('bottom') } }
        : r,
    );
    eng.syncRules(bottomUpRules);
    expect(eng.hazards.lavaDirection).toBe('bottom');

    const eliminatedByLava: number[] = [];
    eng.events.on('eliminated', (ev) => {
      if (ev.reason === 'Lava') eliminatedByLava.push(ev.entityId);
    });

    // Advance 4s: lava rises from 61.5m upward (~13m rise to ~48m), eliminating floor orbs
    // while leaving upper-left orbs (y < 16, x < 24) completely untouched!
    eng.fastForwardTo(4.0);
    expect(eng.hazards.lavaActive).toBe(true);
    expect(eng.hazards.lavaDirection).toBe('bottom');
    expect(eng.hazards.lavaY).not.toBeNull();
    expect(eng.hazards.lavaFront).toBe(eng.hazards.lavaY);
    const lavaYAt4s = eng.hazards.lavaY as number;
    expect(lavaYAt4s).toBeLessThan(eng.arena.bounds.maxY);
    expect(lavaYAt4s).toBeGreaterThan(35); // Has not yet reached the left-side finish gate at y = 30

    // Floor orbs were eliminated by rising lava, while upper-left orbs survived
    expect(eliminatedByLava.length).toBeGreaterThan(0);
    const upperLeftAlive = eng.entities.filter((e) => e.alive && e.x < 24 && e.y < 16);
    expect(upperLeftAlive.length).toBeGreaterThan(0);
    eng.dispose();
  });

  it('Black Hole (drift & custom anchorX/anchorY) and Gravity Flip operate cleanly on horizontal Hydraulic Crusher', async () => {
    // 1. Custom anchorX/anchorY & safe finishLineX clamp on horizontal 108m x 19m corridor
    const bhCfg = makeConfig(
      ['blackHole'],
      {
        count: 24,
        seed: 555,
        presetId: 'hydraulic-crusher',
        appendages: { legged: false, miniWheel: false, wings: false },
      },
      {
        blackHole: {
          onsetTime: 0,
          pullRadius: 240,
          pullStrength: 1.5,
          coreRadius: 30,
          mode: encodeBlackHoleMode('slingshot'),
          drift: 0,
          anchorX: 0.25,
          anchorY: 0.35,
        },
      },
    );
    const bhEng = await SimulationEngine.create(buildProceduralTrack, bhCfg, new RuleRegistry());
    bhEng.fastForwardTo(2.0);
    const bh = bhEng.blackHole;
    expect(bh?.active).toBe(true);
    const finishX = bhEng.arena.finishLineX ?? bhEng.arena.bounds.maxX;
    // anchorX = 0.25 -> ~25m inside [0, 100m]
    expect(bh?.x ?? 0).toBeCloseTo(finishX * 0.25, 1);
    expect(bh?.x ?? 0).toBeLessThan(finishX);

    // Switch live to drift: true -> never crosses finishLineX and stays strictly finite
    bhEng.syncRules(
      bhCfg.rules.map((r) =>
        r.id === 'blackHole' ? { ...r, params: { ...r.params, drift: 1 } } : r,
      ),
    );
    bhEng.fastForwardTo(6.0);
    expect(Number.isFinite(bhEng.blackHole?.x)).toBe(true);
    expect(Number.isFinite(bhEng.blackHole?.y)).toBe(true);
    expect(bhEng.blackHole?.x ?? 999).toBeLessThan(finishX);
    bhEng.dispose();

    // 2. Guardrail #4: extreme coreRadius on narrow 4m-tall corridor falls back cleanly to midY (zero NaN/inversion)
    const narrowArena = ({ world, rapier }: Parameters<typeof buildProceduralTrack>[0]) => {
      world.createCollider(rapier.ColliderDesc.cuboid(10, 0.2).setTranslation(10, 4.2));
      return {
        presetId: 'hydraulic-crusher' as const,
        label: 'Narrow',
        orientation: 'horizontal' as const,
        conveyorSpeed: 0,
        finishLineX: 18,
        bounds: { minX: 0, minY: 0, maxX: 20, maxY: 4 },
        spawn: { minX: 2, minY: 1, maxX: 8, maxY: 3 },
        gateZoneY: 2,
        statics: [],
        kinematics: [],
        pistons: [],
        boostPads: [],
        conveyorBelts: [],
        spawnZones: [],
        finishGates: [],
        sawblades: [],
        windZones: [],
        closingWalls: [],
        preStep() {},
      };
    };
    const narrowCfg = makeConfig(
      ['blackHole'],
      { count: 10, appendages: { legged: false, miniWheel: false, wings: false } },
      {
        blackHole: {
          onsetTime: 0,
          pullRadius: 200,
          pullStrength: 1.5,
          coreRadius: 56, // 1.4m + 1.5m margin = 2.9m > halfHeight (2.0m) -> safeSpanY = 0
          mode: encodeBlackHoleMode('slingshot'),
          drift: 0,
          anchorX: 0.9,
          anchorY: 0.9,
        },
      },
    );
    const narrowEng = await SimulationEngine.create(narrowArena, narrowCfg, new RuleRegistry());
    narrowEng.fastForwardTo(1.0);
    expect(narrowEng.blackHole?.y).toBeCloseTo(2.0, 4);
    expect(Number.isFinite(narrowEng.blackHole?.x)).toBe(true);
    narrowEng.dispose();

    // 3. Gravity Flip on horizontal Hydraulic Crusher cleanly lifts orbs off the floor toward ceiling
    const gfCfg = makeConfig(
      ['gravityFlip'],
      {
        count: 24,
        seed: 2025,
        presetId: 'hydraulic-crusher',
        appendages: { legged: false, miniWheel: false, wings: false },
      },
      {
        gravityFlip: {
          onsetTime: 2,
          intervalSec: 10,
          flipDurationSec: 3,
          warningSec: 1,
          flipStrength: 1.2,
        },
      },
    );
    const gfEng = await SimulationEngine.create(buildProceduralTrack, gfCfg, new RuleRegistry());
    gfEng.fastForwardTo(1.8);
    const aliveBefore = gfEng.entities.filter((e) => e.alive);
    const avgYBefore = aliveBefore.reduce((s, e) => s + e.y, 0) / Math.max(1, aliveBefore.length);

    gfEng.fastForwardTo(3.4);
    expect(gfEng.gravityFlip?.phase).toBe('flipped');
    const aliveDuring = gfEng.entities.filter((e) => e.alive);
    const avgYDuring = aliveDuring.reduce((s, e) => s + e.y, 0) / Math.max(1, aliveDuring.length);
    // Orbs cleanly lifted upward toward ceiling (y=1m) from floor (~17m)
    expect(avgYDuring).toBeLessThan(avgYBefore - 4.0);

    // Restores cleanly back toward floor
    gfEng.fastForwardTo(6.8);
    expect(gfEng.gravityFlip?.phase).toBe('normal');
    const aliveAfter = gfEng.entities.filter((e) => e.alive);
    const avgYAfter = aliveAfter.reduce((s, e) => s + e.y, 0) / Math.max(1, aliveAfter.length);
    expect(avgYAfter).toBeGreaterThan(avgYDuring + 4.0);
    gfEng.dispose();
  });

  it('supports 4-wall Laser Sweeper mounts + live anchor invalidation, 3-way Gravity Shift (zero residual gravity.x), and horizontal Sudden Death Gate jaws', async () => {
    // 1. Laser Sweeper 4-wall mounts + distinct dualEmitter + live mountWall/anchorPos invalidation (Guardrail #3)
    const lsCfg = makeConfig(
      ['laserSweeper'],
      {
        count: 20,
        seed: 808,
        presetId: 'hydraulic-crusher',
        appendages: { legged: false, miniWheel: false, wings: false },
      },
      {
        laserSweeper: {
          onsetTime: 0,
          intervalSec: 10,
          chargeSec: 1.0,
          sweepDurationSec: 5.0,
          beamWidth: 14,
          mode: encodeLaserSweeperMode('deflect'),
          dualEmitter: 1,
          mountWall: encodeLaserMountSetting('bottom'),
          anchorPos: 0.4,
        },
      },
    );
    const lsEng = await SimulationEngine.create(buildProceduralTrack, lsCfg, new RuleRegistry());
    lsEng.stepFixed();
    const bBot = lsEng.laserSweeper?.beams ?? [];
    expect(bBot.length).toBe(2);
    // Mounted on floor (`maxY`), distinct non-overlapping X positions
    expect(bBot[0]?.originY).toBeCloseTo(lsEng.arena.bounds.maxY, 4);
    expect(bBot[1]?.originY).toBeCloseTo(lsEng.arena.bounds.maxY, 4);
    expect(Math.abs((bBot[1]?.originX ?? 0) - (bBot[0]?.originX ?? 0))).toBeGreaterThanOrEqual(4);

    // Live switch to 'right' wall + anchorPos 0.5 -> immediately invalidates locked anchor
    lsEng.syncRules(
      lsCfg.rules.map((r) =>
        r.id === 'laserSweeper'
          ? {
              ...r,
              params: {
                ...r.params,
                mountWall: encodeLaserMountSetting('right'),
                anchorPos: 0.5,
              },
            }
          : r,
      ),
    );
    lsEng.stepFixed();
    const bRight = lsEng.laserSweeper?.beams ?? [];
    expect(bRight.length).toBe(2);
    expect(bRight[0]?.originX).toBeCloseTo(lsEng.arena.bounds.maxX, 4);
    expect(bRight[1]?.originX).toBeCloseTo(lsEng.arena.bounds.minX, 4);

    // Live switch to 'top' wall + anchorPos 0.85 -> distinct clamped dual emitter
    lsEng.syncRules(
      lsCfg.rules.map((r) =>
        r.id === 'laserSweeper'
          ? {
              ...r,
              params: {
                ...r.params,
                mountWall: encodeLaserMountSetting('top'),
                anchorPos: 0.85,
              },
            }
          : r,
      ),
    );
    lsEng.stepFixed();
    const bTop = lsEng.laserSweeper?.beams ?? [];
    expect(bTop[0]?.originY).toBeCloseTo(lsEng.arena.bounds.minY, 4);
    expect(Math.abs((bTop[1]?.originX ?? 0) - (bTop[0]?.originX ?? 0))).toBeGreaterThanOrEqual(4);
    lsEng.dispose();

    // 2. Gravity Flip 3-way shift ('left' -> live switch 'right' -> disable/reset restores gravity.x === 0) (Guardrail #4)
    const gfCfg = makeConfig(
      ['gravityFlip'],
      {
        count: 16,
        seed: 909,
        gravity: 12.0,
        presetId: 'gravity-chamber',
        appendages: { legged: false, miniWheel: false, wings: false },
      },
      {
        gravityFlip: {
          onsetTime: 1,
          intervalSec: 10,
          flipDurationSec: 4,
          warningSec: 1,
          flipStrength: 1.0,
          shiftDir: encodeGravityShiftDir('left'),
        },
      },
    );
    const gfEng = await SimulationEngine.create(buildProceduralTrack, gfCfg, new RuleRegistry());
    const shiftBanners: string[] = [];
    gfEng.events.on('stageChanged', (ev) => shiftBanners.push(ev.label));

    gfEng.fastForwardTo(1.5);
    expect(gfEng.gravityFlip?.phase).toBe('flipped');
    expect(gfEng.activeWorldGravityX).toBeCloseTo(-12.0, 4);
    expect(gfEng.activeWorldGravityY).toBeCloseTo(3.0, 4);
    expect(shiftBanners).toContain('GRAVITY SHIFT: LEFT');

    // Live switch to 'right' during active flip immediately flips gravity.x to +12.0
    gfEng.syncRules(
      gfCfg.rules.map((r) =>
        r.id === 'gravityFlip'
          ? { ...r, params: { ...r.params, shiftDir: encodeGravityShiftDir('right') } }
          : r,
      ),
    );
    expect(gfEng.activeWorldGravityX).toBeCloseTo(12.0, 4);
    expect(gfEng.activeWorldGravityY).toBeCloseTo(3.0, 4);

    // Live toggle OFF immediately restores { x: 0, y: 12.0 } (zero residual gravity.x)
    gfEng.syncRules(
      gfCfg.rules.map((r) => (r.id === 'gravityFlip' ? { ...r, enabled: false } : r)),
    );
    expect(gfEng.activeWorldGravityX).toBe(0);
    expect(gfEng.activeWorldGravityY).toBeCloseTo(12.0, 4);

    // Reset restores { x: 0, y: 12.0 } cleanly
    gfEng.reset(gfCfg);
    expect(gfEng.activeWorldGravityX).toBe(0);
    expect(gfEng.activeWorldGravityY).toBeCloseTo(12.0, 4);
    gfEng.dispose();

    // 3. Horizontal Sudden Death Gate mounts vertical ceiling/floor jaws in a clear inter-piston bay (Guardrail #2)
    const gateCfg = makeConfig(
      ['sudden-death-gate'],
      {
        count: 20,
        seed: 707,
        presetId: 'hydraulic-crusher',
        appendages: { legged: false, miniWheel: false, wings: false },
      },
      {
        'sudden-death-gate': {
          triggerTime: 30,
          closeDuration: 5,
        },
      },
    );
    const gateEng = await SimulationEngine.create(buildProceduralTrack, gateCfg, new RuleRegistry());
    gateEng.fastForwardTo(32.5);
    const gate = gateEng.hazards.suddenDeathGate;
    expect(gate?.active).toBe(true);
    expect(gate?.progress ?? 0).toBeGreaterThan(0.4);
    const gateCenterX = (gate?.leftWall.x ?? 0) + (gate?.leftWall.width ?? 0) * 0.5;
    // Top jaw (`leftWall`) is strictly above bottom jaw (`rightWall`) at the exact same X
    expect(gate?.leftWall.x).toBeCloseTo(gate?.rightWall.x ?? -1, 4);
    expect((gate?.leftWall.y ?? 99) < (gate?.rightWall.y ?? -99)).toBe(true);
    // Clear of every hydraulic press head footprint
    for (const p of gateEng.pistons) {
      expect(Math.abs(gateCenterX - p.x)).toBeGreaterThanOrEqual(p.width * 0.5 + 1.0);
    }
    gateEng.dispose();
  });

  it('SawbladesRule handles stationary & patrolling kinematics, non-lethal deploying telegraph, sawblade elimination, onsetTime === 0, wall/spawn clearance, and live count shrink', async () => {
    // 1. Pure lifecycle evaluator (including onsetTime === 0 edge case)
    expect(evaluateSawbladeState(0, 4)).toBe('inactive');
    expect(evaluateSawbladeState(3.19, 4)).toBe('inactive');
    expect(evaluateSawbladeState(3.2, 4)).toBe('deploying');
    expect(evaluateSawbladeState(3.95, 4)).toBe('deploying');
    expect(evaluateSawbladeState(4.0, 4)).toBe('active');
    expect(evaluateSawbladeState(0, 0)).toBe('active');

    // 2. Stationary sawblade (patrolSpeed = 0): stays fixed on-axis while spinning continuously
    const staticSaw: SawbladeObstacle = {
      id: 1,
      kind: 'sawblade',
      originX: 12,
      originY: 20,
      axisX: 0,
      axisY: 0,
      travel: 0,
      patrolSpeed: 0,
      phaseOffset: 0.5,
      radius: 0.8,
      spinRadPerSec: 14,
      x: 12,
      y: 20,
      prevX: 12,
      prevY: 20,
      angle: 0.5,
      prevAngle: 0.5,
      state: 'active',
    };
    stepSawbladePose(staticSaw, 0, true);
    expect(staticSaw.x).toBe(12);
    expect(staticSaw.y).toBe(20);
    expect(staticSaw.prevAngle).toBeCloseTo(0.5, 6);
    stepSawbladePose(staticSaw, 1.0, false);
    expect(staticSaw.x).toBe(12);
    expect(staticSaw.y).toBe(20);
    expect(staticSaw.angle).toBeCloseTo(14.5, 5);

    // 3. Deploying telegraph is non-lethal; active state eliminates orbs with reason === 'sawblade'
    //    and triggers panic eyes near deploying/active sawblades.
    const elimCfg = makeConfig(
      ['sawblades'],
      {
        count: 60,
        seed: 5511,
        presetId: 'gravity-chamber',
        appendages: { legged: false, miniWheel: false, wings: false },
      },
      {
        sawblades: {
          count: 4,
          onsetTime: 2,
          radiusPx: 44,
          patrolSpeed: 2.0,
          railSpan: 0.6,
          orientation: encodeSawbladeOrientation('auto'),
        },
      },
    );
    const eng = await SimulationEngine.create(buildProceduralTrack, elimCfg, new RuleRegistry());
    let deployEvents = 0;
    const banners: string[] = [];
    const sawElims: string[] = [];
    eng.events.on('sawbladeDeploy', () => {
      deployEvents += 1;
    });
    eng.events.on('stageChanged', (ev) => banners.push(ev.label));
    eng.events.on('eliminated', (ev) => {
      if (ev.reason === 'sawblade') sawElims.push(ev.name);
    });

    // At t = 1.0s -> inactive, zero eliminations
    eng.fastForwardTo(1.0);
    expect(eng.sawblades).toHaveLength(4);
    expect(eng.sawblades.every((s) => s.state === 'inactive')).toBe(true);
    expect(sawElims).toHaveLength(0);

    // At t = 1.6s -> deploying telegraph (non-lethal!)
    eng.fastForwardTo(1.6);
    expect(eng.sawblades.every((s) => s.state === 'deploying')).toBe(true);
    expect(sawElims).toHaveLength(0);
    expect(deployEvents).toBe(0);

    // Advance past onsetTime = 2.0s -> active, sawbladeDeploy fires once, orbs get shredded
    eng.fastForwardTo(7.5);
    expect(eng.sawblades.every((s) => s.state === 'active')).toBe(true);
    expect(deployEvents).toBe(1);
    expect(banners).toContain('SAWBLADES DEPLOYED');
    expect(sawElims.length).toBeGreaterThan(0);

    // Guardrail #5: shrinking count live immediately shrinks unified engine.sawblades
    eng.syncRules(
      elimCfg.rules.map((r) =>
        r.id === 'sawblades' ? { ...r, params: { ...r.params, count: 2 } } : r,
      ),
    );
    expect(eng.sawblades).toHaveLength(2);
    eng.dispose();

    // 4. Guardrail #3: onsetTime === 0 fires sawbladeDeploy cleanly once on first step,
    //    and all rails stay strictly clear of spawn & walls across vertical + horizontal arenas
    for (const presetId of ['abyssal-plunge', 'gravity-chamber', 'hydraulic-crusher'] as const) {
      for (const orient of ['auto', 'horizontal', 'vertical'] as const) {
        const cfg = makeConfig(
          ['sawblades'],
          {
            count: 20,
            seed: 404,
            presetId,
            appendages: { legged: false, miniWheel: false, wings: false },
          },
          {
            sawblades: {
              count: 6,
              onsetTime: 0,
              radiusPx: 52, // max size (1.3m)
              patrolSpeed: 1.8,
              railSpan: 0.8, // max rail span
              orientation: encodeSawbladeOrientation(orient),
            },
          },
        );
        const testEng = await SimulationEngine.create(buildProceduralTrack, cfg, new RuleRegistry());
        let deploys = 0;
        testEng.events.on('sawbladeDeploy', () => {
          deploys += 1;
        });
        testEng.stepFixed();
        testEng.stepFixed();
        expect(deploys).toBe(1);
        expect(testEng.sawblades).toHaveLength(6);

        const b = testEng.arena.bounds;
        const sp = testEng.arena.spawn;
        for (const saw of testEng.sawblades) {
          const endX = saw.originX + saw.axisX * saw.travel;
          const endY = saw.originY + saw.axisY * saw.travel;
          const minMargin = saw.radius + 0.5 - 1e-4;
          for (const [px, py] of [
            [saw.originX, saw.originY],
            [endX, endY],
          ] as const) {
            expect(px).toBeGreaterThanOrEqual(b.minX + minMargin);
            expect(px).toBeLessThanOrEqual(b.maxX - minMargin);
            expect(py).toBeGreaterThanOrEqual(b.minY + minMargin);
            expect(py).toBeLessThanOrEqual(b.maxY - minMargin);
            // Strictly outside spawn chamber
            const insideSpawn =
              px >= sp.minX && px <= sp.maxX && py >= sp.minY && py <= sp.maxY;
            expect(insideSpawn).toBe(false);
          }
        }
        testEng.dispose();
      }
    }
  });

  it('WindZonesRule handles steady & pulsing intensity (mounted OFF troughs), onsetTime === 0, oriented-box deflection & velocity sync, <=30 m/s clamp, wall/gantry/spawn clearance, and non-lethal rule status', async () => {
    // 1. Pure intensity evaluator: pre-onset hidden, onsetTime === 0 smooth ramp, pulsing OFF trough stays deployed
    const steadyZone = { pulseIntervalSec: 0, dutyCycle: 1, phaseOffset: 0 };
    expect(evaluateWindZoneIntensity(steadyZone, 1.5, 2.0)).toEqual({ deployed: false, intensity: 0 });
    expect(evaluateWindZoneIntensity(steadyZone, 2.175, 2.0).deployed).toBe(true);
    expect(evaluateWindZoneIntensity(steadyZone, 2.175, 2.0).intensity).toBeCloseTo(0.5, 4);
    expect(evaluateWindZoneIntensity(steadyZone, 3.0, 2.0)).toEqual({ deployed: true, intensity: 1 });

    // Guardrail #4: onsetTime === 0 ramps smoothly from t = 0
    expect(evaluateWindZoneIntensity(steadyZone, 0, 0)).toEqual({ deployed: true, intensity: 0 });
    expect(evaluateWindZoneIntensity(steadyZone, 0.175, 0).deployed).toBe(true);
    expect(evaluateWindZoneIntensity(steadyZone, 0.175, 0).intensity).toBeCloseTo(0.5, 4);
    expect(evaluateWindZoneIntensity(steadyZone, 0.6, 0)).toEqual({ deployed: true, intensity: 1 });

    // Guardrail #1: pulsing OFF trough (cyc >= period * dutyCycle = 2.4s) stays deployed === true with intensity === 0
    const pulsingZone = { pulseIntervalSec: 4.0, dutyCycle: 0.6, phaseOffset: 0 };
    const pulseOn = evaluateWindZoneIntensity(pulsingZone, 2.8, 2.0);
    expect(pulseOn.deployed).toBe(true);
    expect(pulseOn.intensity).toBeGreaterThan(0.5);
    const pulseOff = evaluateWindZoneIntensity(pulsingZone, 5.2, 2.0); // elapsed = 3.2s >= 2.4s (OFF trough)
    expect(pulseOff).toEqual({ deployed: true, intensity: 0 });

    // 2. Non-lethal utility rule: hasEliminationRule() stays false when only windZones is enabled
    const windOnlyCfg = makeConfig(
      ['windZones'],
      { count: 16, presetId: 'gravity-chamber', appendages: { legged: false, miniWheel: false, wings: false } },
      { windZones: { count: 3, onsetTime: 0, strength: 24, pulseSec: 0, jetSpan: 0.5, direction: 0 } },
    );
    const windReg = new RuleRegistry();
    const windOnlyEng = await SimulationEngine.create(buildProceduralTrack, windOnlyCfg, windReg);
    expect(windReg.hasEliminationRule()).toBe(false);
    expect(windOnlyEng.windZones).toHaveLength(3);

    // Live count shrink immediately updates engine.windZones
    windOnlyEng.syncRules(
      windOnlyCfg.rules.map((r) =>
        r.id === 'windZones' ? { ...r, params: { ...r.params, count: 1 } } : r,
      ),
    );
    expect(windOnlyEng.windZones).toHaveLength(1);
    windOnlyEng.dispose();

    // 3. Guardrail #2: Oriented-box deflection, immediate e.vx/e.vy/e.speed sync, <= 30 m/s clamp & 30-tick cooldown
    const testWindArena = ({ world, rapier }: Parameters<typeof buildProceduralTrack>[0]) => {
      const fixed = world.createRigidBody(rapier.RigidBodyDesc.fixed());
      world.createCollider(rapier.ColliderDesc.cuboid(12, 1).setTranslation(12, 13), fixed);
      world.createCollider(rapier.ColliderDesc.cuboid(12, 1).setTranslation(12, -1), fixed);
      world.createCollider(rapier.ColliderDesc.cuboid(1, 8).setTranslation(-1, 6), fixed);
      world.createCollider(rapier.ColliderDesc.cuboid(1, 8).setTranslation(25, 6), fixed);
      return {
        presetId: 'abyssal-plunge' as const,
        label: 'Wind Test Box',
        orientation: 'vertical' as const,
        conveyorSpeed: 0,
        finishLineX: null,
        bounds: { minX: 0, minY: 0, maxX: 24, maxY: 12 },
        spawn: { minX: 6, minY: 4, maxX: 18, maxY: 8 },
        gateZoneY: 6,
        statics: [],
        kinematics: [],
        pistons: [],
        boostPads: [],
        conveyorBelts: [],
        spawnZones: [],
        finishGates: [],
        sawblades: [],
        windZones: [
          {
            id: 1,
            kind: 'windZone' as const,
            x: 12,
            y: 6,
            width: 16,
            height: 8,
            dirX: 1,
            dirY: 0,
            angle: 0,
            accel: 35,
            pulseIntervalSec: 0,
            dutyCycle: 1,
            phaseOffset: 0,
            deployed: true,
            intensity: 1,
          },
        ],
        closingWalls: [],
        preStep() {},
      };
    };

    const gustCfg = makeConfig([], {
      count: 16,
      gravity: 0,
      appendages: { legged: false, miniWheel: false, wings: false },
    });
    const gustEng = await SimulationEngine.create(testWindArena, gustCfg, new RuleRegistry());
    const gustHits = new Map<number, number[]>();
    gustEng.events.on('windGustHit', (ev) => {
      const arr = gustHits.get(ev.entityId) ?? [];
      arr.push(gustEng.tick);
      gustHits.set(ev.entityId, arr);
    });

    // Step 120 ticks (2s): orbs accelerate along +X, stay <= 30 m/s, zero NaN, e.speed matches hypot(vx, vy)
    gustEng.stepFixedBatch(120);
    expect(gustHits.size).toBeGreaterThan(0);
    let movedRightCount = 0;
    for (const e of gustEng.entities) {
      expect(Number.isFinite(e.x)).toBe(true);
      expect(Number.isFinite(e.y)).toBe(true);
      expect(Number.isFinite(e.vx)).toBe(true);
      expect(Number.isFinite(e.vy)).toBe(true);
      expect(e.speed).toBeCloseTo(Math.hypot(e.vx, e.vy), 4);
      expect(e.speed).toBeLessThanOrEqual(30.01);
      if (e.x > 16) movedRightCount += 1;
    }
    expect(movedRightCount).toBeGreaterThan(8);
    // Verify 30-tick per-(entity, zone) cooldown
    for (const ticks of gustHits.values()) {
      for (let i = 1; i < ticks.length; i++) {
        expect((ticks[i] as number) - (ticks[i - 1] as number)).toBeGreaterThanOrEqual(30);
      }
    }
    gustEng.dispose();

    // 4. Guardrail #4: Wall, gantry & spawn clearance across all 5 directions, count 1–6 & jetSpan 0.25–0.75
    const dirs = ['auto', 'up', 'left', 'right', 'down'] as const;
    for (const presetId of ['abyssal-plunge', 'gravity-chamber', 'hydraulic-crusher'] as const) {
      for (const dir of dirs) {
        for (const [count, jetSpan] of [
          [1, 0.25],
          [6, 0.75],
        ] as const) {
          const cfg = makeConfig(
            ['windZones'],
            {
              count: 12,
              seed: 404,
              presetId,
              appendages: { legged: false, miniWheel: false, wings: false },
            },
            {
              windZones: {
                count,
                onsetTime: 0,
                strength: 24,
                pulseSec: 3.0,
                jetSpan,
                direction: encodeWindDirection(dir),
              },
            },
          );
          const eng = await SimulationEngine.create(buildProceduralTrack, cfg, new RuleRegistry());
          eng.stepFixed();
          expect(eng.windZones).toHaveLength(count);

          const b = eng.arena.bounds;
          const sp = eng.arena.spawn;
          for (const z of eng.windZones) {
            expect(Math.hypot(z.dirX, z.dirY)).toBeCloseTo(1, 5);
            expect(z.deployed).toBe(true);
            // Verify explicit direction matches requested unit vector
            if (dir === 'up') {
              expect(z.dirX).toBe(0);
              expect(z.dirY).toBe(-1);
            } else if (dir === 'down') {
              expect(z.dirX).toBe(0);
              expect(z.dirY).toBe(1);
            } else if (dir === 'left') {
              expect(z.dirX).toBe(-1);
              expect(z.dirY).toBe(0);
            } else if (dir === 'right') {
              expect(z.dirX).toBe(1);
              expect(z.dirY).toBe(0);
            }

            // World AABB half-extents of the oriented box (WIND_WALL_MARGIN_M = 0.35m)
            const halfX = Math.abs(z.dirX) * z.width * 0.5 + Math.abs(z.dirY) * z.height * 0.5;
            const halfY = Math.abs(z.dirY) * z.width * 0.5 + Math.abs(z.dirX) * z.height * 0.5;
            expect(z.x - halfX).toBeGreaterThanOrEqual(b.minX + 0.35 - 1e-3);
            expect(z.x + halfX).toBeLessThanOrEqual(b.maxX - 0.35 + 1e-3);
            expect(z.y - halfY).toBeGreaterThanOrEqual(b.minY + 0.35 - 1e-3);
            expect(z.y + halfY).toBeLessThanOrEqual(b.maxY - 0.35 + 1e-3);

            // Strictly clear of arena.spawn AABB
            const overlapsSpawn =
              z.x + halfX > sp.minX + 1e-3 &&
              z.x - halfX < sp.maxX - 1e-3 &&
              z.y + halfY > sp.minY + 1e-3 &&
              z.y - halfY < sp.maxY - 1e-3;
            expect(overlapsSpawn).toBe(false);
          }
          eng.dispose();
        }
      }
    }
  });

  it('ClosingWallsRule handles warning/closing/holding lifecycle, Auto/H/V/Box axes, Crush & Spiked elimination reasons, zero wall inversion/tunneling, and zero-impulse live toggle/axis switch', async () => {
    // 1. Pure lifecycle evaluator (including onsetTime === 0)
    expect(evaluateClosingWallStep(0, 4, 2, 10)).toEqual({ state: 'inactive', travel: 0 });
    expect(evaluateClosingWallStep(2.7, 4, 2, 10)).toEqual({ state: 'inactive', travel: 0 });
    expect(evaluateClosingWallStep(2.9, 4, 2, 10)).toEqual({ state: 'warning', travel: 0 });
    expect(evaluateClosingWallStep(6.0, 4, 2, 10)).toEqual({ state: 'closing', travel: 4 });
    expect(evaluateClosingWallStep(12.0, 4, 2, 10)).toEqual({ state: 'holding', travel: 10 });
    expect(evaluateClosingWallStep(0, 0, 2, 10)).toEqual({ state: 'closing', travel: 0 });

    // 2. Axis resolution: Auto -> H (2 walls) on vertical gravity-chamber, V (2 walls) on horizontal hydraulic-crusher, Box -> 4 walls
    const autoVertCfg = makeConfig(
      ['closingWalls'],
      { count: 16, presetId: 'gravity-chamber', appendages: { legged: false, miniWheel: false, wings: false } },
      { closingWalls: { onsetTime: 2, closeSpeedPx: 40, minGapRatio: 0.12, axis: encodeClosingWallAxis('auto'), mode: encodeClosingWallMode('crush') } },
    );
    const vEng = await SimulationEngine.create(buildProceduralTrack, autoVertCfg, new RuleRegistry());
    expect(vEng.closingWalls).toHaveLength(2);
    expect(vEng.closingWalls.every((w) => Math.abs(w.axisX) === 1 && w.axisY === 0)).toBe(true);
    // Live switch to 4-way Box -> 4 walls cleanly (Guardrail #1 zero-impulse setTranslation)
    vEng.syncRules(
      autoVertCfg.rules.map((r) =>
        r.id === 'closingWalls' ? { ...r, params: { ...r.params, axis: encodeClosingWallAxis('both') } } : r,
      ),
    );
    expect(vEng.closingWalls).toHaveLength(4);
    // Live toggle OFF -> immediately clears active walls
    vEng.syncRules(
      autoVertCfg.rules.map((r) => (r.id === 'closingWalls' ? { ...r, enabled: false } : r)),
    );
    expect(vEng.closingWalls).toHaveLength(0);
    vEng.dispose();

    const autoHorizCfg = makeConfig(
      ['closingWalls'],
      { count: 16, presetId: 'hydraulic-crusher', appendages: { legged: false, miniWheel: false, wings: false } },
      { closingWalls: { onsetTime: 2, closeSpeedPx: 40, minGapRatio: 0.12, axis: encodeClosingWallAxis('auto'), mode: encodeClosingWallMode('crush') } },
    );
    const hEng = await SimulationEngine.create(buildProceduralTrack, autoHorizCfg, new RuleRegistry());
    expect(hEng.closingWalls).toHaveLength(2);
    expect(hEng.closingWalls.every((w) => w.axisX === 0 && Math.abs(w.axisY) === 1)).toBe(true);
    hEng.dispose();

    // 3. Flush Crush mode (minGapRatio === 0) on vertical shaft: emits closingWallsEngaged once,
    //    eliminates orbs with reason === 'closingWall', never inverts walls past center, zero tunneling/NaN, crowns winner!
    const crushCfg = makeConfig(
      ['closingWalls'],
      { count: 30, seed: 303, presetId: 'gravity-chamber', appendages: { legged: false, miniWheel: false, wings: false } },
      {
        closingWalls: {
          onsetTime: 2,
          closeSpeedPx: 120, // 3.0 m/s
          minGapRatio: 0.0,
          axis: encodeClosingWallAxis('horizontal'),
          mode: encodeClosingWallMode('crush'),
        },
      },
    );
    const crushReg = new RuleRegistry();
    const crushEng = await SimulationEngine.create(buildProceduralTrack, crushCfg, crushReg);
    expect(crushReg.hasEliminationRule()).toBe(true);
    let engagedCount = 0;
    const banners: string[] = [];
    const crushReasons: string[] = [];
    crushEng.events.on('closingWallsEngaged', () => {
      engagedCount += 1;
    });
    crushEng.events.on('stageChanged', (ev) => banners.push(ev.label));
    crushEng.events.on('eliminated', (ev) => crushReasons.push(ev.reason));

    // Warning telegraph at t = 1.4s: walls sit flush at outer edge, 0 eliminations
    crushEng.fastForwardTo(1.4);
    expect(crushEng.closingWalls.every((w) => w.state === 'warning' && w.travel === 0)).toBe(true);
    expect(engagedCount).toBe(0);
    expect(crushReasons).toHaveLength(0);

    // Run until full closure & winner
    crushEng.fastForwardTo(12.0);
    expect(engagedCount).toBe(1);
    expect(banners).toContain('CLOSING WALLS ENGAGED');
    expect(crushReasons.length).toBeGreaterThanOrEqual(28);
    expect(crushReasons.every((r) => r === 'closingWall')).toBe(true);
    expect(crushEng.winner).not.toBeNull();

    // Guardrail #3: Left leading face never crosses Right leading face
    const leftW = crushEng.closingWalls.find((w) => w.axisX === 1);
    const rightW = crushEng.closingWalls.find((w) => w.axisX === -1);
    expect(leftW).toBeDefined();
    expect(rightW).toBeDefined();
    if (leftW && rightW) {
      expect(leftW.x + leftW.width * 0.5).toBeLessThanOrEqual(rightW.x - rightW.width * 0.5 + 1e-4);
    }
    for (const e of crushEng.entities) {
      expect(Number.isFinite(e.x)).toBe(true);
      expect(Number.isFinite(e.y)).toBe(true);
      if (e.alive) {
        expect(e.x).toBeGreaterThanOrEqual(crushEng.arena.bounds.minX - 0.15);
        expect(e.x).toBeLessThanOrEqual(crushEng.arena.bounds.maxX + 0.15);
      }
    }
    crushEng.dispose();

    // 4. Guardrail #4: Spiked mode emits distinct reason === 'closingWallSpiked' immediately on contact
    const spikedCfg = makeConfig(
      ['closingWalls'],
      { count: 30, seed: 404, presetId: 'gravity-chamber', appendages: { legged: false, miniWheel: false, wings: false } },
      {
        closingWalls: {
          onsetTime: 0,
          closeSpeedPx: 80,
          minGapRatio: 0.3,
          axis: encodeClosingWallAxis('horizontal'),
          mode: encodeClosingWallMode('spiked'),
        },
      },
    );
    const spikedEng = await SimulationEngine.create(buildProceduralTrack, spikedCfg, new RuleRegistry());
    const spikedReasons: string[] = [];
    spikedEng.events.on('eliminated', (ev) => spikedReasons.push(ev.reason));
    spikedEng.fastForwardTo(6.0);
    expect(spikedReasons.length).toBeGreaterThan(0);
    expect(spikedReasons.every((r) => r === 'closingWallSpiked')).toBe(true);
    spikedEng.dispose();
  });
});
