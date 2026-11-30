import { describe, expect, it } from 'vitest';
import { SimulationEngine } from '../src/engine/SimulationEngine';
import {
  DEFAULT_SIM_CONFIG,
  PIXELS_PER_METER,
  createDefaultRuleEntry,
  createDefaultRuleStack,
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
        bounds: { minX: 0, minY: 0, maxX: 24, maxY: 9 },
        spawn: { minX: 2, minY: 5, maxX: 22, maxY: 8.4 },
        gateZoneY: 4,
        statics: [],
        kinematics: [],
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

  it('stacks all 4 rules together without Rapier mutation panics and resolves cleanly', async () => {
    const cfg: SimConfig = {
      ...DEFAULT_SIM_CONFIG,
      count: 100,
      seed: 9421,
      rules: [
        { ...createDefaultRuleEntry('rising-lava'), params: { baseSpeed: 5.5, onsetTime: 10 } },
        createDefaultRuleEntry('infection'),
        createDefaultRuleEntry('size-growth'),
        { ...createDefaultRuleEntry('sudden-death-gate'), params: { triggerTime: 30, closeDuration: 10 } },
      ],
    };
    const engine = await SimulationEngine.create(buildProceduralTrack, cfg, new RuleRegistry());
    engine.fastForwardTo(140);
    expect(engine.winner).not.toBeNull();
    engine.dispose();
  });
});
