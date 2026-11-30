import { ProceduralAudioEngine } from '../audio/ProceduralAudioEngine';
import { AutoDirectorCamera } from '../camera/AutoDirectorCamera';
import {
  CAMERA_LIMITS,
  clamp,
  sanitizeBrandingConfig,
} from '../engine/constants';
import { SimulationEngine } from '../engine/SimulationEngine';
import {
  runWebCodecsExport,
  type ExportDurationMode,
} from '../export/WebCodecsExporter';
import { runBatchSeedHunt } from '../hunter/BatchSeedHunter';
import type { DramaScoringOptions } from '../hunter/DramaScorer';
import { buildProceduralTrack } from '../obstacles/ProceduralTrackGen';
import { PixiRenderer } from '../render/PixiRenderer';
import {
  computeCollisionShakeTrauma,
  computeMilestoneShakeTrauma,
} from '../render/ScreenShake';
import { RuleRegistry } from '../rules/RulePlugin';
import {
  clearBgImageBlob,
  loadBgImageBlob,
  saveBgImageBlob,
} from '../store/bgImageStorage';
import {
  createDefaultExportBundle,
  parseStudioConfigJson,
  serializeStudioConfig,
} from '../store/configSchema';
import { useStudioStore } from '../store/studioStore';
import type {
  CameraKeyframe,
  ExportProfileId,
  RunState,
  SpeedMultiplier,
  TelemetrySnapshot,
} from '../engine/types';

const TELEMETRY_INTERVAL_MS = 100; // 10 Hz cap (AC-5)
const MAX_SPEED_BUDGET_MS = 12;
const MAX_SPEED_STEP_CAP = 240;
const AUTO_RESTART_DELAY_MS = 2000;

interface PerformanceWithMemory extends Performance {
  memory?: {
    usedJSHeapSize: number;
  };
}

function readMemoryMb(): number | null {
  const mem = (performance as PerformanceWithMemory).memory;
  if (!mem) return null;
  return Math.round(mem.usedJSHeapSize / (1024 * 1024));
}

export interface StartExportOptions {
  readonly profileId: ExportProfileId;
  readonly durationMode: ExportDurationMode;
  readonly fixedDurationSec: number;
  readonly maxDurationSec: number;
  readonly outroFrames: number;
}

export interface StartSeedHuntOptions {
  readonly baseSeed: number;
  readonly batchSize: number;
  readonly scoring: DramaScoringOptions;
  readonly maxWorkers?: number;
}

/**
 * Owns the rAF preview loop, headless SimulationEngine, AutoDirectorCamera,
 * PixiRenderer, ProceduralAudioEngine, and offline WebCodecs MP4 export orchestration.
 * React UI interacts strictly through this facade and Zustand selectors.
 */
class StudioControllerImpl {
  private engine: SimulationEngine | null = null;
  private renderer: PixiRenderer | null = null;
  private audio: ProceduralAudioEngine | null = null;
  private readonly camera = new AutoDirectorCamera();
  private readonly ruleRegistry = new RuleRegistry();
  private unsubscribeStore: (() => void) | null = null;
  private unsubscribeEngineEvents: (() => void)[] = [];
  private rafId: number | null = null;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private exportAbort: AbortController | null = null;
  private huntAbort: AbortController | null = null;
  private pendingSeedLoadAfterHunt: { readonly seed: number; readonly openExport: boolean } | null =
    null;
  private activeBlobUrls = new Set<string>();
  private mountGeneration = 0;
  private bgRequestSeq = 0;
  private keyframeSeq = 0;

  private runState: RunState = 'paused';
  private suppressRealtimeFx = false;
  private visualStepAccum = 0;
  private winnerDetectedAtMs = 0;
  private lastFrameAtMs = 0;
  private lastTelemetryAt = 0;
  private lastStepMs = 0;
  private fpsFrameCount = 0;
  private fpsWindowStart = 0;
  private smoothedFps = 60;

  private readonly onUserGestureUnlock = (): void => {
    this.audio?.unlock();
  };

  async mount(host: HTMLElement): Promise<void> {
    this.unmount();
    const gen = ++this.mountGeneration;
    const state = useStudioStore.getState();

    const renderer = new PixiRenderer();
    const ok = await renderer.init(host, state.aspectRatio);
    if (!ok || gen !== this.mountGeneration) {
      renderer.destroy();
      return;
    }

    const engine = await SimulationEngine.create(
      buildProceduralTrack,
      state.simConfig,
      this.ruleRegistry,
    );
    if (gen !== this.mountGeneration) {
      engine.dispose();
      renderer.destroy();
      return;
    }

    const audio = new ProceduralAudioEngine();
    audio.setConfig(state.audio);

    this.renderer = renderer;
    this.engine = engine;
    this.audio = audio;

    window.addEventListener('pointerdown', this.onUserGestureUnlock, { passive: true });
    window.addEventListener('keydown', this.onUserGestureUnlock, { passive: true });

    this.camera.setConfig(state.camera);
    this.camera.setKeyframes(state.cameraKeyframes);
    renderer.setFx({ ...state.fx });
    renderer.setBgImageConfig(state.bgImage);
    renderer.setBranding(state.branding);
    renderer.setScene(engine, this.camera);
    this.bindEngineEvents(engine, renderer, audio);
    renderer.renderFrame(1, 0, false);
    void this.hydrateStoredBackground(gen, renderer);

    useStudioStore.getState().markApplied(engine.config);
    this.runState = 'paused';
    this.suppressRealtimeFx = false;
    this.visualStepAccum = 0;
    this.winnerDetectedAtMs = 0;
    this.lastStepMs = 0;
    this.fpsFrameCount = 0;
    const now = performance.now();
    this.lastFrameAtMs = now;
    this.fpsWindowStart = now;
    this.lastTelemetryAt = 0;
    this.pushTelemetryNow(now);

    this.unsubscribeStore = useStudioStore.subscribe((curr, prev) => {
      if (!this.engine || !this.renderer || this.exportAbort !== null) return;
      if (curr.simConfig.gravity !== prev.simConfig.gravity) {
        this.engine.setGravity(curr.simConfig.gravity);
      }
      if (curr.simConfig.elasticity !== prev.simConfig.elasticity) {
        this.engine.setElasticity(curr.simConfig.elasticity);
      }
      if (curr.simConfig.rules !== prev.simConfig.rules) {
        this.engine.syncRules(curr.simConfig.rules);
      }
      if (curr.camera !== prev.camera) {
        this.camera.setConfig(curr.camera);
        if (this.runState !== 'running') {
          if (
            curr.camera.mode !== prev.camera.mode ||
            curr.camera.baseZoom !== prev.camera.baseZoom
          ) {
            this.camera.fit(this.engine, this.renderer.width, this.renderer.height, true);
          }
          this.renderer.renderFrame(1, 0, false);
        }
      }
      if (curr.cameraKeyframes !== prev.cameraKeyframes) {
        this.camera.setKeyframes(curr.cameraKeyframes);
        if (this.runState !== 'running') {
          this.camera.fit(this.engine, this.renderer.width, this.renderer.height, true);
          this.renderer.renderFrame(1, 0, false);
        }
      }
      if (curr.aspectRatio !== prev.aspectRatio) {
        this.renderer.setAspect(curr.aspectRatio);
        this.renderer.renderFrame(1, 0, false);
      }
      if (curr.fx !== prev.fx) {
        this.renderer.setFx({ ...curr.fx });
        if (this.runState !== 'running') this.renderer.renderFrame(1, 0, false);
      }
      if (curr.bgImage !== prev.bgImage) {
        this.renderer.setBgImageConfig(curr.bgImage);
        if (this.runState !== 'running') this.renderer.renderFrame(1, 0, false);
      }
      if (curr.branding !== prev.branding) {
        this.renderer.setBranding(curr.branding);
        if (this.runState !== 'running') this.renderer.renderFrame(1, 0, false);
      }
      if (curr.audio !== prev.audio) {
        this.audio?.setConfig(curr.audio);
      }
      if (curr.speed !== prev.speed && curr.speed !== 1) {
        this.visualStepAccum = 0;
      }
    });

    this.rafId = requestAnimationFrame(this.onFrame);
  }

  unmount(): void {
    this.mountGeneration += 1;
    this.bgRequestSeq += 1;
    if (this.exportAbort) {
      this.exportAbort.abort();
      this.exportAbort = null;
    }
    if (this.huntAbort) {
      this.huntAbort.abort();
      this.huntAbort = null;
    }
    this.pendingSeedLoadAfterHunt = null;
    this.revokeAllBlobUrls();
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.toastTimer !== null) {
      clearTimeout(this.toastTimer);
      this.toastTimer = null;
    }
    window.removeEventListener('pointerdown', this.onUserGestureUnlock);
    window.removeEventListener('keydown', this.onUserGestureUnlock);

    this.unsubscribeStore?.();
    this.unsubscribeStore = null;
    for (const off of this.unsubscribeEngineEvents) off();
    this.unsubscribeEngineEvents = [];
    this.audio?.dispose();
    this.audio = null;
    this.renderer?.destroy();
    this.renderer = null;
    this.engine?.dispose();
    this.engine = null;
  }

  play(): void {
    if (this.exportAbort !== null) return;
    if (this.runState === 'running' || this.runState === 'winner') return;
    this.audio?.unlock();
    const now = performance.now();
    this.runState = 'running';
    this.lastFrameAtMs = now;
    this.fpsFrameCount = 0;
    this.fpsWindowStart = now;
    useStudioStore.getState().setRunState('running');
  }

  pause(): void {
    if (this.exportAbort !== null) return;
    if (this.runState === 'paused' || this.runState === 'winner') return;
    this.runState = 'paused';
    this.audio?.updateRumble(false, 0, 0, false);
    useStudioStore.getState().setRunState('paused');
  }

  togglePlayPause(): void {
    if (this.exportAbort !== null) return;
    if (this.runState === 'winner') {
      this.reset(true);
      return;
    }
    if (this.runState === 'running') this.pause();
    else this.play();
  }

  stepOneTick(): void {
    if (!this.engine || !this.renderer || this.exportAbort !== null) return;
    if (this.runState === 'winner') return;
    this.pause();
    this.visualStepAccum = 0;
    const t0 = performance.now();
    this.engine.stepFixed();
    this.lastStepMs = performance.now() - t0;
    this.renderer.renderFrame(1);
    this.pushTelemetryNow(performance.now());
  }

  reset(autoPlay = false): void {
    if (!this.engine || !this.renderer || this.exportAbort !== null) return;
    const cfg = useStudioStore.getState().simConfig;
    this.engine.reset(cfg);
    useStudioStore.getState().markApplied(this.engine.config);
    this.visualStepAccum = 0;
    this.winnerDetectedAtMs = 0;
    const nextRunState: RunState = autoPlay ? 'running' : 'paused';
    this.runState = nextRunState;
    useStudioStore.getState().setRunState(nextRunState);
    this.audio?.updateRumble(false, 0, 0, false);
    this.renderer.setScene(this.engine, this.camera);
    this.renderer.renderFrame(1, 0, false);
    this.lastStepMs = 0;
    const now = performance.now();
    if (autoPlay) {
      this.lastFrameAtMs = now;
      this.fpsFrameCount = 0;
      this.fpsWindowStart = now;
    }
    this.pushTelemetryNow(now);
  }

  applySeed(seed: number, autoPlay = false): void {
    if (this.exportAbort !== null) return;
    useStudioStore.getState().setSeed(seed);
    this.reset(autoPlay);
  }

  randomizeSeed(autoPlay = false): void {
    if (this.exportAbort !== null) return;
    const next = Math.floor(Math.random() * 90000) + 1000;
    this.applySeed(next, autoPlay);
  }

  setSpeed(speed: SpeedMultiplier): void {
    useStudioStore.getState().setSpeed(speed);
  }

  /** Deterministic fast-forward to a specific timestamp (bypasses slow-mo & burst SFX). */
  fastForwardTo(targetTimeSec: number): void {
    if (!this.engine || !this.renderer || this.exportAbort !== null) return;
    if (this.engine.winner !== null || targetTimeSec <= this.engine.simTime) return;
    this.visualStepAccum = 0;
    this.suppressRealtimeFx = true;
    const t0 = performance.now();
    try {
      this.engine.fastForwardTo(targetTimeSec);
    } finally {
      this.suppressRealtimeFx = false;
    }
    this.lastStepMs = performance.now() - t0;
    // Guardrail #4: snap camera & zero spring velocities after timeline fast-forward
    this.camera.fit(this.engine, this.renderer.width, this.renderer.height, true);
    this.renderer.renderFrame(1, 0, false);
    this.pushTelemetryNow(performance.now());
  }

  /** Deterministic fast-forward to the next upcoming timeline event. */
  jumpToNextEvent(): void {
    if (!this.engine || !this.renderer || this.exportAbort !== null) return;
    if (this.engine.winner !== null) return;
    this.visualStepAccum = 0;
    this.suppressRealtimeFx = true;
    const t0 = performance.now();
    try {
      this.engine.jumpToNextEvent();
    } finally {
      this.suppressRealtimeFx = false;
    }
    this.lastStepMs = performance.now() - t0;
    // Guardrail #4: snap camera & zero spring velocities after milestone jump
    this.camera.fit(this.engine, this.renderer.width, this.renderer.height, true);
    this.renderer.renderFrame(1, 0, false);
    this.pushTelemetryNow(performance.now());
  }

  // ---------------------------------------------------------------------------
  // Camera Keyframe Timeline & Interactive Draw Zoom Box
  // ---------------------------------------------------------------------------
  getCanvasResolution(): { readonly width: number; readonly height: number } {
    if (!this.renderer) return { width: 1920, height: 1080 };
    return { width: this.renderer.width, height: this.renderer.height };
  }

  enterDrawZoomBox(targetKeyframeId: string | null = null): void {
    if (!this.engine || !this.renderer || this.exportAbort !== null || this.huntAbort !== null) {
      return;
    }
    // Pause live playback so orbs stay steady while dragging the framing box
    if (this.runState === 'running') {
      this.pause();
    }
    useStudioStore.getState().setZoomBoxMode(true, targetKeyframeId);
  }

  cancelDrawZoomBox(): void {
    useStudioStore.getState().setZoomBoxMode(false, null);
  }

  previewZoomBoxMultiplier(sx0: number, sy0: number, sx1: number, sy1: number): number | null {
    if (!this.engine || !this.renderer) return null;
    const framed = this.camera.computeBoxFraming(
      this.engine,
      sx0,
      sy0,
      sx1,
      sy1,
      this.renderer.width,
      this.renderer.height,
    );
    return framed.zoomMultiplier;
  }

  commitZoomBoxSelection(sx0: number, sy0: number, sx1: number, sy1: number): CameraKeyframe | null {
    if (!this.engine || !this.renderer || this.exportAbort !== null) return null;
    const store = useStudioStore.getState();
    const framed = this.camera.computeBoxFraming(
      this.engine,
      sx0,
      sy0,
      sx1,
      sy1,
      this.renderer.width,
      this.renderer.height,
    );

    const targetId = store.editingKeyframeId;
    const existingTarget = targetId
      ? store.cameraKeyframes.find((k) => k.id === targetId)
      : undefined;

    const timeSec = existingTarget
      ? existingTarget.timeSec
      : Math.round(this.engine.simTime * 100) / 100;
    const candidate: CameraKeyframe = {
      id: existingTarget?.id ?? `kf-${++this.keyframeSeq}-${Math.round(timeSec * 100)}`,
      timeSec,
      type: 'manual',
      worldX: framed.worldX,
      worldY: framed.worldY,
      zoomMultiplier: framed.zoomMultiplier,
      transition: existingTarget?.transition ?? 'smooth',
      ...(existingTarget?.label ? { label: existingTarget.label } : {}),
    };

    const saved = store.upsertCameraKeyframe(candidate, targetId);
    store.setZoomBoxMode(false, null);
    if (saved) {
      store.setSelectedKeyframeId(saved.id);
      this.camera.setKeyframes(useStudioStore.getState().cameraKeyframes);
      this.camera.snapToTarget(this.engine, this.renderer.width, this.renderer.height);
      this.renderer.renderFrame(1, 0, false);
      this.showToast(
        'ok',
        `${existingTarget ? 'Updated' : 'Pinned'} Zoom Box (${saved.zoomMultiplier.toFixed(2)}x) at ${saved.timeSec.toFixed(2)}s.`,
      );
    }
    return saved;
  }

  addKeyframeAtCurrentPose(): CameraKeyframe | null {
    if (!this.engine || !this.renderer || this.exportAbort !== null) return null;
    const store = useStudioStore.getState();
    const timeSec = Math.round(this.engine.simTime * 100) / 100;
    const fitWidth = this.camera.getFitWidthZoom(this.engine, this.renderer.width);
    const zoomMultiplier =
      Math.round(
        clamp(
          this.camera.zoom / Math.max(1e-6, fitWidth),
          CAMERA_LIMITS.keyframeZoom.min,
          CAMERA_LIMITS.keyframeZoom.max,
        ) * 100,
      ) / 100;

    const candidate: CameraKeyframe = {
      id: `kf-${++this.keyframeSeq}-${Math.round(timeSec * 100)}`,
      timeSec,
      type: 'manual',
      worldX: Math.round(this.camera.x * 100) / 100,
      worldY: Math.round(this.camera.y * 100) / 100,
      zoomMultiplier,
      transition: 'smooth',
    };

    const saved = store.upsertCameraKeyframe(candidate, null);
    if (saved) {
      store.setSelectedKeyframeId(saved.id);
      this.camera.setKeyframes(useStudioStore.getState().cameraKeyframes);
      if (this.runState !== 'running') {
        this.camera.snapToTarget(this.engine, this.renderer.width, this.renderer.height);
        this.renderer.renderFrame(1, 0, false);
      }
      this.showToast(
        'ok',
        `Added Camera Keyframe (${saved.zoomMultiplier.toFixed(2)}x) at ${saved.timeSec.toFixed(2)}s.`,
      );
    }
    return saved;
  }

  setKeyframeType(id: string, nextType: CameraKeyframe['type']): void {
    const store = useStudioStore.getState();
    const kf = store.cameraKeyframes.find((k) => k.id === id);
    if (!kf || kf.type === nextType) return;

    if (nextType === 'manual') {
      store.updateCameraKeyframe(id, {
        type: 'manual',
        worldX: kf.worldX ?? Math.round(this.camera.x * 100) / 100,
        worldY: kf.worldY ?? Math.round(this.camera.y * 100) / 100,
      });
    } else {
      store.updateCameraKeyframe(id, {
        type: 'auto',
        autoMode: kf.autoMode ?? store.camera.mode,
      });
    }
  }

  /** Deterministically seeks simulation to `targetTimeSec` (forward or backward via clean reset) and pauses. */
  jumpToKeyframeTime(targetTimeSec: number): void {
    if (!this.engine || !this.renderer || this.exportAbort !== null) return;
    const clampedTarget = Math.max(0, targetTimeSec);
    if (this.runState === 'running') {
      this.pause();
    }

    const store = useStudioStore.getState();
    this.visualStepAccum = 0;
    this.winnerDetectedAtMs = 0;

    if (clampedTarget < this.engine.simTime - 1e-4 || this.engine.winner !== null) {
      // Deterministic rewind via clean reset using appliedConfig + optional fast-forward
      this.engine.reset(store.appliedConfig);
      this.runState = 'paused';
      store.setRunState('paused');
      this.audio?.updateRumble(false, 0, 0, false);
      this.renderer.setScene(this.engine, this.camera);
    }

    if (clampedTarget > this.engine.simTime + 1e-4 && this.engine.winner === null) {
      this.suppressRealtimeFx = true;
      const t0 = performance.now();
      try {
        this.engine.fastForwardTo(clampedTarget);
      } finally {
        this.suppressRealtimeFx = false;
      }
      this.lastStepMs = performance.now() - t0;
    } else {
      this.lastStepMs = 0;
    }

    if (this.engine.winner !== null) {
      this.runState = 'winner';
      store.setRunState('winner');
    } else {
      this.runState = 'paused';
      store.setRunState('paused');
    }

    this.camera.snapToTarget(this.engine, this.renderer.width, this.renderer.height);
    this.renderer.renderFrame(1, 0, false);
    this.pushTelemetryNow(performance.now());
  }

  // ---------------------------------------------------------------------------
  // Offline YouTube MP4 Export Orchestration (Milestone 4)
  // ---------------------------------------------------------------------------
  openExportModal(): void {
    const store = useStudioStore.getState();
    if (store.isHuntingSeeds) return;
    if (!store.isExporting) {
      store.setExportProgress(null);
    }
    store.setExportModalOpen(true);
  }

  closeExportModal(): void {
    const store = useStudioStore.getState();
    if (store.isExporting) return; // Require explicit Cancel Export while running
    this.revokeAllBlobUrls();
    store.setExportModalOpen(false);
    store.setExportProgress(null);
  }

  cancelExport(): void {
    this.exportAbort?.abort();
  }

  /**
   * Detaches live preview `rAF`, runs isolated deterministic WebCodecs MP4 export,
   * auto-downloads `.mp4`, and guarantees full preview restoration inside `finally`.
   */
  async startExport(options: StartExportOptions): Promise<void> {
    if (!this.engine || !this.renderer || this.exportAbort !== null || this.huntAbort !== null) {
      return;
    }

    const store = useStudioStore.getState();
    const prevRunState: RunState = this.runState === 'exporting' ? 'running' : this.runState;
    const previewAspect = store.aspectRatio;
    const liveEngine = this.engine;
    const renderer = this.renderer;

    // 1. Detach live rAF loop & silence live rumble so preview cannot interfere
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.audio?.updateRumble(false, 0, 0, false);
    this.revokeAllBlobUrls();

    const abortController = new AbortController();
    this.exportAbort = abortController;
    this.runState = 'exporting';
    store.setIsExporting(true);
    store.setRunState('exporting');
    store.setZoomBoxMode(false, null);
    store.setExportProfileId(options.profileId);

    try {
      const result = await runWebCodecsExport(
        {
          profileId: options.profileId,
          durationMode: options.durationMode,
          fixedDurationSec: options.fixedDurationSec,
          maxDurationSec: options.maxDurationSec,
          outroFrames: options.outroFrames,
          simConfig: store.simConfig,
          cameraConfig: store.camera,
          cameraKeyframes: store.cameraKeyframes,
          fx: { ...store.fx },
          audioConfig: store.audio,
          branding: sanitizeBrandingConfig(store.branding),
        },
        renderer,
        abortController.signal,
        (snap) => {
          useStudioStore.getState().setExportProgress(snap);
        },
      );

      if (result) {
        this.triggerMp4Download(result.blob, result.filename);
        this.showToast(
          'ok',
          `Exported ${result.filename} (${(result.bytes / (1024 * 1024)).toFixed(2)} MB).`,
        );
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const curr = useStudioStore.getState().exportProgress;
      useStudioStore.getState().setExportProgress({
        phase: 'error',
        renderedFrames: curr?.renderedFrames ?? 0,
        estimatedTotalFrames: curr?.estimatedTotalFrames ?? 0,
        progressPct: curr?.progressPct ?? 0,
        elapsedSec: curr?.elapsedSec ?? 0,
        etaSec: null,
        bufferStatus: 'stable',
        encodedMb: curr?.encodedMb ?? 0,
        warning: curr?.warning ?? null,
        error: message,
        resultSummary: null,
      });
    } finally {
      this.exportAbort = null;
      useStudioStore.getState().setIsExporting(false);

      // Guardrail #1 & #5: always restore preview canvas, live engine scene, and rAF loop cleanly
      const latest = useStudioStore.getState();
      const restoredAspect = latest.aspectRatio || previewAspect;
      if (this.renderer === renderer && this.engine === liveEngine) {
        this.camera.setConfig(latest.camera);
        this.camera.setKeyframes(latest.cameraKeyframes);
        renderer.setFx({ ...latest.fx });
        renderer.setBgImageConfig(latest.bgImage);
        renderer.setBranding(latest.branding);
        renderer.endExportSession(restoredAspect, liveEngine, this.camera);
        renderer.renderFrame(1, 0, false);
        this.runState = prevRunState;
        latest.setRunState(prevRunState);
        this.lastFrameAtMs = performance.now();
        this.fpsFrameCount = 0;
        this.fpsWindowStart = this.lastFrameAtMs;
        this.pushTelemetryNow(this.lastFrameAtMs);
        this.rafId = requestAnimationFrame(this.onFrame);
      }
    }
  }

  /** Guardrail #5: triggers download and revokes object URL cleanly so MP4 buffers aren't pinned. */
  private triggerMp4Download(blob: Blob, filename: string): void {
    const url = URL.createObjectURL(blob);
    this.activeBlobUrls.add(url);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => {
      if (this.activeBlobUrls.has(url)) {
        URL.revokeObjectURL(url);
        this.activeBlobUrls.delete(url);
      }
    }, 10_000);
  }

  private revokeAllBlobUrls(): void {
    for (const url of this.activeBlobUrls) {
      URL.revokeObjectURL(url);
    }
    this.activeBlobUrls.clear();
  }

  // ---------------------------------------------------------------------------
  // Batch Seed Hunter Orchestration (Phase 2 Batch 2)
  // ---------------------------------------------------------------------------
  openSeedHunterModal(): void {
    const store = useStudioStore.getState();
    if (store.isExporting) return;
    store.setSeedHunterModalOpen(true);
  }

  closeSeedHunterModal(): void {
    const store = useStudioStore.getState();
    if (store.isHuntingSeeds) return; // Require explicit Cancel Hunt while running
    store.setSeedHunterModalOpen(false);
  }

  clearSeedHuntResults(): void {
    const store = useStudioStore.getState();
    if (store.isHuntingSeeds) return;
    store.setSeedHuntProgress(null);
  }

  cancelSeedHunt(): void {
    this.huntAbort?.abort();
  }

  private consumePendingSeedLoad(): { readonly seed: number; readonly openExport: boolean } | null {
    const next = this.pendingSeedLoadAfterHunt;
    this.pendingSeedLoadAfterHunt = null;
    return next;
  }

  /**
   * Guardrail #1: detaches live preview `rAF` and mutes live audio rumble during the worker scan
   * so all Web Workers get full CPU headroom; restores prior play/pause state on finish/cancel
   * (or seamlessly loads a clicked seed on completion).
   */
  async startSeedHunt(options: StartSeedHuntOptions): Promise<void> {
    if (!this.engine || !this.renderer || this.exportAbort !== null || this.huntAbort !== null) {
      return;
    }

    const store = useStudioStore.getState();
    const prevRunState: RunState = this.runState;
    const liveEngine = this.engine;
    const renderer = this.renderer;

    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.audio?.updateRumble(false, 0, 0, false);

    const abortController = new AbortController();
    this.huntAbort = abortController;
    this.pendingSeedLoadAfterHunt = null;
    store.setIsHuntingSeeds(true);

    try {
      const finalSnap = await runBatchSeedHunt(
        {
          baseSeed: options.baseSeed,
          batchSize: options.batchSize,
          simConfig: store.simConfig,
          scoring: options.scoring,
          ...(options.maxWorkers !== undefined ? { maxWorkers: options.maxWorkers } : {}),
        },
        abortController.signal,
        (snap) => {
          useStudioStore.getState().setSeedHuntProgress(snap);
        },
      );

      if (finalSnap.phase === 'done' && finalSnap.topResults.length > 0) {
        const best = finalSnap.topResults[0];
        if (best) {
          this.showToast(
            'ok',
            `Hunt complete: best Seed #${best.seed}-RNG (Drama ${best.dramaScore}/100).`,
          );
        }
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const curr = useStudioStore.getState().seedHuntProgress;
      useStudioStore.getState().setSeedHuntProgress({
        phase: 'error',
        completed: curr?.completed ?? 0,
        total: curr?.total ?? options.batchSize,
        failedCount: curr?.failedCount ?? 0,
        workerCount: curr?.workerCount ?? 1,
        bestScore: curr?.bestScore ?? 0,
        elapsedSec: curr?.elapsedSec ?? 0,
        etaSec: null,
        configFingerprint: curr?.configFingerprint ?? '',
        topResults: curr?.topResults ?? [],
        error: message,
      });
    } finally {
      this.huntAbort = null;
      useStudioStore.getState().setIsHuntingSeeds(false);
      const pendingLoad = this.consumePendingSeedLoad();

      if (this.renderer === renderer && this.engine === liveEngine && this.exportAbort === null) {
        this.lastFrameAtMs = performance.now();
        this.fpsFrameCount = 0;
        this.fpsWindowStart = this.lastFrameAtMs;
        if (pendingLoad) {
          useStudioStore.getState().setSeedHunterModalOpen(false);
          this.applySeed(pendingLoad.seed);
          this.showToast('ok', `Loaded hunted Seed #${pendingLoad.seed >>> 0}-RNG.`);
          if (pendingLoad.openExport) {
            this.openExportModal();
          }
        } else {
          this.runState = prevRunState;
          useStudioStore.getState().setRunState(prevRunState);
          this.pushTelemetryNow(this.lastFrameAtMs);
        }
        if (this.rafId === null) {
          this.rafId = requestAnimationFrame(this.onFrame);
        }
      }
    }
  }

  /** Loads a hunted seed into the live Studio viewport with 1:1 replay parity. */
  loadHuntedSeed(seed: number): void {
    if (this.exportAbort !== null) return;
    if (this.huntAbort !== null) {
      this.pendingSeedLoadAfterHunt = { seed, openExport: false };
      this.huntAbort.abort();
      return;
    }
    useStudioStore.getState().setSeedHunterModalOpen(false);
    this.applySeed(seed);
    this.showToast('ok', `Loaded hunted Seed #${seed >>> 0}-RNG.`);
  }

  /** Loads a hunted seed and opens the YouTube MP4 Export modal directly. */
  loadHuntedSeedAndExport(seed: number): void {
    if (this.exportAbort !== null) return;
    if (this.huntAbort !== null) {
      this.pendingSeedLoadAfterHunt = { seed, openExport: true };
      this.huntAbort.abort();
      return;
    }
    useStudioStore.getState().setSeedHunterModalOpen(false);
    this.applySeed(seed);
    this.showToast('ok', `Loaded hunted Seed #${seed >>> 0}-RNG for export.`);
    this.openExportModal();
  }

  // ---------------------------------------------------------------------------
  // Custom Background Image (PNG / JPG / WebP + IndexedDB Persistence)
  // ---------------------------------------------------------------------------
  async uploadBackgroundImage(file: File): Promise<boolean> {
    if (!this.renderer || this.exportAbort !== null) return false;

    const allowedTypes = new Set(['image/png', 'image/jpeg', 'image/webp']);
    const hasAllowedExt = /\.(png|jpe?g|webp)$/i.test(file.name);
    if (file.type && !allowedTypes.has(file.type) && !hasAllowedExt) {
      this.showToast('error', 'Unsupported image format. Use PNG, JPG, or WebP.');
      return false;
    }
    if (file.size > 25 * 1024 * 1024) {
      this.showToast('error', 'Background image exceeds 25 MB limit.');
      return false;
    }

    // Guardrail #3: monotonic request sequence guards async createImageBitmap() races
    const seq = ++this.bgRequestSeq;
    let bitmap: ImageBitmap;
    try {
      bitmap = await createImageBitmap(file);
    } catch {
      // Guardrail #4: keep previous background intact on decode failure
      this.showToast('error', `Could not decode "${file.name}". Previous background preserved.`);
      return false;
    }

    if (seq !== this.bgRequestSeq || !this.renderer) {
      bitmap.close();
      return false;
    }

    this.renderer.setCustomBackground(bitmap);
    const store = useStudioStore.getState();
    store.setBgImageName(file.name);
    if (!store.bgImage.enabled) {
      store.setBgImage({ enabled: true });
    }
    if (this.runState !== 'running') {
      this.renderer.renderFrame(1, 0, false);
    }
    this.showToast('ok', `Loaded background "${file.name}".`);

    // Persist blob asynchronously to IndexedDB (never localStorage)
    void saveBgImageBlob(file, file.name);
    return true;
  }

  async clearBackgroundImage(): Promise<void> {
    if (this.exportAbort !== null) return;
    this.bgRequestSeq += 1;
    this.renderer?.setCustomBackground(null);
    useStudioStore.getState().setBgImageName(null);
    if (this.renderer && this.runState !== 'running') {
      this.renderer.renderFrame(1, 0, false);
    }
    await clearBgImageBlob();
    this.showToast('ok', 'Cleared custom background image.');
  }

  private async hydrateStoredBackground(gen: number, renderer: PixiRenderer): Promise<void> {
    const seq = ++this.bgRequestSeq;
    const stored = await loadBgImageBlob();
    if (!stored || seq !== this.bgRequestSeq || gen !== this.mountGeneration) return;

    let bitmap: ImageBitmap;
    try {
      bitmap = await createImageBitmap(stored.blob);
    } catch {
      return;
    }

    if (seq !== this.bgRequestSeq || gen !== this.mountGeneration || this.renderer !== renderer) {
      bitmap.close();
      return;
    }

    renderer.setCustomBackground(bitmap);
    useStudioStore.getState().setBgImageName(stored.filename);
    if (this.runState !== 'running') {
      renderer.renderFrame(1, 0, false);
    }
  }

  // ---------------------------------------------------------------------------
  // Config Portability
  // ---------------------------------------------------------------------------
  newExperiment(): void {
    if (this.exportAbort !== null) return;
    useStudioStore.getState().applyImportedBundle(createDefaultExportBundle());
    this.reset();
    this.showToast('ok', 'New experiment initialized with defaults.');
  }

  exportConfigJson(): string {
    const bundle = useStudioStore.getState().getExportBundle();
    const json = serializeStudioConfig(bundle);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `physcraft-config-seed-${bundle.simConfig.seed}.json`;
    a.click();
    URL.revokeObjectURL(url);
    this.showToast('ok', `Exported config (Seed #${bundle.simConfig.seed}).`);
    return json;
  }

  importConfigJson(rawText: string): boolean {
    if (this.exportAbort !== null) return false;
    const res = parseStudioConfigJson(rawText);
    if (!res.ok) {
      this.showToast('error', `Import failed: ${res.error}`);
      return false;
    }
    useStudioStore.getState().applyImportedBundle(res.bundle);
    this.reset();
    this.showToast('ok', `Imported config (Seed #${res.bundle.simConfig.seed}-RNG).`);
    return true;
  }

  private showToast(kind: 'ok' | 'error', text: string): void {
    useStudioStore.getState().setStatusToast({ kind, text });
    if (this.toastTimer !== null) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      useStudioStore.getState().setStatusToast(null);
      this.toastTimer = null;
    }, 3500);
  }

  private bindEngineEvents(
    engine: SimulationEngine,
    renderer: PixiRenderer,
    audio: ProceduralAudioEngine,
  ): void {
    for (const off of this.unsubscribeEngineEvents) off();
    this.unsubscribeEngineEvents = [
      engine.events.on('collision', (ev) => {
        if (this.suppressRealtimeFx || this.exportAbort !== null) return;
        const speed = useStudioStore.getState().speed;
        if (speed === 'MAX') return;
        if (ev.impulse >= 11) {
          renderer.notifyCollisionImpact(ev.x, ev.y, ev.impulse, engine.tick);
        }
        const shakeTrauma = computeCollisionShakeTrauma(ev.impulse);
        if (shakeTrauma > 0) {
          renderer.triggerShake(shakeTrauma, 'collision');
        }
        audio.playCollision(ev.impulse, ev.radius ?? 0.3);
      }),
      engine.events.on('eliminated', (ev) => {
        if (this.exportAbort !== null) return;
        const allowVisual = !this.suppressRealtimeFx;
        renderer.notifyElimination(
          ev.entityId,
          ev.name,
          ev.colorHex,
          ev.reason,
          ev.x,
          ev.y,
          engine.simTime,
          allowVisual,
          engine.aliveCount,
        );
        if (allowVisual && useStudioStore.getState().speed !== 'MAX') {
          audio.playElimination(ev.reason);
        }
      }),
      engine.events.on('stageChanged', (ev) => {
        if (this.exportAbort !== null) return;
        renderer.notifyStageBanner(
          ev.label,
          engine.simTime,
          ev.triggerSlowMo,
          !this.suppressRealtimeFx,
        );
        if (!this.suppressRealtimeFx) {
          this.camera.notifyStageCue(ev.stage, ev.triggerSlowMo);
        }
        if (ev.triggerSlowMo) {
          this.camera.triggerSlowMo();
        }
        if (!this.suppressRealtimeFx && useStudioStore.getState().speed !== 'MAX') {
          audio.playStageChanged(ev.stage);
        }
      }),
      engine.events.on('winnerFound', () => {
        if (this.exportAbort !== null) return;
        this.runState = 'winner';
        this.winnerDetectedAtMs = performance.now();
        this.visualStepAccum = 0;
        audio.updateRumble(false, 0, 0, false);
        if (!this.suppressRealtimeFx) {
          renderer.triggerShake(computeMilestoneShakeTrauma('winner'), 'milestone');
          audio.playWinnerFound();
        }
        useStudioStore.getState().setRunState('winner');
      }),
    ];
  }

  private readonly onFrame = (now: number): void => {
    this.rafId = requestAnimationFrame(this.onFrame);
    const engine = this.engine;
    const renderer = this.renderer;
    if (!engine || !renderer) return;

    const dtRenderSec = Math.min(0.05, Math.max(0.004, (now - this.lastFrameAtMs) / 1000));
    this.lastFrameAtMs = now;

    this.fpsFrameCount += 1;
    const fpsElapsed = now - this.fpsWindowStart;
    if (fpsElapsed >= 500) {
      this.smoothedFps = (this.fpsFrameCount * 1000) / fpsElapsed;
      this.fpsFrameCount = 0;
      this.fpsWindowStart = now;
    }

    if (this.runState === 'winner') {
      this.audio?.updateRumble(false, 0, 0, false);
      renderer.renderFrame(1, dtRenderSec);
      if (
        useStudioStore.getState().autoRestartOnWinner &&
        this.winnerDetectedAtMs > 0 &&
        now - this.winnerDetectedAtMs >= AUTO_RESTART_DELAY_MS
      ) {
        this.randomizeSeed(true);
        return;
      }
    } else if (this.runState === 'running') {
      const speed = useStudioStore.getState().speed;
      let renderAlpha: number;

      if (speed === 1 && this.camera.isSlowMoActive) {
        this.visualStepAccum += 0.25;
        this.camera.tickVisualSlowMoFrame();
        if (this.visualStepAccum >= 1 - 1e-6) {
          const t0 = performance.now();
          engine.stepFixed();
          this.lastStepMs = performance.now() - t0;
          this.visualStepAccum = 0;
          renderAlpha = 1;
        } else {
          renderAlpha = this.visualStepAccum;
        }
      } else {
        this.visualStepAccum = 0;
        const t0 = performance.now();
        if (speed === 'MAX') {
          let steps = 0;
          while (
            steps < MAX_SPEED_STEP_CAP &&
            performance.now() - t0 < MAX_SPEED_BUDGET_MS &&
            engine.winner === null
          ) {
            engine.stepFixed();
            steps += 1;
          }
        } else {
          for (let i = 0; i < speed && engine.winner === null; i++) {
            engine.stepFixed();
          }
        }
        this.lastStepMs = performance.now() - t0;
        renderAlpha = 1;
      }

      this.syncLavaRumble(engine, speed !== 'MAX');
      renderer.renderFrame(renderAlpha, dtRenderSec);
    } else {
      this.audio?.updateRumble(false, 0, 0, false);
    }

    if (now - this.lastTelemetryAt >= TELEMETRY_INTERVAL_MS) {
      this.pushTelemetryNow(now);
    }
  };

  private syncLavaRumble(engine: SimulationEngine, allowAudio: boolean): void {
    const h = engine.hazards;
    if (!allowAudio || !h.lavaActive || h.lavaY === null) {
      this.audio?.updateRumble(false, 0, 0, false);
      return;
    }
    const ranking = engine.getRanking();
    const leadId = ranking[0];
    const lead = leadId === undefined ? undefined : engine.entities[leadId];
    const dist = lead ? Math.max(0, h.lavaY - lead.y) : 40;
    const proximity01 = Math.max(0, Math.min(1, 1 - dist / 45));
    this.audio?.updateRumble(true, h.lavaStage, proximity01, true);
  }

  private pushTelemetryNow(now: number): void {
    const engine = this.engine;
    if (!engine) return;
    this.lastTelemetryAt = now;
    const totalCount = engine.entities.length;
    const aliveCount = engine.aliveCount;
    const snapshot: TelemetrySnapshot = {
      runState: this.runState,
      fps: this.smoothedFps,
      aliveCount,
      totalCount,
      eliminatedCount: totalCount - aliveCount,
      infectedCount: engine.infectedCount,
      simTime: engine.simTime,
      tick: engine.tick,
      seed: engine.seed,
      physicsStepMs: this.lastStepMs,
      memoryMb: readMemoryMb(),
      activeStageBanner: engine.hazards.bannerText,
      winner: engine.winner,
      timelineEvents: engine.cloneTimelineEvents(),
    };
    useStudioStore.getState().pushTelemetry(snapshot, this.lastStepMs);
  }
}

export const studioController = new StudioControllerImpl();
