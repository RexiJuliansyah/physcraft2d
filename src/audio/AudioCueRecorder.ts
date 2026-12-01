import type { GravityFlipPhase, LaserSweeperPhase } from '../engine/types';
import { mapCollisionPitch, type AudioCue } from './synthGraph';

export interface RecordedAudioCue {
  readonly timeSec: number; // Exact output video timestamp (frameIndex / 60)
  readonly cue: AudioCue;
}

export interface RumbleSample {
  readonly timeSec: number;
  readonly level: number; // 0..1 normalized gain multiplier (pre-master)
}

const MAX_CONCURRENT_VOICES = 12;
const COLLISION_VOICE_DURATION_SEC = 0.055;
const PITCH_BAND_COOLDOWN_SEC = 0.025;
const MIN_COLLISION_IMPULSE = 1.6;
const ELIM_COOLDOWN_SEC = 0.04;
const BLACK_HOLE_SLINGSHOT_COOLDOWN_SEC = 0.045;
const BLACK_HOLE_ELIM_COOLDOWN_SEC = 0.06;
const GRAVITY_FLIP_CUE_COOLDOWN_SEC = 0.1;
const PISTON_SLAM_COOLDOWN_SEC = 0.09;
const ORB_CRUSHED_COOLDOWN_SEC = 0.04;
const BOOST_PAD_COOLDOWN_SEC = 0.035;
const BOOST_VOICE_DURATION_SEC = 0.16;
const MAX_CONCURRENT_BOOST_VOICES = 4;
const LASER_PHASE_COOLDOWN_SEC = 0.1;
const LASER_ELIM_COOLDOWN_SEC = 0.045;
const LASER_DEFLECT_COOLDOWN_SEC = 0.04;
const LASER_VOICE_DURATION_SEC = 0.13;
const MAX_CONCURRENT_LASER_VOICES = 4;
const SAW_DEPLOY_COOLDOWN_SEC = 0.12;
const SAW_SLICE_COOLDOWN_SEC = 0.045;
const SAW_VOICE_DURATION_SEC = 0.12;
const MAX_CONCURRENT_SAW_VOICES = 4;
const WIND_GUST_COOLDOWN_SEC = 0.075;
const WIND_VOICE_DURATION_SEC = 0.16;
const MAX_CONCURRENT_WIND_VOICES = 3;
const CLOSING_WALL_ENGAGE_COOLDOWN_SEC = 0.12;
const CLOSING_WALL_CRUSH_COOLDOWN_SEC = 0.045;
const CLOSING_WALL_VOICE_DURATION_SEC = 0.125;
const MAX_CONCURRENT_CLOSING_WALL_VOICES = 4;

/**
 * Records exact output-video-timeline audio cues during offline WebCodecs export.
 * CRITICAL: All timestamps use output video presentation time (`frameIndex / 60`), NEVER raw
 * `engine.simTime`, so `0.25x` Auto Slow-Mo remains 100% frame-accurate in A/V sync.
 */
export class AudioCueRecorder {
  private readonly recordedCues: RecordedAudioCue[] = [];
  private readonly rumbleCurve: RumbleSample[] = [];
  private readonly bandLastTimeSec = new Float64Array(8);
  private readonly activeVoiceEnds: number[] = [];
  private readonly activeBoostVoiceEnds: number[] = [];
  private readonly activeLaserVoiceEnds: number[] = [];
  private readonly activeSawVoiceEnds: number[] = [];
  private readonly activeWindVoiceEnds: number[] = [];
  private readonly activeClosingWallVoiceEnds: number[] = [];
  private lastElimTimeSec = -1;
  private lastBlackHoleSlingshotTimeSec = -1;
  private lastBlackHoleElimTimeSec = -1;
  private lastGravityFlipTimeSec = -1;
  private lastPistonSlamTimeSec = -1;
  private lastOrbCrushedTimeSec = -1;
  private lastBoostPadTimeSec = -1;
  private lastLaserPhaseTimeSec = -1;
  private lastLaserElimTimeSec = -1;
  private lastLaserDeflectTimeSec = -1;
  private lastSawDeployTimeSec = -1;
  private lastSawSliceTimeSec = -1;
  private lastWindGustTimeSec = -1;
  private lastClosingWallEngageTimeSec = -1;
  private lastClosingWallCrushTimeSec = -1;
  private lastRumbleSampleSec = -1;

  constructor() {
    this.reset();
  }

  reset(): void {
    this.recordedCues.length = 0;
    this.rumbleCurve.length = 0;
    this.bandLastTimeSec.fill(-1);
    this.activeVoiceEnds.length = 0;
    this.activeBoostVoiceEnds.length = 0;
    this.activeLaserVoiceEnds.length = 0;
    this.activeSawVoiceEnds.length = 0;
    this.activeWindVoiceEnds.length = 0;
    this.activeClosingWallVoiceEnds.length = 0;
    this.lastElimTimeSec = -1;
    this.lastBlackHoleSlingshotTimeSec = -1;
    this.lastBlackHoleElimTimeSec = -1;
    this.lastGravityFlipTimeSec = -1;
    this.lastPistonSlamTimeSec = -1;
    this.lastOrbCrushedTimeSec = -1;
    this.lastBoostPadTimeSec = -1;
    this.lastLaserPhaseTimeSec = -1;
    this.lastLaserElimTimeSec = -1;
    this.lastLaserDeflectTimeSec = -1;
    this.lastSawDeployTimeSec = -1;
    this.lastSawSliceTimeSec = -1;
    this.lastWindGustTimeSec = -1;
    this.lastClosingWallEngageTimeSec = -1;
    this.lastClosingWallCrushTimeSec = -1;
    this.lastRumbleSampleSec = -1;
  }

  get cues(): readonly RecordedAudioCue[] {
    return this.recordedCues;
  }

  get rumbleSamples(): readonly RumbleSample[] {
    return this.rumbleCurve;
  }

  recordCollision(outputTimeSec: number, impulse: number, radiusM: number): boolean {
    if (impulse < MIN_COLLISION_IMPULSE) return false;

    // Prune expired voices at outputTimeSec
    for (let i = this.activeVoiceEnds.length - 1; i >= 0; i--) {
      if ((this.activeVoiceEnds[i] ?? 0) <= outputTimeSec) {
        this.activeVoiceEnds.splice(i, 1);
      }
    }
    if (this.activeVoiceEnds.length >= MAX_CONCURRENT_VOICES) return false;

    const { band } = mapCollisionPitch(impulse, radiusM);
    const lastBandTime = this.bandLastTimeSec[band] ?? -1;
    if (lastBandTime >= 0 && outputTimeSec - lastBandTime < PITCH_BAND_COOLDOWN_SEC) {
      return false;
    }

    this.bandLastTimeSec[band] = outputTimeSec;
    this.activeVoiceEnds.push(outputTimeSec + COLLISION_VOICE_DURATION_SEC);
    this.recordedCues.push({
      timeSec: outputTimeSec,
      cue: { type: 'collision', impulse, radius: radiusM },
    });
    return true;
  }

  recordElimination(outputTimeSec: number, reason: string): boolean {
    if (reason === 'blackHole') {
      if (
        this.lastBlackHoleElimTimeSec >= 0 &&
        outputTimeSec - this.lastBlackHoleElimTimeSec < BLACK_HOLE_ELIM_COOLDOWN_SEC
      ) {
        return false;
      }
      this.lastBlackHoleElimTimeSec = outputTimeSec;
      this.recordedCues.push({
        timeSec: outputTimeSec,
        cue: { type: 'blackHoleElimination' },
      });
      return true;
    }

    if (reason === 'crushed') {
      if (
        this.lastOrbCrushedTimeSec >= 0 &&
        outputTimeSec - this.lastOrbCrushedTimeSec < ORB_CRUSHED_COOLDOWN_SEC
      ) {
        return false;
      }
      this.lastOrbCrushedTimeSec = outputTimeSec;
      this.recordedCues.push({
        timeSec: outputTimeSec,
        cue: { type: 'orbCrushed' },
      });
      return true;
    }

    if (reason === 'laser') {
      if (
        this.lastLaserElimTimeSec >= 0 &&
        outputTimeSec - this.lastLaserElimTimeSec < LASER_ELIM_COOLDOWN_SEC
      ) {
        return false;
      }
      for (let i = this.activeLaserVoiceEnds.length - 1; i >= 0; i--) {
        if ((this.activeLaserVoiceEnds[i] ?? 0) <= outputTimeSec) {
          this.activeLaserVoiceEnds.splice(i, 1);
        }
      }
      if (this.activeLaserVoiceEnds.length >= MAX_CONCURRENT_LASER_VOICES) {
        return false;
      }
      this.lastLaserElimTimeSec = outputTimeSec;
      this.activeLaserVoiceEnds.push(outputTimeSec + LASER_VOICE_DURATION_SEC);
      this.recordedCues.push({
        timeSec: outputTimeSec,
        cue: { type: 'laserElimination' },
      });
      return true;
    }

    if (reason === 'sawblade') {
      if (
        this.lastSawSliceTimeSec >= 0 &&
        outputTimeSec - this.lastSawSliceTimeSec < SAW_SLICE_COOLDOWN_SEC
      ) {
        return false;
      }
      for (let i = this.activeSawVoiceEnds.length - 1; i >= 0; i--) {
        if ((this.activeSawVoiceEnds[i] ?? 0) <= outputTimeSec) {
          this.activeSawVoiceEnds.splice(i, 1);
        }
      }
      if (this.activeSawVoiceEnds.length >= MAX_CONCURRENT_SAW_VOICES) {
        return false;
      }
      this.lastSawSliceTimeSec = outputTimeSec;
      this.activeSawVoiceEnds.push(outputTimeSec + SAW_VOICE_DURATION_SEC);
      this.recordedCues.push({
        timeSec: outputTimeSec,
        cue: { type: 'sawSlice' },
      });
      return true;
    }

    if (reason === 'closingWall' || reason === 'closingWallSpiked') {
      if (
        this.lastClosingWallCrushTimeSec >= 0 &&
        outputTimeSec - this.lastClosingWallCrushTimeSec < CLOSING_WALL_CRUSH_COOLDOWN_SEC
      ) {
        return false;
      }
      for (let i = this.activeClosingWallVoiceEnds.length - 1; i >= 0; i--) {
        if ((this.activeClosingWallVoiceEnds[i] ?? 0) <= outputTimeSec) {
          this.activeClosingWallVoiceEnds.splice(i, 1);
        }
      }
      if (this.activeClosingWallVoiceEnds.length >= MAX_CONCURRENT_CLOSING_WALL_VOICES) {
        return false;
      }
      this.lastClosingWallCrushTimeSec = outputTimeSec;
      this.activeClosingWallVoiceEnds.push(outputTimeSec + CLOSING_WALL_VOICE_DURATION_SEC);
      this.recordedCues.push({
        timeSec: outputTimeSec,
        cue: { type: 'closingWallCrush' },
      });
      return true;
    }

    if (this.lastElimTimeSec >= 0 && outputTimeSec - this.lastElimTimeSec < ELIM_COOLDOWN_SEC) {
      return false;
    }
    this.lastElimTimeSec = outputTimeSec;
    this.recordedCues.push({
      timeSec: outputTimeSec,
      cue: { type: 'eliminated', reason },
    });
    return true;
  }

  recordBlackHoleSlingshot(outputTimeSec: number): boolean {
    if (
      this.lastBlackHoleSlingshotTimeSec >= 0 &&
      outputTimeSec - this.lastBlackHoleSlingshotTimeSec < BLACK_HOLE_SLINGSHOT_COOLDOWN_SEC
    ) {
      return false;
    }
    this.lastBlackHoleSlingshotTimeSec = outputTimeSec;
    this.recordedCues.push({
      timeSec: outputTimeSec,
      cue: { type: 'blackHoleSlingshot' },
    });
    return true;
  }

  recordGravityFlipPhase(
    outputTimeSec: number,
    phase: GravityFlipPhase,
    prevPhase: GravityFlipPhase,
  ): boolean {
    const cueType =
      phase === 'warning'
        ? 'gravityFlipWarning'
        : phase === 'flipped'
          ? 'gravityFlipStart'
          : prevPhase === 'flipped'
            ? 'gravityFlipEnd'
            : null;
    if (!cueType) return false;
    if (
      this.lastGravityFlipTimeSec >= 0 &&
      outputTimeSec - this.lastGravityFlipTimeSec < GRAVITY_FLIP_CUE_COOLDOWN_SEC
    ) {
      return false;
    }
    this.lastGravityFlipTimeSec = outputTimeSec;
    this.recordedCues.push({
      timeSec: outputTimeSec,
      cue: { type: cueType },
    });
    return true;
  }

  recordPistonSlam(outputTimeSec: number): boolean {
    if (
      this.lastPistonSlamTimeSec >= 0 &&
      outputTimeSec - this.lastPistonSlamTimeSec < PISTON_SLAM_COOLDOWN_SEC
    ) {
      return false;
    }
    this.lastPistonSlamTimeSec = outputTimeSec;
    this.recordedCues.push({
      timeSec: outputTimeSec,
      cue: { type: 'pistonSlam' },
    });
    return true;
  }

  recordBoostPadHit(outputTimeSec: number): boolean {
    if (
      this.lastBoostPadTimeSec >= 0 &&
      outputTimeSec - this.lastBoostPadTimeSec < BOOST_PAD_COOLDOWN_SEC
    ) {
      return false;
    }
    for (let i = this.activeBoostVoiceEnds.length - 1; i >= 0; i--) {
      if ((this.activeBoostVoiceEnds[i] ?? 0) <= outputTimeSec) {
        this.activeBoostVoiceEnds.splice(i, 1);
      }
    }
    if (this.activeBoostVoiceEnds.length >= MAX_CONCURRENT_BOOST_VOICES) {
      return false;
    }
    this.lastBoostPadTimeSec = outputTimeSec;
    this.activeBoostVoiceEnds.push(outputTimeSec + BOOST_VOICE_DURATION_SEC);
    this.recordedCues.push({
      timeSec: outputTimeSec,
      cue: { type: 'boostPadHit' },
    });
    return true;
  }

  recordLaserPhase(
    outputTimeSec: number,
    phase: LaserSweeperPhase,
    prevPhase: LaserSweeperPhase,
  ): boolean {
    const cueType =
      phase === 'charging' && prevPhase !== 'charging'
        ? 'laserCharge'
        : phase === 'firing' && prevPhase !== 'firing'
          ? 'laserFire'
          : null;
    if (!cueType) return false;
    if (
      this.lastLaserPhaseTimeSec >= 0 &&
      outputTimeSec - this.lastLaserPhaseTimeSec < LASER_PHASE_COOLDOWN_SEC
    ) {
      return false;
    }
    this.lastLaserPhaseTimeSec = outputTimeSec;
    this.recordedCues.push({
      timeSec: outputTimeSec,
      cue: { type: cueType },
    });
    return true;
  }

  recordLaserDeflect(outputTimeSec: number): boolean {
    if (
      this.lastLaserDeflectTimeSec >= 0 &&
      outputTimeSec - this.lastLaserDeflectTimeSec < LASER_DEFLECT_COOLDOWN_SEC
    ) {
      return false;
    }
    for (let i = this.activeLaserVoiceEnds.length - 1; i >= 0; i--) {
      if ((this.activeLaserVoiceEnds[i] ?? 0) <= outputTimeSec) {
        this.activeLaserVoiceEnds.splice(i, 1);
      }
    }
    if (this.activeLaserVoiceEnds.length >= MAX_CONCURRENT_LASER_VOICES) {
      return false;
    }
    this.lastLaserDeflectTimeSec = outputTimeSec;
    this.activeLaserVoiceEnds.push(outputTimeSec + LASER_VOICE_DURATION_SEC);
    this.recordedCues.push({
      timeSec: outputTimeSec,
      cue: { type: 'laserDeflect' },
    });
    return true;
  }

  recordSawDeploy(outputTimeSec: number): boolean {
    if (
      this.lastSawDeployTimeSec >= 0 &&
      outputTimeSec - this.lastSawDeployTimeSec < SAW_DEPLOY_COOLDOWN_SEC
    ) {
      return false;
    }
    this.lastSawDeployTimeSec = outputTimeSec;
    this.recordedCues.push({
      timeSec: outputTimeSec,
      cue: { type: 'sawDeploy' },
    });
    return true;
  }

  recordWindGust(outputTimeSec: number): boolean {
    if (
      this.lastWindGustTimeSec >= 0 &&
      outputTimeSec - this.lastWindGustTimeSec < WIND_GUST_COOLDOWN_SEC
    ) {
      return false;
    }
    for (let i = this.activeWindVoiceEnds.length - 1; i >= 0; i--) {
      if ((this.activeWindVoiceEnds[i] ?? 0) <= outputTimeSec) {
        this.activeWindVoiceEnds.splice(i, 1);
      }
    }
    if (this.activeWindVoiceEnds.length >= MAX_CONCURRENT_WIND_VOICES) {
      return false;
    }
    this.lastWindGustTimeSec = outputTimeSec;
    this.activeWindVoiceEnds.push(outputTimeSec + WIND_VOICE_DURATION_SEC);
    this.recordedCues.push({
      timeSec: outputTimeSec,
      cue: { type: 'windGust' },
    });
    return true;
  }

  recordClosingWallEngage(outputTimeSec: number): boolean {
    if (
      this.lastClosingWallEngageTimeSec >= 0 &&
      outputTimeSec - this.lastClosingWallEngageTimeSec < CLOSING_WALL_ENGAGE_COOLDOWN_SEC
    ) {
      return false;
    }
    this.lastClosingWallEngageTimeSec = outputTimeSec;
    this.recordedCues.push({
      timeSec: outputTimeSec,
      cue: { type: 'closingWallEngage' },
    });
    return true;
  }

  recordStageChanged(outputTimeSec: number, stage: number): void {
    this.recordedCues.push({
      timeSec: outputTimeSec,
      cue: { type: 'stageChanged', stage },
    });
  }

  recordWinnerFound(outputTimeSec: number): void {
    this.recordedCues.push({
      timeSec: outputTimeSec,
      cue: { type: 'winnerFound' },
    });
  }

  /**
   * Samples the continuous lava rumble envelope every ~0.1s (or immediately on state drop to 0).
   * Matches live `ProceduralAudioEngine.updateRumble` scaling.
   */
  recordRumble(
    outputTimeSec: number,
    lavaActive: boolean,
    lavaStage: number,
    proximity01: number,
    lowRumblePct: number,
    isOutro: boolean,
  ): void {
    const targetLevel =
      !lavaActive || isOutro || lowRumblePct <= 0
        ? 0
        : Math.max(0, Math.min(1, lowRumblePct / 100)) *
          (0.06 + Math.min(3, Math.max(1, lavaStage)) * 0.045) *
          (0.4 + Math.max(0, Math.min(1, proximity01)) * 0.6);

    const prev = this.rumbleCurve[this.rumbleCurve.length - 1];
    const droppedToZero = prev !== undefined && prev.level > 0 && targetLevel === 0;
    if (
      !droppedToZero &&
      this.lastRumbleSampleSec >= 0 &&
      outputTimeSec - this.lastRumbleSampleSec < 0.099
    ) {
      return;
    }
    this.lastRumbleSampleSec = outputTimeSec;
    this.rumbleCurve.push({ timeSec: outputTimeSec, level: targetLevel });
  }
}
