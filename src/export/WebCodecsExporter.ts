import { ArrayBufferTarget, Muxer } from 'mp4-muxer';
import { AudioCueRecorder } from '../audio/AudioCueRecorder';
import { encodeAudioBufferToEncoder, renderOfflineAudioBuffer } from '../audio/OfflineAudioMixer';
import { AutoDirectorCamera } from '../camera/AutoDirectorCamera';
import { computeLavaDistanceM } from '../engine/constants';
import { SimulationEngine } from '../engine/SimulationEngine';
import { buildProceduralTrack } from '../obstacles/ProceduralTrackGen';
import type { PixiRenderer, RenderFx } from '../render/PixiRenderer';
import {
  computeCollisionShakeTrauma,
  computeMilestoneShakeTrauma,
  type ShakeCategory,
} from '../render/ScreenShake';
import { RuleRegistry } from '../rules/RulePlugin';
import type {
  AudioConfig,
  BrandingConfig,
  CameraConfig,
  CameraKeyframe,
  ExportProfileId,
  SimConfig,
} from '../engine/types';
import {
  EXPORT_AUDIO_CHANNELS,
  EXPORT_AUDIO_SAMPLE_RATE,
  EXPORT_FPS,
  EXPORT_PROFILES,
  formatExportFilename,
  isAudioEncoderAvailable,
  isWebCodecsAvailable,
  resolveAudioConfig,
  resolveVideoConfig,
} from './ExportProfiles';

export type ExportDurationMode = 'winner' | 'fixed';

export type ExportPhase =
  | 'probing'
  | 'rendering'
  | 'audio'
  | 'muxing'
  | 'done'
  | 'cancelled'
  | 'error';

export type FrameBufferStatus = 'stable' | 'busy' | 'flushing';

export interface ExportProgressSnapshot {
  readonly phase: ExportPhase;
  readonly renderedFrames: number;
  readonly estimatedTotalFrames: number;
  readonly progressPct: number;
  readonly elapsedSec: number;
  readonly etaSec: number | null;
  readonly bufferStatus: FrameBufferStatus;
  readonly encodedMb: number;
  readonly warning: string | null;
  readonly error: string | null;
  readonly resultSummary: {
    readonly filename: string;
    readonly totalFrames: number;
    readonly durationSec: number;
    readonly sizeMb: number;
    readonly width: number;
    readonly height: number;
    readonly hasAudio: boolean;
    readonly winnerName: string | null;
  } | null;
}

export interface ExportRequest {
  readonly profileId: ExportProfileId;
  readonly durationMode: ExportDurationMode;
  /** Fixed clip length (seconds) when durationMode === 'fixed'. */
  readonly fixedDurationSec: number;
  /** Safety max duration (seconds) when durationMode === 'winner' (default 180s, max 900s). */
  readonly maxDurationSec: number;
  /** Outro frames held on Winner Showcase Overlay after winner detection (default 180 = 3.0s). */
  readonly outroFrames: number;
  readonly simConfig: SimConfig;
  readonly cameraConfig: CameraConfig;
  readonly cameraKeyframes?: readonly CameraKeyframe[];
  readonly fx: RenderFx;
  readonly audioConfig: AudioConfig;
  readonly branding: BrandingConfig;
}

export interface ExportResult {
  readonly blob: Blob;
  readonly filename: string;
  readonly totalFrames: number;
  readonly durationSec: number;
  readonly bytes: number;
  readonly width: number;
  readonly height: number;
  readonly hasAudio: boolean;
  readonly winnerName: string | null;
}

/** Minimal renderer contract required by WebCodecsExporter (enables headless unit testing). */
export interface ExportRenderTarget {
  readonly canvas: HTMLCanvasElement;
  setFx(fx: RenderFx): void;
  setBranding(branding: BrandingConfig): void;
  beginExportSession(
    width: number,
    height: number,
    exportScene: SimulationEngine,
    exportCamera: AutoDirectorCamera,
  ): void;
  notifyElimination(
    entityId: number,
    name: string,
    colorHex: number,
    reason: string,
    worldX: number,
    worldY: number,
    simTime: number,
    spawnVisualFx?: boolean,
    aliveCount?: number,
  ): void;
  notifyStageBanner(
    label: string,
    simTime: number,
    isHeavyEscalation?: boolean,
    allowShake?: boolean,
  ): void;
  notifyCollisionImpact(
    worldX: number,
    worldY: number,
    impulse: number,
    tickSalt: number,
    colliderA?: number,
    colliderB?: number,
  ): void;
  notifyBlackHoleSlingshot?(worldX: number, worldY: number, speed: number, tickSalt: number): void;
  notifyPistonSlam?(
    pistonId: number,
    worldX: number,
    worldY: number,
    widthM: number,
    tickSalt: number,
  ): void;
  notifyBoostPadHit?(
    padId: number,
    worldX: number,
    worldY: number,
    dirX: number,
    dirY: number,
    tickSalt: number,
  ): void;
  notifyLaserDeflect?(
    worldX: number,
    worldY: number,
    nx: number,
    ny: number,
    colorHex: number,
    tickSalt: number,
  ): void;
  notifyWindGustHit?(
    worldX: number,
    worldY: number,
    dirX: number,
    dirY: number,
    tickSalt: number,
  ): void;
  triggerShake(intensity: number, category?: ShakeCategory): void;
  renderFrame(alpha: number, dtRenderSec?: number, advanceCamera?: boolean): void;
}

export interface ExportDependencies {
  readonly probeVideo?: typeof resolveVideoConfig;
  readonly probeAudio?: typeof resolveAudioConfig;
  readonly renderAudio?: typeof renderOfflineAudioBuffer;
  readonly encodeAudio?: typeof encodeAudioBufferToEncoder;
  readonly createVideoEncoder?: (init: VideoEncoderInit) => VideoEncoder;
  readonly createAudioEncoder?: (init: AudioEncoderInit) => AudioEncoder;
  readonly createVideoFrame?: (
    source: CanvasImageSource,
    init: VideoFrameInit,
  ) => VideoFrame;
  readonly checkWebCodecs?: () => boolean;
  readonly checkAudioEncoder?: () => boolean;
}

const FRAME_DURATION_US = Math.round(1_000_000 / EXPORT_FPS); // 16667 us
const KEYFRAME_INTERVAL = 120; // 2.0s GOP at 60 FPS (Guardrail #3)
const QUEUE_HIGH_WATER = 8;
const QUEUE_LOW_WATER = 4;
const UI_YIELD_INTERVAL = 8;

function yieldMacrotask(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

async function waitForEncoderQueue(
  encoder: VideoEncoder,
  signal: AbortSignal,
  getFatalError: () => Error | null,
): Promise<void> {
  while (
    encoder.encodeQueueSize > QUEUE_LOW_WATER &&
    !signal.aborted &&
    getFatalError() === null
  ) {
    await yieldMacrotask();
  }
}

/**
 * Deterministic offline WebCodecs H.264/AAC MP4 exporter.
 * Runs completely decoupled from `requestAnimationFrame` on an isolated `SimulationEngine`,
 * guaranteeing frame-accurate A/V sync across `0.25x` Auto Slow-Mo and zero VRAM leaks.
 */
export async function runWebCodecsExport(
  req: ExportRequest,
  renderer: PixiRenderer | ExportRenderTarget,
  signal: AbortSignal,
  onProgress: (snap: ExportProgressSnapshot) => void,
  deps: ExportDependencies = {},
): Promise<ExportResult | null> {
  const checkWebCodecs = deps.checkWebCodecs ?? isWebCodecsAvailable;
  const checkAudioEnc = deps.checkAudioEncoder ?? isAudioEncoderAvailable;
  if (!checkWebCodecs()) {
    throw new Error('WebCodecs VideoEncoder is not available in this browser. Use Chrome or Edge.');
  }

  const profile = EXPORT_PROFILES[req.profileId];
  const filename = formatExportFilename(req.simConfig.seed, profile.id);
  const startedAtMs = performance.now();

  const estimatedMaxFrames =
    req.durationMode === 'fixed'
      ? Math.max(1, Math.round(req.fixedDurationSec * EXPORT_FPS))
      : Math.max(1, Math.round(req.maxDurationSec * EXPORT_FPS));

  let warning: string | null = null;
  let encodedVideoBytes = 0;

  const emitProgress = (
    phase: ExportPhase,
    renderedFrames: number,
    estTotal: number,
    bufferStatus: FrameBufferStatus,
    extra?: { error?: string | null; resultSummary?: ExportProgressSnapshot['resultSummary'] },
  ): void => {
    const elapsedSec = Math.max(0.001, (performance.now() - startedAtMs) / 1000);
    const ratio = estTotal > 0 ? Math.min(1, renderedFrames / estTotal) : 0;
    let progressPct = Math.round(ratio * 88);
    if (phase === 'probing') progressPct = 2;
    else if (phase === 'audio') progressPct = 92;
    else if (phase === 'muxing') progressPct = 97;
    else if (phase === 'done') progressPct = 100;

    const etaSec =
      phase === 'rendering' && renderedFrames >= 12 && estTotal > renderedFrames
        ? ((estTotal - renderedFrames) / renderedFrames) * elapsedSec
        : null;

    onProgress({
      phase,
      renderedFrames,
      estimatedTotalFrames: estTotal,
      progressPct,
      elapsedSec,
      etaSec,
      bufferStatus,
      encodedMb: encodedVideoBytes / (1024 * 1024),
      warning,
      error: extra?.error ?? null,
      resultSummary: extra?.resultSummary ?? null,
    });
  };

  emitProgress('probing', 0, estimatedMaxFrames, 'stable');

  // 1. Probe Video & Audio WebCodecs configs (Guardrail #3)
  const probeVideo = deps.probeVideo ?? resolveVideoConfig;
  const videoConfig = await probeVideo(profile);
  if (!videoConfig) {
    throw new Error(
      `Browser does not support H.264 encoding for ${profile.label} (${profile.width}×${profile.height}).`,
    );
  }
  if (signal.aborted) {
    emitProgress('cancelled', 0, estimatedMaxFrames, 'stable');
    return null;
  }

  const probeAudio = deps.probeAudio ?? resolveAudioConfig;
  let audioConfig: AudioEncoderConfig | null = null;
  if (checkAudioEnc() && req.audioConfig.masterVolume > 0) {
    audioConfig = await probeAudio();
    if (!audioConfig) {
      warning = 'AAC AudioEncoder unsupported on this browser — exporting video-only MP4.';
    }
  } else if (req.audioConfig.masterVolume > 0 && !checkAudioEnc()) {
    warning = 'WebCodecs AudioEncoder unavailable — exporting video-only MP4.';
  }
  if (signal.aborted) {
    emitProgress('cancelled', 0, estimatedMaxFrames, 'stable');
    return null;
  }

  const hasAudio = audioConfig !== null;

  // 2. Configure mp4-muxer (ArrayBufferTarget + fastStart: 'in-memory')
  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: {
      codec: 'avc',
      width: profile.width,
      height: profile.height,
      frameRate: EXPORT_FPS,
    },
    ...(hasAudio
      ? {
          audio: {
            codec: 'aac',
            numberOfChannels: EXPORT_AUDIO_CHANNELS,
            sampleRate: EXPORT_AUDIO_SAMPLE_RATE,
          },
        }
      : {}),
    fastStart: 'in-memory',
    firstTimestampBehavior: 'offset',
  });

  let fatalError: Error | null = null;
  const getFatalError = (): Error | null => fatalError;
  const throwIfFatal = (): void => {
    const err = getFatalError();
    if (err !== null) throw err;
  };
  const makeVideoEncoder =
    deps.createVideoEncoder ?? ((init: VideoEncoderInit) => new VideoEncoder(init));
  const makeAudioEncoder =
    deps.createAudioEncoder ?? ((init: AudioEncoderInit) => new AudioEncoder(init));
  const makeVideoFrame =
    deps.createVideoFrame ??
    ((src: CanvasImageSource, init: VideoFrameInit) => new VideoFrame(src, init));

  const videoEncoder = makeVideoEncoder({
    output: (chunk, meta) => {
      encodedVideoBytes += chunk.byteLength;
      muxer.addVideoChunk(chunk, meta);
    },
    error: (err) => {
      fatalError = err instanceof Error ? err : new Error(String(err));
    },
  });
  videoEncoder.configure(videoConfig);

  let audioEncoder: AudioEncoder | null = null;
  if (hasAudio && audioConfig) {
    audioEncoder = makeAudioEncoder({
      output: (chunk, meta) => {
        encodedVideoBytes += chunk.byteLength;
        muxer.addAudioChunk(chunk, meta);
      },
      error: (err) => {
        fatalError = err instanceof Error ? err : new Error(String(err));
      },
    });
    audioEncoder.configure(audioConfig);
  }

  // 3. Spin up isolated deterministic SimulationEngine + AutoDirectorCamera + AudioCueRecorder
  const ruleRegistry = new RuleRegistry();
  const exportEngine = await SimulationEngine.create(
    buildProceduralTrack,
    req.simConfig,
    ruleRegistry,
  );
  const exportCamera = new AutoDirectorCamera();
  exportCamera.setConfig(req.cameraConfig);
  exportCamera.setKeyframes(req.cameraKeyframes ?? []);

  const cueRecorder = new AudioCueRecorder();
  let currentOutputTimeSec = 0;

  // Bind isolated export engine events to renderer visual FX & cueRecorder (exact output time!)
  const unsubEvents = [
    exportEngine.events.on('collision', (ev) => {
      if (ev.impulse >= 11) {
        renderer.notifyCollisionImpact(ev.x, ev.y, ev.impulse, exportEngine.tick, ev.colliderA, ev.colliderB);
      }
      const shakeTrauma = computeCollisionShakeTrauma(ev.impulse);
      if (shakeTrauma > 0) {
        renderer.triggerShake(shakeTrauma, 'collision');
      }
      if (hasAudio) {
        cueRecorder.recordCollision(currentOutputTimeSec, ev.impulse, ev.radius ?? 0.3);
      }
    }),
    exportEngine.events.on('blackHoleSlingshot', (ev) => {
      renderer.notifyBlackHoleSlingshot?.(ev.x, ev.y, ev.speed, exportEngine.tick);
      if (hasAudio) {
        cueRecorder.recordBlackHoleSlingshot(currentOutputTimeSec);
      }
    }),
    exportEngine.events.on('gravityFlipPhaseChanged', (ev) => {
      if (hasAudio) {
        cueRecorder.recordGravityFlipPhase(currentOutputTimeSec, ev.phase, ev.prevPhase);
      }
    }),
    exportEngine.events.on('pistonSlam', (ev) => {
      renderer.notifyPistonSlam?.(ev.pistonId, ev.x, ev.y, ev.width, exportEngine.tick);
      if (hasAudio) {
        cueRecorder.recordPistonSlam(currentOutputTimeSec);
      }
    }),
    exportEngine.events.on('boostPadHit', (ev) => {
      renderer.notifyBoostPadHit?.(ev.padId, ev.x, ev.y, ev.dirX, ev.dirY, exportEngine.tick);
      if (hasAudio) {
        cueRecorder.recordBoostPadHit(currentOutputTimeSec);
      }
    }),
    exportEngine.events.on('laserPhaseChanged', (ev) => {
      if (hasAudio) {
        cueRecorder.recordLaserPhase(currentOutputTimeSec, ev.phase, ev.prevPhase);
      }
    }),
    exportEngine.events.on('laserDeflect', (ev) => {
      renderer.notifyLaserDeflect?.(ev.x, ev.y, ev.nx, ev.ny, ev.colorHex, exportEngine.tick);
      if (hasAudio) {
        cueRecorder.recordLaserDeflect(currentOutputTimeSec);
      }
    }),
    exportEngine.events.on('sawbladeDeploy', () => {
      if (hasAudio) {
        cueRecorder.recordSawDeploy(currentOutputTimeSec);
      }
    }),
    exportEngine.events.on('windGustHit', (ev) => {
      renderer.notifyWindGustHit?.(ev.x, ev.y, ev.dirX, ev.dirY, exportEngine.tick);
      if (hasAudio) {
        cueRecorder.recordWindGust(currentOutputTimeSec);
      }
    }),
    exportEngine.events.on('closingWallsEngaged', () => {
      if (hasAudio) {
        cueRecorder.recordClosingWallEngage(currentOutputTimeSec);
      }
    }),
    exportEngine.events.on('eliminated', (ev) => {
      renderer.notifyElimination(
        ev.entityId,
        ev.name,
        ev.colorHex,
        ev.reason,
        ev.x,
        ev.y,
        exportEngine.simTime,
        true,
        exportEngine.aliveCount,
      );
      if (hasAudio) {
        cueRecorder.recordElimination(currentOutputTimeSec, ev.reason);
      }
    }),
    exportEngine.events.on('stageChanged', (ev) => {
      renderer.notifyStageBanner(ev.label, exportEngine.simTime, ev.triggerSlowMo, true);
      exportCamera.notifyStageCue(ev.stage, ev.triggerSlowMo);
      if (ev.triggerSlowMo) {
        exportCamera.triggerSlowMo();
      }
      if (hasAudio) {
        cueRecorder.recordStageChanged(currentOutputTimeSec, ev.stage);
      }
    }),
    exportEngine.events.on('winnerFound', () => {
      renderer.triggerShake(computeMilestoneShakeTrauma('winner'), 'milestone');
      if (hasAudio) {
        cueRecorder.recordWinnerFound(currentOutputTimeSec);
      }
    }),
  ];

  try {
    // Guardrails #1 & #2: exact pixel resolution = 1 & full visual state reset before Frame 0
    renderer.setFx(req.fx);
    renderer.setBranding(req.branding);
    renderer.beginExportSession(profile.width, profile.height, exportEngine, exportCamera);

    let frameIndex = 0;
    let visualStepAccum = 0;
    let outroRemaining = -1;
    let estTotalFrames = estimatedMaxFrames;

    // 4. Deterministic Offline Video Render Loop (decoupled from requestAnimationFrame)
    while (!signal.aborted && fatalError === null) {
      if (req.durationMode === 'fixed' && frameIndex >= estimatedMaxFrames) break;
      if (req.durationMode === 'winner') {
        if (outroRemaining === 0) break;
        if (outroRemaining < 0 && frameIndex >= estimatedMaxFrames) break;
      }

      currentOutputTimeSec = frameIndex / EXPORT_FPS;
      let renderAlpha = 1;

      if (exportEngine.winner !== null) {
        if (outroRemaining < 0) {
          outroRemaining = req.outroFrames;
          estTotalFrames = frameIndex + req.outroFrames;
        }
        outroRemaining -= 1;
        renderAlpha = 1;
      } else if (frameIndex > 0) {
        // Mirror 1x + 0.25x Auto Slow-Mo stepping verbatim without mutating physics dt = 1/60s
        if (exportCamera.isSlowMoActive) {
          visualStepAccum += 0.25;
          exportCamera.tickVisualSlowMoFrame();
          if (visualStepAccum >= 1 - 1e-6) {
            exportEngine.stepFixed();
            visualStepAccum = 0;
            renderAlpha = 1;
          } else {
            renderAlpha = visualStepAccum;
          }
        } else {
          visualStepAccum = 0;
          exportEngine.stepFixed();
          renderAlpha = 1;
        }
      }

      // Sample continuous lava rumble envelope on exact output timeline
      if (hasAudio) {
        const h = exportEngine.hazards;
        const lavaFront = h.lavaFront ?? h.lavaY;
        let proximity01 = 0;
        if (h.lavaActive && lavaFront !== null) {
          const ranking = exportEngine.getRanking();
          const leadId = ranking[0];
          const lead = leadId === undefined ? undefined : exportEngine.entities[leadId];
          const dist = lead ? computeLavaDistanceM(h.lavaDirection, lavaFront, lead.x, lead.y) : 40;
          proximity01 = Math.max(0, Math.min(1, 1 - dist / 45));
        }
        cueRecorder.recordRumble(
          currentOutputTimeSec,
          h.lavaActive,
          h.lavaStage,
          proximity01,
          req.audioConfig.lowRumble,
          exportEngine.winner !== null,
        );
      }

      // Synchronous render + capture in the EXACT same JS turn (prevents blank WebGL frames).
      // Guardrail #5: Frame 0 renders the exact reset/snapped pose; frames 1+ step camera at fixed 60 Hz.
      renderer.renderFrame(renderAlpha, 1 / EXPORT_FPS, frameIndex > 0);
      const timestamp = Math.round((frameIndex * 1_000_000) / EXPORT_FPS);
      const videoFrame = makeVideoFrame(renderer.canvas, {
        timestamp,
        duration: FRAME_DURATION_US,
      });
      try {
        // Guardrail #3: explicit 2-second keyframe cadence (120 frames at 60 FPS)
        videoEncoder.encode(videoFrame, { keyFrame: frameIndex % KEYFRAME_INTERVAL === 0 });
      } finally {
        // MANDATORY VRAM safety: always close immediately
        videoFrame.close();
      }

      frameIndex += 1;

      if (getFatalError() !== null) break;

      // Backpressure pacing & periodic UI yield
      if (videoEncoder.encodeQueueSize > QUEUE_HIGH_WATER) {
        emitProgress('rendering', frameIndex, estTotalFrames, 'busy');
        await waitForEncoderQueue(videoEncoder, signal, getFatalError);
      } else if (frameIndex % UI_YIELD_INTERVAL === 0) {
        emitProgress('rendering', frameIndex, estTotalFrames, 'stable');
        await yieldMacrotask();
      }
    }

    throwIfFatal();
    if (signal.aborted) {
      emitProgress('cancelled', frameIndex, estTotalFrames, 'stable');
      return null;
    }

    const totalFrames = frameIndex;
    const durationSec = totalFrames / EXPORT_FPS;

    // 5. Offline Synchronized Audio Synthesis & AAC Encoding Pass
    if (hasAudio && audioEncoder && totalFrames > 0) {
      emitProgress('audio', totalFrames, totalFrames, 'stable');
      await yieldMacrotask();

      const renderAudio = deps.renderAudio ?? renderOfflineAudioBuffer;
      const encodeAudio = deps.encodeAudio ?? encodeAudioBufferToEncoder;
      const renderedBuffer = await renderAudio(cueRecorder, totalFrames, req.audioConfig);
      if (signal.aborted) {
        emitProgress('cancelled', totalFrames, totalFrames, 'stable');
        return null;
      }

      await encodeAudio(renderedBuffer, audioEncoder, signal, getFatalError);
      throwIfFatal();
      if (signal.aborted) {
        emitProgress('cancelled', totalFrames, totalFrames, 'stable');
        return null;
      }
    }

    // 6. Strict Flush Order (Guardrail #5): flush video, flush audio, verify errors, then finalize
    emitProgress('muxing', totalFrames, totalFrames, 'flushing');
    await videoEncoder.flush();
    if (audioEncoder) {
      await audioEncoder.flush();
    }
    throwIfFatal();
    if (signal.aborted) {
      emitProgress('cancelled', totalFrames, totalFrames, 'stable');
      return null;
    }

    muxer.finalize();
    const blob = new Blob([target.buffer], { type: 'video/mp4' });
    const result: ExportResult = {
      blob,
      filename,
      totalFrames,
      durationSec,
      bytes: blob.size,
      width: profile.width,
      height: profile.height,
      hasAudio,
      winnerName: exportEngine.winner?.name ?? null,
    };

    emitProgress('done', totalFrames, totalFrames, 'stable', {
      resultSummary: {
        filename: result.filename,
        totalFrames: result.totalFrames,
        durationSec: result.durationSec,
        sizeMb: result.bytes / (1024 * 1024),
        width: result.width,
        height: result.height,
        hasAudio: result.hasAudio,
        winnerName: result.winnerName,
      },
    });
    return result;
  } finally {
    for (const off of unsubEvents) off();
    if (videoEncoder.state !== 'closed') {
      try {
        videoEncoder.close();
      } catch {
        // Ignore close errors during abort teardown
      }
    }
    if (audioEncoder && audioEncoder.state !== 'closed') {
      try {
        audioEncoder.close();
      } catch {
        // Ignore close errors during abort teardown
      }
    }
    exportEngine.dispose();
  }
}
