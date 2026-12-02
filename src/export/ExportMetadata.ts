import type {
  AppendageConfig,
  Arena,
  ArenaOrientation,
  AspectRatio,
  Bounds,
  BrandingConfig,
  CameraConfig,
  CameraMode,
  EntityRecord,
  ExportProfileId,
  ObstaclePresetId,
  RuleId,
  SimConfig,
  VisualThemeId,
  WinnerRecord,
} from '../engine/types';
import { EXPORT_FPS } from './ExportProfiles';

export type ExportDurationModeMeta = 'winner' | 'fixed';

export interface ExportOrbRef {
  readonly id: number;
  readonly name: string;
  readonly color: string; // "#rrggbb" CSS hex
}

export interface ExportPodiumEntry extends ExportOrbRef {
  readonly rank: 1 | 2 | 3;
  readonly status: 'winner' | 'finished' | 'alive' | 'eliminated';
  /** Output video timestamp (s) when finished or eliminated; null if still alive at clip end. */
  readonly t: number | null;
  readonly eliminatedBy?: string | null;
}

export type ExportHighlightType =
  | 'first_hit'
  | 'hazard_banner'
  | 'slow_mo_start'
  | 'first_elimination'
  | 'survivor_milestone'
  | 'lead_change'
  | 'late_elimination'
  | 'winner';

export interface ExportHighlightEvent {
  readonly t: number; // Output video timestamp (s) relative to MP4 start
  readonly frame: number; // Exact 0-based MP4 frame index
  readonly simTimeSec: number; // Engine physics clock (s)
  readonly type: ExportHighlightType;
  readonly label: string;
  readonly orb?: ExportOrbRef;
  readonly alive?: number;
  readonly reason?: string;
}

export interface ExportHudTimelineSample {
  readonly t: number; // Sampled every 0.25s (0, 0.25, 0.5, ...) + final frame
  readonly alive: number;
  readonly eliminated: number;
  readonly top3: readonly ExportOrbRef[];
}

export interface ExportMetadataV1 {
  readonly version: 1;
  readonly exportedAt: string; // ISO-8601 timestamp
  readonly video: {
    readonly filename: string;
    readonly metaFilename: string;
    readonly profileId: ExportProfileId;
    readonly aspectRatio: AspectRatio;
    readonly width: number;
    readonly height: number;
    readonly fps: 60;
    readonly totalFrames: number;
    readonly durationSec: number;
    readonly outroFrames: number;
    readonly hasAudio: boolean;
    readonly audioMuted: boolean;
    readonly cleanExport: boolean;
  };
  readonly stage: {
    readonly source: 'preset' | 'custom';
    readonly id: string;
    readonly name: string;
    readonly presetId: ObstaclePresetId;
    readonly orientation: ArenaOrientation;
    readonly bounds: Bounds;
    readonly hasFinishLine: boolean;
    readonly hazards: readonly string[];
  };
  readonly simulation: {
    readonly seed: number;
    readonly seedLabel: string;
    readonly totalOrbs: number;
    readonly finalAliveCount: number;
    readonly finalEliminatedCount: number;
    readonly simDurationSec: number;
    readonly durationMode: ExportDurationModeMeta;
    readonly timedOut: boolean;
    readonly firstHitSec: number | null;
    readonly totalCollisions: number;
    readonly totalEliminations: number;
    readonly leadChanges: number;
    readonly gravity: number;
    readonly elasticity: number;
    readonly baseRadiusPx: number;
    readonly cameraMode: CameraMode;
    readonly autoSlowMo: boolean;
    readonly visualTheme: VisualThemeId;
    readonly appendages: AppendageConfig;
    readonly activeRules: readonly {
      readonly id: RuleId;
      readonly params: Readonly<Record<string, number>>;
    }[];
    readonly branding: {
      readonly watermarkText: string;
      readonly endCardCta: string;
    };
  };
  readonly winner: {
    readonly id: number;
    readonly name: string;
    readonly color: string;
    readonly t: number;
    readonly frame: number;
    readonly simTimeSec: number;
    readonly winCondition: 'finish' | 'lastSurvivor';
  } | null;
  readonly podium: readonly ExportPodiumEntry[];
  readonly highlights: readonly ExportHighlightEvent[];
  readonly timeline: readonly ExportHudTimelineSample[];
}

/** Formats a 24-bit integer color (e.g. `0x22d3ee`) as a CSS hex string (`"#22d3ee"`). */
export function formatHexColor(colorHex: number): string {
  return `#${((colorHex >>> 0) & 0xffffff).toString(16).padStart(6, '0')}`;
}

/** Extracts active/non-empty physical hazard types present in the arena in deterministic order. */
export function extractStageHazards(arena: Arena): readonly string[] {
  const hazards: string[] = [];
  if (arena.pistons.length > 0) hazards.push('pistons');
  if (arena.sawblades.length > 0) hazards.push('sawblades');
  if (arena.windZones.length > 0) hazards.push('windZones');
  if (arena.closingWalls.length > 0) hazards.push('closingWalls');
  if ((arena.lavaZones?.length ?? 0) > 0) hazards.push('lavaZones');
  if ((arena.blackHoles?.length ?? 0) > 0) hazards.push('blackHoles');
  if ((arena.laserBeams?.length ?? 0) > 0) hazards.push('laserBeams');
  if ((arena.suddenDeathGates?.length ?? 0) > 0) hazards.push('suddenDeathGates');
  if (arena.kinematics.length > 0) hazards.push('spinners');
  if (arena.boostPads.length > 0) hazards.push('boostPads');
  if (arena.conveyorBelts.length > 0 || arena.conveyorSpeed > 0) hazards.push('conveyorBelts');
  return hazards;
}

function roundSec(sec: number): number {
  return Math.round(sec * 1000) / 1000;
}

function toOrbRef(entity: { readonly id: number; readonly name: string; readonly colorHex: number }): ExportOrbRef {
  return {
    id: entity.id,
    name: entity.name,
    color: formatHexColor(entity.colorHex),
  };
}

/** 0.25s timeline sampling cadence = 15 frames at 60 FPS. */
export const TIMELINE_SAMPLE_STRIDE_FRAMES = 15;
const LEAD_CHANGE_MARGIN_M = 1.2;
const LEAD_CHANGE_DWELL_SAMPLES = 3; // 0.30s at 10 Hz (every 6 frames)
const LEAD_CHECK_STRIDE_FRAMES = 6;
const FIRST_HIT_MIN_IMPULSE = 0.5;

export interface ExportTelemetryFinalizeInput {
  readonly filename: string;
  readonly metaFilename: string;
  readonly profileId: ExportProfileId;
  readonly aspectRatio: AspectRatio;
  readonly width: number;
  readonly height: number;
  readonly totalFrames: number;
  readonly outroFramesRendered: number;
  readonly hasAudio: boolean;
  readonly audioMuted: boolean;
  readonly cleanExport: boolean;
  readonly durationMode: ExportDurationModeMeta;
  readonly simConfig: SimConfig;
  readonly cameraConfig: CameraConfig;
  readonly visualTheme: VisualThemeId;
  readonly branding: BrandingConfig;
  readonly arena: Arena;
  readonly entities: readonly EntityRecord[];
  readonly aliveCount: number;
  readonly simTime: number;
  readonly winner: WinnerRecord | null;
  readonly ranking: readonly number[];
  readonly exportedAt?: string;
}

interface EliminatedMetaRecord {
  readonly id: number;
  readonly t: number;
  readonly tick: number;
  readonly reason: string;
}

/**
 * Pure deterministic collector for Remotion-ready `.meta.json` telemetry.
 * Runs inside `WebCodecsExporter` decoupled from `PixiRenderer` so Clean Export HUD
 * suppression never interferes with telemetry capture. All video timestamps use
 * output video presentation time (`frameIndex / 60`).
 */
export class ExportTelemetryCollector {
  private readonly totalOrbs: number;
  private readonly timelineSamples: ExportHudTimelineSample[] = [];
  private readonly highlightEvents: ExportHighlightEvent[] = [];
  private readonly eliminatedMap = new Map<number, EliminatedMetaRecord>();
  private readonly crossedMilestones = new Set<string>();

  private firstHitSec: number | null = null;
  private firstRawHitFrame: number | null = null;
  private firstRawHitSimTime = 0;
  private totalCollisions = 0;
  private totalEliminations = 0;
  private leadChanges = 0;

  private lockedLeaderId: number | null = null;
  private candidateLeaderId: number | null = null;
  private candidateDwellSamples = 0;
  private prevSlowMoActive = false;

  private winnerMeta: ExportMetadataV1['winner'] = null;
  private lastSampledFrame = -1;

  constructor(totalOrbs: number) {
    this.totalOrbs = totalOrbs;
  }

  recordCollision(frameIndex: number, simTimeSec: number, impulse: number): void {
    this.totalCollisions += 1;
    if (this.firstRawHitFrame === null) {
      this.firstRawHitFrame = frameIndex;
      this.firstRawHitSimTime = simTimeSec;
    }
    if (this.firstHitSec === null && impulse >= FIRST_HIT_MIN_IMPULSE) {
      const t = roundSec(frameIndex / EXPORT_FPS);
      this.firstHitSec = t;
      this.highlightEvents.push({
        t,
        frame: frameIndex,
        simTimeSec: roundSec(simTimeSec),
        type: 'first_hit',
        label: 'First Impact',
      });
    }
  }

  recordStageBanner(frameIndex: number, simTimeSec: number, label: string): void {
    this.highlightEvents.push({
      t: roundSec(frameIndex / EXPORT_FPS),
      frame: frameIndex,
      simTimeSec: roundSec(simTimeSec),
      type: 'hazard_banner',
      label,
    });
  }

  recordElimination(
    frameIndex: number,
    simTimeSec: number,
    entityId: number,
    name: string,
    colorHex: number,
    reason: string,
    tick: number,
    aliveAfter: number,
  ): void {
    const t = roundSec(frameIndex / EXPORT_FPS);
    this.totalEliminations += 1;
    if (!this.eliminatedMap.has(entityId)) {
      this.eliminatedMap.set(entityId, { id: entityId, t, tick, reason });
    }

    const orb = toOrbRef({ id: entityId, name, colorHex });

    if (this.totalEliminations === 1) {
      this.highlightEvents.push({
        t,
        frame: frameIndex,
        simTimeSec: roundSec(simTimeSec),
        type: 'first_elimination',
        label: `First Elimination: ${name}`,
        orb,
        alive: aliveAfter,
        reason,
      });
    }

    // Survivor count milestones (50% eliminated, Top 10, Top 5, Final 3, Final 2)
    const halfThreshold = Math.floor(this.totalOrbs * 0.5);
    if (
      this.totalOrbs >= 8 &&
      aliveAfter <= halfThreshold &&
      !this.crossedMilestones.has('half')
    ) {
      this.crossedMilestones.add('half');
      this.highlightEvents.push({
        t,
        frame: frameIndex,
        simTimeSec: roundSec(simTimeSec),
        type: 'survivor_milestone',
        label: `Half Eliminated (${aliveAfter} Alive)`,
        alive: aliveAfter,
      });
    }

    const fixedMilestones: readonly { readonly count: number; readonly label: string }[] = [
      { count: 10, label: 'Top 10 Remaining' },
      { count: 5, label: 'Final 5 Remaining' },
      { count: 3, label: 'Final 3 Showdown' },
      { count: 2, label: 'Final 2 Duel' },
    ];
    for (const ms of fixedMilestones) {
      const key = `alive_${ms.count}`;
      if (
        this.totalOrbs > ms.count &&
        aliveAfter <= ms.count &&
        aliveAfter > 0 &&
        !this.crossedMilestones.has(key)
      ) {
        this.crossedMilestones.add(key);
        this.highlightEvents.push({
          t,
          frame: frameIndex,
          simTimeSec: roundSec(simTimeSec),
          type: 'survivor_milestone',
          label: ms.label,
          alive: aliveAfter,
        });
      }
    }

    if (aliveAfter <= 5 && this.totalEliminations > 1) {
      this.highlightEvents.push({
        t,
        frame: frameIndex,
        simTimeSec: roundSec(simTimeSec),
        type: 'late_elimination',
        label: `${name} eliminated (${reason})`,
        orb,
        alive: aliveAfter,
        reason,
      });
    }
  }

  recordWinner(
    frameIndex: number,
    simTimeSec: number,
    winner: WinnerRecord,
    arena: Arena,
    aliveCount: number,
    entities: readonly EntityRecord[],
    ranking: readonly number[],
  ): void {
    const t = roundSec(frameIndex / EXPORT_FPS);
    const hasFinishLine = arena.finishLineX !== null || arena.finishGates.length > 0;
    const winnerEntity = entities[winner.id];
    const crossedFinishLine =
      arena.finishLineX !== null &&
      winnerEntity !== undefined &&
      winnerEntity.x + winnerEntity.radius >= arena.finishLineX - 1e-4;
    const winCondition: 'finish' | 'lastSurvivor' =
      hasFinishLine && (crossedFinishLine || aliveCount > 1) ? 'finish' : 'lastSurvivor';

    const orb = toOrbRef(winner);
    this.winnerMeta = {
      id: winner.id,
      name: winner.name,
      color: orb.color,
      t,
      frame: frameIndex,
      simTimeSec: roundSec(winner.timeSec),
      winCondition,
    };

    this.highlightEvents.push({
      t,
      frame: frameIndex,
      simTimeSec: roundSec(simTimeSec),
      type: 'winner',
      label: `Winner: ${winner.name}`,
      orb,
      alive: aliveCount,
    });

    // Guarantee an exact timeline sample on the winner frame
    this.pushTimelineSample(frameIndex, entities, aliveCount, ranking, winner);
  }

  /**
   * Called once per rendered output frame (`frameIndex = 0, 1, 2, ...`).
   * Tracks slow-mo transitions, filtered lead changes, and 0.25s HUD timeline samples.
   */
  onFrame(
    frameIndex: number,
    simTimeSec: number,
    isSlowMoActive: boolean,
    entities: readonly EntityRecord[],
    aliveCount: number,
    ranking: readonly number[],
    winner: WinnerRecord | null,
  ): void {
    if (isSlowMoActive && !this.prevSlowMoActive) {
      this.highlightEvents.push({
        t: roundSec(frameIndex / EXPORT_FPS),
        frame: frameIndex,
        simTimeSec: roundSec(simTimeSec),
        type: 'slow_mo_start',
        label: 'Auto Slow-Mo (0.25x)',
        alive: aliveCount,
      });
    }
    this.prevSlowMoActive = isSlowMoActive;

    // Filtered #1 lead swap detection (same 1.2m margin + 0.30s dwell hysteresis as DramaScorer)
    if (winner === null && frameIndex % LEAD_CHECK_STRIDE_FRAMES === 0 && ranking.length > 0) {
      const topId = ranking[0];
      const topEntity = topId === undefined ? undefined : entities[topId];
      if (topId !== undefined && topEntity?.alive) {
        if (this.lockedLeaderId === null) {
          this.lockedLeaderId = topId;
        } else {
          const lockedEntity = entities[this.lockedLeaderId];
          if (!lockedEntity?.alive) {
            this.lockedLeaderId = topId;
            this.candidateLeaderId = null;
            this.candidateDwellSamples = 0;
          } else if (topId === this.lockedLeaderId) {
            this.candidateLeaderId = null;
            this.candidateDwellSamples = 0;
          } else {
            const marginM = topEntity.progressScore - lockedEntity.progressScore;
            if (marginM > LEAD_CHANGE_MARGIN_M) {
              if (this.candidateLeaderId === topId) {
                this.candidateDwellSamples += 1;
              } else {
                this.candidateLeaderId = topId;
                this.candidateDwellSamples = 1;
              }
              if (this.candidateDwellSamples >= LEAD_CHANGE_DWELL_SAMPLES) {
                this.leadChanges += 1;
                this.lockedLeaderId = topId;
                this.candidateLeaderId = null;
                this.candidateDwellSamples = 0;
                this.highlightEvents.push({
                  t: roundSec(frameIndex / EXPORT_FPS),
                  frame: frameIndex,
                  simTimeSec: roundSec(simTimeSec),
                  type: 'lead_change',
                  label: `New Leader: ${topEntity.name}`,
                  orb: toOrbRef(topEntity),
                  alive: aliveCount,
                });
              }
            } else {
              this.candidateLeaderId = null;
              this.candidateDwellSamples = 0;
            }
          }
        }
      }
    }

    if (frameIndex % TIMELINE_SAMPLE_STRIDE_FRAMES === 0) {
      this.pushTimelineSample(frameIndex, entities, aliveCount, ranking, winner);
    }
  }

  finalize(input: ExportTelemetryFinalizeInput): ExportMetadataV1 {
    // Fallback if collisions occurred but all were below FIRST_HIT_MIN_IMPULSE
    if (this.firstHitSec === null && this.firstRawHitFrame !== null) {
      const t = roundSec(this.firstRawHitFrame / EXPORT_FPS);
      this.firstHitSec = t;
      this.highlightEvents.push({
        t,
        frame: this.firstRawHitFrame,
        simTimeSec: roundSec(this.firstRawHitSimTime),
        type: 'first_hit',
        label: 'First Impact',
      });
      this.highlightEvents.sort((a, b) => a.frame - b.frame || a.t - b.t);
    }

    // Guarantee a final timeline sample at the last rendered frame
    if (input.totalFrames > 0) {
      const lastFrame = input.totalFrames - 1;
      if (this.lastSampledFrame !== lastFrame) {
        this.pushTimelineSample(
          lastFrame,
          input.entities,
          input.aliveCount,
          input.ranking,
          input.winner,
        );
      }
    }

    const podium = this.buildPodium(
      input.entities,
      input.ranking,
      input.winner,
      input.arena,
    );

    const hasFinishLine = input.arena.finishLineX !== null || input.arena.finishGates.length > 0;
    const customStage = input.simConfig.customStage;
    const activeRules = input.simConfig.rules
      .filter((r) => r.enabled)
      .map((r) => ({ id: r.id, params: { ...r.params } }));

    return {
      version: 1,
      exportedAt: input.exportedAt ?? new Date().toISOString(),
      video: {
        filename: input.filename,
        metaFilename: input.metaFilename,
        profileId: input.profileId,
        aspectRatio: input.aspectRatio,
        width: input.width,
        height: input.height,
        fps: EXPORT_FPS,
        totalFrames: input.totalFrames,
        durationSec: roundSec(input.totalFrames / EXPORT_FPS),
        outroFrames: input.outroFramesRendered,
        hasAudio: input.hasAudio,
        audioMuted: input.audioMuted,
        cleanExport: input.cleanExport,
      },
      stage: {
        source: customStage ? 'custom' : 'preset',
        id: customStage ? customStage.id : input.simConfig.presetId,
        name: customStage ? customStage.name : input.arena.label,
        presetId: input.simConfig.presetId,
        orientation: input.arena.orientation,
        bounds: { ...input.arena.bounds },
        hasFinishLine,
        hazards: extractStageHazards(input.arena),
      },
      simulation: {
        seed: input.simConfig.seed,
        seedLabel: `#${input.simConfig.seed}-RNG`,
        totalOrbs: input.entities.length,
        finalAliveCount: input.aliveCount,
        finalEliminatedCount: Math.max(0, input.entities.length - input.aliveCount),
        simDurationSec: roundSec(input.simTime),
        durationMode: input.durationMode,
        timedOut: input.durationMode === 'winner' && input.winner === null,
        firstHitSec: this.firstHitSec,
        totalCollisions: this.totalCollisions,
        totalEliminations: this.totalEliminations,
        leadChanges: this.leadChanges,
        gravity: input.simConfig.gravity,
        elasticity: input.simConfig.elasticity,
        baseRadiusPx: input.simConfig.baseRadiusPx,
        cameraMode: input.cameraConfig.mode,
        autoSlowMo: input.cameraConfig.autoSlowMo,
        visualTheme: input.visualTheme,
        appendages: { ...input.simConfig.appendages },
        activeRules,
        branding: {
          watermarkText: input.branding.watermarkText,
          endCardCta: input.branding.endCardCta,
        },
      },
      winner: this.winnerMeta,
      podium,
      highlights: this.highlightEvents,
      timeline: this.timelineSamples,
    };
  }

  private pushTimelineSample(
    frameIndex: number,
    entities: readonly EntityRecord[],
    aliveCount: number,
    ranking: readonly number[],
    winner: WinnerRecord | null,
  ): void {
    const t = roundSec(frameIndex / EXPORT_FPS);
    const total = entities.length;
    const eliminated = Math.max(0, total - aliveCount);
    const top3: ExportOrbRef[] = [];
    const seen = new Set<number>();

    // During winner outro (including simultaneous final-tick wipes where aliveCount === 0),
    // pin the crowned winner at #1 so the leaderboard never flickers empty.
    if (winner !== null) {
      top3.push(toOrbRef(winner));
      seen.add(winner.id);
    }

    for (let i = 0; i < ranking.length && top3.length < 3; i++) {
      const id = ranking[i];
      if (id === undefined || seen.has(id)) continue;
      const e = entities[id];
      if (!e?.alive) continue;
      top3.push(toOrbRef(e));
      seen.add(id);
    }

    const prev = this.timelineSamples[this.timelineSamples.length - 1];
    if (prev && prev.t === t) {
      this.timelineSamples[this.timelineSamples.length - 1] = {
        t,
        alive: aliveCount,
        eliminated,
        top3,
      };
    } else {
      this.timelineSamples.push({ t, alive: aliveCount, eliminated, top3 });
    }
    this.lastSampledFrame = frameIndex;
  }

  private buildPodium(
    entities: readonly EntityRecord[],
    ranking: readonly number[],
    winner: WinnerRecord | null,
    arena: Arena,
  ): readonly ExportPodiumEntry[] {
    const targetCount = Math.min(3, entities.length);
    const out: ExportPodiumEntry[] = [];
    const seen = new Set<number>();

    const nextRank = (): 1 | 2 | 3 => (out.length + 1) as 1 | 2 | 3;

    // 1. Crowned winner (if any)
    if (winner !== null && out.length < targetCount) {
      const winMeta = this.winnerMeta;
      out.push({
        rank: nextRank(),
        ...toOrbRef(winner),
        status: winMeta?.winCondition === 'finish' ? 'finished' : 'winner',
        t: winMeta?.t ?? roundSec(winner.timeSec),
      });
      seen.add(winner.id);
    }

    // 2. Live ranked survivors (also serves as full #1-#3 fallback when no orb finished yet)
    for (let i = 0; i < ranking.length && out.length < targetCount; i++) {
      const id = ranking[i];
      if (id === undefined || seen.has(id)) continue;
      const e = entities[id];
      if (!e?.alive) continue;
      out.push({
        rank: nextRank(),
        ...toOrbRef(e),
        status: 'alive',
        t: null,
      });
      seen.add(id);
    }

    // 3. Remaining slots filled from most recently eliminated orbs (longest survival first)
    if (out.length < targetCount) {
      const eliminatedCandidates = entities.filter((e) => !e.alive && !seen.has(e.id));
      const isHorizontal = arena.orientation === 'horizontal';
      eliminatedCandidates.sort((a, b) => {
        const recA = this.eliminatedMap.get(a.id);
        const recB = this.eliminatedMap.get(b.id);
        const tickA = recA?.tick ?? a.eliminatedAtTick ?? -1;
        const tickB = recB?.tick ?? b.eliminatedAtTick ?? -1;
        if (tickB !== tickA) return tickB - tickA;
        if (isHorizontal) {
          if (b.prevX !== a.prevX) return b.prevX - a.prevX;
        } else if (a.prevY !== b.prevY) {
          return a.prevY - b.prevY;
        }
        return a.id - b.id;
      });

      for (const e of eliminatedCandidates) {
        if (out.length >= targetCount) break;
        const rec = this.eliminatedMap.get(e.id);
        out.push({
          rank: nextRank(),
          ...toOrbRef(e),
          status: 'eliminated',
          t: rec?.t ?? (e.eliminatedAtTick !== null ? roundSec(e.eliminatedAtTick / EXPORT_FPS) : null),
          eliminatedBy: rec?.reason ?? e.eliminatedBy,
        });
        seen.add(e.id);
      }
    }

    return out;
  }
}
