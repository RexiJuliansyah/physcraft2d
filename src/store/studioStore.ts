import { create } from 'zustand';
import {
  CAMERA_LIMITS,
  DEFAULT_SIM_CONFIG,
  createDefaultRuleEntry,
  sanitizeAudioConfig,
  sanitizeBgImageConfig,
  sanitizeBrandingConfig,
  sanitizeBrandingLive,
  sanitizeCameraConfig,
  sanitizeCameraKeyframes,
  sanitizeRuleEntry,
} from '../engine/constants';
import type {
  AppendageType,
  AspectRatio,
  AudioConfig,
  BgImageConfig,
  BrandingConfig,
  CameraConfig,
  CameraKeyframe,
  CameraMode,
  ExportProfileId,
  FollowWeightKey,
  ObstaclePresetId,
  RuleId,
  RuleStackConfig,
  RunState,
  SimConfig,
  SpeedMultiplier,
  TelemetrySnapshot,
  VisualThemeId,
} from '../engine/types';
import { EXPORT_PROFILES, defaultProfileForAspect } from '../export/ExportProfiles';
import type { ExportProgressSnapshot } from '../export/WebCodecsExporter';
import type { SeedHuntProgressSnapshot } from '../hunter/BatchSeedHunter';
import { cloneStageBlueprint, type StageBlueprint } from '../obstacles/StageBlueprint';
import { stageRulesToRuleStack } from '../obstacles/StageHazards';
import {
  STUDIO_CONFIG_VERSION,
  createDefaultExportBundle,
  loadStoredConfig,
  saveStoredConfig,
  type StudioExportBundle,
  type VisualFxConfig,
} from './configSchema';

export type { VisualFxConfig };
export type FxKey = Exclude<keyof VisualFxConfig, 'visualTheme'>;
export type AudioKey = keyof AudioConfig;

const PERF_BUFFER_SIZE = 60;
const STORAGE_KEY_AUDIO_ENABLED = 'physcraft.audioEnabled';
const STORAGE_KEY_CLEAN_EXPORT = 'physcraft.cleanExport';
const STORAGE_KEY_EXPORT_METADATA = 'physcraft.exportMetadataJson';

function loadBoolPref(key: string, defaultValue: boolean): boolean {
  if (typeof window === 'undefined' || !window.localStorage) return defaultValue;
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === 'false' || raw === '0') return false;
    if (raw === 'true' || raw === '1') return true;
    return defaultValue;
  } catch {
    return defaultValue;
  }
}

function saveBoolPref(key: string, value: boolean): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(key, value ? 'true' : 'false');
  } catch {
    // Ignore storage quota / private mode failures
  }
}

function cloneRules(rules: RuleStackConfig): RuleStackConfig {
  return rules.map((r) => ({ id: r.id, enabled: r.enabled, params: { ...r.params } }));
}

function cloneSimConfig(cfg: SimConfig): SimConfig {
  const out: SimConfig = {
    seed: cfg.seed,
    count: cfg.count,
    baseRadiusPx: cfg.baseRadiusPx,
    elasticity: cfg.elasticity,
    gravity: cfg.gravity,
    presetId: cfg.presetId,
    obstacleSpacingPx: cfg.obstacleSpacingPx,
    appendages: { ...cfg.appendages },
    rules: cloneRules(cfg.rules),
  };
  if (cfg.customStage) {
    out.customStage = cloneStageBlueprint(cfg.customStage);
  }
  return out;
}

function rulesStructurallyChanged(draft: RuleStackConfig, applied: RuleStackConfig): boolean {
  if (draft.length !== applied.length) return true;
  for (let i = 0; i < draft.length; i++) {
    const a = draft[i];
    const b = applied[i];
    if (!a || !b || a.id !== b.id) return true;
    if (a.id === 'infection' && a.params['initialInfected'] !== b.params['initialInfected']) {
      return true;
    }
  }
  return false;
}

function customStageChanged(draft: SimConfig, applied: SimConfig): boolean {
  const a = draft.customStage ?? null;
  const b = applied.customStage ?? null;
  if (a === b) return false;
  if (!a || !b) return true;
  return JSON.stringify(a) !== JSON.stringify(b);
}

function computeDirty(draft: SimConfig, applied: SimConfig): boolean {
  return (
    draft.count !== applied.count ||
    draft.baseRadiusPx !== applied.baseRadiusPx ||
    draft.presetId !== applied.presetId ||
    draft.obstacleSpacingPx !== applied.obstacleSpacingPx ||
    draft.appendages.legged !== applied.appendages.legged ||
    draft.appendages.miniWheel !== applied.appendages.miniWheel ||
    draft.appendages.wings !== applied.appendages.wings ||
    rulesStructurallyChanged(draft.rules, applied.rules) ||
    customStageChanged(draft, applied)
  );
}

const stored = loadStoredConfig();
const bootBundle = stored.bundle ?? createDefaultExportBundle();

const INITIAL_TELEMETRY: TelemetrySnapshot = {
  runState: 'paused',
  fps: 60,
  aliveCount: bootBundle.simConfig.count,
  totalCount: bootBundle.simConfig.count,
  eliminatedCount: 0,
  infectedCount: 0,
  simTime: 0,
  tick: 0,
  seed: bootBundle.simConfig.seed,
  physicsStepMs: 0,
  memoryMb: null,
  activeStageBanner: null,
  winner: null,
  timelineEvents: [],
};

export interface StatusToast {
  readonly kind: 'ok' | 'error';
  readonly text: string;
}

export interface StudioState {
  // ---- Config Slice ----
  simConfig: SimConfig;
  appliedConfig: SimConfig;
  isDirty: boolean;
  aspectRatio: AspectRatio;
  exportProfileId: ExportProfileId;
  speed: SpeedMultiplier;
  camera: CameraConfig;
  cameraKeyframes: CameraKeyframe[];
  isDrawingZoomBox: boolean;
  editingKeyframeId: string | null;
  selectedKeyframeId: string | null;
  autoRestartOnWinner: boolean;
  fx: VisualFxConfig;
  bgImage: BgImageConfig;
  bgImageName: string | null;
  audio: AudioConfig;
  /** Studio audio toggle (persisted in localStorage; muting also exports Video-Only MP4). */
  audioEnabled: boolean;
  branding: BrandingConfig;
  autoSaveLocal: boolean;
  statusToast: StatusToast | null;
  leftPanelOpen: boolean;
  rightPanelOpen: boolean;

  // ---- Export UI Slice ----
  exportModalOpen: boolean;
  isExporting: boolean;
  exportProgress: ExportProgressSnapshot | null;
  /** Hide all in-engine HUD/overlays during MP4 export for pure Remotion footage (default true). */
  cleanExport: boolean;
  /** Auto-export companion `<basename>.meta.json` alongside `.mp4` (default true). */
  exportMetadataJson: boolean;

  // ---- Batch Seed Hunter UI Slice (strictly out of SimConfig — never marks isDirty) ----
  seedHunterModalOpen: boolean;
  isHuntingSeeds: boolean;
  seedHuntProgress: SeedHuntProgressSnapshot | null;

  // ---- Video-Player Timeline Scrub & Pre-Bake Slice (strictly out of SimConfig) ----
  timelineBufferedSec: number;
  timelineActualDurationSec: number | null;
  isScrubbing: boolean;
  scrubTimeSec: number | null;
  isSeeking: boolean;

  // ---- SIMULATE Free Explore Camera UI Slice (strictly Layer 3/4, cleared on export/reset) ----
  isExploreCameraActive: boolean;
  exploreZoomPct: number;
  /** True while headless Auto-Suggest Zoom Boxes dry-run scanner is running (UI-only). */
  isSuggestingZoomBoxes: boolean;

  // ---- Telemetry Slice (updated at <= 10 Hz by StudioController) ----
  telemetry: TelemetrySnapshot;
  perfSamples: number[];

  // ---- Config Actions ----
  setCount: (count: number) => void;
  setBaseRadiusPx: (radiusPx: number) => void;
  setElasticity: (elasticity: number) => void;
  setGravity: (gravity: number) => void;
  setPresetId: (presetId: ObstaclePresetId) => void;
  setCustomStage: (stage: StageBlueprint | null, applyStageRules?: boolean) => void;
  setObstacleSpacingPx: (spacingPx: number) => void;
  setAppendage: (type: AppendageType, enabled: boolean) => void;
  setSeed: (seed: number) => void;
  setAspectRatio: (aspect: AspectRatio) => void;
  setExportProfileId: (profileId: ExportProfileId) => void;
  setSpeed: (speed: SpeedMultiplier) => void;
  setVisualTheme: (visualTheme: VisualThemeId) => void;
  setFxToggle: (key: FxKey, value: boolean) => void;
  setBgImage: (patch: Partial<BgImageConfig>) => void;
  setBgImageName: (name: string | null) => void;
  setAudioParam: (key: AudioKey, value: number) => void;
  setBranding: (patch: Partial<BrandingConfig>) => void;
  commitBranding: () => void;
  setAutoSaveLocal: (enabled: boolean) => void;
  setStatusToast: (toast: StatusToast | null) => void;
  toggleLeftPanel: () => void;
  toggleRightPanel: () => void;

  // ---- Rule Stack Actions ----
  toggleRule: (id: RuleId, enabled: boolean) => void;
  updateRuleParam: (id: RuleId, key: string, value: number) => void;
  removeRule: (id: RuleId) => void;
  addRule: (id: RuleId) => void;

  // ---- Camera & Timeline Actions ----
  setCameraMode: (mode: CameraMode) => void;
  setBaseZoom: (baseZoom: number) => void;
  setSmoothZoom: (smoothZoom: number) => void;
  setFollowWeight: (followWeight: FollowWeightKey) => void;
  setAutoSlowMo: (autoSlowMo: boolean) => void;
  upsertCameraKeyframe: (kf: CameraKeyframe, targetId?: string | null) => CameraKeyframe | null;
  updateCameraKeyframe: (id: string, patch: Partial<CameraKeyframe>) => void;
  deleteCameraKeyframe: (id: string) => void;
  clearCameraKeyframes: () => void;
  applySuggestedCameraKeyframes: (suggested: readonly CameraKeyframe[]) => void;
  setIsSuggestingZoomBoxes: (active: boolean) => void;
  setZoomBoxMode: (active: boolean, editingKeyframeId?: string | null) => void;
  setSelectedKeyframeId: (id: string | null) => void;
  setExploreCameraState: (active: boolean, zoomPct?: number) => void;
  setAutoRestartOnWinner: (enabled: boolean) => void;

  // ---- Export UI Actions ----
  setExportModalOpen: (open: boolean) => void;
  setIsExporting: (exporting: boolean) => void;
  setExportProgress: (progress: ExportProgressSnapshot | null) => void;
  setCleanExport: (enabled: boolean) => void;
  setExportMetadataJson: (enabled: boolean) => void;

  // ---- Seed Hunter UI Actions ----
  setSeedHunterModalOpen: (open: boolean) => void;
  setIsHuntingSeeds: (hunting: boolean) => void;
  setSeedHuntProgress: (progress: SeedHuntProgressSnapshot | null) => void;

  // ---- Timeline Pre-Bake & Scrub Actions ----
  setTimelinePrebakeState: (bufferedSec: number, actualDurationSec: number | null) => void;
  setScrubState: (isScrubbing: boolean, scrubTimeSec: number | null) => void;
  setIsSeeking: (isSeeking: boolean) => void;
  setAudioEnabled: (enabled: boolean) => void;
  toggleAudioEnabled: () => void;

  // ---- Export / Import & Controller Bridge Actions ----
  getExportBundle: () => StudioExportBundle;
  applyImportedBundle: (bundle: StudioExportBundle) => void;
  setRunState: (runState: RunState) => void;
  markApplied: (applied: SimConfig) => void;
  pushTelemetry: (snapshot: TelemetrySnapshot, stepMs: number) => void;
}

function persistIfEnabled(state: StudioState): void {
  if (!state.autoSaveLocal) return;
  saveStoredConfig(true, {
    version: STUDIO_CONFIG_VERSION,
    simConfig: state.simConfig,
    aspectRatio: state.aspectRatio,
    camera: sanitizeCameraConfig(state.camera),
    cameraKeyframes: sanitizeCameraKeyframes(state.cameraKeyframes),
    fx: state.fx,
    bgImage: state.bgImage,
    audio: state.audio,
    branding: state.branding,
    autoRestartOnWinner: state.autoRestartOnWinner,
  });
}

export const useStudioStore = create<StudioState>((set, get) => ({
  simConfig: cloneSimConfig(bootBundle.simConfig),
  appliedConfig: cloneSimConfig(bootBundle.simConfig),
  isDirty: false,
  aspectRatio: bootBundle.aspectRatio,
  exportProfileId: defaultProfileForAspect(bootBundle.aspectRatio),
  speed: 1,
  camera: sanitizeCameraConfig(bootBundle.camera),
  cameraKeyframes: sanitizeCameraKeyframes(bootBundle.cameraKeyframes),
  isDrawingZoomBox: false,
  editingKeyframeId: null,
  selectedKeyframeId: null,
  autoRestartOnWinner: bootBundle.autoRestartOnWinner,
  fx: { ...bootBundle.fx },
  bgImage: sanitizeBgImageConfig(bootBundle.bgImage),
  bgImageName: null,
  audio: { ...bootBundle.audio },
  audioEnabled: loadBoolPref(STORAGE_KEY_AUDIO_ENABLED, true),
  branding: sanitizeBrandingConfig(bootBundle.branding),
  autoSaveLocal: stored.autoSave,
  statusToast: null,
  leftPanelOpen: true,
  rightPanelOpen: true,

  exportModalOpen: false,
  isExporting: false,
  exportProgress: null,
  cleanExport: loadBoolPref(STORAGE_KEY_CLEAN_EXPORT, true),
  exportMetadataJson: loadBoolPref(STORAGE_KEY_EXPORT_METADATA, true),

  seedHunterModalOpen: false,
  isHuntingSeeds: false,
  seedHuntProgress: null,

  timelineBufferedSec: 0,
  timelineActualDurationSec: null,
  isScrubbing: false,
  scrubTimeSec: null,
  isSeeking: false,

  isExploreCameraActive: false,
  exploreZoomPct: 100,
  isSuggestingZoomBoxes: false,

  telemetry: {
    ...INITIAL_TELEMETRY,
    aliveCount: bootBundle.simConfig.count ?? DEFAULT_SIM_CONFIG.count,
  },
  perfSamples: Array.from({ length: PERF_BUFFER_SIZE }, () => 0),

  setCount: (count) => {
    set((s) => {
      const simConfig = { ...s.simConfig, count };
      return { simConfig, isDirty: computeDirty(simConfig, s.appliedConfig) };
    });
    persistIfEnabled(get());
  },

  setBaseRadiusPx: (baseRadiusPx) => {
    set((s) => {
      const simConfig = { ...s.simConfig, baseRadiusPx };
      return { simConfig, isDirty: computeDirty(simConfig, s.appliedConfig) };
    });
    persistIfEnabled(get());
  },

  setElasticity: (elasticity) => {
    set((s) => ({
      simConfig: { ...s.simConfig, elasticity },
      appliedConfig: { ...s.appliedConfig, elasticity },
    }));
    persistIfEnabled(get());
  },

  setGravity: (gravity) => {
    set((s) => ({
      simConfig: { ...s.simConfig, gravity },
      appliedConfig: { ...s.appliedConfig, gravity },
    }));
    persistIfEnabled(get());
  },

  setPresetId: (presetId) => {
    set((s) => {
      const next: SimConfig = {
        ...s.simConfig,
        presetId,
      };
      delete next.customStage;
      return { simConfig: next, isDirty: computeDirty(next, s.appliedConfig) };
    });
    persistIfEnabled(get());
  },

  setCustomStage: (stage, applyStageRules = false) => {
    set((s) => {
      const next: SimConfig = {
        ...s.simConfig,
      };
      if (stage) {
        next.customStage = cloneStageBlueprint(stage);
        if (applyStageRules || stage.stageRules !== undefined) {
          next.rules = stageRulesToRuleStack(stage.stageRules);
        }
      } else {
        delete next.customStage;
      }
      return { simConfig: next, isDirty: computeDirty(next, s.appliedConfig) };
    });
    persistIfEnabled(get());
  },

  setObstacleSpacingPx: (obstacleSpacingPx) => {
    set((s) => {
      const simConfig = { ...s.simConfig, obstacleSpacingPx };
      return { simConfig, isDirty: computeDirty(simConfig, s.appliedConfig) };
    });
    persistIfEnabled(get());
  },

  setAppendage: (type, enabled) => {
    set((s) => {
      const simConfig = {
        ...s.simConfig,
        appendages: { ...s.simConfig.appendages, [type]: enabled },
      };
      return { simConfig, isDirty: computeDirty(simConfig, s.appliedConfig) };
    });
    persistIfEnabled(get());
  },

  setSeed: (seed) => {
    set((s) => ({
      simConfig: { ...s.simConfig, seed: seed >>> 0 },
    }));
    persistIfEnabled(get());
  },

  setAspectRatio: (aspectRatio) => {
    set((s) => {
      const currProfile = EXPORT_PROFILES[s.exportProfileId];
      const exportProfileId =
        currProfile.aspectRatio === aspectRatio
          ? s.exportProfileId
          : defaultProfileForAspect(aspectRatio);
      // Guardrail #5: automatically exit Draw Zoom Box mode when aspect ratio switches
      return {
        aspectRatio,
        exportProfileId,
        isDrawingZoomBox: false,
        editingKeyframeId: null,
      };
    });
    persistIfEnabled(get());
  },

  setExportProfileId: (exportProfileId) => {
    const profile = EXPORT_PROFILES[exportProfileId];
    set({
      exportProfileId,
      aspectRatio: profile.aspectRatio,
      isDrawingZoomBox: false,
      editingKeyframeId: null,
    });
    persistIfEnabled(get());
  },

  setSpeed: (speed) => {
    set({ speed });
  },

  setVisualTheme: (visualTheme) => {
    set((s) => ({
      fx: { ...s.fx, visualTheme },
    }));
    persistIfEnabled(get());
  },

  setFxToggle: (key, value) => {
    set((s) => ({
      fx: { ...s.fx, [key]: value },
    }));
    persistIfEnabled(get());
  },

  setBgImage: (patch) => {
    set((s) => ({
      bgImage: sanitizeBgImageConfig({ ...s.bgImage, ...patch }),
    }));
    persistIfEnabled(get());
  },

  setBgImageName: (bgImageName) => {
    set({ bgImageName });
  },

  setAudioParam: (key, value) => {
    set((s) => ({
      audio: sanitizeAudioConfig({ ...s.audio, [key]: value }),
    }));
    persistIfEnabled(get());
  },

  // Guardrails #1 & #5: live sanitizer preserves spaces/empty inputs during typing and never marks isDirty
  setBranding: (patch) => {
    set((s) => ({
      branding: sanitizeBrandingLive({ ...s.branding, ...patch }),
    }));
    persistIfEnabled(get());
  },

  // Guardrail #1: trim + default-text fallback applied cleanly on input blur
  commitBranding: () => {
    set((s) => ({
      branding: sanitizeBrandingConfig(s.branding),
    }));
    persistIfEnabled(get());
  },

  setAutoSaveLocal: (autoSaveLocal) => {
    set({ autoSaveLocal });
    const s = get();
    saveStoredConfig(autoSaveLocal, s.getExportBundle());
  },

  setStatusToast: (statusToast) => {
    set({ statusToast });
  },

  toggleLeftPanel: () => {
    set((s) => ({ leftPanelOpen: !s.leftPanelOpen }));
  },

  toggleRightPanel: () => {
    set((s) => ({ rightPanelOpen: !s.rightPanelOpen }));
  },

  toggleRule: (id, enabled) => {
    set((s) => {
      const rules = s.simConfig.rules.map((r) => (r.id === id ? { ...r, enabled } : r));
      const simConfig = { ...s.simConfig, rules };
      return { simConfig, isDirty: computeDirty(simConfig, s.appliedConfig) };
    });
    persistIfEnabled(get());
  },

  updateRuleParam: (id, key, value) => {
    set((s) => {
      const rules = s.simConfig.rules.map((r) =>
        r.id === id ? sanitizeRuleEntry({ ...r, params: { ...r.params, [key]: value } }) : r,
      );
      const simConfig = { ...s.simConfig, rules };
      return { simConfig, isDirty: computeDirty(simConfig, s.appliedConfig) };
    });
    persistIfEnabled(get());
  },

  removeRule: (id) => {
    set((s) => {
      const rules = s.simConfig.rules.filter((r) => r.id !== id);
      const simConfig = { ...s.simConfig, rules };
      return { simConfig, isDirty: computeDirty(simConfig, s.appliedConfig) };
    });
    persistIfEnabled(get());
  },

  addRule: (id) => {
    set((s) => {
      if (s.simConfig.rules.some((r) => r.id === id)) return s;
      const rules = [...s.simConfig.rules, createDefaultRuleEntry(id, true)];
      const simConfig = { ...s.simConfig, rules };
      return { simConfig, isDirty: computeDirty(simConfig, s.appliedConfig) };
    });
    persistIfEnabled(get());
  },

  setCameraMode: (mode) => {
    set((s) => ({ camera: sanitizeCameraConfig({ ...s.camera, mode }) }));
    persistIfEnabled(get());
  },

  setBaseZoom: (baseZoom) => {
    set((s) => ({ camera: sanitizeCameraConfig({ ...s.camera, baseZoom }) }));
    persistIfEnabled(get());
  },

  setSmoothZoom: (smoothZoom) => {
    set((s) => ({ camera: sanitizeCameraConfig({ ...s.camera, smoothZoom }) }));
    persistIfEnabled(get());
  },

  setFollowWeight: (followWeight) => {
    set((s) => ({ camera: sanitizeCameraConfig({ ...s.camera, followWeight }) }));
    persistIfEnabled(get());
  },

  setAutoSlowMo: (autoSlowMo) => {
    set((s) => ({ camera: sanitizeCameraConfig({ ...s.camera, autoSlowMo }) }));
    persistIfEnabled(get());
  },

  upsertCameraKeyframe: (kf, targetId = null) => {
    let saved: CameraKeyframe | null = null;
    set((s) => {
      const existing = s.cameraKeyframes;
      let replaceIdx = targetId ? existing.findIndex((k) => k.id === targetId) : -1;
      // Guardrail #2: replace any existing keyframe within 0.05s when adding new keyframes
      if (replaceIdx < 0) {
        replaceIdx = existing.findIndex(
          (k) => Math.abs(k.timeSec - kf.timeSec) <= CAMERA_LIMITS.keyframeTimeMergeEpsSec,
        );
      }

      const preservedId = replaceIdx >= 0 ? (existing[replaceIdx]?.id ?? kf.id) : kf.id;
      const merged: CameraKeyframe = { ...kf, id: preservedId };
      const rawNext =
        replaceIdx >= 0
          ? existing.map((k, idx) => (idx === replaceIdx ? merged : k))
          : [...existing, merged];

      const sanitized = sanitizeCameraKeyframes(rawNext);
      saved = sanitized.find((k) => k.id === preservedId) ?? sanitized[sanitized.length - 1] ?? null;
      return { cameraKeyframes: sanitized };
    });
    persistIfEnabled(get());
    return saved;
  },

  updateCameraKeyframe: (id, patch) => {
    set((s) => {
      const rawNext = s.cameraKeyframes.map((k) => {
        if (k.id !== id) return k;
        const nextType = patch.type ?? k.type;
        const merged: CameraKeyframe = { ...k, ...patch, id: k.id, type: nextType };
        if (nextType === 'auto') {
          delete merged.worldX;
          delete merged.worldY;
        }
        return merged;
      });
      return { cameraKeyframes: sanitizeCameraKeyframes(rawNext) };
    });
    persistIfEnabled(get());
  },

  deleteCameraKeyframe: (id) => {
    set((s) => ({
      cameraKeyframes: s.cameraKeyframes.filter((k) => k.id !== id),
      selectedKeyframeId: s.selectedKeyframeId === id ? null : s.selectedKeyframeId,
      editingKeyframeId: s.editingKeyframeId === id ? null : s.editingKeyframeId,
    }));
    persistIfEnabled(get());
  },

  clearCameraKeyframes: () => {
    set({
      cameraKeyframes: [],
      selectedKeyframeId: null,
      editingKeyframeId: null,
      isDrawingZoomBox: false,
    });
    persistIfEnabled(get());
  },

  applySuggestedCameraKeyframes: (suggested) => {
    set((s) => {
      const preservedManual = s.cameraKeyframes.filter((k) => k.source !== 'autoSuggest');
      const next = sanitizeCameraKeyframes([...preservedManual, ...suggested]);
      const stillSelected =
        s.selectedKeyframeId !== null && next.some((k) => k.id === s.selectedKeyframeId)
          ? s.selectedKeyframeId
          : null;
      return {
        cameraKeyframes: next,
        selectedKeyframeId: stillSelected,
        editingKeyframeId: null,
      };
    });
    persistIfEnabled(get());
  },

  setIsSuggestingZoomBoxes: (isSuggestingZoomBoxes) => {
    set({ isSuggestingZoomBoxes });
  },

  setZoomBoxMode: (isDrawingZoomBox, editingKeyframeId = null) => {
    set({
      isDrawingZoomBox,
      editingKeyframeId: isDrawingZoomBox ? editingKeyframeId : null,
    });
  },

  setSelectedKeyframeId: (selectedKeyframeId) => {
    set({ selectedKeyframeId });
  },

  setExploreCameraState: (isExploreCameraActive, zoomPct) => {
    set((s) => ({
      isExploreCameraActive,
      exploreZoomPct: zoomPct !== undefined ? zoomPct : isExploreCameraActive ? s.exploreZoomPct : 100,
    }));
  },

  setAutoRestartOnWinner: (autoRestartOnWinner) => {
    set({ autoRestartOnWinner });
    persistIfEnabled(get());
  },

  setExportModalOpen: (exportModalOpen) => {
    set((s) => ({
      exportModalOpen,
      // Guardrail #5: exit Draw Zoom Box mode when opening ExportModal
      isDrawingZoomBox: exportModalOpen ? false : s.isDrawingZoomBox,
      editingKeyframeId: exportModalOpen ? null : s.editingKeyframeId,
    }));
  },

  setIsExporting: (isExporting) => {
    set({ isExporting });
  },

  setExportProgress: (exportProgress) => {
    set({ exportProgress });
  },

  setCleanExport: (cleanExport) => {
    saveBoolPref(STORAGE_KEY_CLEAN_EXPORT, cleanExport);
    set({ cleanExport });
  },

  setExportMetadataJson: (exportMetadataJson) => {
    saveBoolPref(STORAGE_KEY_EXPORT_METADATA, exportMetadataJson);
    set({ exportMetadataJson });
  },

  setSeedHunterModalOpen: (seedHunterModalOpen) => {
    set((s) => ({
      seedHunterModalOpen,
      // Guardrail #5: exit Draw Zoom Box mode when opening SeedHunterModal
      isDrawingZoomBox: seedHunterModalOpen ? false : s.isDrawingZoomBox,
      editingKeyframeId: seedHunterModalOpen ? null : s.editingKeyframeId,
    }));
  },

  setIsHuntingSeeds: (isHuntingSeeds) => {
    set({ isHuntingSeeds });
  },

  setSeedHuntProgress: (seedHuntProgress) => {
    set({ seedHuntProgress });
  },

  setTimelinePrebakeState: (timelineBufferedSec, timelineActualDurationSec) => {
    set({ timelineBufferedSec, timelineActualDurationSec });
  },

  setScrubState: (isScrubbing, scrubTimeSec) => {
    set({ isScrubbing, scrubTimeSec });
  },

  setIsSeeking: (isSeeking) => {
    set({ isSeeking });
  },

  setAudioEnabled: (audioEnabled) => {
    saveBoolPref(STORAGE_KEY_AUDIO_ENABLED, audioEnabled);
    set({ audioEnabled });
  },

  toggleAudioEnabled: () => {
    const next = !get().audioEnabled;
    saveBoolPref(STORAGE_KEY_AUDIO_ENABLED, next);
    set({ audioEnabled: next });
  },

  getExportBundle: () => {
    const s = get();
    return {
      version: STUDIO_CONFIG_VERSION,
      simConfig: cloneSimConfig(s.simConfig),
      aspectRatio: s.aspectRatio,
      camera: sanitizeCameraConfig(s.camera),
      cameraKeyframes: sanitizeCameraKeyframes(s.cameraKeyframes),
      fx: { ...s.fx },
      bgImage: sanitizeBgImageConfig(s.bgImage),
      audio: { ...s.audio },
      branding: sanitizeBrandingConfig(s.branding),
      autoRestartOnWinner: s.autoRestartOnWinner,
    };
  },

  applyImportedBundle: (bundle) => {
    const clonedSim = cloneSimConfig(bundle.simConfig);
    set({
      simConfig: clonedSim,
      appliedConfig: cloneSimConfig(clonedSim),
      isDirty: false,
      aspectRatio: bundle.aspectRatio,
      exportProfileId: defaultProfileForAspect(bundle.aspectRatio),
      camera: sanitizeCameraConfig(bundle.camera),
      cameraKeyframes: sanitizeCameraKeyframes(bundle.cameraKeyframes),
      isDrawingZoomBox: false,
      editingKeyframeId: null,
      selectedKeyframeId: null,
      fx: { ...bundle.fx },
      bgImage: sanitizeBgImageConfig(bundle.bgImage),
      audio: { ...bundle.audio },
      branding: sanitizeBrandingConfig(bundle.branding),
      autoRestartOnWinner: bundle.autoRestartOnWinner,
    });
    persistIfEnabled(get());
  },

  setRunState: (runState) => {
    set((s) => ({
      telemetry: { ...s.telemetry, runState },
    }));
  },

  markApplied: (applied) => {
    set((s) => {
      const cloned = cloneSimConfig(applied);
      return {
        appliedConfig: cloned,
        isDirty: computeDirty(s.simConfig, cloned),
      };
    });
  },

  pushTelemetry: (snapshot, stepMs) => {
    set((s) => {
      const nextSamples = s.perfSamples.slice(1);
      nextSamples.push(stepMs);
      return { telemetry: snapshot, perfSamples: nextSamples };
    });
  },
}));
