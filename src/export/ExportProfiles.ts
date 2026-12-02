import type { AspectRatio, AudioConfig, ExportProfileId } from '../engine/types';

export interface ExportProfile {
  readonly id: ExportProfileId;
  readonly label: string;
  readonly shortLabel: string;
  readonly aspectRatio: AspectRatio;
  readonly width: number;
  readonly height: number;
  readonly fps: 60;
  readonly bitrate: number;
  readonly codecCandidates: readonly string[];
}

export const EXPORT_FPS = 60 as const;
export const EXPORT_AUDIO_SAMPLE_RATE = 48_000;
export const EXPORT_AUDIO_CHANNELS = 2;
export const EXPORT_AUDIO_BITRATE = 192_000;

export const EXPORT_PROFILES: Readonly<Record<ExportProfileId, ExportProfile>> = {
  '1080p-16:9': {
    id: '1080p-16:9',
    label: 'Target 1080p 60FPS (16:9)',
    shortLabel: '1080p 60FPS',
    aspectRatio: '16:9',
    width: 1920,
    height: 1080,
    fps: 60,
    bitrate: 12_000_000,
    codecCandidates: ['avc1.640028', 'avc1.4d4028', 'avc1.42e028'],
  },
  '4k-16:9': {
    id: '4k-16:9',
    label: 'Target 4K 60FPS (16:9)',
    shortLabel: '4K 60FPS',
    aspectRatio: '16:9',
    width: 3840,
    height: 2160,
    fps: 60,
    bitrate: 35_000_000,
    codecCandidates: ['avc1.640034', 'avc1.640033', 'avc1.4d4033'],
  },
  'shorts-9:16': {
    id: 'shorts-9:16',
    label: 'YouTube Shorts 60FPS (9:16)',
    shortLabel: 'Shorts 60FPS',
    aspectRatio: '9:16',
    width: 1080,
    height: 1920,
    fps: 60,
    bitrate: 12_000_000,
    codecCandidates: ['avc1.640028', 'avc1.4d4028', 'avc1.42e028'],
  },
};

export const EXPORT_PROFILE_LIST: readonly ExportProfile[] = [
  EXPORT_PROFILES['1080p-16:9'],
  EXPORT_PROFILES['4k-16:9'],
  EXPORT_PROFILES['shorts-9:16'],
];

/** Default profile ID matching a given viewport aspect ratio. */
export function defaultProfileForAspect(aspect: AspectRatio): ExportProfileId {
  return aspect === '9:16' ? 'shorts-9:16' : '1080p-16:9';
}

export function isWebCodecsAvailable(): boolean {
  return typeof VideoEncoder !== 'undefined' && typeof VideoFrame !== 'undefined';
}

export function isAudioEncoderAvailable(): boolean {
  return (
    typeof AudioEncoder !== 'undefined' &&
    typeof AudioData !== 'undefined' &&
    typeof OfflineAudioContext !== 'undefined'
  );
}

/** Guardrail #3: probes codec candidates across hardware → default → software acceleration. */
const HW_PREFERENCES: readonly HardwareAcceleration[] = [
  'prefer-hardware',
  'no-preference',
  'prefer-software',
];

export async function resolveVideoConfig(
  profile: ExportProfile,
  probe: (cfg: VideoEncoderConfig) => Promise<VideoEncoderSupport> = (cfg) =>
    VideoEncoder.isConfigSupported(cfg),
): Promise<VideoEncoderConfig | null> {
  if (!isWebCodecsAvailable() && probe === undefined) return null;

  for (const hardwareAcceleration of HW_PREFERENCES) {
    for (const codec of profile.codecCandidates) {
      const config: VideoEncoderConfig = {
        codec,
        width: profile.width,
        height: profile.height,
        bitrate: profile.bitrate,
        framerate: profile.fps,
        hardwareAcceleration,
        avc: { format: 'avc' }, // Required by mp4-muxer (not 'annexb')
      };
      try {
        const support = await probe(config);
        if (support.supported) {
          return support.config ?? config;
        }
      } catch {
        // Try next codec / acceleration preference
      }
    }
  }
  return null;
}

export async function resolveAudioConfig(
  probe: (cfg: AudioEncoderConfig) => Promise<AudioEncoderSupport> = (cfg) =>
    AudioEncoder.isConfigSupported(cfg),
): Promise<AudioEncoderConfig | null> {
  const config: AudioEncoderConfig = {
    codec: 'mp4a.40.2',
    sampleRate: EXPORT_AUDIO_SAMPLE_RATE,
    numberOfChannels: EXPORT_AUDIO_CHANNELS,
    bitrate: EXPORT_AUDIO_BITRATE,
  };
  try {
    const support = await probe(config);
    if (support.supported) {
      return support.config ?? config;
    }
  } catch {
    // Host browser lacks AAC encoding — exporter will fall back cleanly to video-only MP4
  }
  return null;
}

export function formatExportFilename(seed: number, profileId: ExportProfileId): string {
  const safeProfile = profileId.replace(/:/g, '-');
  return `physcraft-${seed}-${safeProfile}.mp4`;
}

/** Companion Remotion metadata filename with the exact same basename as the exported `.mp4`. */
export function formatExportMetaFilename(mp4Filename: string): string {
  return mp4Filename.replace(/\.mp4$/i, '') + '.meta.json';
}

/** True when studio audio is muted (`!audioEnabled`) or effective volume is 0. */
export function isExportAudioMuted(audioEnabled: boolean, audioConfig: AudioConfig): boolean {
  return !audioEnabled || audioConfig.masterVolume <= 0;
}
