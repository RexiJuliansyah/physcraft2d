/**
 * Shared engine constants. Pure TS — safe for headless (Node/Vitest) use.
 */
import type {
  AppendageConfig,
  ArenaOrientation,
  AudioConfig,
  BgImageConfig,
  BgImageMode,
  BlackHoleMode,
  BlackHoleRuleParams,
  BrandingConfig,
  CameraConfig,
  CameraKeyframe,
  CameraKeyframeSource,
  CameraKeyframeTransition,
  CameraKeyframeType,
  CameraMode,
  ClosingWallAxisCode,
  ClosingWallAxisSetting,
  ClosingWallMode,
  ClosingWallModeCode,
  ClosingWallsRuleParams,
  FollowWeightKey,
  GravityFlipRuleParams,
  GravityShiftDirection,
  LaserMountSetting,
  LaserMountWall,
  LaserSweeperMode,
  LaserSweeperRuleParams,
  LavaDirection,
  LavaDirectionSetting,
  RuleConfigEntry,
  RuleId,
  RuleStackConfig,
  SawbladeOrientationCode,
  SawbladeOrientationSetting,
  SawbladesRuleParams,
  SimConfig,
  WatermarkPosition,
  WindDirectionCode,
  WindDirectionSetting,
  WindZonesRuleParams,
} from './types';

/** Locked fixed physics timestep. NEVER mutate during slow-mo or fast-forward. */
export const FIXED_DT = 1 / 60;

/** Rapier is tuned for meter-scale units; convert to pixels only at the renderer boundary. */
export const PIXELS_PER_METER = 40;

export const MAX_ENTITIES = 500;
/** Hard pool ceiling for unified stage-placed + rule-spawned Circular Sawblades. */
export const MAX_SAWBLADES = 16;
/** Hard pool ceiling for unified stage-placed + rule-spawned Wind / Air Jet Zones. */
export const MAX_WIND_ZONES = 12;
/** Hard pool ceiling for unified stage-placed + rule-spawned Closing / Shrinking Walls. */
export const MAX_CLOSING_WALLS = 8;
/** Hard pool ceiling for stage-placed Lava Zones (`static` or `rising`). */
export const MAX_LAVA_ZONES = 16;
/** Hard pool ceiling for stage-placed Black Hole singularities. */
export const MAX_BLACK_HOLES = 8;
/** Hard pool ceiling for stage-placed Laser Sweeper beams. */
export const MAX_LASER_BEAMS = 12;
/** Hard pool ceiling for stage-placed Sudden Death Gates. */
export const MAX_SUDDEN_DEATH_GATES = 4;

/** Global-only rules exposed in `+ Add Rule...` & StageBlueprint `stageRules` (spatial hazards live in Stage Editor). */
export const GLOBAL_RULE_IDS: readonly RuleId[] = ['infection', 'size-growth', 'gravityFlip'];
export const GLOBAL_RULE_SET: ReadonlySet<RuleId> = new Set<RuleId>(GLOBAL_RULE_IDS);

/** Hard limits for custom JSON `StageBlueprint` dimensions, speeds, and obstacle arrays. */
export const STAGE_BLUEPRINT_VERSION = 2 as const;
/** Blueprint versions accepted by the deserializer (`1` = pre-schedule stages, fields default to always-active). */
export const SUPPORTED_STAGE_BLUEPRINT_VERSIONS: readonly number[] = [1, 2];
export const CONVEYOR_SPEED_MIN = -15;
export const CONVEYOR_SPEED_MAX = 15;
export const STAGE_LIMITS = {
  width: { min: 20, max: 160 },
  /** Editor default range is 15–120m; hard ceiling 320m preserves tall vertical preset clones losslessly. */
  height: { min: 15, max: 320 },
  maxStatics: 256,
  maxSpinners: 32,
  maxPistons: 32,
  maxBoostPads: 32,
  maxConveyorBelts: 32,
  maxSpawnZones: 8,
  maxFinishGates: 4,
} as const;

/** Per-object timed appearance/disappearance limits in seconds (`ScheduledFields`, 0–180 s window). */
export const OBJECT_SCHEDULE_LIMITS = {
  appearAtSec: { min: 0, max: 180 },
  disappearAtSec: { min: 0, max: 180 },
  telegraphSec: { min: 0, max: 5 },
} as const;
/** Default ghost-pulse warning duration before a scheduled object appears. */
export const DEFAULT_TELEGRAPH_SEC = 1.0;
/** Smooth pop-in fade duration (s) right after a scheduled object appears. */
export const APPEAR_FADE_SEC = 0.35;

export interface PistonLocalDims {
  /** Extent along the piston travel axis `(axisX, axisY)` in world meters. */
  readonly depth: number;
  /** Extent perpendicular to the piston travel axis in world meters. */
  readonly span: number;
  /** World-space orientation angle `Math.atan2(axisY, axisX)` in radians. */
  readonly angle: number;
}

/**
 * Guardrail #2: Single shared canonical local dimension & rotation helper across
 * `StageBuilder` (Rapier collider), `SimulationEngine.detectCrushedOrbs()` (crush hitbox),
 * and `ObstacleLayer` (PixiJS ram head rendering).
 *
 * Local `+X` always points along `(axisX, axisY)` (leading crush face); local `Y` is transverse span.
 * Preserves exact vertical `'hydraulic-crusher'` dimensions (`width` = horizontal span, `height` = vertical depth).
 */
export function getPistonLocalDims(p: {
  readonly width: number;
  readonly height: number;
  readonly axisX: number;
  readonly axisY: number;
}): PistonLocalDims {
  const ax = Number.isFinite(p.axisX) ? p.axisX : 0;
  const ay = Number.isFinite(p.axisY) ? p.axisY : 1;
  const len = Math.hypot(ax, ay);
  const ux = len > 1e-6 ? ax / len : 0;
  const uy = len > 1e-6 ? ay / len : 1;
  const horizontalDominant = Math.abs(ux) >= Math.abs(uy);
  return {
    depth: Math.max(0.4, horizontalDominant ? p.width : p.height),
    span: Math.max(0.4, horizontalDominant ? p.height : p.width),
    angle: Math.atan2(uy, ux),
  };
}

/** Maximum ticks allowed in a single fast-forward call (safety cap: 5 simulated minutes). */
export const MAX_FAST_FORWARD_TICKS = 60 * 300;

export const CONFIG_LIMITS = {
  count: { min: 10, max: 500, step: 10 },
  baseRadiusPx: { min: 6, max: 24, step: 1 },
  elasticity: { min: 0.1, max: 1.0, step: 0.05 },
  gravity: { min: 0, max: 25, step: 0.5 },
  obstacleSpacingPx: { min: 35, max: 120, step: 5 },
} as const;

export interface RuleParamDef {
  readonly key: string;
  readonly label: string;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly defaultValue: number;
  readonly unit: string;
  readonly structural?: boolean;
}

export interface RuleMetadata {
  readonly id: RuleId;
  readonly label: string;
  readonly accentHex: string;
  readonly defaultEnabled?: boolean;
  readonly params: readonly RuleParamDef[];
}

export const BLACK_HOLE_LIMITS = {
  onsetTime: { min: 0, max: 120, step: 1 },
  pullRadius: { min: 120, max: 480, step: 10 },
  pullStrength: { min: 0.5, max: 4.0, step: 0.1 },
  coreRadius: { min: 18, max: 56, step: 2 },
  anchorX: { min: 0.1, max: 0.9, step: 0.05 },
  anchorY: { min: 0.1, max: 0.9, step: 0.05 },
} as const;

export const DEFAULT_BLACK_HOLE_PARAMS: Readonly<BlackHoleRuleParams> = {
  onsetTime: 15,
  pullRadius: 260,
  pullStrength: 1.8,
  coreRadius: 28,
  mode: 'slingshot',
  drift: true,
  anchorX: 0.5,
  anchorY: 0.5,
};

export function encodeLavaDirectionSetting(setting: LavaDirectionSetting): 0 | 1 | 2 | 3 | 4 {
  switch (setting) {
    case 'bottom':
      return 1;
    case 'left':
      return 2;
    case 'right':
      return 3;
    case 'top':
      return 4;
    default:
      return 0;
  }
}

export function decodeLavaDirectionSetting(raw: number | undefined): LavaDirectionSetting {
  if (raw === undefined || !Number.isFinite(raw)) return 'auto';
  const code = Math.round(raw);
  if (code === 1) return 'bottom';
  if (code === 2) return 'left';
  if (code === 3) return 'right';
  if (code === 4) return 'top';
  return 'auto';
}

export function resolveLavaDirection(
  setting: LavaDirectionSetting,
  orientation: ArenaOrientation,
): LavaDirection {
  if (setting === 'auto') {
    return orientation === 'horizontal' ? 'left' : 'bottom';
  }
  return setting;
}

/** Pure non-negative world-meter distance from `(x, y)` to the advancing lava front along `dir`. */
export function computeLavaDistanceM(
  dir: LavaDirection,
  lavaFront: number,
  x: number,
  y: number,
): number {
  switch (dir) {
    case 'bottom':
      return Math.max(0, lavaFront - y);
    case 'top':
      return Math.max(0, y - lavaFront);
    case 'left':
      return Math.max(0, x - lavaFront);
    case 'right':
      return Math.max(0, lavaFront - x);
  }
}

export function decodeBlackHoleMode(raw: number | undefined): BlackHoleMode {
  return raw !== undefined && raw >= 0.5 ? 'eventHorizon' : 'slingshot';
}

export function encodeBlackHoleMode(mode: BlackHoleMode): number {
  return mode === 'eventHorizon' ? 1 : 0;
}

export function decodeBlackHoleParams(params: Record<string, number>): BlackHoleRuleParams {
  const L = BLACK_HOLE_LIMITS;
  const onsetRaw = params['onsetTime'];
  const pullRadiusRaw = params['pullRadius'];
  const pullStrengthRaw = params['pullStrength'];
  const coreRadiusRaw = params['coreRadius'];
  const modeRaw = params['mode'];
  const driftRaw = params['drift'];
  const anchorXRaw = params['anchorX'];
  const anchorYRaw = params['anchorY'];

  return {
    onsetTime: clamp(
      typeof onsetRaw === 'number' && Number.isFinite(onsetRaw)
        ? onsetRaw
        : DEFAULT_BLACK_HOLE_PARAMS.onsetTime,
      L.onsetTime.min,
      L.onsetTime.max,
    ),
    pullRadius: clamp(
      typeof pullRadiusRaw === 'number' && Number.isFinite(pullRadiusRaw)
        ? pullRadiusRaw
        : DEFAULT_BLACK_HOLE_PARAMS.pullRadius,
      L.pullRadius.min,
      L.pullRadius.max,
    ),
    pullStrength: clamp(
      typeof pullStrengthRaw === 'number' && Number.isFinite(pullStrengthRaw)
        ? pullStrengthRaw
        : DEFAULT_BLACK_HOLE_PARAMS.pullStrength,
      L.pullStrength.min,
      L.pullStrength.max,
    ),
    coreRadius: clamp(
      typeof coreRadiusRaw === 'number' && Number.isFinite(coreRadiusRaw)
        ? coreRadiusRaw
        : DEFAULT_BLACK_HOLE_PARAMS.coreRadius,
      L.coreRadius.min,
      L.coreRadius.max,
    ),
    mode: decodeBlackHoleMode(
      typeof modeRaw === 'number' && Number.isFinite(modeRaw)
        ? modeRaw
        : encodeBlackHoleMode(DEFAULT_BLACK_HOLE_PARAMS.mode),
    ),
    drift:
      typeof driftRaw === 'number' && Number.isFinite(driftRaw)
        ? driftRaw >= 0.5
        : DEFAULT_BLACK_HOLE_PARAMS.drift,
    anchorX: clamp(
      typeof anchorXRaw === 'number' && Number.isFinite(anchorXRaw)
        ? anchorXRaw
        : DEFAULT_BLACK_HOLE_PARAMS.anchorX,
      L.anchorX.min,
      L.anchorX.max,
    ),
    anchorY: clamp(
      typeof anchorYRaw === 'number' && Number.isFinite(anchorYRaw)
        ? anchorYRaw
        : DEFAULT_BLACK_HOLE_PARAMS.anchorY,
      L.anchorY.min,
      L.anchorY.max,
    ),
  };
}

export function encodeBlackHoleParams(
  patch: Partial<BlackHoleRuleParams>,
): Record<string, number> {
  const merged: BlackHoleRuleParams = { ...DEFAULT_BLACK_HOLE_PARAMS, ...patch };
  return {
    onsetTime: clamp(merged.onsetTime, BLACK_HOLE_LIMITS.onsetTime.min, BLACK_HOLE_LIMITS.onsetTime.max),
    pullRadius: clamp(merged.pullRadius, BLACK_HOLE_LIMITS.pullRadius.min, BLACK_HOLE_LIMITS.pullRadius.max),
    pullStrength: clamp(merged.pullStrength, BLACK_HOLE_LIMITS.pullStrength.min, BLACK_HOLE_LIMITS.pullStrength.max),
    coreRadius: clamp(merged.coreRadius, BLACK_HOLE_LIMITS.coreRadius.min, BLACK_HOLE_LIMITS.coreRadius.max),
    mode: encodeBlackHoleMode(merged.mode),
    drift: merged.drift ? 1 : 0,
    anchorX: clamp(merged.anchorX, BLACK_HOLE_LIMITS.anchorX.min, BLACK_HOLE_LIMITS.anchorX.max),
    anchorY: clamp(merged.anchorY, BLACK_HOLE_LIMITS.anchorY.min, BLACK_HOLE_LIMITS.anchorY.max),
  };
}

export const GRAVITY_FLIP_LIMITS = {
  onsetTime: { min: 0, max: 120, step: 1 },
  intervalSec: { min: 6, max: 45, step: 1 },
  flipDurationSec: { min: 2, max: 12, step: 0.5 },
  warningSec: { min: 1.0, max: 3.0, step: 0.5 },
  flipStrength: { min: 0.6, max: 1.6, step: 0.1 },
} as const;

export const DEFAULT_GRAVITY_FLIP_PARAMS: Readonly<GravityFlipRuleParams> = {
  onsetTime: 12,
  intervalSec: 14,
  flipDurationSec: 4.5,
  warningSec: 2.0,
  flipStrength: 1.0,
  shiftDir: 'up',
};

export function encodeGravityShiftDir(dir: GravityShiftDirection): 0 | 1 | 2 {
  if (dir === 'left') return 1;
  if (dir === 'right') return 2;
  return 0;
}

export function decodeGravityShiftDir(raw: number | undefined): GravityShiftDirection {
  if (raw === undefined || !Number.isFinite(raw)) return 'up';
  const code = Math.round(raw);
  if (code === 1) return 'left';
  if (code === 2) return 'right';
  return 'up';
}

export function decodeGravityFlipParams(params: Record<string, number>): GravityFlipRuleParams {
  const L = GRAVITY_FLIP_LIMITS;
  const readNum = (key: string, fallback: number): number => {
    const raw = params[key];
    return typeof raw === 'number' && Number.isFinite(raw) ? raw : fallback;
  };

  const onsetTime = clamp(
    readNum('onsetTime', DEFAULT_GRAVITY_FLIP_PARAMS.onsetTime),
    L.onsetTime.min,
    L.onsetTime.max,
  );
  const intervalSec = clamp(
    readNum('intervalSec', DEFAULT_GRAVITY_FLIP_PARAMS.intervalSec),
    L.intervalSec.min,
    L.intervalSec.max,
  );
  // Enforce strictly <= intervalSec - 2.5 so a normal phase always exists
  const maxDur = Math.min(L.flipDurationSec.max, Math.max(L.flipDurationSec.min, intervalSec - 2.5));
  const flipDurationSec = clamp(
    readNum('flipDurationSec', DEFAULT_GRAVITY_FLIP_PARAMS.flipDurationSec),
    L.flipDurationSec.min,
    maxDur,
  );
  const warningSec = clamp(
    readNum('warningSec', DEFAULT_GRAVITY_FLIP_PARAMS.warningSec),
    L.warningSec.min,
    L.warningSec.max,
  );
  const flipStrength = clamp(
    readNum('flipStrength', DEFAULT_GRAVITY_FLIP_PARAMS.flipStrength),
    L.flipStrength.min,
    L.flipStrength.max,
  );
  const shiftDir = decodeGravityShiftDir(params['shiftDir']);

  return { onsetTime, intervalSec, flipDurationSec, warningSec, flipStrength, shiftDir };
}

/** Bounds for Rule Plugin #7: Industrial Laser Sweeper (`laserSweeper`). */
export const LASER_SWEEPER_LIMITS = {
  onsetTime: { min: 0, max: 120, step: 1 },
  intervalSec: { min: 5, max: 30, step: 1 },
  chargeSec: { min: 0.8, max: 3.0, step: 0.1 },
  sweepDurationSec: { min: 1.5, max: 8.0, step: 0.5 },
  beamWidth: { min: 6, max: 24, step: 2 },
  anchorPos: { min: 0, max: 0.9, step: 0.05 },
} as const;

export const DEFAULT_LASER_SWEEPER_PARAMS: Readonly<LaserSweeperRuleParams> = {
  onsetTime: 10,
  intervalSec: 10,
  chargeSec: 1.5,
  sweepDurationSec: 3.5,
  beamWidth: 12,
  mode: 'eliminate',
  dualEmitter: false,
  mountWall: 'auto',
  anchorPos: 0,
};

export function encodeLaserMountSetting(setting: LaserMountSetting): 0 | 1 | 2 | 3 | 4 {
  switch (setting) {
    case 'left':
      return 1;
    case 'right':
      return 2;
    case 'top':
      return 3;
    case 'bottom':
      return 4;
    default:
      return 0;
  }
}

export function decodeLaserMountSetting(raw: number | undefined): LaserMountSetting {
  if (raw === undefined || !Number.isFinite(raw)) return 'auto';
  const code = Math.round(raw);
  if (code === 1) return 'left';
  if (code === 2) return 'right';
  if (code === 3) return 'top';
  if (code === 4) return 'bottom';
  return 'auto';
}

export function resolveLaserMountWall(
  setting: LaserMountSetting,
  orientation: ArenaOrientation,
): LaserMountWall {
  if (setting === 'auto') {
    return orientation === 'horizontal' ? 'top' : 'left';
  }
  return setting;
}

export function encodeLaserSweeperMode(mode: LaserSweeperMode): 0 | 1 {
  return mode === 'deflect' ? 1 : 0;
}

export function decodeLaserSweeperMode(raw: number | undefined): LaserSweeperMode {
  return raw !== undefined && Math.round(raw) === 1 ? 'deflect' : 'eliminate';
}

export function decodeLaserSweeperParams(
  params: Readonly<Record<string, number>> | undefined,
): LaserSweeperRuleParams {
  const L = LASER_SWEEPER_LIMITS;
  const readNum = (key: string, fallback: number): number => {
    const v = params?.[key];
    return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  };
  const onsetTime = clamp(
    readNum('onsetTime', DEFAULT_LASER_SWEEPER_PARAMS.onsetTime),
    L.onsetTime.min,
    L.onsetTime.max,
  );
  const intervalSec = clamp(
    readNum('intervalSec', DEFAULT_LASER_SWEEPER_PARAMS.intervalSec),
    L.intervalSec.min,
    L.intervalSec.max,
  );
  const maxCharge = Math.min(L.chargeSec.max, Math.max(L.chargeSec.min, intervalSec - 2.5));
  const chargeSec = clamp(
    readNum('chargeSec', DEFAULT_LASER_SWEEPER_PARAMS.chargeSec),
    L.chargeSec.min,
    maxCharge,
  );
  const maxSweep = Math.min(
    L.sweepDurationSec.max,
    Math.max(L.sweepDurationSec.min, intervalSec - chargeSec - 1.0),
  );
  const sweepDurationSec = clamp(
    readNum('sweepDurationSec', DEFAULT_LASER_SWEEPER_PARAMS.sweepDurationSec),
    L.sweepDurationSec.min,
    maxSweep,
  );
  const beamWidth = clamp(
    readNum('beamWidth', DEFAULT_LASER_SWEEPER_PARAMS.beamWidth),
    L.beamWidth.min,
    L.beamWidth.max,
  );
  const mode = decodeLaserSweeperMode(params?.['mode']);
  const dualEmitter =
    params?.['dualEmitter'] !== undefined
      ? Math.round(params['dualEmitter']) !== 0
      : DEFAULT_LASER_SWEEPER_PARAMS.dualEmitter;
  const mountWall = decodeLaserMountSetting(params?.['mountWall']);
  const rawAnchor = readNum('anchorPos', DEFAULT_LASER_SWEEPER_PARAMS.anchorPos);
  const anchorPos =
    rawAnchor < 0.05 ? 0 : Math.round(clamp(rawAnchor, 0.1, 0.9) * 100) / 100;

  return {
    onsetTime,
    intervalSec,
    chargeSec,
    sweepDurationSec,
    beamWidth,
    mode,
    dualEmitter,
    mountWall,
    anchorPos,
  };
}

/** Bounds for Rule Plugin #8: Circular Sawblades (`sawblades`). */
export const SAWBLADES_LIMITS = {
  count: { min: 1, max: 6, step: 1 },
  onsetTime: { min: 0, max: 120, step: 1 },
  radiusPx: { min: 20, max: 52, step: 2 },
  patrolSpeed: { min: 0, max: 4.0, step: 0.2 },
  railSpan: { min: 0.0, max: 0.8, step: 0.05 },
  orientation: { min: 0, max: 2, step: 1 },
} as const;

export const DEFAULT_SAWBLADES_PARAMS: Readonly<SawbladesRuleParams> = {
  count: 3,
  onsetTime: 4,
  radiusPx: 32,
  patrolSpeed: 1.6,
  railSpan: 0.45,
  orientation: 0,
};

export function encodeSawbladeOrientation(
  setting: SawbladeOrientationSetting,
): SawbladeOrientationCode {
  if (setting === 'horizontal') return 1;
  if (setting === 'vertical') return 2;
  return 0;
}

export function decodeSawbladeOrientation(raw: number | undefined): SawbladeOrientationSetting {
  if (raw === undefined || !Number.isFinite(raw)) return 'auto';
  const code = Math.round(raw);
  if (code === 1) return 'horizontal';
  if (code === 2) return 'vertical';
  return 'auto';
}

export function decodeSawbladeOrientationCode(raw: number | undefined): SawbladeOrientationCode {
  if (raw === undefined || !Number.isFinite(raw)) return 0;
  const code = Math.round(raw);
  if (code === 1) return 1;
  if (code === 2) return 2;
  return 0;
}

export function decodeSawbladesParams(
  params: Readonly<Record<string, number>> | undefined,
): SawbladesRuleParams {
  const L = SAWBLADES_LIMITS;
  const readNum = (key: string, fallback: number): number => {
    const v = params?.[key];
    return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  };
  const count = Math.round(clamp(readNum('count', DEFAULT_SAWBLADES_PARAMS.count), L.count.min, L.count.max));
  const onsetTime = clamp(
    readNum('onsetTime', DEFAULT_SAWBLADES_PARAMS.onsetTime),
    L.onsetTime.min,
    L.onsetTime.max,
  );
  const radiusPx = clamp(
    readNum('radiusPx', DEFAULT_SAWBLADES_PARAMS.radiusPx),
    L.radiusPx.min,
    L.radiusPx.max,
  );
  const patrolSpeed =
    Math.round(
      clamp(
        readNum('patrolSpeed', DEFAULT_SAWBLADES_PARAMS.patrolSpeed),
        L.patrolSpeed.min,
        L.patrolSpeed.max,
      ) * 100,
    ) / 100;
  const railSpan =
    Math.round(
      clamp(
        readNum('railSpan', DEFAULT_SAWBLADES_PARAMS.railSpan),
        L.railSpan.min,
        L.railSpan.max,
      ) * 100,
    ) / 100;
  const orientation = decodeSawbladeOrientationCode(params?.['orientation']);

  return { count, onsetTime, radiusPx, patrolSpeed, railSpan, orientation };
}

/** Bounds for Rule Plugin #9: Wind / Air Jets (`windZones`). */
export const WIND_ZONES_LIMITS = {
  count: { min: 1, max: 6, step: 1 },
  onsetTime: { min: 0, max: 120, step: 1 },
  strength: { min: 8, max: 34, step: 1 },
  direction: { min: 0, max: 4, step: 1 },
  pulseSec: { min: 0, max: 12, step: 0.5 },
  jetSpan: { min: 0.25, max: 0.75, step: 0.05 },
} as const;

export const DEFAULT_WIND_ZONES_PARAMS: Readonly<WindZonesRuleParams> = {
  count: 3,
  onsetTime: 2,
  strength: 20,
  direction: 0,
  pulseSec: 0,
  jetSpan: 0.45,
};

export function encodeWindDirection(setting: WindDirectionSetting): WindDirectionCode {
  switch (setting) {
    case 'up':
      return 1;
    case 'left':
      return 2;
    case 'right':
      return 3;
    case 'down':
      return 4;
    default:
      return 0;
  }
}

export function decodeWindDirection(raw: number | undefined): WindDirectionSetting {
  if (raw === undefined || !Number.isFinite(raw)) return 'auto';
  const code = Math.round(raw);
  if (code === 1) return 'up';
  if (code === 2) return 'left';
  if (code === 3) return 'right';
  if (code === 4) return 'down';
  return 'auto';
}

export function decodeWindDirectionCode(raw: number | undefined): WindDirectionCode {
  if (raw === undefined || !Number.isFinite(raw)) return 0;
  const code = Math.round(raw);
  if (code === 1) return 1;
  if (code === 2) return 2;
  if (code === 3) return 3;
  if (code === 4) return 4;
  return 0;
}

export function decodeWindZonesParams(
  params: Readonly<Record<string, number>> | undefined,
): WindZonesRuleParams {
  const L = WIND_ZONES_LIMITS;
  const readNum = (key: string, fallback: number): number => {
    const v = params?.[key];
    return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  };
  const count = Math.round(
    clamp(readNum('count', DEFAULT_WIND_ZONES_PARAMS.count), L.count.min, L.count.max),
  );
  const onsetTime = clamp(
    readNum('onsetTime', DEFAULT_WIND_ZONES_PARAMS.onsetTime),
    L.onsetTime.min,
    L.onsetTime.max,
  );
  const strength = clamp(
    readNum('strength', DEFAULT_WIND_ZONES_PARAMS.strength),
    L.strength.min,
    L.strength.max,
  );
  const direction = decodeWindDirectionCode(params?.['direction']);
  const pulseSec =
    Math.round(
      clamp(readNum('pulseSec', DEFAULT_WIND_ZONES_PARAMS.pulseSec), L.pulseSec.min, L.pulseSec.max) *
        100,
    ) / 100;
  const jetSpan =
    Math.round(
      clamp(readNum('jetSpan', DEFAULT_WIND_ZONES_PARAMS.jetSpan), L.jetSpan.min, L.jetSpan.max) *
        100,
    ) / 100;

  return { count, onsetTime, strength, direction, pulseSec, jetSpan };
}

/** Bounds for Rule Plugin #10: Closing / Shrinking Walls (`closingWalls`). */
export const CLOSING_WALLS_LIMITS = {
  onsetTime: { min: 0, max: 120, step: 1 },
  closeSpeedPx: { min: 10, max: 120, step: 2 },
  minGapRatio: { min: 0.0, max: 0.5, step: 0.02 },
  axis: { min: 0, max: 3, step: 1 },
  mode: { min: 0, max: 1, step: 1 },
} as const;

export const DEFAULT_CLOSING_WALLS_PARAMS: Readonly<ClosingWallsRuleParams> = {
  onsetTime: 8,
  closeSpeedPx: 36,
  minGapRatio: 0.12,
  axis: 0,
  mode: 0,
};

export function encodeClosingWallAxis(setting: ClosingWallAxisSetting): ClosingWallAxisCode {
  switch (setting) {
    case 'horizontal':
      return 1;
    case 'vertical':
      return 2;
    case 'both':
      return 3;
    default:
      return 0;
  }
}

export function decodeClosingWallAxis(raw: number | undefined): ClosingWallAxisSetting {
  if (raw === undefined || !Number.isFinite(raw)) return 'auto';
  const code = Math.round(raw);
  if (code === 1) return 'horizontal';
  if (code === 2) return 'vertical';
  if (code === 3) return 'both';
  return 'auto';
}

export function decodeClosingWallAxisCode(raw: number | undefined): ClosingWallAxisCode {
  if (raw === undefined || !Number.isFinite(raw)) return 0;
  const code = Math.round(raw);
  if (code === 1) return 1;
  if (code === 2) return 2;
  if (code === 3) return 3;
  return 0;
}

export function encodeClosingWallMode(mode: ClosingWallMode): ClosingWallModeCode {
  return mode === 'spiked' ? 1 : 0;
}

export function decodeClosingWallMode(raw: number | undefined): ClosingWallMode {
  return raw !== undefined && Number.isFinite(raw) && Math.round(raw) === 1 ? 'spiked' : 'crush';
}

export function decodeClosingWallModeCode(raw: number | undefined): ClosingWallModeCode {
  return raw !== undefined && Number.isFinite(raw) && Math.round(raw) === 1 ? 1 : 0;
}

export function decodeClosingWallsParams(
  params: Readonly<Record<string, number>> | undefined,
): ClosingWallsRuleParams {
  const L = CLOSING_WALLS_LIMITS;
  const readNum = (key: string, fallback: number): number => {
    const v = params?.[key];
    return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  };
  const onsetTime = clamp(
    readNum('onsetTime', DEFAULT_CLOSING_WALLS_PARAMS.onsetTime),
    L.onsetTime.min,
    L.onsetTime.max,
  );
  const closeSpeedPx = clamp(
    readNum('closeSpeedPx', DEFAULT_CLOSING_WALLS_PARAMS.closeSpeedPx),
    L.closeSpeedPx.min,
    L.closeSpeedPx.max,
  );
  const minGapRatio =
    Math.round(
      clamp(
        readNum('minGapRatio', DEFAULT_CLOSING_WALLS_PARAMS.minGapRatio),
        L.minGapRatio.min,
        L.minGapRatio.max,
      ) * 100,
    ) / 100;
  const axis = decodeClosingWallAxisCode(params?.['axis']);
  const mode = decodeClosingWallModeCode(params?.['mode']);

  return { onsetTime, closeSpeedPx, minGapRatio, axis, mode };
}

export const RULE_CATALOG: readonly RuleMetadata[] = [
  {
    id: 'rising-lava',
    label: 'Rising Lava Hazard',
    accentHex: '#F97316',
    params: [
      { key: 'baseSpeed', label: 'Base Speed', min: 0.5, max: 8.0, step: 0.1, defaultValue: 2.8, unit: 'm/s' },
      { key: 'onsetTime', label: 'Onset Time', min: 0, max: 120, step: 5, defaultValue: 25, unit: 's' },
      { key: 'direction', label: 'Direction', min: 0, max: 4, step: 1, defaultValue: 0, unit: '' },
    ],
  },
  {
    id: 'infection',
    label: 'Infection on Touch',
    accentHex: '#A855F7',
    params: [
      {
        key: 'initialInfected',
        label: 'Initial Infected',
        min: 1,
        max: 10,
        step: 1,
        defaultValue: 1,
        unit: '',
        structural: true,
      },
      { key: 'speedBoost', label: 'Speed Boost', min: 1.0, max: 1.5, step: 0.05, defaultValue: 1.15, unit: 'x' },
    ],
  },
  {
    id: 'size-growth',
    label: 'Size Growth on Bounce',
    accentHex: '#22D3EE',
    params: [
      { key: 'growthPerBounce', label: 'Growth / Bounce', min: 0.2, max: 2.0, step: 0.1, defaultValue: 0.5, unit: 'px' },
      { key: 'maxRadius', label: 'Max Radius', min: 18, max: 48, step: 2, defaultValue: 32, unit: 'px' },
      { key: 'cooldownMs', label: 'Cooldown', min: 50, max: 500, step: 25, defaultValue: 150, unit: 'ms' },
    ],
  },
  {
    id: 'sudden-death-gate',
    label: 'Sudden Death Gate',
    accentHex: '#F43F5E',
    params: [
      { key: 'triggerTime', label: 'Trigger Time', min: 30, max: 180, step: 5, defaultValue: 55, unit: 's' },
      { key: 'closeDuration', label: 'Close Duration', min: 5, max: 30, step: 1, defaultValue: 15, unit: 's' },
    ],
  },
  {
    id: 'blackHole',
    label: 'Black Hole Gravity Well',
    accentHex: '#A855F7',
    defaultEnabled: false,
    params: [
      { key: 'onsetTime', label: 'Onset Time', min: 0, max: 120, step: 1, defaultValue: 15, unit: 's' },
      { key: 'pullRadius', label: 'Pull Radius', min: 120, max: 480, step: 10, defaultValue: 260, unit: 'px' },
      { key: 'pullStrength', label: 'Pull Strength', min: 0.5, max: 4.0, step: 0.1, defaultValue: 1.8, unit: 'x' },
      { key: 'coreRadius', label: 'Core Radius', min: 18, max: 56, step: 2, defaultValue: 28, unit: 'px' },
      { key: 'mode', label: 'Mode', min: 0, max: 1, step: 1, defaultValue: 0, unit: '' },
      { key: 'drift', label: 'Drift', min: 0, max: 1, step: 1, defaultValue: 1, unit: '' },
      { key: 'anchorX', label: 'Anchor X', min: 0.1, max: 0.9, step: 0.05, defaultValue: 0.5, unit: '' },
      { key: 'anchorY', label: 'Anchor Y', min: 0.1, max: 0.9, step: 0.05, defaultValue: 0.5, unit: '' },
    ],
  },
  {
    id: 'gravityFlip',
    label: 'Gravity Flip',
    accentHex: '#06B6D4',
    defaultEnabled: false,
    params: [
      { key: 'onsetTime', label: 'Onset', min: 0, max: 120, step: 1, defaultValue: 12, unit: 's' },
      { key: 'intervalSec', label: 'Interval', min: 6, max: 45, step: 1, defaultValue: 14, unit: 's' },
      { key: 'flipDurationSec', label: 'Duration', min: 2, max: 12, step: 0.5, defaultValue: 4.5, unit: 's' },
      { key: 'warningSec', label: 'Warning', min: 1.0, max: 3.0, step: 0.5, defaultValue: 2.0, unit: 's' },
      { key: 'flipStrength', label: 'Strength', min: 0.6, max: 1.6, step: 0.1, defaultValue: 1.0, unit: 'x' },
      { key: 'shiftDir', label: 'Shift', min: 0, max: 2, step: 1, defaultValue: 0, unit: '' },
    ],
  },
  {
    id: 'laserSweeper',
    label: 'Laser Sweeper',
    accentHex: '#EF4444',
    defaultEnabled: false,
    params: [
      { key: 'onsetTime', label: 'Onset', min: 0, max: 120, step: 1, defaultValue: 10, unit: 's' },
      { key: 'intervalSec', label: 'Interval', min: 5, max: 30, step: 1, defaultValue: 10, unit: 's' },
      { key: 'chargeSec', label: 'Charge', min: 0.8, max: 3.0, step: 0.1, defaultValue: 1.5, unit: 's' },
      { key: 'sweepDurationSec', label: 'Sweep', min: 1.5, max: 8.0, step: 0.5, defaultValue: 3.5, unit: 's' },
      { key: 'beamWidth', label: 'Width', min: 6, max: 24, step: 2, defaultValue: 12, unit: 'px' },
      { key: 'mode', label: 'Mode', min: 0, max: 1, step: 1, defaultValue: 0, unit: '' },
      { key: 'dualEmitter', label: 'Dual Emitter', min: 0, max: 1, step: 1, defaultValue: 0, unit: '' },
      { key: 'mountWall', label: 'Wall', min: 0, max: 4, step: 1, defaultValue: 0, unit: '' },
      { key: 'anchorPos', label: 'Anchor', min: 0, max: 0.9, step: 0.05, defaultValue: 0, unit: '' },
    ],
  },
  {
    id: 'sawblades',
    label: 'Circular Sawblades',
    accentHex: '#F97316',
    defaultEnabled: false,
    params: [
      { key: 'count', label: 'Count', min: 1, max: 6, step: 1, defaultValue: 3, unit: '' },
      { key: 'onsetTime', label: 'Onset', min: 0, max: 120, step: 1, defaultValue: 4, unit: 's' },
      { key: 'radiusPx', label: 'Size', min: 20, max: 52, step: 2, defaultValue: 32, unit: 'px' },
      { key: 'patrolSpeed', label: 'Patrol Speed', min: 0, max: 4.0, step: 0.2, defaultValue: 1.6, unit: 'rad/s' },
      { key: 'railSpan', label: 'Rail Span', min: 0.0, max: 0.8, step: 0.05, defaultValue: 0.45, unit: '' },
      { key: 'orientation', label: 'Rail', min: 0, max: 2, step: 1, defaultValue: 0, unit: '' },
    ],
  },
  {
    id: 'windZones',
    label: 'Wind / Air Jets',
    accentHex: '#38BDF8',
    defaultEnabled: false,
    params: [
      { key: 'count', label: 'Count', min: 1, max: 6, step: 1, defaultValue: 3, unit: '' },
      { key: 'onsetTime', label: 'Onset', min: 0, max: 120, step: 1, defaultValue: 2, unit: 's' },
      { key: 'strength', label: 'Strength', min: 8, max: 34, step: 1, defaultValue: 20, unit: 'm/s²' },
      { key: 'direction', label: 'Dir', min: 0, max: 4, step: 1, defaultValue: 0, unit: '' },
      { key: 'pulseSec', label: 'Pulse', min: 0, max: 12, step: 0.5, defaultValue: 0, unit: 's' },
      { key: 'jetSpan', label: 'Span', min: 0.25, max: 0.75, step: 0.05, defaultValue: 0.45, unit: '' },
    ],
  },
  {
    id: 'closingWalls',
    label: 'Closing Walls',
    accentHex: '#E11D48',
    defaultEnabled: false,
    params: [
      { key: 'onsetTime', label: 'Onset', min: 0, max: 120, step: 1, defaultValue: 8, unit: 's' },
      { key: 'closeSpeedPx', label: 'Speed', min: 10, max: 120, step: 2, defaultValue: 36, unit: 'px/s' },
      { key: 'minGapRatio', label: 'Min Gap', min: 0.0, max: 0.5, step: 0.02, defaultValue: 0.12, unit: '' },
      { key: 'axis', label: 'Axis', min: 0, max: 3, step: 1, defaultValue: 0, unit: '' },
      { key: 'mode', label: 'Mode', min: 0, max: 1, step: 1, defaultValue: 0, unit: '' },
    ],
  },
];

export function createDefaultRuleEntry(id: RuleId, forceEnabled?: boolean): RuleConfigEntry {
  const meta = RULE_CATALOG.find((r) => r.id === id);
  const params: Record<string, number> = {};
  if (meta) {
    for (const p of meta.params) params[p.key] = p.defaultValue;
  }
  return { id, enabled: forceEnabled ?? meta?.defaultEnabled ?? true, params };
}

export function createDefaultRuleStack(): RuleStackConfig {
  return RULE_CATALOG.map((r) => createDefaultRuleEntry(r.id));
}

export const FOLLOW_WEIGHT_MAP: Readonly<Record<FollowWeightKey, number>> = {
  low: 0.04,
  medium: 0.08,
  high: 0.14,
  locked: 0.35,
};

/** Critically damped spring angular frequencies (rad/s) for Camera System v2 pan tracking. */
export const FOLLOW_SPRING_OMEGA_MAP: Readonly<Record<FollowWeightKey, number>> = {
  low: 3.2,
  medium: 5.6,
  high: 9.2,
  locked: 22.0,
};

export const CAMERA_LIMITS = {
  baseZoom: { min: 0.8, max: 3.5, step: 0.05 },
  smoothZoom: { min: 0.1, max: 1.0, step: 0.05 },
  keyframeZoom: { min: 0.7, max: 5.0, step: 0.05 },
  keyframeHoldSec: { min: 0, max: 10.0, step: 0.1 },
  maxZoomHeadroom: 5.0,
  maxKeyframes: 64,
  maxKeyframeLabelLen: 32,
  keyframeTimeMergeEpsSec: 0.05,
} as const;

export const DEFAULT_CAMERA_CONFIG: Readonly<CameraConfig> = {
  mode: 'smartDirector',
  baseZoom: 1.0,
  smoothZoom: 0.85,
  followWeight: 'high',
  autoSlowMo: true,
};

/** FSD §2.2 defaults: Legged Marbles enabled, Mini Wheel & Wings disabled. */
export const DEFAULT_APPENDAGES: Readonly<AppendageConfig> = {
  legged: true,
  miniWheel: false,
  wings: false,
};

/** FSD §4.4 defaults. */
export const DEFAULT_AUDIO_CONFIG: Readonly<AudioConfig> = {
  collisionPop: 75,
  lowRumble: 60,
  masterVolume: 80,
};

export const BRANDING_LIMITS = {
  watermarkOpacity: { min: 0.2, max: 0.8, step: 0.05 },
  maxWatermarkTextLen: 32,
  maxEndCardCtaLen: 56,
} as const;

export const DEFAULT_BRANDING_CONFIG: Readonly<BrandingConfig> = {
  watermarkEnabled: true,
  watermarkText: '@physcraft2d',
  watermarkOpacity: 0.45,
  watermarkPosition: 'top-left',
  endCardEnabled: true,
  endCardCta: 'SUBSCRIBE FOR MORE PHYSICS BATTLES!',
};

export const BG_IMAGE_LIMITS = {
  dim: { min: 0, max: 0.85, step: 0.05 },
  parallax: { min: 0, max: 0.5, step: 0.05 },
} as const;

export const DEFAULT_BG_IMAGE_CONFIG: Readonly<BgImageConfig> = {
  enabled: true,
  mode: 'tile',
  dim: 0.4,
  parallax: 0.25,
};

export const DEFAULT_SIM_CONFIG: Readonly<SimConfig> = {
  seed: 9421,
  count: 250,
  baseRadiusPx: 12,
  elasticity: 0.75,
  gravity: 12.0,
  presetId: 'abyssal-plunge',
  obstacleSpacingPx: 65,
  appendages: { ...DEFAULT_APPENDAGES },
  rules: createDefaultRuleStack(),
};

export function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

export function sanitizeRuleEntry(entry: RuleConfigEntry): RuleConfigEntry {
  const meta = RULE_CATALOG.find((r) => r.id === entry.id);
  const params: Record<string, number> = {};
  if (meta) {
    for (const p of meta.params) {
      const raw = entry.params[p.key];
      const val = typeof raw === 'number' && Number.isFinite(raw) ? raw : p.defaultValue;
      const clamped = clamp(val, p.min, p.max);
      params[p.key] =
        (entry.id === 'blackHole' && (p.key === 'mode' || p.key === 'drift')) ||
        (entry.id === 'rising-lava' && p.key === 'direction')
          ? Math.round(clamped)
          : clamped;
    }
    if (entry.id === 'gravityFlip') {
      const decoded = decodeGravityFlipParams(params);
      params['onsetTime'] = decoded.onsetTime;
      params['intervalSec'] = decoded.intervalSec;
      params['flipDurationSec'] = decoded.flipDurationSec;
      params['warningSec'] = decoded.warningSec;
      params['flipStrength'] = decoded.flipStrength;
      params['shiftDir'] = encodeGravityShiftDir(decoded.shiftDir);
    } else if (entry.id === 'laserSweeper') {
      const decoded = decodeLaserSweeperParams(params);
      params['onsetTime'] = decoded.onsetTime;
      params['intervalSec'] = decoded.intervalSec;
      params['chargeSec'] = decoded.chargeSec;
      params['sweepDurationSec'] = decoded.sweepDurationSec;
      params['beamWidth'] = decoded.beamWidth;
      params['mode'] = encodeLaserSweeperMode(decoded.mode);
      params['dualEmitter'] = decoded.dualEmitter ? 1 : 0;
      params['mountWall'] = encodeLaserMountSetting(decoded.mountWall);
      params['anchorPos'] = decoded.anchorPos;
    } else if (entry.id === 'sawblades') {
      const decoded = decodeSawbladesParams(params);
      params['count'] = decoded.count;
      params['onsetTime'] = decoded.onsetTime;
      params['radiusPx'] = decoded.radiusPx;
      params['patrolSpeed'] = decoded.patrolSpeed;
      params['railSpan'] = decoded.railSpan;
      params['orientation'] = decoded.orientation;
    } else if (entry.id === 'windZones') {
      const decoded = decodeWindZonesParams(params);
      params['count'] = decoded.count;
      params['onsetTime'] = decoded.onsetTime;
      params['strength'] = decoded.strength;
      params['direction'] = decoded.direction;
      params['pulseSec'] = decoded.pulseSec;
      params['jetSpan'] = decoded.jetSpan;
    } else if (entry.id === 'closingWalls') {
      const decoded = decodeClosingWallsParams(params);
      params['onsetTime'] = decoded.onsetTime;
      params['closeSpeedPx'] = decoded.closeSpeedPx;
      params['minGapRatio'] = decoded.minGapRatio;
      params['axis'] = decoded.axis;
      params['mode'] = decoded.mode;
    }
  }
  return { id: entry.id, enabled: entry.enabled, params };
}

export function sanitizeAudioConfig(audio: Partial<AudioConfig> | undefined): AudioConfig {
  return {
    collisionPop: Math.round(
      clamp(
        typeof audio?.collisionPop === 'number' && Number.isFinite(audio.collisionPop)
          ? audio.collisionPop
          : DEFAULT_AUDIO_CONFIG.collisionPop,
        0,
        100,
      ),
    ),
    lowRumble: Math.round(
      clamp(
        typeof audio?.lowRumble === 'number' && Number.isFinite(audio.lowRumble)
          ? audio.lowRumble
          : DEFAULT_AUDIO_CONFIG.lowRumble,
        0,
        100,
      ),
    ),
    masterVolume: Math.round(
      clamp(
        typeof audio?.masterVolume === 'number' && Number.isFinite(audio.masterVolume)
          ? audio.masterVolume
          : DEFAULT_AUDIO_CONFIG.masterVolume,
        0,
        100,
      ),
    ),
  };
}

function isWatermarkPosition(v: unknown): v is WatermarkPosition {
  return v === 'top-left' || v === 'bottom-left' || v === 'bottom-center';
}

/**
 * Live-typing sanitizer (Guardrail #1): clamps opacity and enforces max string lengths
 * WITHOUT trimming or applying empty-string fallbacks so users can type spaces and clear inputs.
 */
export function sanitizeBrandingLive(
  branding: Partial<BrandingConfig> | null | undefined,
): BrandingConfig {
  const rawOpacity =
    typeof branding?.watermarkOpacity === 'number' && Number.isFinite(branding.watermarkOpacity)
      ? branding.watermarkOpacity
      : DEFAULT_BRANDING_CONFIG.watermarkOpacity;
  const clampedOpacity =
    Math.round(
      clamp(
        rawOpacity,
        BRANDING_LIMITS.watermarkOpacity.min,
        BRANDING_LIMITS.watermarkOpacity.max,
      ) * 100,
    ) / 100;

  const posRaw: unknown = branding?.watermarkPosition;
  const watermarkPosition: WatermarkPosition = isWatermarkPosition(posRaw)
    ? posRaw
    : DEFAULT_BRANDING_CONFIG.watermarkPosition;

  const watermarkText =
    typeof branding?.watermarkText === 'string'
      ? branding.watermarkText.slice(0, BRANDING_LIMITS.maxWatermarkTextLen)
      : DEFAULT_BRANDING_CONFIG.watermarkText;

  const endCardCta =
    typeof branding?.endCardCta === 'string'
      ? branding.endCardCta.slice(0, BRANDING_LIMITS.maxEndCardCtaLen)
      : DEFAULT_BRANDING_CONFIG.endCardCta;

  return {
    watermarkEnabled:
      typeof branding?.watermarkEnabled === 'boolean'
        ? branding.watermarkEnabled
        : DEFAULT_BRANDING_CONFIG.watermarkEnabled,
    watermarkText,
    watermarkOpacity: clampedOpacity,
    watermarkPosition,
    endCardEnabled:
      typeof branding?.endCardEnabled === 'boolean'
        ? branding.endCardEnabled
        : DEFAULT_BRANDING_CONFIG.endCardEnabled,
    endCardCta,
  };
}

/**
 * Committed sanitizer used on input blur, inside `HudOverlayLayer` rendering, and in
 * `configSchema.ts` serialize/parse: trims text and applies default fallbacks when empty.
 */
export function sanitizeBrandingConfig(
  branding: Partial<BrandingConfig> | null | undefined,
): BrandingConfig {
  const live = sanitizeBrandingLive(branding);
  const trimmedHandle = live.watermarkText.trim();
  const trimmedCta = live.endCardCta.trim();
  return {
    ...live,
    watermarkText: trimmedHandle.length > 0 ? trimmedHandle : DEFAULT_BRANDING_CONFIG.watermarkText,
    endCardCta: trimmedCta.length > 0 ? trimmedCta : DEFAULT_BRANDING_CONFIG.endCardCta,
  };
}

function isBgImageMode(v: unknown): v is BgImageMode {
  return v === 'cover' || v === 'tile';
}

export function sanitizeBgImageConfig(
  input: Partial<BgImageConfig> | null | undefined,
): BgImageConfig {
  const modeRaw: unknown = input?.mode;
  const rawDim =
    typeof input?.dim === 'number' && Number.isFinite(input.dim)
      ? input.dim
      : DEFAULT_BG_IMAGE_CONFIG.dim;
  const rawParallax =
    typeof input?.parallax === 'number' && Number.isFinite(input.parallax)
      ? input.parallax
      : DEFAULT_BG_IMAGE_CONFIG.parallax;
  return {
    enabled:
      typeof input?.enabled === 'boolean' ? input.enabled : DEFAULT_BG_IMAGE_CONFIG.enabled,
    mode: isBgImageMode(modeRaw) ? modeRaw : DEFAULT_BG_IMAGE_CONFIG.mode,
    dim:
      Math.round(clamp(rawDim, BG_IMAGE_LIMITS.dim.min, BG_IMAGE_LIMITS.dim.max) * 100) / 100,
    parallax:
      Math.round(
        clamp(rawParallax, BG_IMAGE_LIMITS.parallax.min, BG_IMAGE_LIMITS.parallax.max) * 100,
      ) / 100,
  };
}

function isCameraMode(v: unknown): v is CameraMode {
  return v === 'smartDirector' || v === 'leadCluster' || v === 'followLeader' || v === 'fullArena';
}

function isFollowWeight(v: unknown): v is FollowWeightKey {
  return v === 'low' || v === 'medium' || v === 'high' || v === 'locked';
}

function isCameraKeyframeType(v: unknown): v is CameraKeyframeType {
  return v === 'manual' || v === 'auto';
}

function isCameraKeyframeTransition(v: unknown): v is CameraKeyframeTransition {
  return v === 'smooth' || v === 'linear' || v === 'cut';
}

function isCameraKeyframeSource(v: unknown): v is CameraKeyframeSource {
  return v === 'manual' || v === 'autoSuggest';
}

export function sanitizeCameraConfig(
  input: Partial<CameraConfig> | null | undefined,
): CameraConfig {
  const modeRaw: unknown = input?.mode;
  const weightRaw: unknown = input?.followWeight;
  const rawBaseZoom =
    typeof input?.baseZoom === 'number' && Number.isFinite(input.baseZoom)
      ? input.baseZoom
      : DEFAULT_CAMERA_CONFIG.baseZoom;
  const rawSmoothZoom =
    typeof input?.smoothZoom === 'number' && Number.isFinite(input.smoothZoom)
      ? input.smoothZoom
      : DEFAULT_CAMERA_CONFIG.smoothZoom;

  return {
    mode: isCameraMode(modeRaw) ? modeRaw : DEFAULT_CAMERA_CONFIG.mode,
    baseZoom:
      Math.round(clamp(rawBaseZoom, CAMERA_LIMITS.baseZoom.min, CAMERA_LIMITS.baseZoom.max) * 100) /
      100,
    smoothZoom:
      Math.round(
        clamp(rawSmoothZoom, CAMERA_LIMITS.smoothZoom.min, CAMERA_LIMITS.smoothZoom.max) * 100,
      ) / 100,
    followWeight: isFollowWeight(weightRaw) ? weightRaw : DEFAULT_CAMERA_CONFIG.followWeight,
    autoSlowMo:
      typeof input?.autoSlowMo === 'boolean' ? input.autoSlowMo : DEFAULT_CAMERA_CONFIG.autoSlowMo,
  };
}

export function sanitizeCameraKeyframe(
  raw: unknown,
  fallbackId: string,
): CameraKeyframe | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const timeRaw = rec['timeSec'];
  if (typeof timeRaw !== 'number' || !Number.isFinite(timeRaw)) return null;
  const timeSec = Math.round(Math.max(0, timeRaw) * 1000) / 1000;

  const typeRaw: unknown = rec['type'];
  const type: CameraKeyframeType = isCameraKeyframeType(typeRaw) ? typeRaw : 'manual';

  const wxRaw = rec['worldX'];
  const wyRaw = rec['worldY'];
  const hasWorldCoords =
    typeof wxRaw === 'number' &&
    Number.isFinite(wxRaw) &&
    typeof wyRaw === 'number' &&
    Number.isFinite(wyRaw);

  if (type === 'manual' && !hasWorldCoords) return null;

  const zoomRaw = rec['zoomMultiplier'];
  const zoomMultiplier =
    Math.round(
      clamp(
        typeof zoomRaw === 'number' && Number.isFinite(zoomRaw) ? zoomRaw : 1.0,
        CAMERA_LIMITS.keyframeZoom.min,
        CAMERA_LIMITS.keyframeZoom.max,
      ) * 100,
    ) / 100;

  const transRaw: unknown = rec['transition'];
  const transition: CameraKeyframeTransition = isCameraKeyframeTransition(transRaw)
    ? transRaw
    : 'smooth';

  const idRaw = rec['id'];
  const id = typeof idRaw === 'string' && idRaw.trim().length > 0 ? idRaw.trim().slice(0, 64) : fallbackId;

  const autoModeRaw: unknown = rec['autoMode'];
  const holdRaw = rec['holdSec'];
  const holdSec =
    typeof holdRaw === 'number' && Number.isFinite(holdRaw) && holdRaw > 0
      ? Math.round(
          clamp(holdRaw, CAMERA_LIMITS.keyframeHoldSec.min, CAMERA_LIMITS.keyframeHoldSec.max) * 10,
        ) / 10
      : undefined;
  const sourceRaw: unknown = rec['source'];
  const source = isCameraKeyframeSource(sourceRaw) && sourceRaw !== 'manual' ? sourceRaw : undefined;
  const labelRaw = rec['label'];
  const label =
    typeof labelRaw === 'string' && labelRaw.trim().length > 0
      ? labelRaw.trim().slice(0, CAMERA_LIMITS.maxKeyframeLabelLen)
      : undefined;

  const out: CameraKeyframe = {
    id,
    timeSec,
    type,
    zoomMultiplier,
    transition,
  };

  if (type === 'manual' && hasWorldCoords) {
    out.worldX = Math.round(wxRaw * 100) / 100;
    out.worldY = Math.round(wyRaw * 100) / 100;
    if (holdSec !== undefined && holdSec > 0) {
      out.holdSec = holdSec;
    }
  } else if (type === 'auto' && isCameraMode(autoModeRaw)) {
    out.autoMode = autoModeRaw;
  }
  if (source !== undefined) {
    out.source = source;
  }
  if (label !== undefined) {
    out.label = label;
  }
  return out;
}

/** Validates, deduplicates by ID, caps to maxKeyframes, and sorts chronologically by `timeSec`. */
export function sanitizeCameraKeyframes(input: unknown): CameraKeyframe[] {
  if (!Array.isArray(input)) return [];
  const seenIds = new Set<string>();
  const out: CameraKeyframe[] = [];

  for (let i = 0; i < input.length && out.length < CAMERA_LIMITS.maxKeyframes; i++) {
    const item: unknown = input[i];
    const kf = sanitizeCameraKeyframe(item, `kf-${i + 1}`);
    if (!kf) continue;
    let uniqueId = kf.id;
    let suffix = 2;
    while (seenIds.has(uniqueId)) {
      uniqueId = `${kf.id}-${suffix}`;
      suffix += 1;
    }
    seenIds.add(uniqueId);
    out.push(uniqueId === kf.id ? kf : { ...kf, id: uniqueId });
  }

  out.sort((a, b) => a.timeSec - b.timeSec || a.id.localeCompare(b.id));
  return out;
}

/** Clamp every structural/live parameter, appendages, and rule stack into documented FSD ranges. */
export function sanitizeConfig(c: SimConfig): SimConfig {
  const L = CONFIG_LIMITS;
  const seen = new Set<RuleId>();
  const rules: RuleStackConfig = [];
  for (const r of c.rules) {
    if (seen.has(r.id)) continue;
    seen.add(r.id);
    rules.push(sanitizeRuleEntry(r));
  }
  const out: SimConfig = {
    seed: c.seed >>> 0,
    count: Math.round(clamp(c.count, L.count.min, L.count.max)),
    baseRadiusPx: clamp(c.baseRadiusPx, L.baseRadiusPx.min, L.baseRadiusPx.max),
    elasticity: clamp(c.elasticity, L.elasticity.min, L.elasticity.max),
    gravity: clamp(c.gravity, L.gravity.min, L.gravity.max),
    presetId: c.presetId,
    obstacleSpacingPx: clamp(c.obstacleSpacingPx, L.obstacleSpacingPx.min, L.obstacleSpacingPx.max),
    appendages: {
      legged: c.appendages.legged,
      miniWheel: c.appendages.miniWheel,
      wings: c.appendages.wings,
    },
    rules,
  };
  if (c.customStage) {
    out.customStage = c.customStage;
  }
  return out;
}
