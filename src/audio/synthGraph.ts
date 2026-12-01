import type { AudioConfig } from '../engine/types';

export type AudioCue =
  | { readonly type: 'collision'; readonly impulse: number; readonly radius: number }
  | { readonly type: 'eliminated'; readonly reason: string }
  | { readonly type: 'blackHoleSlingshot' }
  | { readonly type: 'blackHoleElimination' }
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
