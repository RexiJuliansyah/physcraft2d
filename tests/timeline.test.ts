import { describe, expect, it } from 'vitest';
import { AutoDirectorCamera } from '../src/camera/AutoDirectorCamera';
import { SimulationEngine } from '../src/engine/SimulationEngine';
import {
  DEFAULT_CAMERA_CONFIG,
  DEFAULT_SIM_CONFIG,
  createDefaultRuleStack,
} from '../src/engine/constants';
import { buildProceduralTrack } from '../src/obstacles/ProceduralTrackGen';
import { RuleRegistry } from '../src/rules/RulePlugin';
import type { ObstaclePresetId, SimConfig } from '../src/engine/types';

describe('TimelineScheduler, Fast-Forward & Auto Slow-Mo Parity', () => {
  it('fastForwardTo and jumpToNextEvent match sequential stepping bit-for-bit', async () => {
    const cfg: SimConfig = {
      ...DEFAULT_SIM_CONFIG,
      count: 80,
      seed: 9421,
      rules: createDefaultRuleStack(),
    };
    const seq = await SimulationEngine.create(buildProceduralTrack, cfg, new RuleRegistry());
    const ff = await SimulationEngine.create(buildProceduralTrack, cfg, new RuleRegistry());

    const next = ff.jumpToNextEvent();
    expect(next?.id).toBe('lava-onset');
    expect(ff.simTime).toBeCloseTo(25, 2);

    // Step sequential engine to exact same tick count
    seq.stepFixedBatch(ff.tick);
    expect(ff.getRanking()).toEqual(seq.getRanking());
    for (let i = 0; i < ff.entities.length; i++) {
      expect(ff.entities[i]?.x).toBe(seq.entities[i]?.x);
      expect(ff.entities[i]?.y).toBe(seq.entities[i]?.y);
      expect(ff.entities[i]?.alive).toBe(seq.entities[i]?.alive);
    }

    seq.dispose();
    ff.dispose();
  });

  it('fastForwardTo terminates early when winnerFound triggers and respects maxTicks cap', async () => {
    const cfg: SimConfig = {
      ...DEFAULT_SIM_CONFIG,
      count: 20,
      seed: 9421,
      rules: createDefaultRuleStack().map((r) =>
        r.id === 'rising-lava' ? { ...r, params: { baseSpeed: 8.0, onsetTime: 0 } } : r,
      ),
    };
    const engine = await SimulationEngine.create(buildProceduralTrack, cfg, new RuleRegistry());

    // Cap test: maxTicks = 30 stops at exactly 30 ticks.
    const cappedSteps = engine.fastForwardTo(300, 30);
    expect(cappedSteps).toBe(30);
    expect(engine.tick).toBe(30);

    // Early termination on winner: target is 300s (18000 ticks), must stop well before.
    engine.fastForwardTo(300, 18_000);
    expect(engine.winner).not.toBeNull();
    expect(engine.simTime).toBeLessThan(120);
    engine.dispose();
  });

  it('Auto Slow-Mo ON vs OFF produces identical physics winners and elimination ticks', async () => {
    const cfg: SimConfig = {
      ...DEFAULT_SIM_CONFIG,
      count: 40,
      seed: 9421,
      rules: createDefaultRuleStack().map((r) =>
        r.id === 'rising-lava' ? { ...r, params: { baseSpeed: 7.0, onsetTime: 5 } } : r,
      ),
    };

    const runWithSlowMo = async (autoSlowMo: boolean) => {
      const engine = await SimulationEngine.create(buildProceduralTrack, cfg, new RuleRegistry());
      const camera = new AutoDirectorCamera();
      camera.setConfig({ ...DEFAULT_CAMERA_CONFIG, autoSlowMo });
      camera.reset(engine, 1920, 1080);

      let accum = 0;
      let slowMoFramesObserved = 0;
      let guard = 0;
      while (engine.winner === null && guard < 60_000) {
        guard += 1;
        camera.update(engine, 1920, 1080);
        if (camera.isSlowMoActive) {
          slowMoFramesObserved += 1;
          accum += 0.25;
          camera.tickVisualSlowMoFrame();
          if (accum >= 1 - 1e-6) {
            engine.stepFixed();
            accum = 0;
          }
        } else {
          engine.stepFixed();
        }
      }

      const result = {
        winner: engine.winner,
        elimTicks: engine.entities.map((e) => e.eliminatedAtTick),
        slowMoFramesObserved,
      };
      engine.dispose();
      return result;
    };

    const withSlowMo = await runWithSlowMo(true);
    const withoutSlowMo = await runWithSlowMo(false);

    expect(withSlowMo.slowMoFramesObserved).toBeGreaterThan(0);
    expect(withoutSlowMo.slowMoFramesObserved).toBe(0);
    expect(withSlowMo.winner).toEqual(withoutSlowMo.winner);
    expect(withSlowMo.elimTicks).toEqual(withoutSlowMo.elimTicks);
  });

  it('builds all 5 arena presets cleanly with closed bounds', async () => {
    const presets: ObstaclePresetId[] = [
      'abyssal-plunge',
      'spinner-gauntlet',
      'pinball-drop',
      'hydraulic-crusher',
      'gravity-chamber',
    ];
    for (const presetId of presets) {
      const engine = await SimulationEngine.create(
        buildProceduralTrack,
        {
          ...DEFAULT_SIM_CONFIG,
          count: 40,
          presetId,
          rules: createDefaultRuleStack().map((r) => ({ ...r, enabled: false })),
        },
        new RuleRegistry(),
      );
      engine.stepFixedBatch(300);
      const { bounds } = engine.arena;
      for (const e of engine.entities) {
        expect(e.y).toBeLessThanOrEqual(bounds.maxY + 0.05);
        expect(e.x).toBeGreaterThanOrEqual(bounds.minX - 0.05);
        expect(e.x).toBeLessThanOrEqual(bounds.maxX + 0.05);
      }
      engine.dispose();
    }
  });
});
