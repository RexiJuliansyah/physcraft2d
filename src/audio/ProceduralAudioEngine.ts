import { DEFAULT_AUDIO_CONFIG } from '../engine/constants';
import type { AudioConfig, GravityFlipPhase, LaserSweeperPhase } from '../engine/types';
import {
  createBrownNoiseBuffer,
  createMasterAudioChain,
  mapCollisionPitch,
  synthesizeCue,
  type MasterAudioChain,
} from './synthGraph';

const MAX_CONCURRENT_COLLISION_VOICES = 12;
const MAX_CONCURRENT_BOOST_VOICES = 4;
const MAX_CONCURRENT_LASER_VOICES = 4;
const MAX_CONCURRENT_SAW_VOICES = 4;
const MAX_CONCURRENT_WIND_VOICES = 3;
const MAX_CONCURRENT_CLOSING_WALL_VOICES = 4;
const PITCH_BAND_COOLDOWN_MS = 25;
const MIN_COLLISION_IMPULSE = 1.6;
const BLACK_HOLE_SLINGSHOT_COOLDOWN_MS = 45;
const BLACK_HOLE_ELIM_COOLDOWN_MS = 60;
const GRAVITY_FLIP_CUE_COOLDOWN_MS = 100;
const PISTON_SLAM_COOLDOWN_MS = 90;
const ORB_CRUSHED_COOLDOWN_MS = 40;
const BOOST_PAD_COOLDOWN_MS = 35;
const LASER_PHASE_COOLDOWN_MS = 100;
const LASER_ELIM_COOLDOWN_MS = 45;
const LASER_DEFLECT_COOLDOWN_MS = 40;
const SAW_DEPLOY_COOLDOWN_MS = 120;
const SAW_SLICE_COOLDOWN_MS = 45;
const WIND_GUST_COOLDOWN_MS = 75;
const CLOSING_WALL_ENGAGE_COOLDOWN_MS = 120;
const CLOSING_WALL_CRUSH_COOLDOWN_MS = 45;

/**
 * Live Web Audio API procedural sound engine.
 * - Lazy autoplay unlock on first user interaction
 * - Voice polyphony cap (max 12) + 25ms cooldown across 8 pitch bands
 * - Continuous Low Rumble Bass smoothly gated by lava stage, run state & tab visibility (Guardrail #4)
 * - Clean node teardown & AudioContext.close() on dispose
 */
export class ProceduralAudioEngine {
  private ctx: AudioContext | null = null;
  private chain: MasterAudioChain | null = null;
  private noiseBuffer: AudioBuffer | null = null;

  // Continuous Low Rumble Bass nodes
  private rumbleNoiseSrc: AudioBufferSourceNode | null = null;
  private rumbleSubOsc: OscillatorNode | null = null;
  private rumbleGain: GainNode | null = null;

  private config: AudioConfig = { ...DEFAULT_AUDIO_CONFIG };
  private enabled = true;
  private activeCollisionVoices = 0;
  private activeBoostVoices = 0;
  private activeLaserVoices = 0;
  private activeSawVoices = 0;
  private activeWindVoices = 0;
  private activeClosingWallVoices = 0;
  private readonly bandLastPlayedMs = new Float64Array(8);
  private lastElimSoundMs = 0;
  private lastBlackHoleSlingshotMs = 0;
  private lastBlackHoleElimMs = 0;
  private lastGravityFlipCueMs = 0;
  private lastPistonSlamMs = 0;
  private lastOrbCrushedMs = 0;
  private lastBoostPadMs = 0;
  private lastLaserPhaseMs = 0;
  private lastLaserElimMs = 0;
  private lastLaserDeflectMs = 0;
  private lastSawDeployMs = 0;
  private lastSawSliceMs = 0;
  private lastWindGustMs = 0;
  private lastClosingWallEngageMs = 0;
  private lastClosingWallCrushMs = 0;
  private disposed = false;

  private readonly onVisibilityChange = (): void => {
    if (document.hidden) {
      this.rampRumbleTo(0);
    }
  };

  constructor() {
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.onVisibilityChange);
    }
  }

  /** Must be called from a user gesture (`pointerdown` / `keydown`) to satisfy browser autoplay policy. */
  unlock(): void {
    if (this.disposed || typeof window === 'undefined') return;
    const AudioCtx =
      window.AudioContext ??
      (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    if (!this.ctx) {
      try {
        const ctx = new AudioCtx();
        this.ctx = ctx;
        this.chain = createMasterAudioChain(ctx, this.enabled ? this.config.masterVolume : 0);
        this.noiseBuffer = createBrownNoiseBuffer(ctx, 2.0);
        this.initRumbleBus(ctx, this.chain.input, this.noiseBuffer);
      } catch {
        return;
      }
    }

    if (this.enabled && this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {
        // Ignore browser gesture rejections cleanly
      });
    }
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  /**
   * Studio live monitor mute/unmute toggle (never affects offline WebCodecs MP4 export audio).
   * When muted, silences master gain + continuous rumble immediately and allocates zero audio nodes.
   */
  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.rampRumbleTo(0);
      if (this.ctx && this.chain) {
        this.chain.masterGain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.01);
      }
      return;
    }
    this.unlock();
    if (this.ctx && this.chain) {
      const target = Math.max(0, Math.min(1, this.config.masterVolume / 100));
      this.chain.masterGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.02);
    }
  }

  setConfig(next: AudioConfig): void {
    this.config = { ...next };
    if (this.ctx && this.chain) {
      const target = this.enabled ? Math.max(0, Math.min(1, this.config.masterVolume / 100)) : 0;
      this.chain.masterGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.02);
      if (!this.enabled || this.config.lowRumble <= 0 || this.config.masterVolume <= 0) {
        this.rampRumbleTo(0);
      }
    }
  }

  playCollision(impulse: number, radiusM: number): void {
    if (
      this.disposed ||
      !this.enabled ||
      !this.ctx ||
      !this.chain ||
      this.ctx.state !== 'running' ||
      document.hidden ||
      this.config.masterVolume <= 0 ||
      this.config.collisionPop <= 0 ||
      impulse < MIN_COLLISION_IMPULSE
    ) {
      return;
    }

    if (this.activeCollisionVoices >= MAX_CONCURRENT_COLLISION_VOICES) return;

    const nowMs = performance.now();
    const { band } = mapCollisionPitch(impulse, radiusM);
    const lastMs = this.bandLastPlayedMs[band] ?? 0;
    if (nowMs - lastMs < PITCH_BAND_COOLDOWN_MS) return;

    this.bandLastPlayedMs[band] = nowMs;
    const osc = synthesizeCue(
      this.ctx,
      this.chain.input,
      { type: 'collision', impulse, radius: radiusM },
      this.config,
      this.ctx.currentTime,
    );
    if (osc) {
      this.activeCollisionVoices += 1;
      osc.onended = () => {
        this.activeCollisionVoices = Math.max(0, this.activeCollisionVoices - 1);
      };
    }
  }

  playElimination(reason: string): void {
    if (
      this.disposed ||
      !this.enabled ||
      !this.ctx ||
      !this.chain ||
      this.ctx.state !== 'running' ||
      document.hidden ||
      this.config.masterVolume <= 0
    ) {
      return;
    }
    const nowMs = performance.now();
    if (reason === 'blackHole') {
      if (this.config.collisionPop <= 0 && this.config.lowRumble <= 0) return;
      if (nowMs - this.lastBlackHoleElimMs < BLACK_HOLE_ELIM_COOLDOWN_MS) return;
      this.lastBlackHoleElimMs = nowMs;
      synthesizeCue(
        this.ctx,
        this.chain.input,
        { type: 'blackHoleElimination' },
        this.config,
        this.ctx.currentTime,
      );
      return;
    }

    if (reason === 'crushed') {
      if (this.config.collisionPop <= 0) return;
      if (nowMs - this.lastOrbCrushedMs < ORB_CRUSHED_COOLDOWN_MS) return;
      this.lastOrbCrushedMs = nowMs;
      synthesizeCue(
        this.ctx,
        this.chain.input,
        { type: 'orbCrushed' },
        this.config,
        this.ctx.currentTime,
        this.noiseBuffer ?? undefined,
      );
      return;
    }

    if (reason === 'laser') {
      if (this.config.collisionPop <= 0) return;
      if (this.activeLaserVoices >= MAX_CONCURRENT_LASER_VOICES) return;
      if (nowMs - this.lastLaserElimMs < LASER_ELIM_COOLDOWN_MS) return;
      this.lastLaserElimMs = nowMs;
      const osc = synthesizeCue(
        this.ctx,
        this.chain.input,
        { type: 'laserElimination' },
        this.config,
        this.ctx.currentTime,
        this.noiseBuffer ?? undefined,
      );
      if (osc) {
        this.activeLaserVoices += 1;
        osc.onended = () => {
          this.activeLaserVoices = Math.max(0, this.activeLaserVoices - 1);
        };
      }
      return;
    }

    if (reason === 'sawblade') {
      if (this.config.collisionPop <= 0) return;
      if (this.activeSawVoices >= MAX_CONCURRENT_SAW_VOICES) return;
      if (nowMs - this.lastSawSliceMs < SAW_SLICE_COOLDOWN_MS) return;
      this.lastSawSliceMs = nowMs;
      const osc = synthesizeCue(
        this.ctx,
        this.chain.input,
        { type: 'sawSlice' },
        this.config,
        this.ctx.currentTime,
        this.noiseBuffer ?? undefined,
      );
      if (osc) {
        this.activeSawVoices += 1;
        osc.onended = () => {
          this.activeSawVoices = Math.max(0, this.activeSawVoices - 1);
        };
      }
      return;
    }

    if (reason === 'closingWall' || reason === 'closingWallSpiked') {
      if (this.config.collisionPop <= 0) return;
      if (this.activeClosingWallVoices >= MAX_CONCURRENT_CLOSING_WALL_VOICES) return;
      if (nowMs - this.lastClosingWallCrushMs < CLOSING_WALL_CRUSH_COOLDOWN_MS) return;
      this.lastClosingWallCrushMs = nowMs;
      const osc = synthesizeCue(
        this.ctx,
        this.chain.input,
        { type: 'closingWallCrush' },
        this.config,
        this.ctx.currentTime,
        this.noiseBuffer ?? undefined,
      );
      if (osc) {
        this.activeClosingWallVoices += 1;
        osc.onended = () => {
          this.activeClosingWallVoices = Math.max(0, this.activeClosingWallVoices - 1);
        };
      }
      return;
    }

    if (this.config.collisionPop <= 0) return;
    if (nowMs - this.lastElimSoundMs < 40) return;
    this.lastElimSoundMs = nowMs;
    synthesizeCue(
      this.ctx,
      this.chain.input,
      { type: 'eliminated', reason },
      this.config,
      this.ctx.currentTime,
      this.noiseBuffer ?? undefined,
    );
  }

  playBlackHoleSlingshot(): void {
    if (
      this.disposed ||
      !this.enabled ||
      !this.ctx ||
      !this.chain ||
      this.ctx.state !== 'running' ||
      document.hidden ||
      this.config.masterVolume <= 0 ||
      this.config.collisionPop <= 0
    ) {
      return;
    }
    const nowMs = performance.now();
    if (nowMs - this.lastBlackHoleSlingshotMs < BLACK_HOLE_SLINGSHOT_COOLDOWN_MS) return;
    this.lastBlackHoleSlingshotMs = nowMs;
    synthesizeCue(
      this.ctx,
      this.chain.input,
      { type: 'blackHoleSlingshot' },
      this.config,
      this.ctx.currentTime,
    );
  }

  playGravityFlipPhase(phase: GravityFlipPhase, prevPhase: GravityFlipPhase): void {
    if (
      this.disposed ||
      !this.enabled ||
      !this.ctx ||
      !this.chain ||
      this.ctx.state !== 'running' ||
      document.hidden ||
      this.config.masterVolume <= 0
    ) {
      return;
    }
    const cueType =
      phase === 'warning'
        ? 'gravityFlipWarning'
        : phase === 'flipped'
          ? 'gravityFlipStart'
          : prevPhase === 'flipped'
            ? 'gravityFlipEnd'
            : null;
    if (!cueType) return;

    const nowMs = performance.now();
    if (nowMs - this.lastGravityFlipCueMs < GRAVITY_FLIP_CUE_COOLDOWN_MS) return;
    this.lastGravityFlipCueMs = nowMs;
    synthesizeCue(
      this.ctx,
      this.chain.input,
      { type: cueType },
      this.config,
      this.ctx.currentTime,
    );
  }

  playPistonSlam(): void {
    if (
      this.disposed ||
      !this.enabled ||
      !this.ctx ||
      !this.chain ||
      this.ctx.state !== 'running' ||
      document.hidden ||
      this.config.masterVolume <= 0 ||
      (this.config.collisionPop <= 0 && this.config.lowRumble <= 0)
    ) {
      return;
    }
    const nowMs = performance.now();
    if (nowMs - this.lastPistonSlamMs < PISTON_SLAM_COOLDOWN_MS) return;
    this.lastPistonSlamMs = nowMs;
    synthesizeCue(
      this.ctx,
      this.chain.input,
      { type: 'pistonSlam' },
      this.config,
      this.ctx.currentTime,
    );
  }

  /** Guardrail #3: 35ms cooldown + 4-voice concurrency cap cleanly decremented in `onended`. */
  playBoostPadHit(): void {
    if (
      this.disposed ||
      !this.enabled ||
      !this.ctx ||
      !this.chain ||
      this.ctx.state !== 'running' ||
      document.hidden ||
      this.config.masterVolume <= 0 ||
      this.config.collisionPop <= 0
    ) {
      return;
    }
    if (this.activeBoostVoices >= MAX_CONCURRENT_BOOST_VOICES) return;
    const nowMs = performance.now();
    if (nowMs - this.lastBoostPadMs < BOOST_PAD_COOLDOWN_MS) return;
    this.lastBoostPadMs = nowMs;
    const osc = synthesizeCue(
      this.ctx,
      this.chain.input,
      { type: 'boostPadHit' },
      this.config,
      this.ctx.currentTime,
      this.noiseBuffer ?? undefined,
    );
    if (osc) {
      this.activeBoostVoices += 1;
      osc.onended = () => {
        this.activeBoostVoices = Math.max(0, this.activeBoostVoices - 1);
      };
    }
  }

  playLaserPhase(phase: LaserSweeperPhase, prevPhase: LaserSweeperPhase): void {
    if (
      this.disposed ||
      !this.enabled ||
      !this.ctx ||
      !this.chain ||
      this.ctx.state !== 'running' ||
      document.hidden ||
      this.config.masterVolume <= 0
    ) {
      return;
    }
    const cueType =
      phase === 'charging' && prevPhase !== 'charging'
        ? 'laserCharge'
        : phase === 'firing' && prevPhase !== 'firing'
          ? 'laserFire'
          : null;
    if (!cueType) return;

    const nowMs = performance.now();
    if (nowMs - this.lastLaserPhaseMs < LASER_PHASE_COOLDOWN_MS) return;
    this.lastLaserPhaseMs = nowMs;
    synthesizeCue(
      this.ctx,
      this.chain.input,
      { type: cueType },
      this.config,
      this.ctx.currentTime,
      this.noiseBuffer ?? undefined,
    );
  }

  playLaserDeflect(): void {
    if (
      this.disposed ||
      !this.enabled ||
      !this.ctx ||
      !this.chain ||
      this.ctx.state !== 'running' ||
      document.hidden ||
      this.config.masterVolume <= 0 ||
      this.config.collisionPop <= 0
    ) {
      return;
    }
    if (this.activeLaserVoices >= MAX_CONCURRENT_LASER_VOICES) return;
    const nowMs = performance.now();
    if (nowMs - this.lastLaserDeflectMs < LASER_DEFLECT_COOLDOWN_MS) return;
    this.lastLaserDeflectMs = nowMs;
    const osc = synthesizeCue(
      this.ctx,
      this.chain.input,
      { type: 'laserDeflect' },
      this.config,
      this.ctx.currentTime,
    );
    if (osc) {
      this.activeLaserVoices += 1;
      osc.onended = () => {
        this.activeLaserVoices = Math.max(0, this.activeLaserVoices - 1);
      };
    }
  }

  playSawDeploy(): void {
    if (
      this.disposed ||
      !this.enabled ||
      !this.ctx ||
      !this.chain ||
      this.ctx.state !== 'running' ||
      document.hidden ||
      this.config.masterVolume <= 0 ||
      (this.config.collisionPop <= 0 && this.config.lowRumble <= 0)
    ) {
      return;
    }
    const nowMs = performance.now();
    if (nowMs - this.lastSawDeployMs < SAW_DEPLOY_COOLDOWN_MS) return;
    this.lastSawDeployMs = nowMs;
    synthesizeCue(
      this.ctx,
      this.chain.input,
      { type: 'sawDeploy' },
      this.config,
      this.ctx.currentTime,
      this.noiseBuffer ?? undefined,
    );
  }

  /** 75ms cooldown + 3-voice concurrency cap cleanly decremented in `onended`. */
  playWindGust(): void {
    if (
      this.disposed ||
      !this.enabled ||
      !this.ctx ||
      !this.chain ||
      this.ctx.state !== 'running' ||
      document.hidden ||
      this.config.masterVolume <= 0 ||
      this.config.collisionPop <= 0
    ) {
      return;
    }
    if (this.activeWindVoices >= MAX_CONCURRENT_WIND_VOICES) return;
    const nowMs = performance.now();
    if (nowMs - this.lastWindGustMs < WIND_GUST_COOLDOWN_MS) return;
    this.lastWindGustMs = nowMs;
    const osc = synthesizeCue(
      this.ctx,
      this.chain.input,
      { type: 'windGust' },
      this.config,
      this.ctx.currentTime,
      this.noiseBuffer ?? undefined,
    );
    if (osc) {
      this.activeWindVoices += 1;
      osc.onended = () => {
        this.activeWindVoices = Math.max(0, this.activeWindVoices - 1);
      };
    }
  }

  playClosingWallEngage(): void {
    if (
      this.disposed ||
      !this.enabled ||
      !this.ctx ||
      !this.chain ||
      this.ctx.state !== 'running' ||
      document.hidden ||
      this.config.masterVolume <= 0 ||
      (this.config.collisionPop <= 0 && this.config.lowRumble <= 0)
    ) {
      return;
    }
    const nowMs = performance.now();
    if (nowMs - this.lastClosingWallEngageMs < CLOSING_WALL_ENGAGE_COOLDOWN_MS) return;
    this.lastClosingWallEngageMs = nowMs;
    synthesizeCue(
      this.ctx,
      this.chain.input,
      { type: 'closingWallEngage' },
      this.config,
      this.ctx.currentTime,
      this.noiseBuffer ?? undefined,
    );
  }

  playStageChanged(stage: number): void {
    if (
      this.disposed ||
      !this.enabled ||
      !this.ctx ||
      !this.chain ||
      this.ctx.state !== 'running' ||
      document.hidden ||
      this.config.masterVolume <= 0
    ) {
      return;
    }
    synthesizeCue(
      this.ctx,
      this.chain.input,
      { type: 'stageChanged', stage },
      this.config,
      this.ctx.currentTime,
    );
  }

  playWinnerFound(): void {
    if (
      this.disposed ||
      !this.enabled ||
      !this.ctx ||
      !this.chain ||
      this.ctx.state !== 'running' ||
      document.hidden ||
      this.config.masterVolume <= 0
    ) {
      return;
    }
    synthesizeCue(
      this.ctx,
      this.chain.input,
      { type: 'winnerFound' },
      this.config,
      this.ctx.currentTime,
    );
  }

  /**
   * Smoothly modulates continuous Low Rumble Bass gain.
   * Guardrail #4: automatically ramps to 0 when paused, muted, winner found, hidden tab, or lava inactive.
   */
  updateRumble(
    lavaActive: boolean,
    lavaStage: number,
    proximity01: number,
    isRunning: boolean,
  ): void {
    if (
      this.disposed ||
      !this.enabled ||
      !this.ctx ||
      !this.rumbleGain ||
      this.ctx.state !== 'running' ||
      document.hidden ||
      !isRunning ||
      !lavaActive ||
      this.config.lowRumble <= 0 ||
      this.config.masterVolume <= 0
    ) {
      this.rampRumbleTo(0);
      return;
    }

    const level = Math.max(0, Math.min(1, this.config.lowRumble / 100));
    const stageFactor = 0.06 + Math.min(3, Math.max(1, lavaStage)) * 0.045;
    const proxFactor = 0.4 + Math.max(0, Math.min(1, proximity01)) * 0.6;
    this.rampRumbleTo(level * stageFactor * proxFactor);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.onVisibilityChange);
    }

    try {
      this.rumbleNoiseSrc?.stop();
      this.rumbleNoiseSrc?.disconnect();
    } catch {
      // Node already stopped
    }
    try {
      this.rumbleSubOsc?.stop();
      this.rumbleSubOsc?.disconnect();
    } catch {
      // Node already stopped
    }
    try {
      this.rumbleGain?.disconnect();
      this.chain?.compressor.disconnect();
      this.chain?.masterGain.disconnect();
    } catch {
      // Ignore disconnect errors
    }

    this.rumbleNoiseSrc = null;
    this.rumbleSubOsc = null;
    this.rumbleGain = null;
    this.chain = null;
    this.noiseBuffer = null;

    if (this.ctx) {
      const closing = this.ctx;
      this.ctx = null;
      void closing.close().catch(() => {
        // Ignore close errors
      });
    }
  }

  private initRumbleBus(ctx: AudioContext, destination: AudioNode, noiseBuffer: AudioBuffer): void {
    const rumbleGain = ctx.createGain();
    rumbleGain.gain.value = 0;

    // Filtered low-frequency noise
    const noiseSrc = ctx.createBufferSource();
    noiseSrc.buffer = noiseBuffer;
    noiseSrc.loop = true;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 115;
    noiseSrc.connect(lp);
    lp.connect(rumbleGain);

    // 55 Hz sub-bass oscillator
    const subOsc = ctx.createOscillator();
    subOsc.type = 'sine';
    subOsc.frequency.value = 55;
    const subGain = ctx.createGain();
    subGain.gain.value = 0.45;
    subOsc.connect(subGain);
    subGain.connect(rumbleGain);

    rumbleGain.connect(destination);
    noiseSrc.start();
    subOsc.start();

    this.rumbleNoiseSrc = noiseSrc;
    this.rumbleSubOsc = subOsc;
    this.rumbleGain = rumbleGain;
  }

  private rampRumbleTo(target: number): void {
    if (!this.ctx || !this.rumbleGain) return;
    this.rumbleGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.07);
  }
}
