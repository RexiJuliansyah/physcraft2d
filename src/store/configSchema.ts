import {
  DEFAULT_APPENDAGES,
  DEFAULT_AUDIO_CONFIG,
  DEFAULT_BG_IMAGE_CONFIG,
  DEFAULT_BRANDING_CONFIG,
  DEFAULT_CAMERA_CONFIG,
  DEFAULT_SIM_CONFIG,
  RULE_CATALOG,
  createDefaultRuleStack,
  encodeClosingWallAxis,
  encodeClosingWallMode,
  encodeGravityShiftDir,
  encodeLaserMountSetting,
  encodeLavaDirectionSetting,
  encodeSawbladeOrientation,
  encodeWindDirection,
  sanitizeAudioConfig,
  sanitizeBgImageConfig,
  sanitizeBrandingConfig,
  sanitizeCameraConfig,
  sanitizeCameraKeyframes,
  sanitizeConfig,
} from '../engine/constants';
import type {
  AspectRatio,
  AudioConfig,
  BgImageConfig,
  BgImageMode,
  BrandingConfig,
  CameraConfig,
  CameraKeyframe,
  CameraMode,
  FollowWeightKey,
  ObstaclePresetId,
  RuleId,
  RuleStackConfig,
  SimConfig,
  VisualThemeId,
  WatermarkPosition,
} from '../engine/types';
import { sanitizeStageBlueprint } from '../obstacles/StageBlueprint';

export const STUDIO_CONFIG_VERSION = 1;
const STORAGE_KEY_CONFIG = 'physcraft-studio:config:v1';
const STORAGE_KEY_AUTOSAVE = 'physcraft-studio:autosave';

export interface VisualFxConfig {
  visualTheme: VisualThemeId;
  showRanksAndNames: boolean;
  neonMotionTrails: boolean;
  eyeExpressions: boolean;
  screenShake: boolean;
  killFeedOverlay: boolean;
}

export interface StudioExportBundle {
  version: number;
  simConfig: SimConfig;
  aspectRatio: AspectRatio;
  camera: CameraConfig;
  cameraKeyframes: CameraKeyframe[];
  fx: VisualFxConfig;
  bgImage: BgImageConfig;
  audio: AudioConfig;
  branding: BrandingConfig;
  autoRestartOnWinner: boolean;
}

export type ConfigParseResult =
  | { readonly ok: true; readonly bundle: StudioExportBundle }
  | { readonly ok: false; readonly error: string };

const VALID_PRESETS = new Set<ObstaclePresetId>([
  'abyssal-plunge',
  'spinner-gauntlet',
  'pinball-drop',
  'hydraulic-crusher',
  'gravity-chamber',
]);
const VALID_ASPECTS = new Set<AspectRatio>(['16:9', '9:16']);
const VALID_CAMERA_MODES = new Set<CameraMode>([
  'smartDirector',
  'leadCluster',
  'followLeader',
  'fullArena',
]);
const VALID_FOLLOW_WEIGHTS = new Set<FollowWeightKey>(['low', 'medium', 'high', 'locked']);
const VALID_VISUAL_THEMES = new Set<VisualThemeId>(['industrial25d', 'blueprintFlat']);
const VALID_RULE_IDS = new Set<RuleId>(RULE_CATALOG.map((r) => r.id));

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function asNumber(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function asBool(v: unknown, fallback: boolean): boolean {
  return typeof v === 'boolean' ? v : fallback;
}

export function createDefaultExportBundle(): StudioExportBundle {
  return {
    version: STUDIO_CONFIG_VERSION,
    simConfig: sanitizeConfig({
      ...DEFAULT_SIM_CONFIG,
      appendages: { ...DEFAULT_APPENDAGES },
      rules: createDefaultRuleStack(),
    }),
    aspectRatio: '16:9',
    camera: { ...DEFAULT_CAMERA_CONFIG },
    cameraKeyframes: [],
    fx: {
      visualTheme: 'industrial25d',
      showRanksAndNames: true,
      neonMotionTrails: true,
      eyeExpressions: true,
      screenShake: true,
      killFeedOverlay: true,
    },
    bgImage: { ...DEFAULT_BG_IMAGE_CONFIG },
    audio: { ...DEFAULT_AUDIO_CONFIG },
    branding: { ...DEFAULT_BRANDING_CONFIG },
    autoRestartOnWinner: false,
  };
}

export function serializeStudioConfig(bundle: StudioExportBundle): string {
  const payload: StudioExportBundle = {
    version: STUDIO_CONFIG_VERSION,
    simConfig: sanitizeConfig(bundle.simConfig),
    aspectRatio: bundle.aspectRatio,
    camera: sanitizeCameraConfig(bundle.camera),
    cameraKeyframes: sanitizeCameraKeyframes(bundle.cameraKeyframes),
    fx: { ...bundle.fx },
    bgImage: sanitizeBgImageConfig(bundle.bgImage),
    audio: sanitizeAudioConfig(bundle.audio),
    branding: sanitizeBrandingConfig(bundle.branding),
    autoRestartOnWinner: bundle.autoRestartOnWinner,
  };
  return JSON.stringify(payload, null, 2);
}

/** Validates and clamps an untrusted JSON string into a clean `StudioExportBundle`. */
export function parseStudioConfigJson(rawText: string): ConfigParseResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, error: 'Invalid JSON syntax.' };
  }

  if (!isRecord(parsed)) {
    return { ok: false, error: 'Config root must be a JSON object.' };
  }
  if (parsed['version'] !== STUDIO_CONFIG_VERSION) {
    return {
      ok: false,
      error: `Unsupported config version (expected ${STUDIO_CONFIG_VERSION}).`,
    };
  }
  const simRaw = parsed['simConfig'];
  if (!isRecord(simRaw)) {
    return { ok: false, error: 'Missing required "simConfig" section.' };
  }

  // Parse rules array cleanly (reject non-array if present)
  let rules: RuleStackConfig = createDefaultRuleStack();
  if (simRaw['rules'] !== undefined) {
    if (!Array.isArray(simRaw['rules'])) {
      return { ok: false, error: '"simConfig.rules" must be an array.' };
    }
    const nextRules: RuleStackConfig = [];
    for (const item of simRaw['rules']) {
      if (!isRecord(item)) continue;
      const rawId = item['id'];
      const id = rawId === 'risingLava' ? 'rising-lava' : rawId;
      if (typeof id !== 'string' || !VALID_RULE_IDS.has(id as RuleId)) continue;
      const paramsRaw = isRecord(item['params']) ? item['params'] : {};
      const params: Record<string, number> = {};
      for (const [k, v] of Object.entries(paramsRaw)) {
        if (typeof v === 'number' && Number.isFinite(v)) {
          params[k] = v;
        } else if (id === 'rising-lava' && k === 'direction' && typeof v === 'string') {
          if (v === 'auto' || v === 'bottom' || v === 'left' || v === 'right' || v === 'top') {
            params[k] = encodeLavaDirectionSetting(v);
          } else if (v === 'bottom-up' || v === 'up') {
            params[k] = encodeLavaDirectionSetting('bottom');
          } else if (v === 'left-right') {
            params[k] = encodeLavaDirectionSetting('left');
          } else if (v === 'right-left') {
            params[k] = encodeLavaDirectionSetting('right');
          } else if (v === 'top-down' || v === 'down') {
            params[k] = encodeLavaDirectionSetting('top');
          }
        } else if (id === 'blackHole' && k === 'mode' && typeof v === 'string') {
          params[k] = v === 'eventHorizon' ? 1 : 0;
        } else if (id === 'blackHole' && k === 'drift' && typeof v === 'boolean') {
          params[k] = v ? 1 : 0;
        } else if (id === 'gravityFlip' && k === 'shiftDir' && typeof v === 'string') {
          if (v === 'up' || v === 'left' || v === 'right') {
            params[k] = encodeGravityShiftDir(v);
          }
        } else if (id === 'laserSweeper' && k === 'mode' && typeof v === 'string') {
          params[k] = v === 'deflect' ? 1 : 0;
        } else if (id === 'laserSweeper' && k === 'dualEmitter' && typeof v === 'boolean') {
          params[k] = v ? 1 : 0;
        } else if (id === 'laserSweeper' && k === 'mountWall' && typeof v === 'string') {
          if (v === 'auto' || v === 'left' || v === 'right' || v === 'top' || v === 'bottom') {
            params[k] = encodeLaserMountSetting(v);
          }
        } else if (id === 'sawblades' && k === 'orientation' && typeof v === 'string') {
          if (v === 'auto' || v === 'horizontal' || v === 'vertical') {
            params[k] = encodeSawbladeOrientation(v);
          }
        } else if (id === 'windZones' && k === 'direction' && typeof v === 'string') {
          if (v === 'auto' || v === 'up' || v === 'left' || v === 'right' || v === 'down') {
            params[k] = encodeWindDirection(v);
          }
        } else if (id === 'closingWalls' && k === 'axis' && typeof v === 'string') {
          if (v === 'auto' || v === 'horizontal' || v === 'vertical' || v === 'both') {
            params[k] = encodeClosingWallAxis(v);
          }
        } else if (id === 'closingWalls' && k === 'mode' && typeof v === 'string') {
          if (v === 'crush' || v === 'spiked') {
            params[k] = encodeClosingWallMode(v);
          }
        }
      }
      nextRules.push({
        id: id as RuleId,
        enabled: asBool(item['enabled'], true),
        params,
      });
    }
    rules = nextRules;
  }

  const presetRaw = simRaw['presetId'];
  const normalizedPreset = presetRaw === 'hydraulicCrusher' ? 'hydraulic-crusher' : presetRaw;
  const presetId: ObstaclePresetId =
    typeof normalizedPreset === 'string' && VALID_PRESETS.has(normalizedPreset as ObstaclePresetId)
      ? (normalizedPreset as ObstaclePresetId)
      : DEFAULT_SIM_CONFIG.presetId;

  const customStageRaw = simRaw['customStage'];
  const customStage =
    customStageRaw !== undefined && customStageRaw !== null
      ? sanitizeStageBlueprint(customStageRaw)
      : undefined;

  const appRaw = isRecord(simRaw['appendages']) ? simRaw['appendages'] : {};
  const simConfig = sanitizeConfig({
    seed: asNumber(simRaw['seed'], DEFAULT_SIM_CONFIG.seed),
    count: asNumber(simRaw['count'], DEFAULT_SIM_CONFIG.count),
    baseRadiusPx: asNumber(simRaw['baseRadiusPx'], DEFAULT_SIM_CONFIG.baseRadiusPx),
    elasticity: asNumber(simRaw['elasticity'], DEFAULT_SIM_CONFIG.elasticity),
    gravity: asNumber(simRaw['gravity'], DEFAULT_SIM_CONFIG.gravity),
    presetId,
    obstacleSpacingPx: asNumber(simRaw['obstacleSpacingPx'], DEFAULT_SIM_CONFIG.obstacleSpacingPx),
    appendages: {
      legged: asBool(appRaw['legged'], DEFAULT_APPENDAGES.legged),
      miniWheel: asBool(appRaw['miniWheel'], DEFAULT_APPENDAGES.miniWheel),
      wings: asBool(appRaw['wings'], DEFAULT_APPENDAGES.wings),
    },
    rules,
    ...(customStage ? { customStage } : {}),
  });

  const aspectRaw = parsed['aspectRatio'];
  const aspectRatio: AspectRatio =
    typeof aspectRaw === 'string' && VALID_ASPECTS.has(aspectRaw as AspectRatio)
      ? (aspectRaw as AspectRatio)
      : '16:9';

  const camRaw = isRecord(parsed['camera']) ? parsed['camera'] : {};
  const modeRaw = camRaw['mode'];
  const weightRaw = camRaw['followWeight'];
  const camera = sanitizeCameraConfig({
    mode:
      typeof modeRaw === 'string' && VALID_CAMERA_MODES.has(modeRaw as CameraMode)
        ? (modeRaw as CameraMode)
        : DEFAULT_CAMERA_CONFIG.mode,
    baseZoom: asNumber(camRaw['baseZoom'], DEFAULT_CAMERA_CONFIG.baseZoom),
    smoothZoom: asNumber(camRaw['smoothZoom'], DEFAULT_CAMERA_CONFIG.smoothZoom),
    followWeight:
      typeof weightRaw === 'string' && VALID_FOLLOW_WEIGHTS.has(weightRaw as FollowWeightKey)
        ? (weightRaw as FollowWeightKey)
        : DEFAULT_CAMERA_CONFIG.followWeight,
    autoSlowMo: asBool(camRaw['autoSlowMo'], DEFAULT_CAMERA_CONFIG.autoSlowMo),
  });

  // Backward-compatible v1 import: missing `cameraKeyframes` defaults cleanly to []
  const cameraKeyframes = sanitizeCameraKeyframes(parsed['cameraKeyframes']);

  const fxRaw = isRecord(parsed['fx']) ? parsed['fx'] : {};
  const themeRaw = fxRaw['visualTheme'];
  const visualTheme: VisualThemeId =
    typeof themeRaw === 'string' && VALID_VISUAL_THEMES.has(themeRaw as VisualThemeId)
      ? (themeRaw as VisualThemeId)
      : 'industrial25d';
  const fx: VisualFxConfig = {
    visualTheme,
    showRanksAndNames: asBool(fxRaw['showRanksAndNames'], true),
    neonMotionTrails: asBool(fxRaw['neonMotionTrails'], true),
    eyeExpressions: asBool(fxRaw['eyeExpressions'], true),
    screenShake: asBool(fxRaw['screenShake'], true),
    killFeedOverlay: asBool(fxRaw['killFeedOverlay'], true),
  };

  // Backward-compatible v1 import: missing `bgImage` defaults cleanly to DEFAULT_BG_IMAGE_CONFIG
  const bgRaw = isRecord(parsed['bgImage']) ? parsed['bgImage'] : {};
  const bgImage = sanitizeBgImageConfig({
    enabled: asBool(bgRaw['enabled'], DEFAULT_BG_IMAGE_CONFIG.enabled),
    mode:
      typeof bgRaw['mode'] === 'string'
        ? (bgRaw['mode'] as BgImageMode)
        : DEFAULT_BG_IMAGE_CONFIG.mode,
    dim: asNumber(bgRaw['dim'], DEFAULT_BG_IMAGE_CONFIG.dim),
    parallax: asNumber(bgRaw['parallax'], DEFAULT_BG_IMAGE_CONFIG.parallax),
  });

  const audioRaw = isRecord(parsed['audio']) ? parsed['audio'] : {};
  const audio = sanitizeAudioConfig({
    collisionPop: asNumber(audioRaw['collisionPop'], DEFAULT_AUDIO_CONFIG.collisionPop),
    lowRumble: asNumber(audioRaw['lowRumble'], DEFAULT_AUDIO_CONFIG.lowRumble),
    masterVolume: asNumber(audioRaw['masterVolume'], DEFAULT_AUDIO_CONFIG.masterVolume),
  });

  // Backward-compatible v1 import: missing `branding` defaults cleanly to DEFAULT_BRANDING_CONFIG
  const brandRaw = isRecord(parsed['branding']) ? parsed['branding'] : {};
  const branding = sanitizeBrandingConfig({
    watermarkEnabled: asBool(
      brandRaw['watermarkEnabled'],
      DEFAULT_BRANDING_CONFIG.watermarkEnabled,
    ),
    watermarkText:
      typeof brandRaw['watermarkText'] === 'string'
        ? brandRaw['watermarkText']
        : DEFAULT_BRANDING_CONFIG.watermarkText,
    watermarkOpacity: asNumber(
      brandRaw['watermarkOpacity'],
      DEFAULT_BRANDING_CONFIG.watermarkOpacity,
    ),
    watermarkPosition:
      typeof brandRaw['watermarkPosition'] === 'string'
        ? (brandRaw['watermarkPosition'] as WatermarkPosition)
        : DEFAULT_BRANDING_CONFIG.watermarkPosition,
    endCardEnabled: asBool(brandRaw['endCardEnabled'], DEFAULT_BRANDING_CONFIG.endCardEnabled),
    endCardCta:
      typeof brandRaw['endCardCta'] === 'string'
        ? brandRaw['endCardCta']
        : DEFAULT_BRANDING_CONFIG.endCardCta,
  });

  return {
    ok: true,
    bundle: {
      version: STUDIO_CONFIG_VERSION,
      simConfig,
      aspectRatio,
      camera,
      cameraKeyframes,
      fx,
      bgImage,
      audio,
      branding,
      autoRestartOnWinner: asBool(parsed['autoRestartOnWinner'], false),
    },
  };
}

/** Guardrail #5: silently falls back to `null` (defaults) on any corrupted/outdated storage entry. */
export function loadStoredConfig(): { autoSave: boolean; bundle: StudioExportBundle | null } {
  if (typeof window === 'undefined') return { autoSave: false, bundle: null };
  try {
    const autoSave = window.localStorage.getItem(STORAGE_KEY_AUTOSAVE) === 'true';
    if (!autoSave) return { autoSave: false, bundle: null };
    const raw = window.localStorage.getItem(STORAGE_KEY_CONFIG);
    if (!raw) return { autoSave: true, bundle: null };
    const parsed = parseStudioConfigJson(raw);
    return parsed.ok ? { autoSave: true, bundle: parsed.bundle } : { autoSave: true, bundle: null };
  } catch {
    return { autoSave: false, bundle: null };
  }
}

export function saveStoredConfig(autoSave: boolean, bundle: StudioExportBundle): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY_AUTOSAVE, String(autoSave));
    if (autoSave) {
      window.localStorage.setItem(STORAGE_KEY_CONFIG, serializeStudioConfig(bundle));
    }
  } catch {
    // Ignore quota/privacy-mode errors cleanly
  }
}
