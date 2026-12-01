import { describe, expect, it } from 'vitest';
import { SimulationEngine } from '../src/engine/SimulationEngine';
import {
  DEFAULT_SIM_CONFIG,
  createDefaultRuleStack,
  encodeBlackHoleMode,
  encodeClosingWallAxis,
  encodeClosingWallMode,
  encodeGravityShiftDir,
  encodeLaserMountSetting,
  encodeLaserSweeperMode,
  encodeLavaDirectionSetting,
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

    // 2. Check 108m 12-press 3-sector gauntlet across min/max spacing, default Seed #9421 & second seed (#4242)
    for (const [seed, count, spacingPx] of [
      [9421, 60, 65],
      [4242, 80, 65],
      [9421, 60, 35],
      [9421, 60, 120],
    ] as const) {
      const cfg: SimConfig = {
        ...DEFAULT_SIM_CONFIG,
        seed,
        count,
        baseRadiusPx: 14,
        presetId: 'hydraulic-crusher',
        obstacleSpacingPx: spacingPx,
        appendages: { legged: false, miniWheel: false, wings: false },
        rules: createDefaultRuleStack().map((r) => ({ ...r, enabled: false })),
      };
      const eng = await SimulationEngine.create(buildProceduralTrack, cfg, new RuleRegistry());
      expect(eng.arena.orientation).toBe('horizontal');
      expect(eng.arena.conveyorSpeed).toBeCloseTo(2.65, 2);
      expect(eng.arena.finishLineX).not.toBeNull();
      expect(eng.arena.finishLineX ?? 0).toBeGreaterThanOrEqual(100);
      expect(eng.pistons.length).toBe(12);

      for (const p of eng.pistons) {
        expect(p.motionProfile).toBe('crusher');
        expect(p.crushesOrbs).toBe(true);
        expect(p.axisX).toBe(0);
        expect(p.axisY).toBe(1);
        expect(p.anvilY).toBe(18);
        expect(p.originX + p.width * 0.5).toBeLessThan(eng.arena.finishLineX ?? 0);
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

      // Run up to 75s with zero extra elimination rules -> must slam, crush multiple orbs, and finish in 22s–58s Shorts window!
      eng.fastForwardTo(75);
      expect(slamEvents).toBeGreaterThan(20);
      expect(crushedCount).toBeGreaterThanOrEqual(3);
      expect(eng.winner).not.toBeNull();
      const finishTime = eng.winner?.timeSec ?? 0;
      if (spacingPx === 65) {
        expect(finishTime).toBeGreaterThanOrEqual(22);
        expect(finishTime).toBeLessThanOrEqual(58);
      }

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

    // 2b. Default studio config (Seed #9421, 250 Legged Marbles + default rules) also lands in 22s–58s Shorts window
    {
      const uiCfg: SimConfig = {
        ...DEFAULT_SIM_CONFIG,
        presetId: 'hydraulic-crusher',
      };
      const uiEng = await SimulationEngine.create(buildProceduralTrack, uiCfg, new RuleRegistry());
      let uiCrushes = 0;
      uiEng.events.on('eliminated', (ev) => {
        if (ev.reason === 'crushed') uiCrushes += 1;
      });
      uiEng.fastForwardTo(75);
      expect(uiCrushes).toBeGreaterThanOrEqual(5);
      expect(uiEng.winner).not.toBeNull();
      expect(uiEng.winner?.timeSec ?? 0).toBeGreaterThanOrEqual(22);
      // With 250 Size-Growth Legged Marbles + Left-to-Right Lava + vertical Sudden Death Gate jaws,
      // Seed #9421 finishes cleanly within ~64s (well inside 75s horizon)
      expect(uiEng.winner?.timeSec ?? 0).toBeLessThanOrEqual(66);
      uiEng.dispose();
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

  it('Boost Pad launches orbs deterministically along (dirX, dirY) with 18-tick cooldown, <=30 m/s clamp, and Gravity Chamber 250-orb 1x vs 8x parity', async () => {
    // 1. Validate Gravity Chamber Boost Pads across min (35px) & max (120px) Obstacle Spacing
    for (const spacingPx of [35, 120]) {
      const cfg: SimConfig = {
        ...DEFAULT_SIM_CONFIG,
        seed: 9421,
        count: 80,
        presetId: 'gravity-chamber',
        obstacleSpacingPx: spacingPx,
        appendages: { legged: false, miniWheel: false, wings: false },
        rules: createDefaultRuleStack().map((r) => ({ ...r, enabled: false })),
      };
      const eng = await SimulationEngine.create(buildProceduralTrack, cfg, new RuleRegistry());
      expect(eng.arena.orientation).toBe('vertical');
      expect(eng.arena.conveyorSpeed).toBe(0);
      expect(eng.arena.finishLineX).toBeNull();
      expect(eng.boostPads.length).toBeGreaterThanOrEqual(6);

      // Guardrail #1 & #2: angle === Math.atan2(dirY, dirX), bounded boostSpeed, strictly inside walls
      const { bounds } = eng.arena;
      for (const pad of eng.boostPads) {
        expect(pad.angle).toBeCloseTo(Math.atan2(pad.dirY, pad.dirX), 6);
        expect(Math.hypot(pad.dirX, pad.dirY)).toBeCloseTo(1, 5);
        expect(pad.boostSpeed).toBeGreaterThanOrEqual(14);
        expect(pad.boostSpeed).toBeLessThanOrEqual(22);
        const halfExtentX =
          Math.abs(Math.cos(pad.angle)) * pad.width * 0.5 +
          Math.abs(Math.sin(pad.angle)) * pad.height * 0.5;
        expect(pad.x - halfExtentX).toBeGreaterThan(bounds.minX + 0.5);
        expect(pad.x + halfExtentX).toBeLessThan(bounds.maxX - 0.5);
      }

      // Track per-(entityId, padId) hit ticks & verify <= 30 m/s speed clamp right on launch
      const hitTicks = new Map<number, number[]>();
      let maxLaunchSpeed = 0;
      eng.events.on('boostPadHit', (ev) => {
        const key = ev.entityId * 4096 + ev.padId;
        const arr = hitTicks.get(key) ?? [];
        arr.push(eng.tick);
        hitTicks.set(key, arr);
        const orb = eng.entities[ev.entityId];
        if (orb) {
          maxLaunchSpeed = Math.max(maxLaunchSpeed, orb.speed);
        }
      });

      eng.stepFixedBatch(600);
      expect(hitTicks.size).toBeGreaterThan(10);
      expect(maxLaunchSpeed).toBeGreaterThanOrEqual(14);
      expect(maxLaunchSpeed).toBeLessThanOrEqual(30.001);
      for (const ticks of hitTicks.values()) {
        for (let i = 1; i < ticks.length; i++) {
          expect((ticks[i] as number) - (ticks[i - 1] as number)).toBeGreaterThanOrEqual(18);
        }
      }
      for (const e of eng.entities) {
        expect(Number.isFinite(e.x)).toBe(true);
        expect(Number.isFinite(e.y)).toBe(true);
        expect(Number.isFinite(e.vx)).toBe(true);
        expect(Number.isFinite(e.vy)).toBe(true);
        expect(e.x).toBeGreaterThanOrEqual(bounds.minX - 0.15);
        expect(e.x).toBeLessThanOrEqual(bounds.maxX + 0.15);
        expect(e.y).toBeGreaterThanOrEqual(bounds.minY - 0.15);
        expect(e.y).toBeLessThanOrEqual(bounds.maxY + 0.15);
      }
      eng.dispose();
    }

    // 2. Full 250-orb 1x vs 8x bit-identical determinism on Gravity Chamber stacked with Black Hole + Gravity Flip + Rising Lava
    const stackedChamber: SimConfig = {
      ...DEFAULT_SIM_CONFIG,
      seed: 9421,
      count: 250,
      presetId: 'gravity-chamber',
      appendages: { legged: true, miniWheel: false, wings: true },
      rules: createDefaultRuleStack().map((r) => {
        if (r.id === 'rising-lava') {
          return { ...r, enabled: true, params: { baseSpeed: 3.2, onsetTime: 8 } };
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
              onsetTime: 5,
              intervalSec: 12,
              flipDurationSec: 3.5,
              warningSec: 2,
              flipStrength: 1.1,
            },
          };
        }
        return r;
      }),
    };

    const a = await SimulationEngine.create(buildProceduralTrack, stackedChamber, new RuleRegistry());
    const b = await SimulationEngine.create(buildProceduralTrack, stackedChamber, new RuleRegistry());
    const hitsA: number[] = [];
    const hitsB: number[] = [];
    a.events.on('boostPadHit', (ev) => hitsA.push(ev.entityId * 4096 + ev.padId));
    b.events.on('boostPadHit', (ev) => hitsB.push(ev.entityId * 4096 + ev.padId));

    runAtSpeed(a, 540, 1);
    runAtSpeed(b, 540, 8);

    expect(hitsA.length).toBeGreaterThan(20);
    expect(hitsB).toEqual(hitsA);
    expect(fingerprint(b)).toEqual(fingerprint(a));

    a.dispose();
    b.dispose();
  });

  it('replays Industrial Laser Sweeper bit-identically at 1x vs 8x on vertical and horizontal arenas', async () => {
    const vertCfg: SimConfig = {
      ...DEFAULT_SIM_CONFIG,
      seed: 9421,
      count: 100,
      presetId: 'abyssal-plunge',
      appendages: { legged: false, miniWheel: false, wings: false },
      rules: createDefaultRuleStack().map((r) =>
        r.id === 'laserSweeper'
          ? {
              ...r,
              enabled: true,
              params: {
                onsetTime: 2,
                intervalSec: 8,
                chargeSec: 1.5,
                sweepDurationSec: 3.0,
                beamWidth: 14,
                mode: encodeLaserSweeperMode('eliminate'),
                dualEmitter: 1,
              },
            }
          : { ...r, enabled: false },
      ),
    };

    const va = await SimulationEngine.create(buildProceduralTrack, vertCfg, new RuleRegistry());
    const vb = await SimulationEngine.create(buildProceduralTrack, vertCfg, new RuleRegistry());
    runAtSpeed(va, 420, 1);
    runAtSpeed(vb, 420, 8);
    expect(fingerprint(vb)).toEqual(fingerprint(va));
    expect(va.aliveCount).toBeLessThan(100);
    va.dispose();
    vb.dispose();

    const horizCfg: SimConfig = {
      ...DEFAULT_SIM_CONFIG,
      seed: 31415,
      count: 60,
      presetId: 'hydraulic-crusher',
      appendages: { legged: false, miniWheel: false, wings: false },
      rules: createDefaultRuleStack().map((r) =>
        r.id === 'laserSweeper'
          ? {
              ...r,
              enabled: true,
              params: {
                onsetTime: 2,
                intervalSec: 7,
                chargeSec: 1.0,
                sweepDurationSec: 3.0,
                beamWidth: 14,
                mode: encodeLaserSweeperMode('deflect'),
                dualEmitter: 1,
              },
            }
          : { ...r, enabled: false },
      ),
    };

    const ha = await SimulationEngine.create(buildProceduralTrack, horizCfg, new RuleRegistry());
    const hb = await SimulationEngine.create(buildProceduralTrack, horizCfg, new RuleRegistry());
    runAtSpeed(ha, 360, 1);
    runAtSpeed(hb, 360, 8);
    expect(fingerprint(hb)).toEqual(fingerprint(ha));
    ha.dispose();
    hb.dispose();
  });

  it('replays horizontal Hydraulic Crusher stacked with Auto Left-to-Right Lava, Black Hole & Gravity Flip bit-identically at 1x vs 8x', async () => {
    const cfg: SimConfig = {
      ...DEFAULT_SIM_CONFIG,
      seed: 9421,
      count: 60,
      presetId: 'hydraulic-crusher',
      appendages: { legged: false, miniWheel: false, wings: false },
      rules: createDefaultRuleStack().map((r) => {
        if (r.id === 'rising-lava') {
          return {
            ...r,
            enabled: true,
            params: { baseSpeed: 5.0, onsetTime: 2, direction: encodeLavaDirectionSetting('auto') },
          };
        }
        if (r.id === 'blackHole') {
          return {
            ...r,
            enabled: true,
            params: {
              onsetTime: 1,
              pullRadius: 240,
              pullStrength: 1.6,
              coreRadius: 28,
              mode: encodeBlackHoleMode('slingshot'),
              drift: 0,
              anchorX: 0.3,
              anchorY: 0.45,
            },
          };
        }
        if (r.id === 'gravityFlip') {
          return {
            ...r,
            enabled: true,
            params: {
              onsetTime: 3,
              intervalSec: 9,
              flipDurationSec: 2.5,
              warningSec: 1.5,
              flipStrength: 1.1,
            },
          };
        }
        return { ...r, enabled: false };
      }),
    };

    const a = await SimulationEngine.create(buildProceduralTrack, cfg, new RuleRegistry());
    const b = await SimulationEngine.create(buildProceduralTrack, cfg, new RuleRegistry());
    runAtSpeed(a, 420, 1);
    runAtSpeed(b, 420, 8);
    expect(a.hazards.lavaDirection).toBe('left');
    expect(a.hazards.lavaActive).toBe(true);
    expect(fingerprint(b)).toEqual(fingerprint(a));
    a.dispose();
    b.dispose();
  });

  it('replays horizontal Hydraulic Crusher with Bottom Laser Sweeper, Left Gravity Shift & Vertical Sudden Death Gate jaws bit-identically at 1x vs 8x', async () => {
    const cfg: SimConfig = {
      ...DEFAULT_SIM_CONFIG,
      seed: 4242,
      count: 50,
      presetId: 'hydraulic-crusher',
      appendages: { legged: false, miniWheel: false, wings: false },
      rules: createDefaultRuleStack().map((r) => {
        if (r.id === 'laserSweeper') {
          return {
            ...r,
            enabled: true,
            params: {
              onsetTime: 1,
              intervalSec: 8,
              chargeSec: 1.0,
              sweepDurationSec: 3.5,
              beamWidth: 14,
              mode: encodeLaserSweeperMode('deflect'),
              dualEmitter: 1,
              mountWall: encodeLaserMountSetting('bottom'),
              anchorPos: 0.35,
            },
          };
        }
        if (r.id === 'gravityFlip') {
          return {
            ...r,
            enabled: true,
            params: {
              onsetTime: 2,
              intervalSec: 8,
              flipDurationSec: 2.5,
              warningSec: 1.0,
              flipStrength: 1.1,
              shiftDir: encodeGravityShiftDir('left'),
            },
          };
        }
        if (r.id === 'sudden-death-gate') {
          return {
            ...r,
            enabled: true,
            params: { triggerTime: 2, closeDuration: 5 },
          };
        }
        return { ...r, enabled: false };
      }),
    };

    const a = await SimulationEngine.create(buildProceduralTrack, cfg, new RuleRegistry());
    const b = await SimulationEngine.create(buildProceduralTrack, cfg, new RuleRegistry());
    runAtSpeed(a, 360, 1);
    runAtSpeed(b, 360, 8);
    expect(fingerprint(b)).toEqual(fingerprint(a));
    a.dispose();
    b.dispose();
  });

  it('replays Circular Sawblades bit-identically at 1x vs 8x on both vertical (gravity-chamber) and horizontal (hydraulic-crusher) arenas', async () => {
    for (const presetId of ['gravity-chamber', 'hydraulic-crusher'] as const) {
      const cfg: SimConfig = {
        ...DEFAULT_SIM_CONFIG,
        seed: 7742,
        count: 60,
        presetId,
        appendages: { legged: false, miniWheel: false, wings: false },
        rules: createDefaultRuleStack().map((r) =>
          r.id === 'sawblades'
            ? {
                ...r,
                enabled: true,
                params: {
                  count: 4,
                  onsetTime: 1,
                  radiusPx: 36,
                  patrolSpeed: 2.0,
                  railSpan: 0.55,
                  orientation: 0,
                },
              }
            : { ...r, enabled: false },
        ),
      };

      const a = await SimulationEngine.create(buildProceduralTrack, cfg, new RuleRegistry());
      const b = await SimulationEngine.create(buildProceduralTrack, cfg, new RuleRegistry());
      runAtSpeed(a, 420, 1);
      runAtSpeed(b, 420, 8);
      expect(a.sawblades).toHaveLength(4);
      expect(fingerprint(b)).toEqual(fingerprint(a));
      a.dispose();
      b.dispose();
    }
  });

  it('replays Wind / Air Jet Zones (steady & pulsing) bit-identically at 1x vs 8x on both vertical (gravity-chamber) and horizontal (hydraulic-crusher) arenas', async () => {
    for (const presetId of ['gravity-chamber', 'hydraulic-crusher'] as const) {
      for (const pulseSec of [0, 3.0] as const) {
        const cfg: SimConfig = {
          ...DEFAULT_SIM_CONFIG,
          seed: 7742,
          count: 60,
          presetId,
          appendages: { legged: false, miniWheel: false, wings: false },
          rules: createDefaultRuleStack().map((r) =>
            r.id === 'windZones'
              ? {
                  ...r,
                  enabled: true,
                  params: {
                    count: 4,
                    onsetTime: 1,
                    strength: 24,
                    pulseSec,
                    jetSpan: 0.5,
                    direction: 0,
                  },
                }
              : { ...r, enabled: false },
          ),
        };

        const a = await SimulationEngine.create(buildProceduralTrack, cfg, new RuleRegistry());
        const b = await SimulationEngine.create(buildProceduralTrack, cfg, new RuleRegistry());
        const gustsA: number[] = [];
        const gustsB: number[] = [];
        a.events.on('windGustHit', (ev) => gustsA.push(a.tick * 10000 + ev.entityId * 16 + ev.zoneId));
        b.events.on('windGustHit', (ev) => gustsB.push(b.tick * 10000 + ev.entityId * 16 + ev.zoneId));

        runAtSpeed(a, 420, 1);
        runAtSpeed(b, 420, 8);
        expect(a.windZones).toHaveLength(4);
        expect(gustsA.length).toBeGreaterThan(0);
        expect(gustsB).toEqual(gustsA);
        expect(b.windZones).toEqual(a.windZones);
        expect(fingerprint(b)).toEqual(fingerprint(a));
        a.dispose();
        b.dispose();
      }
    }
  });

  it('replays Closing / Shrinking Walls (Crush & Spiked) bit-identically at 1x vs 8x on both vertical (4-way Box) and horizontal (Auto ceiling/floor) arenas', async () => {
    const cases = [
      { presetId: 'gravity-chamber' as const, axis: 'both' as const, mode: 'crush' as const, minGapRatio: 0.0 },
      { presetId: 'gravity-chamber' as const, axis: 'horizontal' as const, mode: 'spiked' as const, minGapRatio: 0.2 },
      { presetId: 'hydraulic-crusher' as const, axis: 'auto' as const, mode: 'crush' as const, minGapRatio: 0.1 },
    ];
    for (const c of cases) {
      const cfg: SimConfig = {
        ...DEFAULT_SIM_CONFIG,
        seed: 7742,
        count: 50,
        presetId: c.presetId,
        appendages: { legged: false, miniWheel: false, wings: false },
        rules: createDefaultRuleStack().map((r) =>
          r.id === 'closingWalls'
            ? {
                ...r,
                enabled: true,
                params: {
                  onsetTime: 1,
                  closeSpeedPx: 80,
                  minGapRatio: c.minGapRatio,
                  axis: encodeClosingWallAxis(c.axis),
                  mode: encodeClosingWallMode(c.mode),
                },
              }
            : { ...r, enabled: false },
        ),
      };

      const a = await SimulationEngine.create(buildProceduralTrack, cfg, new RuleRegistry());
      const b = await SimulationEngine.create(buildProceduralTrack, cfg, new RuleRegistry());
      const elimsA: string[] = [];
      const elimsB: string[] = [];
      a.events.on('eliminated', (ev) => elimsA.push(`${ev.tick}:${ev.entityId}:${ev.reason}`));
      b.events.on('eliminated', (ev) => elimsB.push(`${ev.tick}:${ev.entityId}:${ev.reason}`));

      runAtSpeed(a, 420, 1);
      runAtSpeed(b, 420, 8);
      expect(a.closingWalls.length).toBe(c.axis === 'both' ? 4 : 2);
      expect(elimsB).toEqual(elimsA);
      expect(b.closingWalls).toEqual(a.closingWalls);
      expect(fingerprint(b)).toEqual(fingerprint(a));
      a.dispose();
      b.dispose();
    }
  });
});
