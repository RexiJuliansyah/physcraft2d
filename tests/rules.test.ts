import { describe, expect, it } from 'vitest';
import { SimulationEngine } from '../src/engine/SimulationEngine';
import {
  DEFAULT_SIM_CONFIG,
  PIXELS_PER_METER,
  createDefaultRuleEntry,
  createDefaultRuleStack,
  encodeBlackHoleMode,
} from '../src/engine/constants';
import { buildProceduralTrack } from '../src/obstacles/ProceduralTrackGen';
import { RuleRegistry } from '../src/rules/RulePlugin';
import type { RuleId, SimConfig } from '../src/engine/types';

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
    });
    expect(atZeroOnset.phase).toBe('flipped');
    expect(atZeroOnset.countdownSec).toBeCloseTo(3, 4);

    const shortOnset = evaluateGravityFlipCycle(0.2, {
      onsetTime: 1.0,
      intervalSec: 10,
      flipDurationSec: 3,
      warningSec: 2,
      flipStrength: 1.0,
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
});
