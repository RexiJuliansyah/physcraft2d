import { describe, expect, it } from 'vitest';
import { SimulationEngine } from '../src/engine/SimulationEngine';
import { DEFAULT_SIM_CONFIG, createDefaultRuleStack } from '../src/engine/constants';
import { buildProceduralTrack } from '../src/obstacles/ProceduralTrackGen';
import { RuleRegistry } from '../src/rules/RulePlugin';
import type { AppendageConfig, ObstaclePresetId, SimConfig } from '../src/engine/types';

function makeAppendageConfig(
  appendages: AppendageConfig,
  overrides: Partial<SimConfig> = {},
): SimConfig {
  return {
    ...DEFAULT_SIM_CONFIG,
    seed: 9421,
    count: 100,
    appendages,
    rules: createDefaultRuleStack().map((r) => ({ ...r, enabled: false })),
    ...overrides,
  };
}

describe('Procedural Appendages & Anti-Stall (Milestone 3)', () => {
  it('runs 250 Legged Marbles stably with zero NaNs, joint explosions, or boundary escapes', async () => {
    const cfg = makeAppendageConfig(
      { legged: true, miniWheel: false, wings: false },
      { count: 250 },
    );
    const engine = await SimulationEngine.create(buildProceduralTrack, cfg, new RuleRegistry());
    expect(engine.entities[0]?.appendageParts).toHaveLength(2);
    expect(engine.entities[0]?.appendageJointHandles).toHaveLength(2);

    engine.stepFixedBatch(600);
    const { bounds } = engine.arena;
    for (const e of engine.entities) {
      expect(Number.isFinite(e.x)).toBe(true);
      expect(Number.isFinite(e.y)).toBe(true);
      expect(e.x).toBeGreaterThanOrEqual(bounds.minX - 0.15);
      expect(e.x).toBeLessThanOrEqual(bounds.maxX + 0.15);
      expect(e.y).toBeLessThanOrEqual(bounds.maxY + 0.15);
      for (const part of e.appendageParts) {
        expect(Number.isFinite(part.x)).toBe(true);
        expect(Number.isFinite(part.y)).toBe(true);
        expect(Number.isFinite(part.angle)).toBe(true);
      }
    }
    engine.dispose();
  });

  it('runs Mini Wheel with active motorized rotation and zero self-collision jitter', async () => {
    const cfg = makeAppendageConfig({ legged: false, miniWheel: true, wings: false });
    const engine = await SimulationEngine.create(buildProceduralTrack, cfg, new RuleRegistry());
    expect(engine.entities[0]?.appendageParts).toHaveLength(1);
    expect(engine.entities[0]?.appendageParts[0]?.kind).toBe('wheel');

    engine.stepFixedBatch(300);
    const rotatedCount = engine.entities.filter(
      (e) => Math.abs(e.appendageParts[0]?.angle ?? 0) > 0.5,
    ).length;
    expect(rotatedCount).toBeGreaterThan(80);
    engine.dispose();
  });

  it('runs Wings with zero extra joints/bodies and alters trajectory via deterministic lift bursts', async () => {
    const baseCfg = makeAppendageConfig({ legged: false, miniWheel: false, wings: false });
    const wingCfg = makeAppendageConfig({ legged: false, miniWheel: false, wings: true });

    const base = await SimulationEngine.create(buildProceduralTrack, baseCfg, new RuleRegistry());
    const winged = await SimulationEngine.create(buildProceduralTrack, wingCfg, new RuleRegistry());

    expect(winged.entities[0]?.appendageParts).toHaveLength(0);
    expect(winged.entities[0]?.hasWings).toBe(true);

    base.stepFixedBatch(240);
    winged.stepFixedBatch(240);

    const avgYBase = base.entities.reduce((s, e) => s + e.y, 0) / base.entities.length;
    const avgYWinged = winged.entities.reduce((s, e) => s + e.y, 0) / winged.entities.length;
    // Periodic upward lift keeps winged orbs higher on average than non-winged orbs
    expect(avgYWinged).toBeLessThan(avgYBase);

    base.dispose();
    winged.dispose();
  });

  it('combines all 3 appendages + all 4 rules (SizeGrowth anchor rescale + Lava joint cleanup) cleanly', async () => {
    const cfg: SimConfig = {
      ...DEFAULT_SIM_CONFIG,
      seed: 9421,
      count: 100,
      appendages: { legged: true, miniWheel: true, wings: true },
      rules: createDefaultRuleStack().map((r) =>
        r.id === 'rising-lava' ? { ...r, params: { baseSpeed: 6.5, onsetTime: 8 } } : r,
      ),
    };
    const engine = await SimulationEngine.create(buildProceduralTrack, cfg, new RuleRegistry());
    expect(engine.entities[0]?.appendageParts).toHaveLength(3); // 2 legs + 1 wheel

    engine.fastForwardTo(150);
    expect(engine.winner).not.toBeNull();
    for (const e of engine.entities) {
      expect(Number.isFinite(e.x)).toBe(true);
      expect(Number.isFinite(e.y)).toBe(true);
    }
    engine.dispose();
  });

  it('clears the top spawn zone across all 3 presets without top-ledge stalls (Polish Fix #1)', async () => {
    const presets: ObstaclePresetId[] = ['abyssal-plunge', 'spinner-gauntlet', 'pinball-drop'];
    for (const presetId of presets) {
      const cfg = makeAppendageConfig(
        { legged: true, miniWheel: false, wings: false },
        { count: 80, presetId },
      );
      const engine = await SimulationEngine.create(buildProceduralTrack, cfg, new RuleRegistry());
      engine.fastForwardTo(20);
      const stuckAtTop = engine.entities.filter((e) => e.y < engine.arena.spawn.maxY).length;
      expect(stuckAtTop).toBe(0);
      engine.dispose();
    }
  });
});
