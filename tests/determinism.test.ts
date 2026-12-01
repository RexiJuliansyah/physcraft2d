import { describe, expect, it } from 'vitest';
import { SimulationEngine } from '../src/engine/SimulationEngine';
import {
  DEFAULT_SIM_CONFIG,
  createDefaultRuleStack,
  encodeBlackHoleMode,
} from '../src/engine/constants';
import {
  buildProceduralTrack,
  computePistonPhase01,
  evalCrusherProfile,
} from '../src/obstacles/ProceduralTrackGen';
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

  it('Horizontal Hydraulic Crusher has continuous crusher profile, zero floor tunneling, crushes orbs, crowns winner with zero extra rules, and is bit-identical (1x vs 8x) with stacked rules', async () => {
    // 1. Guardrail #1: evalCrusherProfile is strictly continuous across 1.0 -> 0.0 wrap & phase boundaries
    expect(Math.abs(evalCrusherProfile(0.999999) - evalCrusherProfile(0.0))).toBeLessThan(1e-4);
    expect(Math.abs(evalCrusherProfile(0.479999) - evalCrusherProfile(0.48))).toBeLessThan(1e-4);
    expect(Math.abs(evalCrusherProfile(0.619999) - evalCrusherProfile(0.62))).toBeLessThan(1e-4);
    expect(Math.abs(evalCrusherProfile(0.739999) - evalCrusherProfile(0.74))).toBeLessThan(1e-4);
    expect(Math.abs(evalCrusherProfile(0.879999) - evalCrusherProfile(0.88))).toBeLessThan(1e-4);
    expect(evalCrusherProfile(0.55)).toBe(0); // Top hold
    expect(evalCrusherProfile(0.8)).toBe(1); // Bottom crush dwell

    // 2. Check min (35px) and max (120px) Obstacle Spacing bounds, exact tick-0 pose, vertical slam & zero tunneling
    for (const spacingPx of [35, 120]) {
      const cfg: SimConfig = {
        ...DEFAULT_SIM_CONFIG,
        seed: 9421,
        count: 60,
        baseRadiusPx: 14,
        presetId: 'hydraulic-crusher',
        obstacleSpacingPx: spacingPx,
        appendages: { legged: false, miniWheel: false, wings: false },
        rules: createDefaultRuleStack().map((r) => ({ ...r, enabled: false })),
      };
      const eng = await SimulationEngine.create(buildProceduralTrack, cfg, new RuleRegistry());
      expect(eng.arena.orientation).toBe('horizontal');
      expect(eng.arena.conveyorSpeed).toBeGreaterThan(3.5);
      expect(eng.arena.finishLineX).not.toBeNull();
      expect(eng.pistons.length).toBeGreaterThanOrEqual(7);

      for (const p of eng.pistons) {
        expect(p.motionProfile).toBe('crusher');
        expect(p.crushesOrbs).toBe(true);
        expect(p.axisX).toBe(0);
        expect(p.axisY).toBe(1);
        const expectedPhase01 = computePistonPhase01(0, p.speedRadPerSec, p.phaseOffset);
        const expectedExt = evalCrusherProfile(expectedPhase01) * p.travel;
        expect(p.x).toBeCloseTo(p.originX, 5);
        expect(p.y).toBeCloseTo(p.originY + expectedExt, 5);
        expect(p.prevX).toBe(p.x);
        expect(p.prevY).toBe(p.y);
      }

      // Tick-1 vertical displacement must be continuous (no tick-1 teleport)
      const prevYs = eng.pistons.map((p) => p.y);
      eng.stepFixed();
      for (let i = 0; i < eng.pistons.length; i++) {
        const dy = Math.abs((eng.pistons[i]?.y ?? 0) - (prevYs[i] ?? 0));
        expect(dy).toBeLessThan(1.2);
      }

      let slamEvents = 0;
      let crushedCount = 0;
      eng.events.on('pistonSlam', () => {
        slamEvents += 1;
      });
      eng.events.on('eliminated', (ev) => {
        if (ev.reason === 'crushed') crushedCount += 1;
      });

      // Run up to 35s with zero extra elimination rules -> must slam, crush orbs, and crown winner cleanly!
      eng.fastForwardTo(35);
      expect(slamEvents).toBeGreaterThan(5);
      expect(crushedCount).toBeGreaterThan(0);
      expect(eng.winner).not.toBeNull();

      // Guardrail #2: zero NaN and zero floor/wall tunneling on all alive orbs
      const { bounds } = eng.arena;
      for (const e of eng.entities) {
        if (!e.alive) continue;
        expect(Number.isFinite(e.x)).toBe(true);
        expect(Number.isFinite(e.y)).toBe(true);
        expect(e.x).toBeGreaterThanOrEqual(bounds.minX - 0.15);
        expect(e.x).toBeLessThanOrEqual(bounds.maxX + 0.15);
        expect(e.y).toBeGreaterThanOrEqual(bounds.minY - 0.15);
        expect(e.y).toBeLessThanOrEqual(bounds.maxY + 0.15);
      }
      eng.dispose();
    }

    // 3. Guardrail #5: Full 1x vs 8x bit-identical determinism stacked with Rising Lava, Black Hole & Gravity Flip
    const stackedCrusher: SimConfig = {
      ...DEFAULT_SIM_CONFIG,
      seed: 9421,
      count: 100,
      presetId: 'hydraulic-crusher',
      appendages: { legged: true, miniWheel: false, wings: true },
      rules: createDefaultRuleStack().map((r) => {
        if (r.id === 'rising-lava') {
          return { ...r, enabled: true, params: { baseSpeed: 2.0, onsetTime: 6 } };
        }
        if (r.id === 'blackHole') {
          return {
            ...r,
            enabled: true,
            params: {
              onsetTime: 3,
              pullRadius: 240,
              pullStrength: 1.8,
              coreRadius: 28,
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
              intervalSec: 12,
              flipDurationSec: 3.0,
              warningSec: 2,
              flipStrength: 1.0,
            },
          };
        }
        return r;
      }),
    };

    const a = await SimulationEngine.create(buildProceduralTrack, stackedCrusher, new RuleRegistry());
    const b = await SimulationEngine.create(buildProceduralTrack, stackedCrusher, new RuleRegistry());
    runAtSpeed(a, 480, 1);
    runAtSpeed(b, 480, 8);

    expect(fingerprint(b)).toEqual(fingerprint(a));
    expect(b.pistons.map((p) => [p.x, p.y, p.phase01])).toEqual(
      a.pistons.map((p) => [p.x, p.y, p.phase01]),
    );

    a.dispose();
    b.dispose();
  });
});
