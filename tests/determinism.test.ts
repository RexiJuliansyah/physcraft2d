import { describe, expect, it } from 'vitest';
import { SimulationEngine } from '../src/engine/SimulationEngine';
import {
  DEFAULT_SIM_CONFIG,
  createDefaultRuleStack,
  encodeBlackHoleMode,
} from '../src/engine/constants';
import { buildProceduralTrack } from '../src/obstacles/ProceduralTrackGen';
import { RuleRegistry } from '../src/rules/RulePlugin';
import type { SimConfig } from '../src/engine/types';

// 2100 ticks = 35s simulated time (past 00:25 Lava Onset with all 4 rules + all 3 appendages active)
const TICKS = 2100;
const CONFIG: SimConfig = {
  ...DEFAULT_SIM_CONFIG,
  seed: 9421,
  count: 250,
  appendages: { legged: true, miniWheel: true, wings: true },
  rules: createDefaultRuleStack(),
};

interface Fingerprint {
  readonly tick: number;
  readonly states: readonly (readonly [
    number,
    number,
    number,
    number,
    boolean,
    boolean,
    number | null,
    readonly (readonly [number, number, number])[],
  ])[];
  readonly ranking: readonly number[];
  readonly names: readonly string[];
  readonly winnerId: number | null;
}

function fingerprint(engine: SimulationEngine): Fingerprint {
  return {
    tick: engine.tick,
    states: engine.entities.map(
      (e) =>
        [
          e.x,
          e.y,
          e.angle,
          e.radius,
          e.alive,
          e.infected,
          e.eliminatedAtTick,
          e.appendageParts.map((p) => [p.x, p.y, p.angle] as const),
        ] as const,
    ),
    ranking: [...engine.getRanking()],
    names: engine.entities.map((e) => `${e.name}|${e.colorHex}`),
    winnerId: engine.winner?.id ?? null,
  };
}

function runAtSpeed(engine: SimulationEngine, totalTicks: number, ticksPerFrame: number): void {
  let done = 0;
  while (done < totalTicks) {
    const batch = Math.min(ticksPerFrame, totalTicks - done);
    engine.stepFixedBatch(batch);
    done += batch;
  }
}

describe('determinism (AC-1) — Seed #9421, 250 creatures, all 3 appendages + all 4 rules active', () => {
  it('produces bit-identical orb + appendage positions, radii, infection, eliminations & rankings at 1x vs 8x and after reset', async () => {
    const a = await SimulationEngine.create(buildProceduralTrack, CONFIG, new RuleRegistry());
    const b = await SimulationEngine.create(buildProceduralTrack, CONFIG, new RuleRegistry());
    expect(a.entities).toHaveLength(250);

    const elimsA: number[] = [];
    const elimsB: number[] = [];
    a.events.on('eliminated', (ev) => elimsA.push(ev.entityId));
    b.events.on('eliminated', (ev) => elimsB.push(ev.entityId));

    runAtSpeed(a, TICKS, 1); // 1x
    runAtSpeed(b, TICKS, 8); // 8x
    const fa = fingerprint(a);
    const fb = fingerprint(b);

    expect(fa.tick).toBe(TICKS);
    expect(fb.tick).toBe(TICKS);
    expect(fb.names).toEqual(fa.names);
    expect(fb.ranking).toEqual(fa.ranking);
    expect(elimsB).toEqual(elimsA);
    for (let i = 0; i < fa.states.length; i++) {
      expect(fb.states[i]).toEqual(fa.states[i]);
    }

    // Reset same engine instance (frees WASM world + joints) and replay at 4x → identical.
    a.reset(CONFIG);
    expect(a.tick).toBe(0);
    runAtSpeed(a, TICKS, 4);
    const fc = fingerprint(a);
    expect(fc.ranking).toEqual(fa.ranking);
    for (let i = 0; i < fa.states.length; i++) {
      expect(fc.states[i]).toEqual(fa.states[i]);
    }

    a.dispose();
    b.dispose();
  });

  it('diverges for a different seed', async () => {
    const a = await SimulationEngine.create(buildProceduralTrack, CONFIG, new RuleRegistry());
    const c = await SimulationEngine.create(
      buildProceduralTrack,
      { ...CONFIG, seed: 1234 },
      new RuleRegistry(),
    );
    runAtSpeed(a, 180, 1);
    runAtSpeed(c, 180, 1);
    expect(fingerprint(c).states).not.toEqual(fingerprint(a).states);
    a.dispose();
    c.dispose();
  });

  it('paces Seed #9421 naturally with default Legged Marbles + all 4 rules and crowns a deterministic winner', async () => {
    const defaultCfg: SimConfig = {
      ...DEFAULT_SIM_CONFIG,
      seed: 9421,
      count: 250,
      rules: createDefaultRuleStack(),
    };
    const e = await SimulationEngine.create(buildProceduralTrack, defaultCfg, new RuleRegistry());
    e.fastForwardTo(180);

    expect(e.winner).not.toBeNull();
    expect(e.winner?.timeSec).toBeGreaterThan(25);
    expect(e.winner?.timeSec).toBeLessThanOrEqual(180);
    expect(e.aliveCount).toBeLessThanOrEqual(1);
    e.dispose();
  });

  it('produces bit-identical replay at 1x vs 8x with drifting BlackHoleRule in both slingshot and eventHorizon modes', async () => {
    for (const mode of ['slingshot', 'eventHorizon'] as const) {
      const bhCfg: SimConfig = {
        ...DEFAULT_SIM_CONFIG,
        seed: 9421,
        count: 120,
        appendages: { legged: true, miniWheel: false, wings: true },
        rules: createDefaultRuleStack().map((r) =>
          r.id === 'blackHole'
            ? {
                ...r,
                enabled: true,
                params: {
                  onsetTime: 2,
                  pullRadius: 320,
                  pullStrength: 2.6,
                  coreRadius: 36,
                  mode: encodeBlackHoleMode(mode),
                  drift: 1,
                },
              }
            : r,
        ),
      };

      const a = await SimulationEngine.create(buildProceduralTrack, bhCfg, new RuleRegistry());
      const b = await SimulationEngine.create(buildProceduralTrack, bhCfg, new RuleRegistry());

      const slingsA: number[] = [];
      const slingsB: number[] = [];
      a.events.on('blackHoleSlingshot', (ev) => slingsA.push(ev.entityId));
      b.events.on('blackHoleSlingshot', (ev) => slingsB.push(ev.entityId));

      runAtSpeed(a, 600, 1);
      runAtSpeed(b, 600, 8);

      expect(fingerprint(b)).toEqual(fingerprint(a));
      expect(b.blackHole).toEqual(a.blackHole);
      expect(slingsB).toEqual(slingsA);

      // Reset clears cooldowns & reproduces exact same replay
      a.reset(bhCfg);
      const slingsAfterReset: number[] = [];
      a.events.on('blackHoleSlingshot', (ev) => slingsAfterReset.push(ev.entityId));
      runAtSpeed(a, 600, 4);
      expect(fingerprint(a)).toEqual(fingerprint(b));
      expect(slingsAfterReset).toEqual(slingsB);

      a.dispose();
      b.dispose();
    }
  });

  it('produces bit-identical replay at 1x vs 8x with GravityFlip stacked alongside BlackHole and RisingLava', async () => {
    const stackedCfg: SimConfig = {
      ...DEFAULT_SIM_CONFIG,
      seed: 9421,
      count: 100,
      appendages: { legged: true, miniWheel: false, wings: true },
      rules: createDefaultRuleStack().map((r) => {
        if (r.id === 'rising-lava') {
          return { ...r, enabled: true, params: { baseSpeed: 4.5, onsetTime: 6 } };
        }
        if (r.id === 'blackHole') {
          return {
            ...r,
            enabled: true,
            params: {
              onsetTime: 3,
              pullRadius: 280,
              pullStrength: 2.0,
              coreRadius: 30,
              mode: encodeBlackHoleMode('slingshot'),
              drift: 1,
            },
          };
        }
        if (r.id === 'gravityFlip') {
          return {
            ...r,
            enabled: true,
            params: {
              onsetTime: 4,
              intervalSec: 10,
              flipDurationSec: 3.5,
              warningSec: 2,
              flipStrength: 1.1,
            },
          };
        }
        return r;
      }),
    };

    const a = await SimulationEngine.create(buildProceduralTrack, stackedCfg, new RuleRegistry());
    const b = await SimulationEngine.create(buildProceduralTrack, stackedCfg, new RuleRegistry());

    const phasesA: string[] = [];
    const phasesB: string[] = [];
    a.events.on('gravityFlipPhaseChanged', (ev) => phasesA.push(`${a.tick}:${ev.prevPhase}->${ev.phase}`));
    b.events.on('gravityFlipPhaseChanged', (ev) => phasesB.push(`${b.tick}:${ev.prevPhase}->${ev.phase}`));

    runAtSpeed(a, 720, 1); // 12s crosses warning -> flipped -> normal -> warning
    runAtSpeed(b, 720, 8);

    expect(phasesA.length).toBeGreaterThanOrEqual(3);
    expect(phasesB).toEqual(phasesA);
    expect(fingerprint(b)).toEqual(fingerprint(a));
    expect(b.gravityFlip).toEqual(a.gravityFlip);
    expect(b.activeWorldGravityY).toBe(a.activeWorldGravityY);

    a.dispose();
    b.dispose();
  });
});
