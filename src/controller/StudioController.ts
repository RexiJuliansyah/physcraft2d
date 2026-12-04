import RAPIER from '@dimforge/rapier2d-compat';
import { ProceduralAudioEngine } from '../audio/ProceduralAudioEngine';
import { AutoDirectorCamera } from '../camera/AutoDirectorCamera';
import { suggestZoomBoxes } from '../camera/ZoomBoxSuggester';
import { buildEditorPreviewView } from '../editor/stageEditorOps';
import { TestDropSandbox } from '../editor/TestDropSandbox';
import {
  CAMERA_LIMITS,
  FIXED_DT,
  PIXELS_PER_METER,
  clamp,
  computeLavaDistanceM,
  sanitizeBrandingConfig,
  sanitizeConfig,
} from '../engine/constants';
import { PRNG } from '../engine/PRNG';
import { ensureRapierInit } from '../engine/rapierInit';
import { SimulationEngine } from '../engine/SimulationEngine';
import { isExportAudioMuted } from '../export/ExportProfiles';
import {
  runWebCodecsExport,
  type ExportDurationMode,
} from '../export/WebCodecsExporter';
import { runBatchSeedHunt } from '../hunter/BatchSeedHunter';
import type { DramaScoringOptions } from '../hunter/DramaScorer';
import { buildProceduralTrack } from '../obstacles/ProceduralTrackGen';
import { sanitizeStageBlueprint, type StageBlueprint } from '../obstacles/StageBlueprint';
import { exportArenaToStageBlueprint } from '../obstacles/StageBuilder';
import { PixiRenderer, type WorldToScreenTransform } from '../render/PixiRenderer';
export type { WorldToScreenTransform };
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
import {
  EDITOR_ZOOM_MAX,
  EDITOR_ZOOM_MIN,
  useStageEditorStore,
  type StudioMode,
} from '../store/stageEditorStore';
import { useStudioStore } from '../store/studioStore';
import {
  extractEntityMeta,
  type ScrubCache,
  type ScrubViewScratch,
} from '../timeline/ScrubCache';
import { TimelinePrebaker } from '../timeline/TimelinePrebaker';
import type {
  CameraKeyframe,
  ExportProfileId,
  ObstaclePresetId,
  RunState,
  SimConfig,
  SimulationView,
  SpeedMultiplier,
  TelemetrySnapshot,
} from '../engine/types';

const TELEMETRY_INTERVAL_MS = 100; // 10 Hz cap (AC-5)
const MAX_SPEED_BUDGET_MS = 12;
const MAX_SPEED_STEP_CAP = 240;
const AUTO_RESTART_DELAY_MS = 2000;
const SEEK_SLICE_BUDGET_MS = 10;
const SEEK_SLICE_MAX_STEPS = 180;
const PREBAKE_DEBOUNCE_MS = 250;

interface ActiveSeekState {
  readonly token: number;
  readonly targetTick: number;
  readonly targetTimeSec: number;
  readonly streamIntermediateFrames: boolean;
}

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
  readonly cleanExport?: boolean;
  readonly exportMetadata?: boolean;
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
  private readonly prebaker = new TimelinePrebaker();
  private unsubscribeStore: (() => void) | null = null;
  private unsubscribeEditorStore: (() => void) | null = null;
  private unsubscribeEngineEvents: (() => void)[] = [];
  private editorPreviewView: SimulationView | null = null;
  private testDropSandbox: TestDropSandbox | null = null;
  private exploreCamera: { panX: number; panY: number; zoom: number } | null = null;
  private hasFittedEditorOnce = false;
  private rafId: number | null = null;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private prebakeDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private exportAbort: AbortController | null = null;
  private huntAbort: AbortController | null = null;
  private pendingSeedLoadAfterHunt: { readonly seed: number; readonly openExport: boolean } | null =
    null;
  private activeBlobUrls = new Set<string>();
  private metaDownloadTimer: ReturnType<typeof setTimeout> | null = null;
  private lastExportMeta: { readonly blob: Blob; readonly filename: string } | null = null;
  private mountGeneration = 0;
  private bgRequestSeq = 0;
  private keyframeSeq = 0;

  // Video-player scrub preview + non-blocking deterministic physics sync state
  private scrubScratch: ScrubViewScratch | null = null;
  private scrubScratchCache: ScrubCache | null = null;
  private scrubPreviewView: SimulationView | null = null;
  private seekToken = 0;
  private activeSeek: ActiveSeekState | null = null;
  private pendingPlayAfterSeek = false;
  private needsCleanPlayHandoff = false;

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
    const ok = await renderer.init(host, state.aspectRatio, () => gen !== this.mountGeneration);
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
    audio.setEnabled(state.audioEnabled);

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
    this.startPrebakeNow();

    this.unsubscribeStore = useStudioStore.subscribe((curr, prev) => {
      if (!this.engine || !this.renderer || this.exportAbort !== null) return;
      let livePhysicsChanged = false;
      if (curr.simConfig.gravity !== prev.simConfig.gravity) {
        this.engine.setGravity(curr.simConfig.gravity);
        livePhysicsChanged = true;
        if (this.runState !== 'running') {
          this.renderActiveView();
        }
      }
      if (curr.simConfig.elasticity !== prev.simConfig.elasticity) {
        this.engine.setElasticity(curr.simConfig.elasticity);
        livePhysicsChanged = true;
      }
      if (curr.simConfig.rules !== prev.simConfig.rules) {
        this.engine.syncRules(curr.simConfig.rules);
        livePhysicsChanged = true;
        // Guardrail #5: immediately reflect live rule toggle-off/param changes on canvas even when paused
        if (this.runState !== 'running') {
          this.renderActiveView();
        }
      }
      if (livePhysicsChanged && this.huntAbort === null) {
        this.scheduleDebouncedPrebake();
      }
      if (curr.camera !== prev.camera) {
        if (curr.camera.mode !== prev.camera.mode && this.exploreCamera !== null) {
          this.resetSimulateExploreCamera();
        }
        this.camera.setConfig(curr.camera);
        const activeView = this.getActiveView();
        if (this.runState !== 'running' && activeView) {
          if (
            curr.camera.mode !== prev.camera.mode ||
            curr.camera.baseZoom !== prev.camera.baseZoom
          ) {
            this.camera.fit(activeView, this.renderer.width, this.renderer.height, true);
          }
          this.renderActiveView();
        }
      }
      if (curr.cameraKeyframes !== prev.cameraKeyframes) {
        this.camera.setKeyframes(curr.cameraKeyframes);
        const activeView = this.getActiveView();
        if (this.runState !== 'running' && activeView) {
          this.camera.fit(activeView, this.renderer.width, this.renderer.height, true);
          this.renderActiveView();
        }
      }
      if (curr.aspectRatio !== prev.aspectRatio) {
        this.renderer.setAspect(curr.aspectRatio);
        if (useStageEditorStore.getState().studioMode === 'editor') {
          this.fitEditorCamera();
        } else {
          const activeView = this.getActiveView();
          if (activeView) {
            this.camera.fit(activeView, this.renderer.width, this.renderer.height, true);
            this.renderActiveView();
          }
        }
      }
      if (curr.fx !== prev.fx) {
        this.renderer.setFx({ ...curr.fx });
        if (useStageEditorStore.getState().studioMode !== 'editor' && this.runState !== 'running') {
          this.renderActiveView();
        }
      }
      if (curr.bgImage !== prev.bgImage) {
        this.renderer.setBgImageConfig(curr.bgImage);
        if (useStageEditorStore.getState().studioMode === 'editor') {
          if (this.editorPreviewView) this.renderer.renderEditorFrame(this.editorPreviewView);
        } else if (this.runState !== 'running') {
          this.renderActiveView();
        }
      }
      if (curr.branding !== prev.branding) {
        this.renderer.setBranding(curr.branding);
        if (useStageEditorStore.getState().studioMode !== 'editor' && this.runState !== 'running') {
          this.renderActiveView();
        }
      }
      if (curr.audio !== prev.audio) {
        this.audio?.setConfig(curr.audio);
      }
      if (curr.audioEnabled !== prev.audioEnabled) {
        this.audio?.setEnabled(curr.audioEnabled);
      }
      if (curr.speed !== prev.speed && curr.speed !== 1) {
        this.visualStepAccum = 0;
      }
    });

    // Subscribe to Stage Editor store for zero-WASM tick-0 preview & camera sync
    this.unsubscribeEditorStore = useStageEditorStore.subscribe((curr, prev) => {
      if (!this.renderer || this.exportAbort !== null) return;
      if (curr.testDropActive !== prev.testDropActive) {
        if (!curr.testDropActive) this.disposeTestDropSandbox();
      }
      if (curr.studioMode !== 'editor') return;

      const cameraChanged =
        curr.editorZoom !== prev.editorZoom ||
        curr.editorPanX !== prev.editorPanX ||
        curr.editorPanY !== prev.editorPanY;

      if (cameraChanged) {
        this.renderer.setEditorCamera({
          enabled: true,
          panX: curr.editorPanX,
          panY: curr.editorPanY,
          zoom: curr.editorZoom,
        });
      }

      // Defer PixiJS geometry rebuild while dragging on the SVG overlay; rebuild immediately
      // on slider drags, discrete edits, undo/redo, or when canvas drag completes (Guardrail #3).
      const finishedCanvasDrag = prev.isCanvasDragging && !curr.isCanvasDragging;
      const draftChangedWhileNotCanvasDragging =
        curr.draftBlueprint !== prev.draftBlueprint && !curr.isCanvasDragging;

      if (finishedCanvasDrag || draftChangedWhileNotCanvasDragging) {
        this.refreshEditorPreview(curr.draftBlueprint);
      }
    });

    // If studio mounted directly while already in editor mode, sync preview immediately
    if (useStageEditorStore.getState().studioMode === 'editor') {
      this.enterEditorVisuals();
    }

    this.rafId = requestAnimationFrame(this.onFrame);
  }

  unmount(): void {
    this.mountGeneration += 1;
    this.bgRequestSeq += 1;
    this.disposeTestDropSandbox(false);
    this.clearPrebakeDebounce();
    this.prebaker.dispose();
    this.cancelActiveSeek(false);
    this.scrubScratch = null;
    this.scrubScratchCache = null;
    this.scrubPreviewView = null;
    if (this.exportAbort) {
      this.exportAbort.abort();
      this.exportAbort = null;
    }
    if (this.huntAbort) {
      this.huntAbort.abort();
      this.huntAbort = null;
    }
    this.pendingSeedLoadAfterHunt = null;
    this.clearPendingMetaDownload();
    this.lastExportMeta = null;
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
    this.unsubscribeEditorStore?.();
    this.unsubscribeEditorStore = null;
    this.editorPreviewView = null;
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

    // If a post-scrub chunked seek is still catching up, queue immediate deterministic playback handoff.
    if (this.activeSeek !== null) {
      this.pendingPlayAfterSeek = true;
      return;
    }

    // Guardrail #5: clear stale trails/sparks when transitioning off scrub preview into live Play
    if (this.needsCleanPlayHandoff || this.scrubPreviewView !== null) {
      this.scrubPreviewView = null;
      this.needsCleanPlayHandoff = false;
      this.renderer?.clearTransientFx();
      if (this.engine && this.renderer) {
        this.camera.fit(this.engine, this.renderer.width, this.renderer.height, true);
      }
      useStudioStore.getState().setScrubState(false, null);
    }

    const now = performance.now();
    this.runState = 'running';
    this.lastFrameAtMs = now;
    this.fpsFrameCount = 0;
    this.fpsWindowStart = now;
    useStudioStore.getState().setRunState('running');
  }

  pause(): void {
    if (this.exportAbort !== null) return;
    this.pendingPlayAfterSeek = false;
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

    // Finish any in-flight deterministic scrub sync before stepping +1 tick
    if (this.activeSeek !== null) {
      this.finishActiveSeekSynchronously();
    }
    if (this.needsCleanPlayHandoff || this.scrubPreviewView !== null) {
      this.scrubPreviewView = null;
      this.needsCleanPlayHandoff = false;
      this.renderer.clearTransientFx();
      useStudioStore.getState().setScrubState(false, null);
    }
    if (this.engine.winner !== null) return;

    this.visualStepAccum = 0;
    const t0 = performance.now();
    this.engine.stepFixed();
    this.lastStepMs = performance.now() - t0;
    this.renderer.renderFrame(1);
    this.pushTelemetryNow(performance.now());
  }

  reset(autoPlay = false): void {
    if (!this.engine || !this.renderer || this.exportAbort !== null) return;
    this.exploreCamera = null;
    useStudioStore.getState().setExploreCameraState(false, 100);
    this.cancelActiveSeek(true);
    this.scrubScratch = null;
    this.scrubScratchCache = null;
    this.scrubPreviewView = null;
    this.needsCleanPlayHandoff = false;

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
    this.startPrebakeNow();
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

  /** Toggle studio audio (muting also switches MP4 export to faster Video-Only mode). */
  toggleAudioEnabled(): void {
    const store = useStudioStore.getState();
    const next = !store.audioEnabled;
    store.setAudioEnabled(next);
    this.audio?.setEnabled(next);
  }

  /** Deterministic fast-forward to a specific timestamp (bypasses slow-mo & burst SFX). */
  fastForwardTo(targetTimeSec: number): void {
    if (!this.engine || !this.renderer || this.exportAbort !== null) return;
    if (this.activeSeek !== null) {
      this.finishActiveSeekSynchronously();
    }
    if (this.engine.winner !== null || targetTimeSec <= this.engine.simTime) return;
    this.scrubPreviewView = null;
    this.needsCleanPlayHandoff = false;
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
    if (this.activeSeek !== null) {
      this.finishActiveSeekSynchronously();
    }
    if (this.engine.winner !== null) return;
    this.scrubPreviewView = null;
    this.needsCleanPlayHandoff = false;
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
  // Video-Player Scrubbing & Non-Blocking Deterministic Physics Sync
  // ---------------------------------------------------------------------------
  beginScrub(): void {
    if (!this.engine || !this.renderer || this.exportAbort !== null || this.huntAbort !== null) {
      return;
    }
    this.cancelActiveSeek(false);
    this.pendingPlayAfterSeek = false;
    if (this.runState === 'running' || this.runState === 'winner') {
      this.runState = 'paused';
      this.winnerDetectedAtMs = 0;
      useStudioStore.getState().setRunState('paused');
    }
    this.audio?.updateRumble(false, 0, 0, false);
    this.renderer.clearTransientFx();
    const activeTime = this.scrubPreviewView?.simTime ?? this.engine.simTime;
    useStudioStore.getState().setScrubState(true, activeTime);
  }

  /**
   * 60 FPS visual preview while dragging the video-player slider.
   * Renders materialized `ScrubCache` frames immediately with exact `Base Zoom` +
   * `Camera Keyframe` framing; never mutates the real `SimulationEngine` mid-drag.
   */
  scrubToTime(timeSec: number): void {
    if (!this.engine || !this.renderer || this.exportAbort !== null || this.huntAbort !== null) {
      return;
    }
    const clamped = Math.max(0, timeSec);
    const store = useStudioStore.getState();
    store.setScrubState(true, clamped);

    const preview = this.materializeCachedPreview(clamped);
    if (!preview) return;

    this.scrubPreviewView = preview;
    this.needsCleanPlayHandoff = true;
    this.camera.fit(preview, this.renderer.width, this.renderer.height, true);
    this.renderer.renderPreviewView(preview);
  }

  /**
   * Releases the slider at `timeSec`: keeps the scrubbed preview paused on canvas (ready for
   * immediate `Draw Zoom Box` / `+ Keyframe`) and lazily syncs the real deterministic
   * `SimulationEngine` to the exact integer tick via non-blocking `rAF` chunks.
   */
  commitScrub(timeSec: number): void {
    if (!this.engine || !this.renderer || this.exportAbort !== null || this.huntAbort !== null) {
      return;
    }
    const store = useStudioStore.getState();
    const cache = this.prebaker.getCache();
    const maxWinnerCap = cache?.winner ? cache.winner.timeSec : Number.POSITIVE_INFINITY;
    const clamped = clamp(timeSec, 0, maxWinnerCap);

    const isCached = cache !== null && cache.frameCount > 0 && clamped <= cache.bufferedSec + 1e-4;
    if (isCached) {
      const preview = this.materializeCachedPreview(clamped);
      if (preview) {
        this.scrubPreviewView = preview;
        this.camera.fit(preview, this.renderer.width, this.renderer.height, true);
        this.renderer.renderPreviewView(preview);
      }
      // Guardrail #1: keep cached preview locked on canvas while engine syncs in background
      store.setScrubState(false, clamped);
      this.startChunkedSeek(clamped, false);
    } else {
      // Uncached fallback: stream progress frames smoothly while deterministic seek catches up
      this.scrubPreviewView = null;
      store.setScrubState(false, clamped);
      this.startChunkedSeek(clamped, true);
    }
  }

  /** Direct jump to any timestamp (event ticks, clickable mm:ss input, keyframe popover). */
  seekToTime(targetTimeSec: number): void {
    if (!this.engine || !this.renderer || this.exportAbort !== null || this.huntAbort !== null) {
      return;
    }
    this.cancelActiveSeek(false);
    this.pendingPlayAfterSeek = false;
    if (this.runState === 'running') {
      this.pause();
    }
    this.audio?.updateRumble(false, 0, 0, false);
    this.renderer.clearTransientFx();
    this.commitScrub(targetTimeSec);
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
    if (this.exploreCamera !== null) {
      this.resetSimulateExploreCamera();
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
    const activeView = this.getActiveView();
    if (!activeView || !this.renderer) return null;
    const framed = this.camera.computeBoxFraming(
      activeView,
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
    const activeView = this.getActiveView();
    if (!activeView || !this.renderer || this.exportAbort !== null) return null;
    const store = useStudioStore.getState();
    const framed = this.camera.computeBoxFraming(
      activeView,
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
      : Math.round(activeView.simTime * 100) / 100;
    const candidate: CameraKeyframe = {
      id: existingTarget?.id ?? `kf-${++this.keyframeSeq}-${Math.round(timeSec * 100)}`,
      timeSec,
      type: 'manual',
      worldX: framed.worldX,
      worldY: framed.worldY,
      zoomMultiplier: framed.zoomMultiplier,
      transition: existingTarget?.transition ?? 'smooth',
      ...(existingTarget?.holdSec !== undefined && existingTarget.holdSec > 0
        ? { holdSec: existingTarget.holdSec }
        : {}),
      ...(existingTarget?.label ? { label: existingTarget.label } : {}),
    };

    const saved = store.upsertCameraKeyframe(candidate, targetId);
    store.setZoomBoxMode(false, null);
    if (saved) {
      store.setSelectedKeyframeId(saved.id);
      this.camera.setKeyframes(useStudioStore.getState().cameraKeyframes);
      this.camera.snapToTarget(activeView, this.renderer.width, this.renderer.height);
      this.renderActiveView();
      this.showToast(
        'ok',
        `${existingTarget ? 'Updated' : 'Pinned'} Zoom Box (${saved.zoomMultiplier.toFixed(2)}x) at ${saved.timeSec.toFixed(2)}s.`,
      );
    }
    return saved;
  }

  addKeyframeAtCurrentPose(): CameraKeyframe | null {
    const activeView = this.getActiveView();
    if (!activeView || !this.renderer || this.exportAbort !== null) return null;
    const store = useStudioStore.getState();
    const timeSec = Math.round(activeView.simTime * 100) / 100;
    const fitWidth = this.camera.getFitWidthZoom(activeView, this.renderer.width);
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
        this.camera.snapToTarget(activeView, this.renderer.width, this.renderer.height);
        this.renderActiveView();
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

  /** Deterministically seeks simulation to `targetTimeSec` (forward or backward) and pauses. */
  jumpToKeyframeTime(targetTimeSec: number): void {
    this.seekToTime(targetTimeSec);
  }

  /**
   * Hybrid "Auto-Suggest Zoom Boxes":
   * Runs a deterministic isolated headless dry-run using the current committed `SimConfig` + `seed`
   * and populates 3–6 editable Draw Zoom Box segments on the timeline (preserving manual keyframes).
   */
  async autoSuggestZoomBoxes(): Promise<number> {
    if (this.exportAbort !== null || this.huntAbort !== null) return 0;
    const store = useStudioStore.getState();
    if (store.isSuggestingZoomBoxes) return 0;

    const gen = this.mountGeneration;
    store.setIsSuggestingZoomBoxes(true);
    try {
      // Yield 1 tick so React paints the button loading spinner cleanly before headless scan
      await new Promise<void>((resolve) => {
        setTimeout(resolve, 16);
      });
      if (gen !== this.mountGeneration || this.exportAbort !== null) return 0;

      const latest = useStudioStore.getState();
      const committed = this.getCommittedSimConfig();
      const existingManual = latest.cameraKeyframes.filter((k) => k.source !== 'autoSuggest');
      const result = await suggestZoomBoxes(committed, latest.aspectRatio, {
        existingManualKeyframes: existingManual,
      });

      if (gen !== this.mountGeneration || this.exportAbort !== null) return 0;

      useStudioStore.getState().applySuggestedCameraKeyframes(result.keyframes);
      this.camera.setKeyframes(useStudioStore.getState().cameraKeyframes);

      const activeView = this.getActiveView();
      if (this.renderer && activeView && this.runState !== 'running') {
        this.camera.fit(activeView, this.renderer.width, this.renderer.height, true);
        this.renderActiveView();
      }

      if (result.keyframes.length > 0) {
        this.showToast(
          'ok',
          `Suggested ${result.keyframes.length} Zoom Box${result.keyframes.length === 1 ? '' : 'es'} — click any rail bar to preview or redraw.`,
        );
      } else {
        this.showToast('error', 'No dramatic Zoom Box windows found (check existing manual keys).');
      }
      return result.keyframes.length;
    } catch {
      this.showToast('error', 'Auto-Suggest Zoom Boxes scan failed.');
      return 0;
    } finally {
      useStudioStore.getState().setIsSuggestingZoomBoxes(false);
    }
  }

  // ---------------------------------------------------------------------------
  // Stage Editor Mode Orchestration (Phase C)
  // ---------------------------------------------------------------------------
  /** Switches cleanly between `SIMULATE` and `STAGE EDITOR` while preserving `draftBlueprint` & undo history (Guardrail #4). */
  setStudioMode(mode: StudioMode): void {
    if (this.exportAbort !== null || this.huntAbort !== null) return;
    const editorStore = useStageEditorStore.getState();
    if (editorStore.studioMode === mode) return;

    if (mode === 'editor') {
      if (this.exploreCamera !== null) {
        this.exploreCamera = null;
        this.renderer?.setExploreCamera(null);
        useStudioStore.getState().setExploreCameraState(false, 100);
      }
      this.pause();
      this.cancelActiveSeek(true);
      this.scrubPreviewView = null;
      useStudioStore.getState().setZoomBoxMode(false, null);
      this.audio?.updateRumble(false, 0, 0, false);
      editorStore.setStudioMode('editor');
      this.enterEditorVisuals();
    } else {
      editorStore.setStudioMode('simulate');
      this.disposeTestDropSandbox(false);
      this.exitEditorVisuals();
    }
  }

  /**
   * `▶ TEST RUN` flow: sanitizes `draftBlueprint`, commits `customStage` into `studioStore`,
   * switches to `'simulate'`, resets engine + pre-bake, and starts live 60 FPS playback immediately.
   */
  testRunEditorStage(): void {
    if (this.exportAbort !== null || this.huntAbort !== null) return;
    const editorStore = useStageEditorStore.getState();
    const sanitized = sanitizeStageBlueprint(editorStore.draftBlueprint);
    if (!sanitized) {
      this.showToast('error', 'Stage blueprint could not be validated.');
      return;
    }

    editorStore.commitGesture();
    useStudioStore.getState().setCustomStage(sanitized, true);
    this.disposeTestDropSandbox(false);
    editorStore.setStudioMode('simulate');
    this.renderer?.exitEditorScene();
    this.editorPreviewView = null;
    this.reset(true);
    this.showToast('ok', `Test running "${sanitized.name}"!`);
  }

  /**
   * Clones any of the 5 built-in presets into `draftBlueprint` using a disposable temporary Rapier WASM world
   * (`try / finally { world.free(); }`) + Phase B `exportArenaToStageBlueprint()`, pushing 1 Undo step.
   */
  async clonePresetToEditor(presetId: ObstaclePresetId): Promise<void> {
    if (this.exportAbort !== null) return;
    await ensureRapierInit();
    const simCfg = useStudioStore.getState().simConfig;
    const world = new RAPIER.World({ x: 0, y: simCfg.gravity });
    let cloned: StageBlueprint;
    try {
      const arena = buildProceduralTrack({
        world,
        rapier: RAPIER,
        rng: new PRNG(simCfg.seed),
        presetId,
        spacingM: simCfg.obstacleSpacingPx / PIXELS_PER_METER,
        spawnCount: Math.min(120, simCfg.count),
        creatureRadiusM: simCfg.baseRadiusPx / PIXELS_PER_METER,
      });
      cloned = exportArenaToStageBlueprint(arena, {
        id: `clone-${presetId}`,
        name: `${arena.label} (Custom)`,
      });
    } finally {
      world.free();
    }

    const editorStore = useStageEditorStore.getState();
    editorStore.applyEdit(cloned, null);
    if (editorStore.studioMode === 'editor') {
      this.refreshEditorPreview(cloned);
      this.fitEditorCamera(cloned);
    }
    this.showToast('ok', `Cloned "${cloned.name}" into Stage Editor.`);
  }

  /** Centers and scales the Editor Camera to frame the entire arena `[0..W] × [0..H]` cleanly. */
  fitEditorCamera(blueprintOverride?: StageBlueprint): void {
    const bp = blueprintOverride ?? useStageEditorStore.getState().draftBlueprint;
    const canvasW = this.renderer?.width ?? 1920;
    const canvasH = this.renderer?.height ?? 1080;
    const arenaPxW = Math.max(1, bp.width * PIXELS_PER_METER);
    const arenaPxH = Math.max(1, bp.height * PIXELS_PER_METER);
    const padX = Math.max(72, canvasW * 0.08);
    const padY = Math.max(72, canvasH * 0.08);
    const fitZoom = Math.min(
      (canvasW - padX * 2) / arenaPxW,
      (canvasH - padY * 2) / arenaPxH,
    );
    const clampedZoom = clamp(fitZoom, EDITOR_ZOOM_MIN, EDITOR_ZOOM_MAX);
    const panX = arenaPxW * 0.5;
    const panY = arenaPxH * 0.5;
    useStageEditorStore.getState().setEditorCamera(panX, panY, clampedZoom);
    if (this.renderer && useStageEditorStore.getState().studioMode === 'editor') {
      this.renderer.setEditorCamera({
        enabled: true,
        panX,
        panY,
        zoom: clampedZoom,
      });
    }
  }

  /** Smoothly zooms the Editor Camera around an optional `<canvas>` CSS-pixel anchor point. */
  zoomEditorCamera(factor: number, anchorCssX?: number, anchorCssY?: number): void {
    const editorStore = useStageEditorStore.getState();
    const oldZoom = editorStore.editorZoom;
    const nextZoom = clamp(oldZoom * factor, EDITOR_ZOOM_MIN, EDITOR_ZOOM_MAX);
    if (Math.abs(nextZoom - oldZoom) < 1e-5) return;

    let nextPanX = editorStore.editorPanX;
    let nextPanY = editorStore.editorPanY;

    if (this.renderer && anchorCssX !== undefined && anchorCssY !== undefined) {
      const tf = this.renderer.getWorldToScreenTransform();
      if (tf.width > 0 && tf.height > 0 && tf.scale > 0) {
        // Preserve world point under cursor across zoom change
        const worldM_X = (anchorCssX - tf.offsetX) / tf.scale;
        const worldM_Y = (anchorCssY - tf.offsetY) / tf.scale;
        const canvasAnchorX = (anchorCssX / tf.width) * tf.canvasWidth;
        const canvasAnchorY = (anchorCssY / tf.height) * tf.canvasHeight;
        nextPanX = worldM_X * PIXELS_PER_METER - (canvasAnchorX - tf.canvasWidth * 0.5) / nextZoom;
        nextPanY = worldM_Y * PIXELS_PER_METER - (canvasAnchorY - tf.canvasHeight * 0.5) / nextZoom;
      }
    }

    editorStore.setEditorCamera(nextPanX, nextPanY, nextZoom);
  }

  /**
   * Smoothly pans the Editor Camera by `(dxScreen, dyScreen)` CSS pixels
   * (positive values shift the canvas content right/down, matching drag & Figma 2-finger pan).
   */
  panEditorCamera(dxScreen: number, dyScreen: number): void {
    if (!Number.isFinite(dxScreen) || !Number.isFinite(dyScreen)) return;
    if (dxScreen === 0 && dyScreen === 0) return;
    const editorStore = useStageEditorStore.getState();
    const tf = this.renderer?.getWorldToScreenTransform();
    const cssPerWorldPx =
      tf && tf.scale > 0
        ? Math.max(1e-4, tf.scale / PIXELS_PER_METER)
        : Math.max(1e-4, editorStore.editorZoom);
    editorStore.setEditorCamera(
      editorStore.editorPanX - dxScreen / cssPerWorldPx,
      editorStore.editorPanY - dyScreen / cssPerWorldPx,
      editorStore.editorZoom,
    );
  }

  // ---------------------------------------------------------------------------
  // SIMULATE Mode Free Explore Camera (Layer 3/4 only — never alters AutoDirector or MP4 export)
  // ---------------------------------------------------------------------------
  private ensureExploreCameraInitialized(): { panX: number; panY: number; zoom: number } | null {
    if (!this.renderer) return null;
    if (this.exploreCamera) return this.exploreCamera;
    const zoom = clamp(this.camera.zoom, 0.2, 4.0);
    const optY = this.camera.getOpticalCenterY(this.renderer.width, this.renderer.height);
    // Exact zero-jump optical-center compensation across 16:9 and 9:16 Shorts
    const panX = this.camera.x;
    const panY = this.camera.y + (this.renderer.height * 0.5 - optY) / Math.max(1e-4, zoom);
    this.exploreCamera = { panX, panY, zoom };
    this.renderer.setExploreCamera({ enabled: true, panX, panY, zoom });
    useStudioStore.getState().setExploreCameraState(true, Math.round(zoom * 100));
    return this.exploreCamera;
  }

  /** Smoothly pans the SIMULATE Free Explore camera by `(dxScreen, dyScreen)` CSS pixels. */
  panSimulateCamera(dxScreen: number, dyScreen: number): void {
    if (!this.renderer || this.exportAbort !== null) return;
    if (!Number.isFinite(dxScreen) || !Number.isFinite(dyScreen)) return;
    if (dxScreen === 0 && dyScreen === 0) return;

    const cam = this.ensureExploreCameraInitialized();
    if (!cam) return;
    const tf = this.renderer.getWorldToScreenTransform();
    const cssPerWorldPx =
      tf.scale > 0 ? Math.max(1e-4, tf.scale / PIXELS_PER_METER) : Math.max(1e-4, cam.zoom);
    cam.panX -= dxScreen / cssPerWorldPx;
    cam.panY -= dyScreen / cssPerWorldPx;

    this.renderer.setExploreCamera({ enabled: true, ...cam });
    if (this.runState !== 'running') {
      this.renderActiveView();
    }
  }

  /** Smoothly zooms the SIMULATE Free Explore camera toward an optional `<canvas>` CSS-pixel anchor. */
  zoomSimulateCamera(factor: number, anchorCssX?: number, anchorCssY?: number): void {
    if (!this.renderer || this.exportAbort !== null) return;
    if (!Number.isFinite(factor) || factor <= 0) return;

    const cam = this.ensureExploreCameraInitialized();
    if (!cam) return;
    const oldZoom = cam.zoom;
    const nextZoom = clamp(oldZoom * factor, 0.2, 4.0);
    if (Math.abs(nextZoom - oldZoom) < 1e-5) return;

    let nextPanX = cam.panX;
    let nextPanY = cam.panY;

    if (anchorCssX !== undefined && anchorCssY !== undefined) {
      const tf = this.renderer.getWorldToScreenTransform();
      if (tf.width > 0 && tf.height > 0 && tf.scale > 0) {
        const worldM_X = (anchorCssX - tf.offsetX) / tf.scale;
        const worldM_Y = (anchorCssY - tf.offsetY) / tf.scale;
        const canvasAnchorX = (anchorCssX / tf.width) * tf.canvasWidth;
        const canvasAnchorY = (anchorCssY / tf.height) * tf.canvasHeight;
        nextPanX = worldM_X * PIXELS_PER_METER - (canvasAnchorX - tf.canvasWidth * 0.5) / nextZoom;
        nextPanY = worldM_Y * PIXELS_PER_METER - (canvasAnchorY - tf.canvasHeight * 0.5) / nextZoom;
      }
    }

    cam.panX = nextPanX;
    cam.panY = nextPanY;
    cam.zoom = nextZoom;

    this.renderer.setExploreCamera({ enabled: true, ...cam });
    useStudioStore.getState().setExploreCameraState(true, Math.round(nextZoom * 100));
    if (this.runState !== 'running') {
      this.renderActiveView();
    }
  }

  /** Resumes Auto-Director Camera cleanly, clearing any SIMULATE Free Explore override. */
  resetSimulateExploreCamera(): void {
    const wasActive = this.exploreCamera !== null;
    this.exploreCamera = null;
    this.renderer?.setExploreCamera(null);
    useStudioStore.getState().setExploreCameraState(false, 100);
    if (wasActive && this.renderer && this.runState !== 'running') {
      this.renderActiveView();
    }
  }

  getWorldToScreenTransform(): WorldToScreenTransform | null {
    return this.renderer ? this.renderer.getWorldToScreenTransform() : null;
  }

  getCanvasElement(): HTMLCanvasElement | null {
    return this.renderer ? this.renderer.canvas : null;
  }

  private enterEditorVisuals(): void {
    if (!this.renderer) return;
    const editorStore = useStageEditorStore.getState();
    if (!this.hasFittedEditorOnce) {
      this.hasFittedEditorOnce = true;
      this.fitEditorCamera(editorStore.draftBlueprint);
    } else {
      this.renderer.setEditorCamera({
        enabled: true,
        panX: editorStore.editorPanX,
        panY: editorStore.editorPanY,
        zoom: editorStore.editorZoom,
      });
    }
    this.refreshEditorPreview(editorStore.draftBlueprint);
  }

  private refreshEditorPreview(blueprint: StageBlueprint): void {
    if (!this.renderer) return;
    // Every draft mutation invalidates the isolated Test Drop world (never reuse stale geometry).
    this.disposeTestDropSandbox(false);
    const preview = buildEditorPreviewView(blueprint);
    this.editorPreviewView = preview;
    const s = useStageEditorStore.getState();
    this.renderer.setEditorCamera({
      enabled: true,
      panX: s.editorPanX,
      panY: s.editorPanY,
      zoom: s.editorZoom,
    });
    this.renderer.setEditorScene(preview);
  }

  private exitEditorVisuals(): void {
    if (!this.renderer || !this.engine) return;
    this.editorPreviewView = null;
    this.renderer.exitEditorScene();
    this.renderer.setScene(this.engine, this.camera);
    this.renderer.renderFrame(1, 0, false);
    this.pushTelemetryNow(performance.now());
  }

  // ---------------------------------------------------------------------------
  // Stage Editor Quick Test Drop (isolated sandbox; deterministic engine untouched)
  // ---------------------------------------------------------------------------
  /**
   * Spawns a fixed-spiral marble burst in the isolated Test Drop sandbox.
   * Never steps `SimulationEngine`, consumes PRNG state, or touches `ScrubCache`.
   */
  spawnTestDropBurst(worldX: number, worldY: number): void {
    const s = useStageEditorStore.getState();
    if (s.studioMode !== 'editor' || !s.testDropActive) return;
    const sandbox = this.ensureTestDropSandbox();
    if (!sandbox) return;
    sandbox.spawnBurst(worldX, worldY);
    this.renderer?.syncTestDropMarbles(sandbox.snapshot());
    if (this.renderer && this.editorPreviewView) {
      this.renderer.renderEditorFrame(this.editorPreviewView);
    }
  }

  /** Clears only sandbox marbles (keeps the world ready for the next burst). */
  clearTestDropMarbles(): void {
    this.testDropSandbox?.clearMarbles();
    this.renderer?.clearTestDropMarbles();
    if (this.renderer && this.editorPreviewView) {
      this.renderer.renderEditorFrame(this.editorPreviewView);
    }
  }

  private ensureTestDropSandbox(): TestDropSandbox | null {
    if (this.testDropSandbox && !this.testDropSandbox.isDisposed) return this.testDropSandbox;
    const s = useStageEditorStore.getState();
    if (s.studioMode !== 'editor' || !s.testDropActive) return null;
    const gravity = useStudioStore.getState().simConfig.gravity;
    this.testDropSandbox = new TestDropSandbox(s.draftBlueprint, gravity);
    return this.testDropSandbox;
  }

  private disposeTestDropSandbox(redraw = true): void {
    this.testDropSandbox?.dispose();
    this.testDropSandbox = null;
    this.renderer?.clearTestDropMarbles();
    if (
      redraw &&
      this.renderer &&
      this.editorPreviewView &&
      useStageEditorStore.getState().studioMode === 'editor'
    ) {
      this.renderer.renderEditorFrame(this.editorPreviewView);
    }
  }

  /** Advances the sandbox at a fixed 60 Hz and redraws only while Test Drop mode is active. */
  private stepTestDropEditorFrame(dtRenderSec: number): void {
    const sandbox = this.testDropSandbox;
    if (!sandbox || sandbox.isDisposed || !this.renderer) return;
    sandbox.advance(dtRenderSec);
    this.renderer.syncTestDropMarbles(sandbox.snapshot());
    if (this.editorPreviewView) {
      this.renderer.renderEditorFrame(this.editorPreviewView);
    }
  }

  // ---------------------------------------------------------------------------
  // Offline YouTube MP4 Export Orchestration (Milestone 4)
  // ---------------------------------------------------------------------------
  openExportModal(): void {
    const store = useStudioStore.getState();
    if (store.isHuntingSeeds) return;
    this.disposeTestDropSandbox(false);
    if (this.exploreCamera !== null) {
      this.resetSimulateExploreCamera();
    }
    // Guardrail #4: cleanly exit editor mode & restore HUD before opening export modal
    if (useStageEditorStore.getState().studioMode === 'editor') {
      const editorStore = useStageEditorStore.getState();
      editorStore.commitGesture();
      const sanitized = sanitizeStageBlueprint(editorStore.draftBlueprint);
      if (sanitized) {
        store.setCustomStage(sanitized, true);
      }
      editorStore.setStudioMode('simulate');
      this.renderer?.exitEditorScene();
      this.editorPreviewView = null;
      this.reset(false);
    }
    if (!store.isExporting) {
      store.setExportProgress(null);
    }
    store.setExportModalOpen(true);
  }

  closeExportModal(): void {
    const store = useStudioStore.getState();
    if (store.isExporting) return; // Require explicit Cancel Export while running
    this.clearPendingMetaDownload();
    this.lastExportMeta = null;
    this.revokeAllBlobUrls();
    store.setExportModalOpen(false);
    store.setExportProgress(null);
  }

  cancelExport(): void {
    this.exportAbort?.abort();
  }

  /** Manual fallback download for the most recently exported `.meta.json` (fresh user gesture). */
  downloadLastExportMeta(): boolean {
    if (!this.lastExportMeta) return false;
    this.triggerBlobDownload(this.lastExportMeta.blob, this.lastExportMeta.filename);
    return true;
  }

  /**
   * Detaches live preview `rAF`, runs isolated deterministic WebCodecs MP4 export,
   * auto-downloads `.mp4` (and staggered `.meta.json` when enabled), and guarantees full
   * preview restoration inside `finally`.
   */
  async startExport(options: StartExportOptions): Promise<void> {
    if (!this.engine || !this.renderer || this.exportAbort !== null || this.huntAbort !== null) {
      return;
    }

    this.disposeTestDropSandbox(false);
    const store = useStudioStore.getState();
    const prevRunState: RunState = this.runState === 'exporting' ? 'running' : this.runState;
    const previewAspect = store.aspectRatio;
    const liveEngine = this.engine;
    const renderer = this.renderer;

    // Snapshot mute, Clean Export, and metadata preferences once before export begins
    const audioMuted = isExportAudioMuted(store.audioEnabled, store.audio);
    const cleanExport = options.cleanExport ?? store.cleanExport;
    const exportMetadata = options.exportMetadata ?? store.exportMetadataJson;

    // 1. Terminate pre-bake worker & cancel any active seek, detach live rAF & silence rumble
    this.clearPrebakeDebounce();
    this.prebaker.cancel(false);
    this.cancelActiveSeek(true);
    this.scrubPreviewView = null;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.audio?.updateRumble(false, 0, 0, false);
    this.clearPendingMetaDownload();
    this.lastExportMeta = null;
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
          audioMuted,
          cleanExport,
          exportMetadata,
          branding: sanitizeBrandingConfig(store.branding),
        },
        renderer,
        abortController.signal,
        (snap) => {
          useStudioStore.getState().setExportProgress(snap);
        },
      );

      if (result) {
        this.triggerBlobDownload(result.blob, result.filename);
        if (exportMetadata && result.metadataBlob && result.metaFilename) {
          const metaBlob = result.metadataBlob;
          const metaFilename = result.metaFilename;
          this.lastExportMeta = { blob: metaBlob, filename: metaFilename };
          // Stagger companion `.meta.json` download slightly so Chromium registers both cleanly
          this.metaDownloadTimer = setTimeout(() => {
            this.metaDownloadTimer = null;
            this.triggerBlobDownload(metaBlob, metaFilename);
          }, 180);
        }
        const metaNote = exportMetadata && result.metaFilename ? ' + .meta.json' : '';
        this.showToast(
          'ok',
          `Exported ${result.filename}${metaNote} (${(result.bytes / (1024 * 1024)).toFixed(2)} MB).`,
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

      // Guardrail #1 & #5: always restore preview canvas, live engine scene, HUD visibility, and rAF loop cleanly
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
        if (!this.prebaker.getCache()?.isComplete) {
          this.startPrebakeNow();
        }
      }
    }
  }

  private clearPendingMetaDownload(): void {
    if (this.metaDownloadTimer !== null) {
      clearTimeout(this.metaDownloadTimer);
      this.metaDownloadTimer = null;
    }
  }

  /** Guardrail #5: triggers download via a temporary DOM anchor and revokes object URL cleanly. */
  private triggerBlobDownload(blob: Blob, filename: string): void {
    const url = URL.createObjectURL(blob);
    this.activeBlobUrls.add(url);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => {
      if (this.activeBlobUrls.has(url)) {
        URL.revokeObjectURL(url);
        this.activeBlobUrls.delete(url);
      }
    }, 15_000);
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

    this.disposeTestDropSandbox(false);
    const store = useStudioStore.getState();
    const prevRunState: RunState = this.runState;
    const liveEngine = this.engine;
    const renderer = this.renderer;

    this.clearPrebakeDebounce();
    this.prebaker.cancel(false);
    this.cancelActiveSeek(true);
    this.scrubPreviewView = null;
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
          if (!this.prebaker.getCache()?.isComplete) {
            this.startPrebakeNow();
          }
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
    if (useStageEditorStore.getState().studioMode === 'editor') {
      useStageEditorStore.getState().setStudioMode('simulate');
      this.renderer?.exitEditorScene();
      this.editorPreviewView = null;
    }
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
    if (useStageEditorStore.getState().studioMode === 'editor') {
      useStageEditorStore.getState().setStudioMode('simulate');
      this.renderer?.exitEditorScene();
      this.editorPreviewView = null;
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
          renderer.notifyCollisionImpact(ev.x, ev.y, ev.impulse, engine.tick, ev.colliderA, ev.colliderB);
        }
        const shakeTrauma = computeCollisionShakeTrauma(ev.impulse);
        if (shakeTrauma > 0) {
          renderer.triggerShake(shakeTrauma, 'collision');
        }
        audio.playCollision(ev.impulse, ev.radius ?? 0.3);
      }),
      engine.events.on('blackHoleSlingshot', (ev) => {
        if (this.suppressRealtimeFx || this.exportAbort !== null) return;
        const speed = useStudioStore.getState().speed;
        if (speed === 'MAX') return;
        renderer.notifyBlackHoleSlingshot(ev.x, ev.y, ev.speed, engine.tick);
        audio.playBlackHoleSlingshot();
      }),
      engine.events.on('gravityFlipPhaseChanged', (ev) => {
        if (this.suppressRealtimeFx || this.exportAbort !== null) return;
        const speed = useStudioStore.getState().speed;
        if (speed === 'MAX') return;
        audio.playGravityFlipPhase(ev.phase, ev.prevPhase);
      }),
      engine.events.on('pistonSlam', (ev) => {
        if (this.suppressRealtimeFx || this.exportAbort !== null) return;
        const speed = useStudioStore.getState().speed;
        if (speed === 'MAX') return;
        renderer.notifyPistonSlam(ev.pistonId, ev.x, ev.y, ev.width, engine.tick);
        audio.playPistonSlam();
      }),
      engine.events.on('boostPadHit', (ev) => {
        // Guardrail #3: suppress Boost Pad FX/audio during background deterministic seeks & export
        if (this.suppressRealtimeFx || this.exportAbort !== null) return;
        const speed = useStudioStore.getState().speed;
        if (speed === 'MAX') return;
        renderer.notifyBoostPadHit(ev.padId, ev.x, ev.y, ev.dirX, ev.dirY, engine.tick);
        audio.playBoostPadHit();
      }),
      engine.events.on('laserPhaseChanged', (ev) => {
        if (this.suppressRealtimeFx || this.exportAbort !== null) return;
        const speed = useStudioStore.getState().speed;
        if (speed === 'MAX') return;
        audio.playLaserPhase(ev.phase, ev.prevPhase);
      }),
      engine.events.on('laserDeflect', (ev) => {
        if (this.suppressRealtimeFx || this.exportAbort !== null) return;
        const speed = useStudioStore.getState().speed;
        if (speed === 'MAX') return;
        renderer.notifyLaserDeflect(ev.x, ev.y, ev.nx, ev.ny, ev.colorHex, engine.tick);
        audio.playLaserDeflect();
      }),
      engine.events.on('sawbladeDeploy', () => {
        if (this.suppressRealtimeFx || this.exportAbort !== null) return;
        const speed = useStudioStore.getState().speed;
        if (speed === 'MAX') return;
        audio.playSawDeploy();
      }),
      engine.events.on('windGustHit', (ev) => {
        if (this.suppressRealtimeFx || this.exportAbort !== null) return;
        const speed = useStudioStore.getState().speed;
        if (speed === 'MAX') return;
        renderer.notifyWindGustHit(ev.x, ev.y, ev.dirX, ev.dirY, engine.tick);
        audio.playWindGust();
      }),
      engine.events.on('closingWallsEngaged', () => {
        if (this.suppressRealtimeFx || this.exportAbort !== null) return;
        const speed = useStudioStore.getState().speed;
        if (speed === 'MAX') return;
        audio.playClosingWallEngage();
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
        // Avoid triggering Auto-Restart when scrubbing or seeking straight onto the winner frame
        this.winnerDetectedAtMs = this.suppressRealtimeFx ? 0 : performance.now();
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

  // ---------------------------------------------------------------------------
  // Pre-Bake & Seek Internals
  // ---------------------------------------------------------------------------
  /**
   * Guardrail #2: constructs the exact committed `SimConfig` currently active in `SimulationEngine`
   * (applied structural config + live non-structural physics/rule params; never unapplied `isDirty` fields).
   */
  private getCommittedSimConfig(): SimConfig {
    const store = useStudioStore.getState();
    const applied = store.appliedConfig;
    const live = store.simConfig;
    const liveRulesById = new Map(live.rules.map((r) => [r.id, r]));

    const committedRules = applied.rules.map((ar) => {
      const lr = liveRulesById.get(ar.id);
      if (!lr) {
        // Rule removed in draft (structural) -> live syncConfig disabled it without removing plugin
        return { id: ar.id, enabled: false, params: { ...ar.params } };
      }
      const mergedParams = { ...lr.params };
      if (ar.id === 'infection' && ar.params['initialInfected'] !== undefined) {
        mergedParams['initialInfected'] = ar.params['initialInfected'];
      }
      return {
        id: ar.id,
        enabled: lr.enabled,
        params: mergedParams,
      };
    });

    return sanitizeConfig({
      ...applied,
      gravity: live.gravity,
      elasticity: live.elasticity,
      appendages: { ...applied.appendages },
      rules: committedRules,
    });
  }

  private clearPrebakeDebounce(): void {
    if (this.prebakeDebounceTimer !== null) {
      clearTimeout(this.prebakeDebounceTimer);
      this.prebakeDebounceTimer = null;
    }
  }

  private scheduleDebouncedPrebake(): void {
    this.clearPrebakeDebounce();
    this.prebakeDebounceTimer = setTimeout(() => {
      this.prebakeDebounceTimer = null;
      if (!this.engine || this.exportAbort !== null || this.huntAbort !== null) return;
      this.startPrebakeNow();
    }, PREBAKE_DEBOUNCE_MS);
  }

  private startPrebakeNow(): void {
    if (!this.engine || this.exportAbort !== null || this.huntAbort !== null) return;
    this.clearPrebakeDebounce();
    this.scrubScratch = null;
    this.scrubScratchCache = null;
    const gen = this.mountGeneration;
    const committed = this.getCommittedSimConfig();
    useStudioStore.getState().setTimelinePrebakeState(0, null);

    this.prebaker.start(committed, {
      onProgress: (bufferedSec, actualDurationSec) => {
        if (gen !== this.mountGeneration) return;
        useStudioStore.getState().setTimelinePrebakeState(bufferedSec, actualDurationSec);
      },
      onComplete: (actualDurationSec) => {
        if (gen !== this.mountGeneration) return;
        const bufferedSec = this.prebaker.getCache()?.bufferedSec ?? actualDurationSec;
        useStudioStore.getState().setTimelinePrebakeState(bufferedSec, actualDurationSec);
      },
      onError: () => {
        // Graceful fallback: scrubbing past buffer still runs deterministic chunked seek
      },
    });
  }

  private getActiveView(): SimulationView | null {
    return this.scrubPreviewView ?? this.engine;
  }

  private renderActiveView(): void {
    if (!this.renderer) return;
    if (this.scrubPreviewView) {
      this.renderer.renderPreviewView(this.scrubPreviewView);
    } else {
      this.renderer.renderFrame(1, 0, false);
    }
  }

  private materializeCachedPreview(timeSec: number): SimulationView | null {
    const engine = this.engine;
    const cache = this.prebaker.getCache();
    if (!engine || !cache || cache.frameCount === 0) return null;

    if (this.scrubScratchCache !== cache || !this.scrubScratch) {
      this.scrubScratch = cache.createScratch(
        engine.arena,
        extractEntityMeta(engine.entities),
        engine.cloneTimelineEvents(),
      );
      this.scrubScratchCache = cache;
    }

    return cache.materializeSimulationView(timeSec, this.scrubScratch);
  }

  private cancelActiveSeek(clearScrubTime = true): void {
    this.seekToken += 1;
    this.activeSeek = null;
    this.pendingPlayAfterSeek = false;
    const store = useStudioStore.getState();
    if (store.isSeeking) store.setIsSeeking(false);
    if (clearScrubTime && (store.isScrubbing || store.scrubTimeSec !== null)) {
      store.setScrubState(false, null);
    }
  }

  private startChunkedSeek(targetTimeSec: number, streamIntermediateFrames: boolean): void {
    const engine = this.engine;
    const renderer = this.renderer;
    if (!engine || !renderer) return;

    const targetTick = Math.max(0, Math.round(targetTimeSec / FIXED_DT));
    const token = ++this.seekToken;
    this.visualStepAccum = 0;
    this.winnerDetectedAtMs = 0;

    // Fast path: engine is already at the exact target tick (or winner already reached at/before target)
    if (
      engine.tick === targetTick ||
      (engine.winner !== null && targetTick >= engine.tick)
    ) {
      this.activeSeek = null;
      this.scrubPreviewView = null;
      this.needsCleanPlayHandoff = false;
      const store = useStudioStore.getState();
      store.setIsSeeking(false);
      store.setScrubState(false, null);
      this.runState = engine.winner !== null ? 'winner' : 'paused';
      store.setRunState(this.runState);
      renderer.clearTransientFx();
      this.camera.fit(engine, renderer.width, renderer.height, true);
      renderer.renderFrame(1, 0, false);
      this.pushTelemetryNow(performance.now());
      return;
    }

    // Rewind deterministically via clean reset using committed SimConfig (Guardrail #2)
    if (targetTick < engine.tick || engine.winner !== null) {
      engine.reset(this.getCommittedSimConfig());
      this.runState = 'paused';
      useStudioStore.getState().setRunState('paused');
      this.audio?.updateRumble(false, 0, 0, false);
      if (streamIntermediateFrames) {
        renderer.setScene(engine, this.camera);
      }
    }

    // If seeking straight back to 00:00, finish immediately with zero extra frames
    if (targetTick === 0) {
      this.activeSeek = null;
      this.scrubPreviewView = null;
      this.needsCleanPlayHandoff = false;
      const store = useStudioStore.getState();
      store.setIsSeeking(false);
      store.setScrubState(false, null);
      this.runState = 'paused';
      store.setRunState('paused');
      renderer.setScene(engine, this.camera);
      renderer.renderFrame(1, 0, false);
      this.pushTelemetryNow(performance.now());
      return;
    }

    this.activeSeek = {
      token,
      targetTick,
      targetTimeSec,
      streamIntermediateFrames,
    };
    this.needsCleanPlayHandoff = true;
    useStudioStore.getState().setIsSeeking(true);
    // Run the first slice immediately so short seeks complete in a single frame
    this.stepActiveSeek(performance.now());
  }

  private stepActiveSeek(now: number): void {
    const seek = this.activeSeek;
    const engine = this.engine;
    const renderer = this.renderer;
    if (!seek || !engine || !renderer || seek.token !== this.seekToken) return;

    const sliceStart = performance.now();
    let steps = 0;
    this.suppressRealtimeFx = true;
    try {
      while (
        engine.tick < seek.targetTick &&
        engine.winner === null &&
        steps < SEEK_SLICE_MAX_STEPS &&
        performance.now() - sliceStart < SEEK_SLICE_BUDGET_MS
      ) {
        engine.stepFixed();
        steps += 1;
      }
    } finally {
      this.suppressRealtimeFx = false;
    }

    // Guardrail #4: stop immediately when targetTick OR winnerFound is reached
    if (engine.tick >= seek.targetTick || engine.winner !== null) {
      this.completeActiveSeek(now);
      return;
    }

    // Guardrail #1: only render intermediate frames on uncached fallback; keep cached preview undisturbed
    if (seek.streamIntermediateFrames) {
      this.camera.fit(engine, renderer.width, renderer.height, true);
      renderer.renderFrame(1, 0, false);
      if (now - this.lastTelemetryAt >= TELEMETRY_INTERVAL_MS) {
        this.pushTelemetryNow(now);
      }
    }
  }

  private finishActiveSeekSynchronously(): void {
    const seek = this.activeSeek;
    const engine = this.engine;
    if (!seek || !engine) return;

    this.suppressRealtimeFx = true;
    try {
      while (engine.tick < seek.targetTick && engine.winner === null) {
        engine.stepFixed();
      }
    } finally {
      this.suppressRealtimeFx = false;
    }
    this.completeActiveSeek(performance.now());
  }

  private completeActiveSeek(now: number): void {
    const engine = this.engine;
    const renderer = this.renderer;
    if (!engine || !renderer) return;

    const resumePlay = this.pendingPlayAfterSeek;
    this.activeSeek = null;
    this.pendingPlayAfterSeek = false;
    this.scrubPreviewView = null;
    this.needsCleanPlayHandoff = false;

    const store = useStudioStore.getState();
    store.setIsSeeking(false);
    store.setScrubState(false, null);

    // Guardrail #5: clear stale trails/sparks/kill-feed toasts before syncing live engine view
    renderer.clearTransientFx();
    this.camera.fit(engine, renderer.width, renderer.height, true);

    if (engine.winner !== null) {
      this.runState = 'winner';
      this.winnerDetectedAtMs = 0;
      store.setRunState('winner');
    } else if (resumePlay) {
      this.runState = 'running';
      this.lastFrameAtMs = now;
      this.fpsFrameCount = 0;
      this.fpsWindowStart = now;
      store.setRunState('running');
    } else {
      this.runState = 'paused';
      store.setRunState('paused');
    }

    renderer.renderFrame(1, 0, false);
    this.pushTelemetryNow(now);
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

    // Stage Editor mode: never step physics or play rumble while editing
    if (useStageEditorStore.getState().studioMode === 'editor') {
      this.audio?.updateRumble(false, 0, 0, false);
      if (useStageEditorStore.getState().testDropActive) {
        this.stepTestDropEditorFrame(dtRenderSec);
      }
      return;
    }

    // Non-blocking deterministic post-scrub seek takes priority over idle pause rendering
    if (this.activeSeek !== null) {
      this.audio?.updateRumble(false, 0, 0, false);
      this.stepActiveSeek(now);
      return;
    }

    // While scrubbing preview is active, keep cached preview undisturbed on canvas
    if (this.scrubPreviewView !== null) {
      this.audio?.updateRumble(false, 0, 0, false);
      if (now - this.lastTelemetryAt >= TELEMETRY_INTERVAL_MS) {
        this.pushTelemetryNow(now);
      }
      return;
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
    const lavaFront = h.lavaFront ?? h.lavaY;
    if (!allowAudio || !h.lavaActive || lavaFront === null) {
      this.audio?.updateRumble(false, 0, 0, false);
      return;
    }
    const ranking = engine.getRanking();
    const leadId = ranking[0];
    const lead = leadId === undefined ? undefined : engine.entities[leadId];
    const dist = lead ? computeLavaDistanceM(h.lavaDirection, lavaFront, lead.x, lead.y) : 40;
    const proximity01 = Math.max(0, Math.min(1, 1 - dist / 45));
    this.audio?.updateRumble(true, h.lavaStage, proximity01, true);
  }

  private pushTelemetryNow(now: number): void {
    const engine = this.engine;
    if (!engine) return;
    this.lastTelemetryAt = now;
    const view = this.scrubPreviewView ?? engine;
    const totalCount = view.entities.length;
    const aliveCount = view.aliveCount;
    const snapshot: TelemetrySnapshot = {
      runState: this.runState,
      fps: this.smoothedFps,
      aliveCount,
      totalCount,
      eliminatedCount: totalCount - aliveCount,
      infectedCount: view.infectedCount,
      simTime: view.simTime,
      tick: view.tick,
      seed: view.seed,
      physicsStepMs: this.lastStepMs,
      memoryMb: readMemoryMb(),
      activeStageBanner: view.hazards.bannerText,
      winner: view.winner,
      timelineEvents: view.timelineEvents.map((e) => ({ ...e })),
    };
    useStudioStore.getState().pushTelemetry(snapshot, this.lastStepMs);
  }
}

export const studioController = new StudioControllerImpl();
