import type { AudioConfig } from '../engine/types';
import type { AudioCueRecorder } from './AudioCueRecorder';
import {
  createBrownNoiseBuffer,
  createMasterAudioChain,
  synthesizeCue,
} from './synthGraph';

const SAMPLE_RATE = 48_000;
const CHANNELS = 2;
const CHUNK_FRAMES = 4096;

/**
 * Renders the complete recorded offline soundtrack faster than real-time using `OfflineAudioContext`
 * and the exact shared synthesis graph from `src/audio/synthGraph.ts`.
 *
 * Guardrail #4: sizes the context to `Math.round((totalFrames / 60) * 48_000)` samples so audio
 * duration matches the exported video stream down to the sample.
 */
export async function renderOfflineAudioBuffer(
  recorder: AudioCueRecorder,
  totalVideoFrames: number,
  audioConfig: AudioConfig,
): Promise<AudioBuffer> {
  const totalSamples = Math.max(1, Math.round((totalVideoFrames / 60) * SAMPLE_RATE));
  const durationSec = totalSamples / SAMPLE_RATE;
  const offlineCtx = new OfflineAudioContext(CHANNELS, totalSamples, SAMPLE_RATE);

  if (audioConfig.masterVolume <= 0) {
    return offlineCtx.startRendering();
  }

  const chain = createMasterAudioChain(offlineCtx, audioConfig.masterVolume);
  const noiseBuffer = createBrownNoiseBuffer(offlineCtx, 2.0);

  // 1. Schedule all discrete cues at exact output video timestamps
  for (const item of recorder.cues) {
    if (item.timeSec < 0 || item.timeSec >= durationSec) continue;
    synthesizeCue(
      offlineCtx,
      chain.input,
      item.cue,
      audioConfig,
      item.timeSec,
      noiseBuffer,
    );
  }

  // 2. Schedule continuous Low Rumble Bass envelope if any non-zero rumble occurred
  const samples = recorder.rumbleSamples;
  const hasRumble = audioConfig.lowRumble > 0 && samples.some((s) => s.level > 0.0005);
  if (hasRumble) {
    const rumbleGain = offlineCtx.createGain();
    rumbleGain.gain.setValueAtTime(0, 0);

    for (const s of samples) {
      if (s.timeSec < 0 || s.timeSec > durationSec) continue;
      rumbleGain.gain.linearRampToValueAtTime(s.level, s.timeSec);
    }
    // Ensure smooth fade-out at clip end
    rumbleGain.gain.linearRampToValueAtTime(0, durationSec);

    const noiseSrc = offlineCtx.createBufferSource();
    noiseSrc.buffer = noiseBuffer;
    noiseSrc.loop = true;
    const lp = offlineCtx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 115;
    noiseSrc.connect(lp);
    lp.connect(rumbleGain);

    const subOsc = offlineCtx.createOscillator();
    subOsc.type = 'sine';
    subOsc.frequency.value = 55;
    const subGain = offlineCtx.createGain();
    subGain.gain.value = 0.45;
    subOsc.connect(subGain);
    subGain.connect(rumbleGain);

    rumbleGain.connect(chain.input);
    noiseSrc.start(0);
    noiseSrc.stop(durationSec);
    subOsc.start(0);
    subOsc.stop(durationSec);
  }

  return offlineCtx.startRendering();
}

/**
 * Slices a rendered stereo `AudioBuffer` into exact `f32-planar` `AudioData` chunks and feeds
 * `audioEncoder`. Guardrail #4: handles the final partial `< 4096`-frame chunk with exact length
 * and `Math.round((sampleOffset / 48_000) * 1_000_000)` timestamp; closes every `AudioData` in `finally`.
 */
export async function encodeAudioBufferToEncoder(
  renderedBuffer: AudioBuffer,
  audioEncoder: AudioEncoder,
  signal: AbortSignal,
  getFatalError: () => Error | null,
): Promise<void> {
  const ch0 = renderedBuffer.getChannelData(0);
  const ch1 = renderedBuffer.numberOfChannels > 1 ? renderedBuffer.getChannelData(1) : ch0;
  const totalSamples = renderedBuffer.length;

  for (let offset = 0; offset < totalSamples; offset += CHUNK_FRAMES) {
    if (signal.aborted || getFatalError() !== null) break;

    const chunkFrames = Math.min(CHUNK_FRAMES, totalSamples - offset);
    const planar = new Float32Array(chunkFrames * CHANNELS);
    planar.set(ch0.subarray(offset, offset + chunkFrames), 0);
    planar.set(ch1.subarray(offset, offset + chunkFrames), chunkFrames);

    const audioData = new AudioData({
      format: 'f32-planar',
      sampleRate: renderedBuffer.sampleRate,
      numberOfFrames: chunkFrames,
      numberOfChannels: CHANNELS,
      timestamp: Math.round((offset / renderedBuffer.sampleRate) * 1_000_000),
      data: planar,
    });
    try {
      audioEncoder.encode(audioData);
    } finally {
      audioData.close();
    }

    if (audioEncoder.encodeQueueSize > 16) {
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 0);
      });
    }
  }
}
