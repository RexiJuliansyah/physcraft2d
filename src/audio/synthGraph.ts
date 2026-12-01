import type { AudioConfig } from '../engine/types';

export type AudioCue =
  | { readonly type: 'collision'; readonly impulse: number; readonly radius: number }
  | { readonly type: 'eliminated'; readonly reason: string }
  | { readonly type: 'blackHoleSlingshot' }
  | { readonly type: 'blackHoleElimination' }
  | { readonly type: 'gravityFlipWarning' }
  | { readonly type: 'gravityFlipStart' }
  | { readonly type: 'gravityFlipEnd' }
  | { readonly type: 'pistonSlam' }
  | { readonly type: 'orbCrushed' }
  | { readonly type: 'boostPadHit' }
  | { readonly type: 'laserCharge' }
  | { readonly type: 'laserFire' }
  | { readonly type: 'laserElimination' }
  | { readonly type: 'laserDeflect' }
  | { readonly type: 'sawDeploy' }
  | { readonly type: 'sawSlice' }
  | { readonly type: 'windGust' }
  | { readonly type: 'closingWallEngage' }
  | { readonly type: 'closingWallCrush' }
  | { readonly type: 'stageChanged'; readonly stage: number }
  | { readonly type: 'winnerFound' };

export interface MasterAudioChain {
  readonly input: AudioNode;
  readonly compressor: DynamicsCompressorNode;
  readonly masterGain: GainNode;
}

/**
 * Creates the canonical master bus: DynamicsCompressorNode (-14dB, 6:1) → Master Gain → destination.
 * Shared between live `AudioContext` (M3) and offline `OfflineAudioContext` (M4).
 */
export function createMasterAudioChain(ctx: BaseAudioContext, masterVolumePct: number): MasterAudioChain {
  const compressor = ctx.createDynamicsCompressor();
  compressor.threshold.value = -14;
  compressor.knee.value = 12;
  compressor.ratio.value = 6;
  compressor.attack.value = 0.003;
  compressor.release.value = 0.15;

  const masterGain = ctx.createGain();
  masterGain.gain.value = Math.max(0, Math.min(1, masterVolumePct / 100));

  compressor.connect(masterGain);
  masterGain.connect(ctx.destination);
  return { input: compressor, compressor, masterGain };
}

/** Deterministic brown-noise buffer (reproducible for offline M4 audio rendering). */
export function createBrownNoiseBuffer(ctx: BaseAudioContext, durationSec = 2.0): AudioBuffer {
  const length = Math.max(1, Math.floor(ctx.sampleRate * durationSec));
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  let state = 0x12345678;
  let last = 0;
  for (let i = 0; i < length; i++) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const white = (state / 4294967296) * 2 - 1;
    last = (last + 0.04 * white) / 1.04;
    data[i] = Math.max(-1, Math.min(1, last * 2.8));
  }
  return buffer;
}

/** Maps collision impulse + creature radius into pitch Hz (220–1100 Hz) and band index (0..7). */
export function mapCollisionPitch(impulse: number, radiusM: number): { freq: number; band: number } {
  const normImpulse = Math.max(0, Math.min(1, (impulse - 1.2) / 14));
  // Larger orbs (up to 1.2m) thump lower; nimble small orbs pop higher
  const sizeFactor = Math.max(0.55, Math.min(1.25, 0.3 / Math.max(0.15, radiusM)));
  const freq = Math.max(220, Math.min(1100, (260 + normImpulse * 680) * sizeFactor));
  const band = Math.min(7, Math.max(0, Math.floor(((freq - 220) / 880) * 8)));
  return { freq, band };
}

/**
 * Pure Web Audio synthesis graph factory shared by live preview and offline export.
 * Returns the primary scheduled oscillator (if any) so live voice tracking can attach `onended`.
 */
export function synthesizeCue(
  ctx: BaseAudioContext,
  destination: AudioNode,
  cue: AudioCue,
  volumes: AudioConfig,
  startTime: number,
  noiseBuffer?: AudioBuffer,
): OscillatorNode | null {
  const popLevel = Math.max(0, Math.min(1, volumes.collisionPop / 100));
  if (volumes.masterVolume <= 0) return null;

  switch (cue.type) {
    case 'collision': {
      if (popLevel <= 0.001) return null;
      const { freq } = mapCollisionPitch(cue.impulse, cue.radius);
      const gainScale = Math.min(1, 0.18 + (cue.impulse / 16) * 0.82) * popLevel * 0.22;

      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = cue.impulse > 7 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(freq, startTime);
      osc.frequency.exponentialRampToValueAtTime(Math.max(110, freq * 0.52), startTime + 0.048);

      gain.gain.setValueAtTime(0.0001, startTime);
      gain.gain.linearRampToValueAtTime(gainScale, startTime + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.05);

      osc.connect(gain);
      gain.connect(destination);
      osc.start(startTime);
      osc.stop(startTime + 0.055);
      return osc;
    }

    case 'eliminated': {
      if (popLevel <= 0.001) return null;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(cue.reason === 'Lava' ? 320 : 210, startTime);
      osc.frequency.exponentialRampToValueAtTime(75, startTime + 0.13);

      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(900, startTime);

      gain.gain.setValueAtTime(0.0001, startTime);
      gain.gain.linearRampToValueAtTime(popLevel * 0.16, startTime + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.14);

      osc.connect(filter);
      filter.connect(gain);
      gain.connect(destination);
      osc.start(startTime);
      osc.stop(startTime + 0.15);

      if (noiseBuffer && cue.reason === 'Lava') {
        const hiss = ctx.createBufferSource();
        hiss.buffer = noiseBuffer;
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.setValueAtTime(1600, startTime);
        const hGain = ctx.createGain();
        hGain.gain.setValueAtTime(popLevel * 0.12, startTime);
        hGain.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.12);
        hiss.connect(bp);
        bp.connect(hGain);
        hGain.connect(destination);
        hiss.start(startTime, 0, 0.13);
      }
      return osc;
    }

    case 'blackHoleSlingshot': {
      if (popLevel <= 0.001) return null;
      // Short futuristic resonant pitch-sweep zap
      const osc = ctx.createOscillator();
      const filter = ctx.createBiquadFilter();
      const gain = ctx.createGain();

      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(290, startTime);
      osc.frequency.exponentialRampToValueAtTime(1320, startTime + 0.055);
      osc.frequency.exponentialRampToValueAtTime(620, startTime + 0.115);

      filter.type = 'bandpass';
      filter.Q.setValueAtTime(5.5, startTime);
      filter.frequency.setValueAtTime(520, startTime);
      filter.frequency.exponentialRampToValueAtTime(2200, startTime + 0.06);
      filter.frequency.exponentialRampToValueAtTime(900, startTime + 0.12);

      gain.gain.setValueAtTime(0.0001, startTime);
      gain.gain.linearRampToValueAtTime(popLevel * 0.22, startTime + 0.006);
      gain.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.125);

      osc.connect(filter);
      filter.connect(gain);
      gain.connect(destination);
      osc.start(startTime);
      osc.stop(startTime + 0.13);
      return osc;
    }

    case 'blackHoleElimination': {
      const rumbleLevel = Math.max(0, Math.min(1, volumes.lowRumble / 100));
      const level = Math.max(popLevel, rumbleLevel * 0.85);
      if (level <= 0.001) return null;

      // Deep sub-warp implosion thump
      const subOsc = ctx.createOscillator();
      const subGain = ctx.createGain();
      subOsc.type = 'sine';
      subOsc.frequency.setValueAtTime(195, startTime);
      subOsc.frequency.exponentialRampToValueAtTime(36, startTime + 0.19);

      subGain.gain.setValueAtTime(0.0001, startTime);
      subGain.gain.linearRampToValueAtTime(level * 0.26, startTime + 0.008);
      subGain.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.21);

      subOsc.connect(subGain);
      subGain.connect(destination);
      subOsc.start(startTime);
      subOsc.stop(startTime + 0.22);

      // Resonant downward warp overtone
      const warpOsc = ctx.createOscillator();
      const lp = ctx.createBiquadFilter();
      const warpGain = ctx.createGain();
      warpOsc.type = 'triangle';
      warpOsc.frequency.setValueAtTime(380, startTime);
      warpOsc.frequency.exponentialRampToValueAtTime(58, startTime + 0.16);

      lp.type = 'lowpass';
      lp.Q.setValueAtTime(4.0, startTime);
      lp.frequency.setValueAtTime(760, startTime);
      lp.frequency.exponentialRampToValueAtTime(140, startTime + 0.17);

      warpGain.gain.setValueAtTime(0.0001, startTime);
      warpGain.gain.linearRampToValueAtTime(level * 0.13, startTime + 0.006);
      warpGain.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.175);

      warpOsc.connect(lp);
      lp.connect(warpGain);
      warpGain.connect(destination);
      warpOsc.start(startTime);
      warpOsc.stop(startTime + 0.185);
      return subOsc;
    }

    case 'gravityFlipWarning': {
      if (popLevel <= 0.001) return null;
      // Crisp double radar ping
      let lastOsc: OscillatorNode | null = null;
      const pings: readonly (readonly [number, number])[] = [
        [0, 880],
        [0.11, 1175],
      ];
      for (const [offset, freq] of pings) {
        const t = startTime + offset;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, t);
        osc.frequency.exponentialRampToValueAtTime(freq * 1.06, t + 0.075);

        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.linearRampToValueAtTime(popLevel * 0.17, t + 0.006);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.085);

        osc.connect(gain);
        gain.connect(destination);
        osc.start(t);
        osc.stop(t + 0.09);
        lastOsc = osc;
      }
      return lastOsc;
    }

    case 'gravityFlipStart': {
      const rumbleLevel = Math.max(0, Math.min(1, volumes.lowRumble / 100));
      const level = Math.max(popLevel, rumbleLevel * 0.9);
      if (level <= 0.001) return null;

      // Upward-sweeping anti-gravity sub-bass shift
      const subOsc = ctx.createOscillator();
      const subGain = ctx.createGain();
      subOsc.type = 'sine';
      subOsc.frequency.setValueAtTime(58, startTime);
      subOsc.frequency.exponentialRampToValueAtTime(260, startTime + 0.3);

      subGain.gain.setValueAtTime(0.0001, startTime);
      subGain.gain.linearRampToValueAtTime(level * 0.25, startTime + 0.025);
      subGain.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.34);

      subOsc.connect(subGain);
      subGain.connect(destination);
      subOsc.start(startTime);
      subOsc.stop(startTime + 0.35);

      // Airy harmonic shimmer layer
      const airOsc = ctx.createOscillator();
      const bp = ctx.createBiquadFilter();
      const airGain = ctx.createGain();
      airOsc.type = 'triangle';
      airOsc.frequency.setValueAtTime(220, startTime);
      airOsc.frequency.exponentialRampToValueAtTime(880, startTime + 0.28);

      bp.type = 'bandpass';
      bp.Q.setValueAtTime(3.2, startTime);
      bp.frequency.setValueAtTime(440, startTime);
      bp.frequency.exponentialRampToValueAtTime(1600, startTime + 0.28);

      airGain.gain.setValueAtTime(0.0001, startTime);
      airGain.gain.linearRampToValueAtTime(level * 0.14, startTime + 0.02);
      airGain.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.31);

      airOsc.connect(bp);
      bp.connect(airGain);
      airGain.connect(destination);
      airOsc.start(startTime);
      airOsc.stop(startTime + 0.32);
      return subOsc;
    }

    case 'gravityFlipEnd': {
      const rumbleLevel = Math.max(0, Math.min(1, volumes.lowRumble / 100));
      const level = Math.max(popLevel, rumbleLevel * 0.9);
      if (level <= 0.001) return null;

      // Downward magnetic gravity lock-in thump
      const thumpOsc = ctx.createOscillator();
      const lp = ctx.createBiquadFilter();
      const gain = ctx.createGain();
      thumpOsc.type = 'triangle';
      thumpOsc.frequency.setValueAtTime(235, startTime);
      thumpOsc.frequency.exponentialRampToValueAtTime(46, startTime + 0.22);

      lp.type = 'lowpass';
      lp.Q.setValueAtTime(2.5, startTime);
      lp.frequency.setValueAtTime(640, startTime);
      lp.frequency.exponentialRampToValueAtTime(120, startTime + 0.23);

      gain.gain.setValueAtTime(0.0001, startTime);
      gain.gain.linearRampToValueAtTime(level * 0.26, startTime + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.25);

      thumpOsc.connect(lp);
      lp.connect(gain);
      gain.connect(destination);
      thumpOsc.start(startTime);
      thumpOsc.stop(startTime + 0.26);
      return thumpOsc;
    }

    case 'pistonSlam': {
      const rumbleLevel = Math.max(0, Math.min(1, volumes.lowRumble / 100));
      const level = Math.max(popLevel * 0.9, rumbleLevel * 0.85);
      if (level <= 0.001) return null;

      // 1. Deep heavy hydraulic anvil THUD (135 Hz -> 38 Hz sub punch)
      const thudOsc = ctx.createOscillator();
      const thudGain = ctx.createGain();
      thudOsc.type = 'triangle';
      thudOsc.frequency.setValueAtTime(138, startTime);
      thudOsc.frequency.exponentialRampToValueAtTime(38, startTime + 0.16);

      thudGain.gain.setValueAtTime(0.0001, startTime);
      thudGain.gain.linearRampToValueAtTime(level * 0.28, startTime + 0.004);
      thudGain.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.19);

      thudOsc.connect(thudGain);
      thudGain.connect(destination);
      thudOsc.start(startTime);
      thudOsc.stop(startTime + 0.2);

      // 2. Short industrial steel CLANG transient (bandpass-filtered sawtooth harmonic)
      const clangOsc = ctx.createOscillator();
      const bp = ctx.createBiquadFilter();
      const clangGain = ctx.createGain();
      clangOsc.type = 'sawtooth';
      clangOsc.frequency.setValueAtTime(310, startTime);
      clangOsc.frequency.exponentialRampToValueAtTime(165, startTime + 0.09);

      bp.type = 'bandpass';
      bp.Q.setValueAtTime(5.5, startTime);
      bp.frequency.setValueAtTime(1450, startTime);
      bp.frequency.exponentialRampToValueAtTime(620, startTime + 0.09);

      clangGain.gain.setValueAtTime(0.0001, startTime);
      clangGain.gain.linearRampToValueAtTime(level * 0.14, startTime + 0.003);
      clangGain.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.1);

      clangOsc.connect(bp);
      bp.connect(clangGain);
      clangGain.connect(destination);
      clangOsc.start(startTime);
      clangOsc.stop(startTime + 0.11);
      return thudOsc;
    }

    case 'orbCrushed': {
      if (popLevel <= 0.001) return null;

      // 1. Punchy high-energy shatter pop (780 Hz -> 140 Hz snappy pitch drop)
      const popOsc = ctx.createOscillator();
      const popGain = ctx.createGain();
      popOsc.type = 'square';
      popOsc.frequency.setValueAtTime(760, startTime);
      popOsc.frequency.exponentialRampToValueAtTime(140, startTime + 0.075);

      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(2200, startTime);
      lp.frequency.exponentialRampToValueAtTime(420, startTime + 0.08);

      popGain.gain.setValueAtTime(0.0001, startTime);
      popGain.gain.linearRampToValueAtTime(popLevel * 0.19, startTime + 0.003);
      popGain.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.095);

      popOsc.connect(lp);
      lp.connect(popGain);
      popGain.connect(destination);
      popOsc.start(startTime);
      popOsc.stop(startTime + 0.1);

      // 2. Crisp mechanical crunch burst (highpass-filtered brown noise if available)
      if (noiseBuffer) {
        const src = ctx.createBufferSource();
        src.buffer = noiseBuffer;
        const hp = ctx.createBiquadFilter();
        hp.type = 'bandpass';
        hp.Q.setValueAtTime(1.8, startTime);
        hp.frequency.setValueAtTime(1850, startTime);
        const ng = ctx.createGain();
        ng.gain.setValueAtTime(0.0001, startTime);
        ng.gain.linearRampToValueAtTime(popLevel * 0.24, startTime + 0.004);
        ng.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.085);
        src.connect(hp);
        hp.connect(ng);
        ng.connect(destination);
        src.start(startTime);
        src.stop(startTime + 0.095);
      }
      return popOsc;
    }

    case 'boostPadHit': {
      if (popLevel <= 0.001) return null;

      // 1. Crisp sci-fi upward thruster chirp/sweep (260 Hz -> 940 Hz)
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(260, startTime);
      osc.frequency.exponentialRampToValueAtTime(940, startTime + 0.13);

      gain.gain.setValueAtTime(0.0001, startTime);
      gain.gain.linearRampToValueAtTime(popLevel * 0.18, startTime + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.155);

      osc.connect(gain);
      gain.connect(destination);
      osc.start(startTime);
      osc.stop(startTime + 0.16);

      // 2. Short upward-sweeping bandpass air whoosh (if noise buffer provided)
      if (noiseBuffer) {
        const src = ctx.createBufferSource();
        src.buffer = noiseBuffer;
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.Q.setValueAtTime(2.6, startTime);
        bp.frequency.setValueAtTime(620, startTime);
        bp.frequency.exponentialRampToValueAtTime(2400, startTime + 0.12);

        const ng = ctx.createGain();
        ng.gain.setValueAtTime(0.0001, startTime);
        ng.gain.linearRampToValueAtTime(popLevel * 0.14, startTime + 0.01);
        ng.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.13);

        src.connect(bp);
        bp.connect(ng);
        ng.connect(destination);
        src.start(startTime);
        src.stop(startTime + 0.14);
      }

      return osc;
    }

    case 'laserCharge': {
      if (popLevel <= 0.001) return null;
      // Rising sci-fi capacitor charge whine (260 Hz -> 1240 Hz)
      const osc = ctx.createOscillator();
      const bp = ctx.createBiquadFilter();
      const gain = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(260, startTime);
      osc.frequency.exponentialRampToValueAtTime(1240, startTime + 0.38);

      bp.type = 'bandpass';
      bp.Q.setValueAtTime(4.2, startTime);
      bp.frequency.setValueAtTime(420, startTime);
      bp.frequency.exponentialRampToValueAtTime(2400, startTime + 0.38);

      gain.gain.setValueAtTime(0.0001, startTime);
      gain.gain.linearRampToValueAtTime(popLevel * 0.14, startTime + 0.06);
      gain.gain.linearRampToValueAtTime(popLevel * 0.2, startTime + 0.34);
      gain.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.42);

      osc.connect(bp);
      bp.connect(gain);
      gain.connect(destination);
      osc.start(startTime);
      osc.stop(startTime + 0.43);
      return osc;
    }

    case 'laserFire': {
      const rumbleLevel = Math.max(0, Math.min(1, volumes.lowRumble / 100));
      const level = Math.max(popLevel, rumbleLevel * 0.85);
      if (level <= 0.001) return null;

      // Searing plasma beam ignition transient + resonant beam buzz
      const osc = ctx.createOscillator();
      const bp = ctx.createBiquadFilter();
      const gain = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(195, startTime);
      osc.frequency.exponentialRampToValueAtTime(92, startTime + 0.24);

      bp.type = 'bandpass';
      bp.Q.setValueAtTime(3.6, startTime);
      bp.frequency.setValueAtTime(1650, startTime);
      bp.frequency.exponentialRampToValueAtTime(560, startTime + 0.24);

      gain.gain.setValueAtTime(0.0001, startTime);
      gain.gain.linearRampToValueAtTime(level * 0.24, startTime + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.26);

      osc.connect(bp);
      bp.connect(gain);
      gain.connect(destination);
      osc.start(startTime);
      osc.stop(startTime + 0.27);

      if (noiseBuffer) {
        const src = ctx.createBufferSource();
        src.buffer = noiseBuffer;
        const hp = ctx.createBiquadFilter();
        hp.type = 'bandpass';
        hp.Q.setValueAtTime(2.0, startTime);
        hp.frequency.setValueAtTime(2200, startTime);
        const ng = ctx.createGain();
        ng.gain.setValueAtTime(0.0001, startTime);
        ng.gain.linearRampToValueAtTime(level * 0.16, startTime + 0.006);
        ng.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.18);
        src.connect(hp);
        hp.connect(ng);
        ng.connect(destination);
        src.start(startTime);
        src.stop(startTime + 0.19);
      }
      return osc;
    }

    case 'laserElimination': {
      if (popLevel <= 0.001) return null;
      // Sharp plasma vaporization zap (1150 Hz -> 185 Hz)
      const osc = ctx.createOscillator();
      const bp = ctx.createBiquadFilter();
      const gain = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(1150, startTime);
      osc.frequency.exponentialRampToValueAtTime(185, startTime + 0.11);

      bp.type = 'bandpass';
      bp.Q.setValueAtTime(3.2, startTime);
      bp.frequency.setValueAtTime(2400, startTime);
      bp.frequency.exponentialRampToValueAtTime(520, startTime + 0.11);

      gain.gain.setValueAtTime(0.0001, startTime);
      gain.gain.linearRampToValueAtTime(popLevel * 0.21, startTime + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.125);

      osc.connect(bp);
      bp.connect(gain);
      gain.connect(destination);
      osc.start(startTime);
      osc.stop(startTime + 0.13);

      if (noiseBuffer) {
        const src = ctx.createBufferSource();
        src.buffer = noiseBuffer;
        const hp = ctx.createBiquadFilter();
        hp.type = 'bandpass';
        hp.Q.setValueAtTime(2.2, startTime);
        hp.frequency.setValueAtTime(2800, startTime);
        const ng = ctx.createGain();
        ng.gain.setValueAtTime(0.0001, startTime);
        ng.gain.linearRampToValueAtTime(popLevel * 0.15, startTime + 0.004);
        ng.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.095);
        src.connect(hp);
        hp.connect(ng);
        ng.connect(destination);
        src.start(startTime);
        src.stop(startTime + 0.105);
      }
      return osc;
    }

    case 'laserDeflect': {
      if (popLevel <= 0.001) return null;
      // Crisp high-energy laser ricochet ping
      const osc = ctx.createOscillator();
      const bp = ctx.createBiquadFilter();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(620, startTime);
      osc.frequency.exponentialRampToValueAtTime(1480, startTime + 0.045);
      osc.frequency.exponentialRampToValueAtTime(420, startTime + 0.105);

      bp.type = 'bandpass';
      bp.Q.setValueAtTime(4.0, startTime);
      bp.frequency.setValueAtTime(1400, startTime);
      bp.frequency.exponentialRampToValueAtTime(760, startTime + 0.11);

      gain.gain.setValueAtTime(0.0001, startTime);
      gain.gain.linearRampToValueAtTime(popLevel * 0.2, startTime + 0.005);
      gain.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.115);

      osc.connect(bp);
      bp.connect(gain);
      gain.connect(destination);
      osc.start(startTime);
      osc.stop(startTime + 0.12);
      return osc;
    }

    case 'sawDeploy': {
      const rumbleLevel = Math.max(0, Math.min(1, volumes.lowRumble / 100));
      const level = Math.max(popLevel, rumbleLevel * 0.85);
      if (level <= 0.001) return null;

      // Metallic mechanical spin-up whirr (140 Hz -> 680 Hz through sweeping bandpass)
      const osc = ctx.createOscillator();
      const bp = ctx.createBiquadFilter();
      const gain = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(140, startTime);
      osc.frequency.exponentialRampToValueAtTime(680, startTime + 0.34);

      bp.type = 'bandpass';
      bp.Q.setValueAtTime(4.5, startTime);
      bp.frequency.setValueAtTime(360, startTime);
      bp.frequency.exponentialRampToValueAtTime(2100, startTime + 0.34);

      gain.gain.setValueAtTime(0.0001, startTime);
      gain.gain.linearRampToValueAtTime(level * 0.18, startTime + 0.05);
      gain.gain.linearRampToValueAtTime(level * 0.22, startTime + 0.28);
      gain.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.38);

      osc.connect(bp);
      bp.connect(gain);
      gain.connect(destination);
      osc.start(startTime);
      osc.stop(startTime + 0.39);

      if (noiseBuffer) {
        const src = ctx.createBufferSource();
        src.buffer = noiseBuffer;
        const hp = ctx.createBiquadFilter();
        hp.type = 'bandpass';
        hp.Q.setValueAtTime(2.4, startTime);
        hp.frequency.setValueAtTime(720, startTime);
        hp.frequency.exponentialRampToValueAtTime(2600, startTime + 0.32);
        const ng = ctx.createGain();
        ng.gain.setValueAtTime(0.0001, startTime);
        ng.gain.linearRampToValueAtTime(level * 0.11, startTime + 0.04);
        ng.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.34);
        src.connect(hp);
        hp.connect(ng);
        ng.connect(destination);
        src.start(startTime);
        src.stop(startTime + 0.35);
      }
      return osc;
    }

    case 'sawSlice': {
      if (popLevel <= 0.001) return null;

      // Sharp high-energy metallic grind/shred zing (1850 Hz -> 520 Hz + bright hiss transient)
      const osc = ctx.createOscillator();
      const bp = ctx.createBiquadFilter();
      const gain = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(1850, startTime);
      osc.frequency.exponentialRampToValueAtTime(520, startTime + 0.1);

      bp.type = 'bandpass';
      bp.Q.setValueAtTime(5.2, startTime);
      bp.frequency.setValueAtTime(2800, startTime);
      bp.frequency.exponentialRampToValueAtTime(980, startTime + 0.105);

      gain.gain.setValueAtTime(0.0001, startTime);
      gain.gain.linearRampToValueAtTime(popLevel * 0.21, startTime + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.115);

      osc.connect(bp);
      bp.connect(gain);
      gain.connect(destination);
      osc.start(startTime);
      osc.stop(startTime + 0.12);

      if (noiseBuffer) {
        const src = ctx.createBufferSource();
        src.buffer = noiseBuffer;
        const hp = ctx.createBiquadFilter();
        hp.type = 'bandpass';
        hp.Q.setValueAtTime(2.6, startTime);
        hp.frequency.setValueAtTime(3200, startTime);
        const ng = ctx.createGain();
        ng.gain.setValueAtTime(0.0001, startTime);
        ng.gain.linearRampToValueAtTime(popLevel * 0.17, startTime + 0.003);
        ng.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.09);
        src.connect(hp);
        hp.connect(ng);
        ng.connect(destination);
        src.start(startTime);
        src.stop(startTime + 0.1);
      }
      return osc;
    }

    case 'windGust': {
      if (popLevel <= 0.001) return null;

      // 1. Subtle airy resonant turbine undertone (190 Hz -> 520 Hz -> 260 Hz over 0.16s)
      const osc = ctx.createOscillator();
      const oscBp = ctx.createBiquadFilter();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(190, startTime);
      osc.frequency.exponentialRampToValueAtTime(520, startTime + 0.065);
      osc.frequency.exponentialRampToValueAtTime(260, startTime + 0.155);

      oscBp.type = 'bandpass';
      oscBp.Q.setValueAtTime(2.0, startTime);
      oscBp.frequency.setValueAtTime(420, startTime);
      oscBp.frequency.exponentialRampToValueAtTime(980, startTime + 0.08);

      gain.gain.setValueAtTime(0.0001, startTime);
      gain.gain.linearRampToValueAtTime(popLevel * 0.1, startTime + 0.018);
      gain.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.155);

      osc.connect(oscBp);
      oscBp.connect(gain);
      gain.connect(destination);
      osc.start(startTime);
      osc.stop(startTime + 0.16);

      // 2. Crisp bandpass-swept pneumatic air-jet whoosh (500 Hz -> 1900 Hz)
      if (noiseBuffer) {
        const src = ctx.createBufferSource();
        src.buffer = noiseBuffer;
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.Q.setValueAtTime(2.4, startTime);
        bp.frequency.setValueAtTime(500, startTime);
        bp.frequency.exponentialRampToValueAtTime(1900, startTime + 0.13);

        const ng = ctx.createGain();
        ng.gain.setValueAtTime(0.0001, startTime);
        ng.gain.linearRampToValueAtTime(popLevel * 0.19, startTime + 0.02);
        ng.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.155);

        src.connect(bp);
        bp.connect(ng);
        ng.connect(destination);
        src.start(startTime);
        src.stop(startTime + 0.16);
      }

      return osc;
    }

    case 'closingWallEngage': {
      const rumbleLevel = Math.max(0, Math.min(1, volumes.lowRumble / 100));
      const level = Math.max(popLevel * 0.9, rumbleLevel);
      if (level <= 0.001) return null;

      // 1. Heavy industrial hydraulic lock/groan (115 Hz -> 42 Hz low-passed sawtooth)
      const groanOsc = ctx.createOscillator();
      const lp = ctx.createBiquadFilter();
      const groanGain = ctx.createGain();
      groanOsc.type = 'sawtooth';
      groanOsc.frequency.setValueAtTime(115, startTime);
      groanOsc.frequency.exponentialRampToValueAtTime(42, startTime + 0.36);

      lp.type = 'lowpass';
      lp.Q.setValueAtTime(3.2, startTime);
      lp.frequency.setValueAtTime(480, startTime);
      lp.frequency.exponentialRampToValueAtTime(140, startTime + 0.36);

      groanGain.gain.setValueAtTime(0.0001, startTime);
      groanGain.gain.linearRampToValueAtTime(level * 0.26, startTime + 0.02);
      groanGain.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.39);

      groanOsc.connect(lp);
      lp.connect(groanGain);
      groanGain.connect(destination);
      groanOsc.start(startTime);
      groanOsc.stop(startTime + 0.4);

      // 2. Heavy pneumatic valve clank transient
      if (noiseBuffer) {
        const src = ctx.createBufferSource();
        src.buffer = noiseBuffer;
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.Q.setValueAtTime(3.0, startTime);
        bp.frequency.setValueAtTime(920, startTime);
        bp.frequency.exponentialRampToValueAtTime(360, startTime + 0.14);

        const ng = ctx.createGain();
        ng.gain.setValueAtTime(0.0001, startTime);
        ng.gain.linearRampToValueAtTime(level * 0.18, startTime + 0.006);
        ng.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.16);

        src.connect(bp);
        bp.connect(ng);
        ng.connect(destination);
        src.start(startTime);
        src.stop(startTime + 0.17);
      }

      return groanOsc;
    }

    case 'closingWallCrush': {
      if (popLevel <= 0.001) return null;

      // 1. Punchy metallic bulkhead crunch/impact (560 Hz -> 95 Hz)
      const crunchOsc = ctx.createOscillator();
      const lp = ctx.createBiquadFilter();
      const gain = ctx.createGain();
      crunchOsc.type = 'square';
      crunchOsc.frequency.setValueAtTime(560, startTime);
      crunchOsc.frequency.exponentialRampToValueAtTime(95, startTime + 0.1);

      lp.type = 'lowpass';
      lp.Q.setValueAtTime(2.6, startTime);
      lp.frequency.setValueAtTime(1950, startTime);
      lp.frequency.exponentialRampToValueAtTime(340, startTime + 0.11);

      gain.gain.setValueAtTime(0.0001, startTime);
      gain.gain.linearRampToValueAtTime(popLevel * 0.21, startTime + 0.004);
      gain.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.12);

      crunchOsc.connect(lp);
      lp.connect(gain);
      gain.connect(destination);
      crunchOsc.start(startTime);
      crunchOsc.stop(startTime + 0.125);

      // 2. Crisp steel-grate crunch burst
      if (noiseBuffer) {
        const src = ctx.createBufferSource();
        src.buffer = noiseBuffer;
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.Q.setValueAtTime(2.2, startTime);
        bp.frequency.setValueAtTime(2100, startTime);
        const ng = ctx.createGain();
        ng.gain.setValueAtTime(0.0001, startTime);
        ng.gain.linearRampToValueAtTime(popLevel * 0.22, startTime + 0.004);
        ng.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.095);
        src.connect(bp);
        bp.connect(ng);
        ng.connect(destination);
        src.start(startTime);
        src.stop(startTime + 0.105);
      }

      return crunchOsc;
    }

    case 'stageChanged': {
      const rumbleLevel = Math.max(0, Math.min(1, volumes.lowRumble / 100));
      const level = Math.max(popLevel, rumbleLevel);
      if (level <= 0.001) return null;

      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(135 + cue.stage * 22, startTime);
      osc.frequency.exponentialRampToValueAtTime(52, startTime + 0.34);

      gain.gain.setValueAtTime(0.0001, startTime);
      gain.gain.linearRampToValueAtTime(level * 0.24, startTime + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, startTime + 0.36);

      osc.connect(gain);
      gain.connect(destination);
      osc.start(startTime);
      osc.stop(startTime + 0.38);
      return osc;
    }

    case 'winnerFound': {
      if (popLevel <= 0.001) return null;
      const notes = [523.25, 659.25, 783.99, 1046.5];
      let lastOsc: OscillatorNode | null = null;
      for (let i = 0; i < notes.length; i++) {
        const freq = notes[i] as number;
        const t = startTime + i * 0.075;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, t);
        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.linearRampToValueAtTime(popLevel * 0.18, t + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.42);
        osc.connect(gain);
        gain.connect(destination);
        osc.start(t);
        osc.stop(t + 0.44);
        lastOsc = osc;
      }
      return lastOsc;
    }
  }
}
