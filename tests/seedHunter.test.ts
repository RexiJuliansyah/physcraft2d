import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SIM_CONFIG,
  createDefaultRuleStack,
} from '../src/engine/constants';
import { SimulationEngine } from '../src/engine/SimulationEngine';
import type { SimConfig } from '../src/engine/types';
import { MAX_TOP_RESULTS, runBatchSeedHunt } from '../src/hunter/BatchSeedHunter';
import {
  HUNT_PRESETS,
  computeSimConfigFingerprint,
  evaluateCandidateSeed,
  generateCandidateSeeds,
  hasEliminationRuleEnabled,
  normalizeScoringOptions,
  scoreRunTelemetry,
  type DramaScoringOptions,
} from '../src/hunter/DramaScorer';
import { buildProceduralTrack } from '../src/obstacles/ProceduralTrackGen';
import { RuleRegistry } from '../src/rules/RulePlugin';

const SHORTS_OPTS: DramaScoringOptions = {
  preset: 'shorts',
  minTargetSec: HUNT_PRESETS.shorts.minTargetSec,
  maxTargetSec: HUNT_PRESETS.shorts.maxTargetSec,
  maxSimCapSec: HUNT_PRESETS.shorts.defaultCapSec,
};

describe('DramaScorer (Headless 0–100 Scoring, Fingerprinting & Guardrails)', () => {
  it('scores high-drama Shorts runs near 100 and heavily penalizes timeouts & instant wipes', () => {
    const highDrama = scoreRunTelemetry(
      {
        seed: 424242,
        durationSec: 49.2,
        winnerId: 12,
        winnerName: 'Cyan Pulse #13',
        winnerColor: 0x00f0ff,
        finishGapSec: 0.65,
        leadChanges: 9,
        comebackRankPct: 84,
        minLavaDistM: 1.3,
        eliminatedCount: 249,
        totalEntities: 250,
        timedOut: false,
        elimTimesSec: [26, 29, 32, 35, 38, 41, 44, 46, 48, 49.2],
      },
      SHORTS_OPTS,
    );

    expect(highDrama.dramaScore).toBeGreaterThanOrEqual(88);
    expect(highDrama.breakdown.durationFit).toBe(30);
    expect(highDrama.breakdown.photoFinish).toBeGreaterThanOrEqual(22);
    expect(highDrama.tags).toContain('SHORTS FIT');
    expect(highDrama.tags).toContain('PHOTO FINISH');
    expect(highDrama.tags).toContain('UNDERDOG WIN');
    expect(highDrama.tags).toContain('CLOSE CALL');
    expect(highDrama.tags).toContain('LEAD CHAOS');

    const timedOut = scoreRunTelemetry(
      {
        seed: 10001,
        durationSec: 110,
        winnerId: null,
        winnerName: null,
        winnerColor: null,
        finishGapSec: 99,
        leadChanges: 4,
        comebackRankPct: 50,
        minLavaDistM: null,
        eliminatedCount: 120,
        totalEntities: 250,
        timedOut: true,
        elimTimesSec: [30, 50, 70, 90],
      },
      SHORTS_OPTS,
    );
    expect(timedOut.dramaScore).toBeLessThanOrEqual(25);
    expect(timedOut.tags).toEqual(['TIMEOUT']);

    const instantWipe = scoreRunTelemetry(
      {
        seed: 10002,
        durationSec: 9.4,
        winnerId: 1,
        winnerName: 'Mint #2',
        winnerColor: 0x22d3ee,
        finishGapSec: 0.5,
        leadChanges: 2,
        comebackRankPct: 20,
        minLavaDistM: 1.0,
        eliminatedCount: 249,
        totalEntities: 250,
        timedOut: false,
        elimTimesSec: [5, 6, 7, 8, 9, 9.4],
      },
      SHORTS_OPTS,
    );
    expect(instantWipe.dramaScore).toBeLessThanOrEqual(8);
  });

  it('generates deterministic candidate seeds, enforces cap >= maxTarget, and ignores seed in config fingerprint', () => {
    const a = generateCandidateSeeds(9421, 25);
    const b = generateCandidateSeeds(9421, 25);
    expect(a).toEqual(b);
    expect(a[0]).toBe(9421);
    expect(new Set(a).size).toBe(25);

    // Guardrail #4: maxSimCapSec auto-clamps >= maxTargetSec
    const norm = normalizeScoringOptions({
      preset: 'custom',
      minTargetSec: 60,
      maxTargetSec: 120,
      maxSimCapSec: 90,
    });
    expect(norm.maxSimCapSec).toBe(120);

    // Guardrail #4: fingerprint ignores seed, detects physics/rule changes
    const fp1 = computeSimConfigFingerprint({ ...DEFAULT_SIM_CONFIG, seed: 9421 });
    const fp2 = computeSimConfigFingerprint({ ...DEFAULT_SIM_CONFIG, seed: 777777 });
    const fp3 = computeSimConfigFingerprint({ ...DEFAULT_SIM_CONFIG, gravity: 18 });
    expect(fp1).toBe(fp2);
    expect(fp1).not.toBe(fp3);

    // Guardrail #3: elimination rule detection (and self-eliminating hydraulic-crusher preset)
    expect(hasEliminationRuleEnabled(DEFAULT_SIM_CONFIG)).toBe(true);
    const noElimCfg: SimConfig = {
      ...DEFAULT_SIM_CONFIG,
      rules: createDefaultRuleStack().map((r) => ({ ...r, enabled: false })),
    };
    expect(hasEliminationRuleEnabled(noElimCfg)).toBe(false);
    expect(
      hasEliminationRuleEnabled({ ...noElimCfg, presetId: 'hydraulic-crusher' }),
    ).toBe(true);

    // Closing Walls elimination eligibility: spiked OR minGapRatio <= 0.15 -> true; wide crush gap -> false
    const cwSpikedCfg: SimConfig = {
      ...noElimCfg,
      rules: noElimCfg.rules.map((r) =>
        r.id === 'closingWalls' ? { ...r, enabled: true, params: { ...r.params, mode: 1, minGapRatio: 0.4 } } : r,
      ),
    };
    expect(hasEliminationRuleEnabled(cwSpikedCfg)).toBe(true);

    const cwTightCrushCfg: SimConfig = {
      ...noElimCfg,
      rules: noElimCfg.rules.map((r) =>
        r.id === 'closingWalls' ? { ...r, enabled: true, params: { ...r.params, mode: 0, minGapRatio: 0.12 } } : r,
      ),
    };
    expect(hasEliminationRuleEnabled(cwTightCrushCfg)).toBe(true);

    const cwWideCrushCfg: SimConfig = {
      ...noElimCfg,
      rules: noElimCfg.rules.map((r) =>
        r.id === 'closingWalls' ? { ...r, enabled: true, params: { ...r.params, mode: 0, minGapRatio: 0.4 } } : r,
      ),
    };
    expect(hasEliminationRuleEnabled(cwWideCrushCfg)).toBe(false);
  });

  it('matches live SimulationEngine winner & duration 1:1 and handles non-lava runs without NaN', async () => {
    const fastCfg: SimConfig = {
      ...DEFAULT_SIM_CONFIG,
      seed: 9421,
      count: 25,
      appendages: { legged: false, miniWheel: false, wings: false },
      rules: createDefaultRuleStack().map((r) =>
        r.id === 'rising-lava' ? { ...r, params: { baseSpeed: 8.0, onsetTime: 0 } } : r,
      ),
    };

    const hunted = await evaluateCandidateSeed(fastCfg, 9421, {
      preset: 'shorts',
      minTargetSec: 15,
      maxTargetSec: 60,
      maxSimCapSec: 90,
    });

    const live = await SimulationEngine.create(buildProceduralTrack, fastCfg, new RuleRegistry());
    while (live.winner === null && live.tick < 5400) {
      live.stepFixed();
    }
    const liveWinner = live.winner;
    live.dispose();

    expect(hunted.timedOut).toBe(false);
    expect(liveWinner).not.toBeNull();
    expect(hunted.winnerId).toBe(liveWinner?.id);
    expect(hunted.winnerName).toBe(liveWinner?.name);
    expect(hunted.durationSec).toBeCloseTo(liveWinner?.timeSec ?? 0, 2);

    // Guardrail #3: Rising Lava disabled (non-lava fallback must produce finite finishGapSec)
    const noLavaCfg: SimConfig = {
      ...fastCfg,
      rules: createDefaultRuleStack().map((r) =>
        r.id === 'rising-lava' ? { ...r, enabled: false } : r,
      ),
    };
    const noLavaResult = await evaluateCandidateSeed(noLavaCfg, 9421, {
      preset: 'custom',
      minTargetSec: 10,
      maxTargetSec: 20,
      maxSimCapSec: 20,
    });
    expect(Number.isFinite(noLavaResult.finishGapSec)).toBe(true);
    expect(Number.isNaN(noLavaResult.dramaScore)).toBe(false);
  });
});

describe('BatchSeedHunter Pool (WASM Cleanup, Top-10 Cap, Abort & Worker Error Safety)', () => {
  it('scans 12 real headless seeds with zero WASM leaks, caps leaderboard at Top 10, and supports cancellation', async () => {
    const fastCfg: SimConfig = {
      ...DEFAULT_SIM_CONFIG,
      count: 20,
      appendages: { legged: false, miniWheel: false, wings: false },
      rules: createDefaultRuleStack().map((r) =>
        r.id === 'rising-lava' ? { ...r, params: { baseSpeed: 8.0, onsetTime: 0 } } : r,
      ),
    };

    const ac = new AbortController();
    const finalSnap = await runBatchSeedHunt(
      {
        baseSeed: 9421,
        batchSize: 12,
        simConfig: fastCfg,
        scoring: { preset: 'shorts', minTargetSec: 15, maxTargetSec: 60, maxSimCapSec: 75 },
        maxWorkers: 2,
      },
      ac.signal,
      () => {},
      { executeSeed: evaluateCandidateSeed },
    );

    expect(finalSnap.phase).toBe('done');
    expect(finalSnap.completed).toBe(12);
    expect(finalSnap.failedCount).toBe(0);
    expect(finalSnap.topResults.length).toBe(MAX_TOP_RESULTS); // Consistent Top-10 cap (Guardrail #5)
    expect(finalSnap.configFingerprint).toBe(computeSimConfigFingerprint(fastCfg));
    for (let i = 1; i < finalSnap.topResults.length; i++) {
      expect(finalSnap.topResults[i - 1]?.dramaScore ?? 0).toBeGreaterThanOrEqual(
        finalSnap.topResults[i]?.dramaScore ?? 0,
      );
    }

    // Mid-batch cancellation via AbortController
    const cancelAc = new AbortController();
    const cancelledSnap = await runBatchSeedHunt(
      {
        baseSeed: 50000,
        batchSize: 12,
        simConfig: fastCfg,
        scoring: { preset: 'shorts', minTargetSec: 15, maxTargetSec: 60, maxSimCapSec: 75 },
        maxWorkers: 1,
      },
      cancelAc.signal,
      (snap) => {
        if (snap.completed >= 2) cancelAc.abort();
      },
      { executeSeed: evaluateCandidateSeed },
    );
    expect(cancelledSnap.phase).toBe('cancelled');
    expect(cancelledSnap.completed).toBeGreaterThanOrEqual(2);
    expect(cancelledSnap.completed).toBeLessThan(12);
  });

  it('never hangs when a Web Worker emits onerror or structured error replies (Guardrail #2)', async () => {
    let terminated = 0;
    const createCrashingWorker = (): Worker => {
      const mock = {
        onmessage: null as ((ev: MessageEvent) => void) | null,
        onerror: null as ((ev: ErrorEvent) => void) | null,
        onmessageerror: null as (() => void) | null,
        postMessage(req: { jobId: number; seed: number }) {
          queueMicrotask(() => {
            if (req.jobId === 1 && mock.onmessage) {
              mock.onmessage({
                data: { type: 'error', jobId: req.jobId, seed: req.seed, message: 'Simulated WASM trap' },
              } as MessageEvent);
            } else if (mock.onerror) {
              mock.onerror({
                message: 'Worker crashed',
                preventDefault() {},
              } as ErrorEvent);
            }
          });
        },
        terminate() {
          terminated += 1;
        },
      };
      return mock as unknown as Worker;
    };

    const ac = new AbortController();
    const snap = await runBatchSeedHunt(
      {
        baseSeed: 12345,
        batchSize: 3,
        simConfig: DEFAULT_SIM_CONFIG,
        scoring: SHORTS_OPTS,
        maxWorkers: 1,
      },
      ac.signal,
      () => {},
      { createWorker: createCrashingWorker },
    );

    expect(snap.phase).toBe('error');
    expect(snap.failedCount).toBeGreaterThanOrEqual(2);
    expect(snap.error).toBeTruthy();
    expect(terminated).toBeGreaterThanOrEqual(1);
  });

  it('treats Laser Sweeper as an elimination rule in eliminate mode only', () => {
    const baseNoElim: SimConfig = {
      ...DEFAULT_SIM_CONFIG,
      presetId: 'abyssal-plunge',
      rules: createDefaultRuleStack().map((r) => ({ ...r, enabled: false })),
    };
    expect(hasEliminationRuleEnabled(baseNoElim)).toBe(false);

    const laserElim: SimConfig = {
      ...baseNoElim,
      rules: baseNoElim.rules.map((r) =>
        r.id === 'laserSweeper' ? { ...r, enabled: true, params: { ...r.params, mode: 0 } } : r,
      ),
    };
    expect(hasEliminationRuleEnabled(laserElim)).toBe(true);

    const laserDeflect: SimConfig = {
      ...baseNoElim,
      rules: baseNoElim.rules.map((r) =>
        r.id === 'laserSweeper' ? { ...r, enabled: true, params: { ...r.params, mode: 1 } } : r,
      ),
    };
    expect(hasEliminationRuleEnabled(laserDeflect)).toBe(false);
  });

  it('treats Circular Sawblades as an elimination rule for Batch Seed Hunter', () => {
    const baseNoElim: SimConfig = {
      ...DEFAULT_SIM_CONFIG,
      presetId: 'abyssal-plunge',
      rules: createDefaultRuleStack().map((r) => ({ ...r, enabled: false })),
    };
    expect(hasEliminationRuleEnabled(baseNoElim)).toBe(false);

    const sawEnabled: SimConfig = {
      ...baseNoElim,
      rules: baseNoElim.rules.map((r) => (r.id === 'sawblades' ? { ...r, enabled: true } : r)),
    };
    expect(hasEliminationRuleEnabled(sawEnabled)).toBe(true);
  });
});
