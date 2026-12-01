/**
 * Headless Batch Seed Hunter — Drama Scoring & Deterministic Single-Seed Runner.
 * Pure ES2022 (Layer 1–2 CORE): zero DOM, Worker, PixiJS, React, Math.random, or Date.now.
 */
import {
  FIXED_DT,
  clamp,
  computeLavaDistanceM,
  decodeBlackHoleMode,
  decodeClosingWallMode,
  decodeClosingWallsParams,
  decodeLaserSweeperMode,
  sanitizeConfig,
} from '../engine/constants';
import { PRNG } from '../engine/PRNG';
import { SimulationEngine } from '../engine/SimulationEngine';
import type { SimConfig } from '../engine/types';
import { buildProceduralTrack } from '../obstacles/ProceduralTrackGen';
import { RuleRegistry } from '../rules/RulePlugin';

export type HuntDurationPreset = 'shorts' | 'longForm' | 'custom';

export type SeedTag =
  | 'SHORTS FIT'
  | 'LONG-FORM FIT'
  | 'TARGET FIT'
  | 'PHOTO FINISH'
  | 'UNDERDOG WIN'
  | 'CLOSE CALL'
  | 'LEAD CHAOS'
  | 'TIMEOUT';

export interface HuntPresetSpec {
  readonly id: HuntDurationPreset;
  readonly label: string;
  readonly minTargetSec: number;
  readonly maxTargetSec: number;
  readonly defaultCapSec: number;
}

export const HUNT_PRESETS: Readonly<Record<HuntDurationPreset, HuntPresetSpec>> = {
  shorts: {
    id: 'shorts',
    label: 'Shorts (40–58s)',
    minTargetSec: 40,
    maxTargetSec: 58,
    defaultCapSec: 110,
  },
  longForm: {
    id: 'longForm',
    label: 'Long-Form (85–140s)',
    minTargetSec: 85,
    maxTargetSec: 140,
    defaultCapSec: 180,
  },
  custom: {
    id: 'custom',
    label: 'Custom',
    minTargetSec: 45,
    maxTargetSec: 90,
    defaultCapSec: 150,
  },
};

export interface DramaScoringOptions {
  readonly preset: HuntDurationPreset;
  readonly minTargetSec: number;
  readonly maxTargetSec: number;
  readonly maxSimCapSec: number;
}

export interface DramaScoreBreakdown {
  readonly durationFit: number; // 0–30
  readonly photoFinish: number; // 0–25
  readonly leadSwaps: number; // 0–20
  readonly comeback: number; // 0–15
  readonly pacingSpread: number; // 0–10
}

export interface SeedHuntResult {
  readonly seed: number;
  readonly dramaScore: number; // 0–100 integer
  readonly durationSec: number;
  readonly winnerId: number | null;
  readonly winnerName: string | null;
  readonly winnerColor: number | null;
  readonly finishGapSec: number;
  readonly leadChanges: number;
  readonly comebackRankPct: number; // 0–100 (higher = deeper mid-race underdog comeback)
  readonly minLavaDistM: number | null;
  readonly eliminatedCount: number;
  readonly totalEntities: number;
  readonly timedOut: boolean;
  readonly tags: readonly SeedTag[];
  readonly breakdown: DramaScoreBreakdown;
}

export interface RawRunTelemetry {
  readonly seed: number;
  readonly durationSec: number;
  readonly winnerId: number | null;
  readonly winnerName: string | null;
  readonly winnerColor: number | null;
  readonly finishGapSec: number;
  readonly leadChanges: number;
  readonly comebackRankPct: number;
  readonly minLavaDistM: number | null;
  readonly eliminatedCount: number;
  readonly totalEntities: number;
  readonly timedOut: boolean;
  readonly elimTimesSec: readonly number[];
}

const SAMPLE_INTERVAL_TICKS = 6; // 10 Hz deterministic sampling
const LEAD_CHANGE_MARGIN_M = 1.2;
const LEAD_CHANGE_DWELL_SAMPLES = 3; // 0.30s sustained lead before counting swap
const COMEBACK_WARMUP_SEC = 5.0;

/**
 * Returns true if at least one elimination rule (`rising-lava`, `sudden-death-gate`, `sawblades`,
 * `blackHole` in `eventHorizon` mode, or `laserSweeper` in `eliminate` mode) is enabled OR the
 * selected preset is self-eliminating (`hydraulic-crusher`).
 */
export function hasEliminationRuleEnabled(cfg: SimConfig): boolean {
  if (cfg.presetId === 'hydraulic-crusher') return true;
  if (cfg.customStage) {
    const st = cfg.customStage;
    if (
      st.finishGates.length > 0 ||
      (st.finishLineX !== undefined && st.finishLineX !== null) ||
      st.sawblades.length > 0 ||
      st.closingWalls.length > 0 ||
      st.pistons.some((p) => p.crushEnabled ?? p.crushesOrbs)
    ) {
      return true;
    }
  }
  return cfg.rules.some(
    (r) =>
      r.enabled &&
      (r.id === 'rising-lava' ||
        r.id === 'sudden-death-gate' ||
        r.id === 'sawblades' ||
        (r.id === 'blackHole' && decodeBlackHoleMode(r.params['mode']) === 'eventHorizon') ||
        (r.id === 'laserSweeper' && decodeLaserSweeperMode(r.params['mode']) === 'eliminate') ||
        (r.id === 'closingWalls' &&
          (decodeClosingWallMode(r.params['mode']) === 'spiked' ||
            decodeClosingWallsParams(r.params).minGapRatio <= 0.15))),
  );
}

/**
 * Computes a deterministic fingerprint of `SimConfig` EXCLUDING `seed` (Guardrail #4).
 * Changing physics/rules/appendages/preset/count changes the fingerprint (marking prior hunt
 * results stale), while loading a hunted seed preserves exact parity.
 */
export function computeSimConfigFingerprint(cfg: SimConfig): string {
  const s = sanitizeConfig(cfg);
  const rulesSig = s.rules
    .map((r) => {
      const pKeys = Object.keys(r.params).sort();
      const pStr = pKeys.map((k) => `${k}=${String(r.params[k] ?? 0)}`).join(',');
      return `${r.id}:${r.enabled ? '1' : '0'}(${pStr})`;
    })
    .join('|');
  const base = [
    s.count,
    s.baseRadiusPx,
    s.elasticity.toFixed(2),
    s.gravity.toFixed(2),
    s.presetId,
    s.obstacleSpacingPx,
    `${s.appendages.legged ? 'L' : ''}${s.appendages.miniWheel ? 'W' : ''}${s.appendages.wings ? 'G' : ''}`,
    rulesSig,
  ].join('#');
  return s.customStage ? `${base}#CS:${JSON.stringify(s.customStage)}` : base;
}

/** Deterministic candidate seed list (includes `baseSeed` first, then seeded Mulberry32 stream). */
export function generateCandidateSeeds(baseSeed: number, batchSize: number): number[] {
  const count = Math.max(1, Math.min(200, Math.round(batchSize)));
  const start = baseSeed >>> 0;
  const rng = new PRNG((start ^ 0x9e3779b9) >>> 0);
  const seen = new Set<number>([start]);
  const seeds: number[] = [start];

  while (seeds.length < count) {
    const candidate = rng.int(10_000, 909_999);
    if (seen.has(candidate)) continue;
    seen.add(candidate);
    seeds.push(candidate);
  }
  return seeds;
}

/** Deterministic leaderboard sort: highest Drama Score first, non-timeouts before timeouts. */
export function compareHuntResults(a: SeedHuntResult, b: SeedHuntResult): number {
  if (b.dramaScore !== a.dramaScore) return b.dramaScore - a.dramaScore;
  if (a.timedOut !== b.timedOut) return a.timedOut ? 1 : -1;
  if (a.finishGapSec !== b.finishGapSec) return a.finishGapSec - b.finishGapSec;
  return a.seed - b.seed;
}

/** Normalizes target window & enforces Guardrail #4 (`maxSimCapSec >= maxTargetSec`). */
export function normalizeScoringOptions(opts: DramaScoringOptions): DramaScoringOptions {
  const minT = Math.max(10, Math.min(500, Math.round(opts.minTargetSec)));
  const maxT = Math.max(minT + 5, Math.min(580, Math.round(opts.maxTargetSec)));
  const cap = Math.max(maxT, Math.min(600, Math.round(opts.maxSimCapSec)));
  return {
    preset: opts.preset,
    minTargetSec: minT,
    maxTargetSec: maxT,
    maxSimCapSec: cap,
  };
}

/**
 * Pure, transparent `0–100` Drama Score calculator from completed headless run telemetry.
 *
 * Weights:
 * - Duration Window Fit: 0–30 pts (instant wipes < 15s capped <= 8; timeouts capped <= 25)
 * - Photo Finish Closeness: 0–25 pts (highest when finishGapSec <= 1.5s)
 * - Lead Changes: 0–20 pts (meaningful filtered swaps)
 * - Underdog / Comeback Factor: 0–15 pts (worst mid-race rank + close lava brush)
 * - Pacing Spread: 0–10 pts (eliminations spread across quartiles vs single-burst wipe)
 */
export function scoreRunTelemetry(
  t: RawRunTelemetry,
  rawOpts: DramaScoringOptions,
): SeedHuntResult {
  const opts = normalizeScoringOptions(rawOpts);
  const safeGap = Number.isFinite(t.finishGapSec) ? Math.max(0, t.finishGapSec) : 99;

  // 1. Duration Window Fit (0–30)
  let durationFit = 0;
  let inTargetWindow = false;
  if (!t.timedOut) {
    if (t.durationSec >= opts.minTargetSec && t.durationSec <= opts.maxTargetSec) {
      durationFit = 30;
      inTargetWindow = true;
    } else if (t.durationSec >= 15) {
      const dist =
        t.durationSec < opts.minTargetSec
          ? opts.minTargetSec - t.durationSec
          : t.durationSec - opts.maxTargetSec;
      const grace = Math.max(20, (opts.maxTargetSec - opts.minTargetSec) * 0.9);
      durationFit = Math.round(clamp(1 - dist / grace, 0, 1) * 30);
    }
  }

  // 2. Photo Finish Closeness (0–25)
  let photoFinish = 0;
  if (!t.timedOut && t.durationSec >= 15) {
    if (safeGap <= 1.5) {
      photoFinish = Math.round(22 + (1 - safeGap / 1.5) * 3); // 22–25
    } else if (safeGap <= 3.5) {
      photoFinish = Math.round(14 + (1 - (safeGap - 1.5) / 2.0) * 7); // 14–21
    } else if (safeGap < 12) {
      photoFinish = Math.round((1 - (safeGap - 3.5) / 8.5) * 13); // 0–13
    }
  }

  // 3. Lead Changes (0–20)
  const leadSwaps = Math.round(clamp(t.leadChanges / 9, 0, 1) * 20);

  // 4. Underdog / Comeback Factor (0–15)
  let comeback = 0;
  if (!t.timedOut) {
    const rankScore = clamp((t.comebackRankPct - 35) / 55, 0, 1) * 10; // 0–10
    const lavaBrushScore =
      t.minLavaDistM !== null && Number.isFinite(t.minLavaDistM) && t.minLavaDistM < 6
        ? clamp(1 - t.minLavaDistM / 6, 0, 1) * 5
        : 0; // 0–5
    comeback = Math.round(clamp(rankScore + lavaBrushScore, 0, 15));
  }

  // 5. Pacing Spread (0–10)
  let pacingSpread = 0;
  if (t.elimTimesSec.length >= 6) {
    const first = t.elimTimesSec[0] as number;
    const last = t.elimTimesSec[t.elimTimesSec.length - 1] as number;
    const span = last - first;
    if (span >= 8) {
      const q = [0, 0, 0, 0];
      for (const sec of t.elimTimesSec) {
        const idx = Math.min(3, Math.floor(((sec - first) / span) * 4));
        q[idx] = (q[idx] ?? 0) + 1;
      }
      const maxShare = Math.max(q[0] ?? 0, q[1] ?? 0, q[2] ?? 0, q[3] ?? 0) / t.elimTimesSec.length;
      // Uniform quartile share = 0.25 -> score 10; single-burst 0.90 -> score ~1
      pacingSpread = Math.round(clamp((0.95 - maxShare) / 0.65, 0, 1) * 10);
    }
  }

  let total = durationFit + photoFinish + leadSwaps + comeback + pacingSpread;
  if (t.timedOut) {
    total = Math.min(25, Math.max(0, total - 35));
  } else if (t.durationSec < 15) {
    total = Math.min(8, total);
  }
  const dramaScore = Math.round(clamp(total, 0, 100));

  const tags: SeedTag[] = [];
  if (t.timedOut) {
    tags.push('TIMEOUT');
  } else {
    if (inTargetWindow) {
      if (opts.preset === 'shorts') tags.push('SHORTS FIT');
      else if (opts.preset === 'longForm') tags.push('LONG-FORM FIT');
      else tags.push('TARGET FIT');
    }
    if (safeGap <= 1.5 && t.durationSec >= 15) tags.push('PHOTO FINISH');
    if (t.comebackRankPct >= 70) tags.push('UNDERDOG WIN');
    if (t.minLavaDistM !== null && t.minLavaDistM <= 2.5) tags.push('CLOSE CALL');
    if (t.leadChanges >= 7) tags.push('LEAD CHAOS');
  }

  return {
    seed: t.seed >>> 0,
    dramaScore,
    durationSec: Number(t.durationSec.toFixed(2)),
    winnerId: t.winnerId,
    winnerName: t.winnerName,
    winnerColor: t.winnerColor,
    finishGapSec: Number(safeGap.toFixed(2)),
    leadChanges: t.leadChanges,
    comebackRankPct: Math.round(clamp(t.comebackRankPct, 0, 100)),
    minLavaDistM:
      t.minLavaDistM !== null && Number.isFinite(t.minLavaDistM)
        ? Number(t.minLavaDistM.toFixed(2))
        : null,
    eliminatedCount: t.eliminatedCount,
    totalEntities: t.totalEntities,
    timedOut: t.timedOut,
    tags,
    breakdown: {
      durationFit,
      photoFinish,
      leadSwaps,
      comeback,
      pacingSpread,
    },
  };
}

/**
 * Runs a single candidate seed headlessly to winner or `maxSimCapSec` using an exact snapshot
 * of `SimConfig`, strictly disposing Rapier2D WASM allocations inside `finally`.
 */
export async function evaluateCandidateSeed(
  baseConfig: SimConfig,
  seed: number,
  rawOptions: DramaScoringOptions,
): Promise<SeedHuntResult> {
  const opts = normalizeScoringOptions(rawOptions);
  const candidateSeed = seed >>> 0;
  const seedConfig = sanitizeConfig({
    ...baseConfig,
    seed: candidateSeed,
    appendages: { ...baseConfig.appendages },
    rules: baseConfig.rules.map((r) => ({
      id: r.id,
      enabled: r.enabled,
      params: { ...r.params },
    })),
  });

  const lavaRule = seedConfig.rules.find((r) => r.id === 'rising-lava');
  const lavaBaseSpeed = lavaRule?.enabled ? (lavaRule.params['baseSpeed'] ?? 2.8) : 0;

  const engine = await SimulationEngine.create(
    buildProceduralTrack,
    seedConfig,
    new RuleRegistry(),
  );

  try {
    const totalEntities = engine.entities.length;
    const worstRankRatio = new Float32Array(totalEntities);
    const minLavaDist = new Float32Array(totalEntities);
    minLavaDist.fill(Number.POSITIVE_INFINITY);
    const elimTimesSec: number[] = [];

    // Do NOT attach a `collision` listener so SimulationEngine skips per-collision event allocation.
    const offElim = engine.events.on('eliminated', () => {
      elimTimesSec.push(engine.simTime);
    });

    let lockedLeaderId: number | null = null;
    let candidateLeaderId: number | null = null;
    let candidateDwellSamples = 0;
    let leadChanges = 0;

    const maxTicks = Math.max(1, Math.round(opts.maxSimCapSec / FIXED_DT));

    try {
      for (let step = 0; step < maxTicks && engine.winner === null; step++) {
        engine.stepFixed();

        if (step % SAMPLE_INTERVAL_TICKS === 0) {
          const ranking = engine.getRanking();
          const aliveCount = ranking.length;
          if (aliveCount > 0) {
            const topId = ranking[0] as number;
            const topEntity = engine.entities[topId];

            // Filtered #1 lead swap detection (ignores 1-tick ramp oscillations)
            if (lockedLeaderId === null) {
              lockedLeaderId = topId;
            } else {
              const lockedEntity = engine.entities[lockedLeaderId];
              if (!lockedEntity?.alive) {
                lockedLeaderId = topId;
                candidateLeaderId = null;
                candidateDwellSamples = 0;
              } else if (topId === lockedLeaderId) {
                candidateLeaderId = null;
                candidateDwellSamples = 0;
              } else if (topEntity?.alive) {
                const marginM = topEntity.progressScore - lockedEntity.progressScore;
                if (marginM > LEAD_CHANGE_MARGIN_M) {
                  if (candidateLeaderId === topId) {
                    candidateDwellSamples += 1;
                  } else {
                    candidateLeaderId = topId;
                    candidateDwellSamples = 1;
                  }
                  if (candidateDwellSamples >= LEAD_CHANGE_DWELL_SAMPLES) {
                    leadChanges += 1;
                    lockedLeaderId = topId;
                    candidateLeaderId = null;
                    candidateDwellSamples = 0;
                  }
                } else {
                  candidateLeaderId = null;
                  candidateDwellSamples = 0;
                }
              }
            }

            // Track worst mid-race rank percentile after warmup
            if (engine.simTime >= COMEBACK_WARMUP_SEC && aliveCount > 1) {
              const denom = aliveCount - 1;
              for (let r = 0; r < aliveCount; r++) {
                const id = ranking[r] as number;
                const ratio = r / denom;
                if (ratio > (worstRankRatio[id] ?? 0)) {
                  worstRankRatio[id] = ratio;
                }
              }
            }

            // Track closest Rising Lava survival distance for alive orbs along active sweep axis
            const hazards = engine.hazards;
            const lFront = hazards.lavaFront ?? hazards.lavaY;
            if (hazards.lavaActive && lFront !== null) {
              const lDir = hazards.lavaDirection;
              for (let r = 0; r < aliveCount; r++) {
                const id = ranking[r] as number;
                const e = engine.entities[id];
                if (!e) continue;
                const distM = computeLavaDistanceM(lDir, lFront, e.x, e.y);
                if (distM < (minLavaDist[id] ?? Number.POSITIVE_INFINITY)) {
                  minLavaDist[id] = distM;
                }
              }
            }
          }
        }
      }
    } finally {
      offElim();
    }

    const winner = engine.winner;
    const timedOut = winner === null;
    const durationSec = winner ? winner.timeSec : engine.simTime;
    const eliminatedCount = totalEntities - engine.aliveCount;

    // Guardrail #3: photo-finish margin with safe non-lava fallback (zero NaN / div-by-zero)
    let finishGapSec = 99;
    let comebackRankPct = 0;
    let winnerMinLavaDist: number | null = null;

    if (winner !== null) {
      comebackRankPct = (worstRankRatio[winner.id] ?? 0) * 100;
      const recordedDist = minLavaDist[winner.id] ?? Number.POSITIVE_INFINITY;
      winnerMinLavaDist = Number.isFinite(recordedDist) ? recordedDist : null;

      if (engine.aliveCount === 0) {
        // Simultaneous final-tick tiebreaker -> exact 0.00s photo finish
        finishGapSec = 0;
      } else {
        const hazards = engine.hazards;
        const winnerEntity = engine.entities[winner.id];
        const stageMul =
          hazards.lavaStage >= 3 ? 1.35 : hazards.lavaStage === 2 ? 0.9 : 0.55;
        const effectiveLavaSpeed = lavaBaseSpeed * stageMul;

        const lFront = hazards.lavaFront ?? hazards.lavaY;
        if (
          hazards.lavaActive &&
          lFront !== null &&
          effectiveLavaSpeed > 0.05 &&
          winnerEntity
        ) {
          finishGapSec =
            computeLavaDistanceM(hazards.lavaDirection, lFront, winnerEntity.x, winnerEntity.y) /
            effectiveLavaSpeed;
        } else if (elimTimesSec.length >= 2) {
          // Non-lava fallback (e.g., Sudden Death Gate only): #3 -> #2 final showdown interval
          const lastElim = elimTimesSec[elimTimesSec.length - 1] as number;
          const prevElim = elimTimesSec[elimTimesSec.length - 2] as number;
          finishGapSec = Math.max(0, lastElim - prevElim);
        } else {
          finishGapSec = 0;
        }
      }
    }

    return scoreRunTelemetry(
      {
        seed: candidateSeed,
        durationSec,
        winnerId: winner?.id ?? null,
        winnerName: winner?.name ?? null,
        winnerColor: winner?.colorHex ?? null,
        finishGapSec,
        leadChanges,
        comebackRankPct,
        minLavaDistM: winnerMinLavaDist,
        eliminatedCount,
        totalEntities,
        timedOut,
        elimTimesSec,
      },
      opts,
    );
  } finally {
    // MANDATORY: free Rapier2D WASM world & event queue after every single seed
    engine.dispose();
  }
}
