/**
 * Pure JSON-Serializable Stage Blueprint Contract & Sanitizer (Layer 2).
 * Zero Rapier, PixiJS, React, Zustand, or DOM dependencies.
 */
import {
  CONVEYOR_SPEED_MAX,
  CONVEYOR_SPEED_MIN,
  MAX_BLACK_HOLES,
  MAX_CLOSING_WALLS,
  MAX_LASER_BEAMS,
  MAX_LAVA_ZONES,
  MAX_SAWBLADES,
  MAX_SUDDEN_DEATH_GATES,
  MAX_WIND_ZONES,
  OBJECT_SCHEDULE_LIMITS,
  STAGE_BLUEPRINT_VERSION,
  SUPPORTED_STAGE_BLUEPRINT_VERSIONS,
  STAGE_LIMITS,
  clamp,
} from '../engine/constants';
import type {
  ArenaOrientation,
  BoostPadObstacle,
  Bounds,
  ConveyorBeltObstacle,
  GravityShiftDirection,
  LavaZoneDirection,
  LavaZoneMode,
  PistonMotionProfile,
  ScheduledFields,
  SpawnZoneBounds,
  StageFinishGate,
  StaticObstacleShape,
  Vec2,
} from '../engine/types';

export interface StageSpinnerBlueprint extends ScheduledFields {
  readonly id: number;
  readonly centerX: number;
  readonly centerY: number;
  readonly radius: number;
  readonly omega: number;
  readonly blades: number;
  readonly phase: number;
}

export interface StagePistonBlueprint extends ScheduledFields {
  readonly id: number;
  readonly originX: number;
  readonly originY: number;
  readonly width: number;
  readonly height: number;
  readonly axisX: number;
  readonly axisY: number;
  readonly travel: number;
  readonly speedRadPerSec: number;
  readonly phaseOffset: number;
  readonly restitution: number;
  readonly motionProfile: PistonMotionProfile;
  readonly crushesOrbs: boolean;
  readonly crushEnabled?: boolean;
  readonly anvilY?: number;
  readonly anvilPos?: number | null;
}

export interface StageSawbladeBlueprint extends ScheduledFields {
  readonly id: number;
  readonly originX: number;
  readonly originY: number;
  readonly axisX: number;
  readonly axisY: number;
  readonly travel: number;
  readonly patrolSpeed: number;
  readonly phaseOffset: number;
  readonly radius: number;
  readonly spinRadPerSec: number;
}

export interface StageWindZoneBlueprint extends ScheduledFields {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly dirX: number;
  readonly dirY: number;
  readonly angle: number;
  readonly accel: number;
  readonly pulseIntervalSec: number;
  readonly dutyCycle: number;
  readonly phaseOffset: number;
}

export interface StageClosingWallBlueprint extends ScheduledFields {
  readonly id: number;
  readonly originX: number;
  readonly originY: number;
  readonly width: number;
  readonly height: number;
  readonly axisX: number;
  readonly axisY: number;
  readonly maxTravel: number;
  readonly closeSpeed: number;
  readonly lethalOnTouch: boolean;
  /** Optional deployment onset delay in seconds (default `0`, Guardrail #4). */
  readonly onsetTime?: number;
}

export interface LavaZoneSpec extends ScheduledFields {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly mode: LavaZoneMode;
  readonly direction?: LavaZoneDirection;
  readonly riseSpeed?: number;
  readonly maxRise?: number;
  readonly onsetTime?: number;
}

export interface BlackHoleSpec extends ScheduledFields {
  readonly id: number;
  readonly centerX: number;
  readonly centerY: number;
  readonly pullRadius: number;
  readonly killRadius: number;
  readonly strength: number;
  readonly onsetTime?: number;
}

export interface LaserBeamSpec extends ScheduledFields {
  readonly id: number;
  readonly originX: number;
  readonly originY: number;
  readonly angle: number;
  readonly length: number;
  readonly sweepAngle?: number;
  readonly sweepSpeed?: number;
  readonly onsetTime?: number;
  readonly pulseIntervalSec?: number;
  readonly dutyCycle?: number;
}

export interface SuddenDeathGateSpec extends ScheduledFields {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly angle: number;
  readonly onsetTime: number;
  readonly closeDuration: number;
}

export interface StageInfectionRuleSpec {
  readonly enabled: boolean;
  readonly initialInfected?: number;
  readonly speedBoost?: number;
}

export interface StageSizeGrowthRuleSpec {
  readonly enabled: boolean;
  readonly growthPerBounce?: number;
  readonly maxRadius?: number;
  readonly cooldownMs?: number;
}

export interface StageGravityFlipRuleSpec {
  readonly enabled: boolean;
  readonly onsetTime?: number;
  readonly intervalSec?: number;
  readonly flipDurationSec?: number;
  readonly warningSec?: number;
  readonly flipStrength?: number;
  readonly shiftDir?: GravityShiftDirection;
}

export interface StageGlobalRulesSpec {
  readonly infection?: StageInfectionRuleSpec;
  readonly sizeGrowth?: StageSizeGrowthRuleSpec;
  readonly gravityFlip?: StageGravityFlipRuleSpec;
}

/**
 * Versioned, 100% JSON-serializable stage specification.
 * All spatial coordinates and dimensions are in world meters (`[0..width] × [0..height]`).
 */
export interface StageBlueprint {
  readonly version: typeof STAGE_BLUEPRINT_VERSION;
  readonly id: string;
  readonly name: string;
  readonly orientation: ArenaOrientation;
  /** Interior playable arena width in world meters (`20–160`). */
  readonly width: number;
  /** Interior playable arena height in world meters (`15–120`). */
  readonly height: number;
  /** 1–8 orb spawn regions inside `[0..width] × [0..height]` (optional per-zone schedule). */
  readonly spawnZones: readonly SpawnZoneBounds[];
  /** 0–4 oriented finish gate zones. */
  readonly finishGates: readonly StageFinishGate[];
  /** Optional legacy horizontal floor conveyor speed (m/s, default `0`). */
  readonly conveyorSpeed?: number;
  /** Optional legacy horizontal X finish line threshold (meters, default `null`). */
  readonly finishLineX?: number | null;
  /** Optional Sudden Death Gate Y elevation (meters, default `height * 0.5`). */
  readonly gateZoneY?: number;
  readonly staticObstacles: readonly StaticObstacleShape[];
  readonly spinners: readonly StageSpinnerBlueprint[];
  readonly pistons: readonly StagePistonBlueprint[];
  readonly boostPads: readonly BoostPadObstacle[];
  readonly conveyorBelts: readonly ConveyorBeltObstacle[];
  readonly sawblades: readonly StageSawbladeBlueprint[];
  readonly windZones: readonly StageWindZoneBlueprint[];
  readonly closingWalls: readonly StageClosingWallBlueprint[];
  /** Optional backward-compatible stage-placed Lava Zones (`0–16`). */
  readonly lavaZones?: readonly LavaZoneSpec[];
  /** Optional backward-compatible stage-placed Black Hole singularities (`0–8`). */
  readonly blackHoles?: readonly BlackHoleSpec[];
  /** Optional backward-compatible stage-placed Laser Sweeper beams (`0–12`). */
  readonly laserBeams?: readonly LaserBeamSpec[];
  /** Optional backward-compatible stage-placed Sudden Death Gates (`0–4`). */
  readonly suddenDeathGates?: readonly SuddenDeathGateSpec[];
  /** Optional persisted global-only rules applied on `▶ TEST RUN` / JSON import. */
  readonly stageRules?: StageGlobalRulesSpec;
}

export type StageBlueprintParseResult =
  | { readonly ok: true; readonly blueprint: StageBlueprint }
  | { readonly ok: false; readonly error: string };

const STATIC_KINDS = new Set<StaticObstacleShape['kind']>([
  'wall',
  'ramp',
  'funnel',
  'splitter',
  'basin',
  'peg',
]);

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function finiteNum(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function cleanZero(v: number): number {
  return Math.abs(v) < 1e-12 ? 0 : v;
}

function normalizeUnit(
  x: number,
  y: number,
  fallbackX: number,
  fallbackY: number,
): { readonly x: number; readonly y: number } {
  const len = Math.hypot(x, y);
  if (!Number.isFinite(len) || len <= 1e-6) {
    return { x: fallbackX, y: fallbackY };
  }
  return { x: cleanZero(x / len), y: cleanZero(y / len) };
}

/**
 * Guardrail #1: Canonicalizes a placeable Conveyor Belt's axis and signed speed so that
 * `(dirX, dirY)` ALWAYS lies in the upper/right half-plane (`dirX > 0 || (dirX === 0 && dirY >= 0)`),
 * negating both `(dirX, dirY)` and `speed` whenever inverted, and deriving `angle = Math.atan2(dirY, dirX)`.
 * Guarantees local `-Y` is ALWAYS the upward-facing top deck!
 */
export function canonicalizeConveyorOrientation(
  rawDirX: number,
  rawDirY: number,
  rawSpeed: number,
): {
  readonly dirX: number;
  readonly dirY: number;
  readonly angle: number;
  readonly speed: number;
} {
  let { x: dx, y: dy } = normalizeUnit(rawDirX, rawDirY, 1, 0);
  let speed = clamp(finiteNum(rawSpeed, 4), CONVEYOR_SPEED_MIN, CONVEYOR_SPEED_MAX);
  if (dx < -1e-9 || (Math.abs(dx) <= 1e-9 && dy < -1e-9)) {
    dx = -dx;
    dy = -dy;
    speed = -speed;
  }
  dx = cleanZero(dx);
  dy = cleanZero(dy);
  speed = cleanZero(clamp(speed, CONVEYOR_SPEED_MIN, CONVEYOR_SPEED_MAX));
  const angle = cleanZero(Math.atan2(dy, dx));
  return { dirX: dx, dirY: dy, angle, speed };
}

function sanitizeBounds(raw: unknown, width: number, height: number): Bounds | null {
  if (!isRecord(raw)) return null;
  const x0 = clamp(finiteNum(raw['minX'], 1), 0.5, width - 1.5);
  const x1 = clamp(finiteNum(raw['maxX'], Math.min(width - 0.5, x0 + 6)), x0 + 1.0, width - 0.5);
  const y0 = clamp(finiteNum(raw['minY'], 1), 0.5, height - 1.5);
  const y1 = clamp(finiteNum(raw['maxY'], Math.min(height - 0.5, y0 + 4)), y0 + 1.0, height - 0.5);
  return { minX: x0, minY: y0, maxX: x1, maxY: y1 };
}

function sanitizeSecField(v: unknown, min: number, max: number): number | undefined {
  if (typeof v !== 'number' || !Number.isFinite(v)) return undefined;
  const r = Math.round(clamp(v, min, max) * 100) / 100;
  return r > 0 ? r : undefined;
}

/** Mutable accumulator for optional schedule fields (absent stays absent for legacy round-trips). */
type MutableScheduleFields = {
  appearAtSec?: number;
  disappearAtSec?: number | null;
  telegraphSec?: number;
};

/**
 * Parses optional per-object schedule fields (`appearAtSec` / `disappearAtSec` / `telegraphSec`).
 * Absent or zero fields stay absent on the output so legacy stages round-trip bit-identically.
 * `disappearAtSec <= appearAtSec` is preserved as authored: the active window is simply empty,
 * which `isScheduledActive()` resolves deterministically as "never visible".
 */
function sanitizeScheduleFields(raw: Record<string, unknown>): MutableScheduleFields {
  const out: MutableScheduleFields = {};
  const appear = sanitizeSecField(raw['appearAtSec'], OBJECT_SCHEDULE_LIMITS.appearAtSec.min, OBJECT_SCHEDULE_LIMITS.appearAtSec.max);
  if (appear !== undefined) out.appearAtSec = appear;
  const disappearRaw = raw['disappearAtSec'];
  if (disappearRaw === null) {
    out.disappearAtSec = null;
  } else {
    const disappear = sanitizeSecField(disappearRaw, OBJECT_SCHEDULE_LIMITS.disappearAtSec.min, OBJECT_SCHEDULE_LIMITS.disappearAtSec.max);
    if (disappear !== undefined) out.disappearAtSec = disappear;
  }
  const telegraph = sanitizeSecField(raw['telegraphSec'], OBJECT_SCHEDULE_LIMITS.telegraphSec.min, OBJECT_SCHEDULE_LIMITS.telegraphSec.max);
  if (telegraph !== undefined) out.telegraphSec = telegraph;
  return out;
}

function sanitizeStaticObstacle(
  raw: unknown,
  fallbackId: number,
  width: number,
  height: number,
): StaticObstacleShape | null {
  if (!isRecord(raw)) return null;
  const kindRaw = raw['kind'];
  if (typeof kindRaw !== 'string' || !STATIC_KINDS.has(kindRaw as StaticObstacleShape['kind'])) {
    return null;
  }
  const ptsRaw = raw['points'];
  if (!Array.isArray(ptsRaw) || ptsRaw.length < 3) return null;
  const pts: Vec2[] = [];
  const margin = 10;
  for (let i = 0; i < ptsRaw.length && i < 32; i++) {
    const pt: unknown = ptsRaw[i];
    if (!isRecord(pt)) return null;
    const px = pt['x'];
    const py = pt['y'];
    if (typeof px !== 'number' || !Number.isFinite(px) || typeof py !== 'number' || !Number.isFinite(py)) {
      return null;
    }
    pts.push({
      x: clamp(px, -margin, width + margin),
      y: clamp(py, -margin, height + margin),
    });
  }
  if (pts.length < 3) return null;
  const id = Math.max(0, Math.round(finiteNum(raw['id'], fallbackId)));
  return {
    id,
    kind: kindRaw as StaticObstacleShape['kind'],
    points: pts,
    ...sanitizeScheduleFields(raw),
  };
}

function sanitizeSpinner(
  raw: unknown,
  fallbackId: number,
  width: number,
  height: number,
): StageSpinnerBlueprint | null {
  if (!isRecord(raw)) return null;
  const cx = raw['centerX'];
  const cy = raw['centerY'];
  if (typeof cx !== 'number' || !Number.isFinite(cx) || typeof cy !== 'number' || !Number.isFinite(cy)) {
    return null;
  }
  return {
    id: Math.max(0, Math.round(finiteNum(raw['id'], fallbackId))),
    centerX: clamp(cx, 0.5, width - 0.5),
    centerY: clamp(cy, 0.5, height - 0.5),
    radius: clamp(finiteNum(raw['radius'], 2.8), 0.8, 12),
    omega: clamp(finiteNum(raw['omega'], 1.8), -12, 12),
    blades: Math.round(clamp(finiteNum(raw['blades'], 3), 2, 6)),
    phase: finiteNum(raw['phase'], 0),
    ...sanitizeScheduleFields(raw),
  };
}

function sanitizePiston(
  raw: unknown,
  fallbackId: number,
  width: number,
  height: number,
): StagePistonBlueprint | null {
  if (!isRecord(raw)) return null;
  const ox = raw['originX'];
  const oy = raw['originY'];
  if (typeof ox !== 'number' || !Number.isFinite(ox) || typeof oy !== 'number' || !Number.isFinite(oy)) {
    return null;
  }
  const axis = normalizeUnit(
    finiteNum(raw['axisX'], 0),
    finiteNum(raw['axisY'], 1),
    0,
    1,
  );
  const profileRaw = raw['motionProfile'];
  const motionProfile: PistonMotionProfile = profileRaw === 'crusher' ? 'crusher' : 'sine';
  const rawAnvilPos = raw['anvilPos'];
  const anvilPos =
    typeof rawAnvilPos === 'number' && Number.isFinite(rawAnvilPos) ? rawAnvilPos : null;
  const rawAnvilY = raw['anvilY'];
  const anvilY = typeof rawAnvilY === 'number' && Number.isFinite(rawAnvilY) ? rawAnvilY : undefined;

  const hasExplicitCrushEnabled = typeof raw['crushEnabled'] === 'boolean';
  const hasExplicitCrushesOrbs = typeof raw['crushesOrbs'] === 'boolean';
  const crushesOrbs = hasExplicitCrushEnabled
    ? (raw['crushEnabled'] as boolean)
    : hasExplicitCrushesOrbs
      ? (raw['crushesOrbs'] as boolean)
      : anvilPos !== null || (anvilY !== undefined && motionProfile === 'crusher');

  const out: StagePistonBlueprint = {
    id: Math.max(0, Math.round(finiteNum(raw['id'], fallbackId))),
    originX: clamp(ox, -6, width + 6),
    originY: clamp(oy, -6, height + 6),
    width: clamp(finiteNum(raw['width'], 2.4), 0.5, 24),
    height: clamp(finiteNum(raw['height'], 2.4), 0.5, 24),
    axisX: axis.x,
    axisY: axis.y,
    travel: clamp(finiteNum(raw['travel'], 4), 0, Math.max(width, height)),
    speedRadPerSec: clamp(finiteNum(raw['speedRadPerSec'], 1.4), 0.1, 8),
    phaseOffset: finiteNum(raw['phaseOffset'], 0),
    restitution: clamp(finiteNum(raw['restitution'], 0.35), 0, 1.2),
    motionProfile,
    crushesOrbs,
    ...(hasExplicitCrushEnabled ? { crushEnabled: raw['crushEnabled'] as boolean } : {}),
    ...(anvilY !== undefined ? { anvilY } : {}),
    ...(anvilPos !== null ? { anvilPos } : {}),
    ...sanitizeScheduleFields(raw),
  };
  return out;
}

function sanitizeBoostPad(
  raw: unknown,
  fallbackId: number,
  width: number,
  height: number,
): BoostPadObstacle | null {
  if (!isRecord(raw)) return null;
  const x = raw['x'];
  const y = raw['y'];
  if (typeof x !== 'number' || !Number.isFinite(x) || typeof y !== 'number' || !Number.isFinite(y)) {
    return null;
  }
  const dir = normalizeUnit(finiteNum(raw['dirX'], 1), finiteNum(raw['dirY'], 0), 1, 0);
  return {
    id: Math.max(0, Math.round(finiteNum(raw['id'], fallbackId))),
    kind: 'boostPad',
    x: clamp(x, 0.5, width - 0.5),
    y: clamp(y, 0.5, height - 0.5),
    width: clamp(finiteNum(raw['width'], 3.2), 1.0, 24),
    height: clamp(finiteNum(raw['height'], 1.4), 0.5, 12),
    dirX: dir.x,
    dirY: dir.y,
    angle: cleanZero(Math.atan2(dir.y, dir.x)),
    boostSpeed: clamp(finiteNum(raw['boostSpeed'], 18), 10, 26),
    cooldownTicks: Math.round(clamp(finiteNum(raw['cooldownTicks'], 18), 6, 120)),
    ...sanitizeScheduleFields(raw),
  };
}

function sanitizeConveyorBelt(
  raw: unknown,
  fallbackId: number,
  width: number,
  height: number,
): ConveyorBeltObstacle | null {
  if (!isRecord(raw)) return null;
  const x = raw['x'];
  const y = raw['y'];
  if (typeof x !== 'number' || !Number.isFinite(x) || typeof y !== 'number' || !Number.isFinite(y)) {
    return null;
  }
  const rawAngle = raw['angle'];
  const hasDir =
    typeof raw['dirX'] === 'number' &&
    Number.isFinite(raw['dirX']) &&
    typeof raw['dirY'] === 'number' &&
    Number.isFinite(raw['dirY']);
  const dirXIn = hasDir
    ? (raw['dirX'] as number)
    : typeof rawAngle === 'number' && Number.isFinite(rawAngle)
      ? Math.cos(rawAngle)
      : 1;
  const dirYIn = hasDir
    ? (raw['dirY'] as number)
    : typeof rawAngle === 'number' && Number.isFinite(rawAngle)
      ? Math.sin(rawAngle)
      : 0;
  const canon = canonicalizeConveyorOrientation(dirXIn, dirYIn, finiteNum(raw['speed'], 4));
  return {
    id: Math.max(0, Math.round(finiteNum(raw['id'], fallbackId))),
    kind: 'conveyorBelt',
    x: clamp(x, 0.5, width - 0.5),
    y: clamp(y, 0.5, height - 0.5),
    width: clamp(finiteNum(raw['width'], 8), 1.2, width),
    height: clamp(finiteNum(raw['height'], 0.9), 0.4, 4.0),
    dirX: canon.dirX,
    dirY: canon.dirY,
    angle: canon.angle,
    speed: canon.speed,
    ...sanitizeScheduleFields(raw),
  };
}

function sanitizeSawblade(
  raw: unknown,
  fallbackId: number,
  width: number,
  height: number,
): StageSawbladeBlueprint | null {
  if (!isRecord(raw)) return null;
  const ox = raw['originX'];
  const oy = raw['originY'];
  if (typeof ox !== 'number' || !Number.isFinite(ox) || typeof oy !== 'number' || !Number.isFinite(oy)) {
    return null;
  }
  const travel = clamp(finiteNum(raw['travel'], 0), 0, Math.max(width, height));
  const rawAx = finiteNum(raw['axisX'], 1);
  const rawAy = finiteNum(raw['axisY'], 0);
  const axis = travel > 1e-4 ? normalizeUnit(rawAx, rawAy, 1, 0) : { x: 0, y: 0 };
  return {
    id: Math.max(0, Math.round(finiteNum(raw['id'], fallbackId))),
    originX: clamp(ox, 0.5, width - 0.5),
    originY: clamp(oy, 0.5, height - 0.5),
    axisX: axis.x,
    axisY: axis.y,
    travel,
    patrolSpeed: clamp(finiteNum(raw['patrolSpeed'], 1.4), 0, 8),
    phaseOffset: finiteNum(raw['phaseOffset'], 0),
    radius: clamp(finiteNum(raw['radius'], 0.9), 0.4, 3.0),
    spinRadPerSec: clamp(finiteNum(raw['spinRadPerSec'], 14), -40, 40),
    ...sanitizeScheduleFields(raw),
  };
}

function sanitizeWindZone(
  raw: unknown,
  fallbackId: number,
  width: number,
  height: number,
): StageWindZoneBlueprint | null {
  if (!isRecord(raw)) return null;
  const x = raw['x'];
  const y = raw['y'];
  if (typeof x !== 'number' || !Number.isFinite(x) || typeof y !== 'number' || !Number.isFinite(y)) {
    return null;
  }
  const dir = normalizeUnit(finiteNum(raw['dirX'], 0), finiteNum(raw['dirY'], -1), 0, -1);
  return {
    id: Math.max(0, Math.round(finiteNum(raw['id'], fallbackId))),
    x: clamp(x, 0.5, width - 0.5),
    y: clamp(y, 0.5, height - 0.5),
    width: clamp(finiteNum(raw['width'], 6), 1.0, Math.max(width, height)),
    height: clamp(finiteNum(raw['height'], 3), 1.0, Math.max(width, height)),
    dirX: dir.x,
    dirY: dir.y,
    angle: cleanZero(Math.atan2(dir.y, dir.x)),
    accel: clamp(finiteNum(raw['accel'], 18), 4, 42),
    pulseIntervalSec: clamp(finiteNum(raw['pulseIntervalSec'], 0), 0, 30),
    dutyCycle: clamp(finiteNum(raw['dutyCycle'], 1), 0.2, 1.0),
    phaseOffset: finiteNum(raw['phaseOffset'], 0),
    ...sanitizeScheduleFields(raw),
  };
}

function sanitizeClosingWall(
  raw: unknown,
  fallbackId: number,
  width: number,
  height: number,
): StageClosingWallBlueprint | null {
  if (!isRecord(raw)) return null;
  const ox = raw['originX'];
  const oy = raw['originY'];
  if (typeof ox !== 'number' || !Number.isFinite(ox) || typeof oy !== 'number' || !Number.isFinite(oy)) {
    return null;
  }
  const axis = normalizeUnit(finiteNum(raw['axisX'], 1), finiteNum(raw['axisY'], 0), 1, 0);
  const rawOnset = raw['onsetTime'];
  const onsetTime =
    typeof rawOnset === 'number' && Number.isFinite(rawOnset)
      ? clamp(rawOnset, 0, 300)
      : undefined;
  return {
    id: Math.max(0, Math.round(finiteNum(raw['id'], fallbackId))),
    originX: clamp(ox, -10, width + 10),
    originY: clamp(oy, -10, height + 10),
    width: clamp(finiteNum(raw['width'], 1.5), 0.5, Math.max(width, height) + 4),
    height: clamp(finiteNum(raw['height'], height), 0.5, Math.max(width, height) + 4),
    axisX: axis.x,
    axisY: axis.y,
    maxTravel: clamp(finiteNum(raw['maxTravel'], 8), 0, Math.max(width, height)),
    closeSpeed: clamp(finiteNum(raw['closeSpeed'], 1.0), 0.05, 10),
    lethalOnTouch: typeof raw['lethalOnTouch'] === 'boolean' ? raw['lethalOnTouch'] : false,
    ...(onsetTime !== undefined ? { onsetTime } : {}),
    ...sanitizeScheduleFields(raw),
  };
}

function sanitizeFinishGate(
  raw: unknown,
  fallbackId: number,
  width: number,
  height: number,
): StageFinishGate | null {
  if (!isRecord(raw)) return null;
  const x = raw['x'];
  const y = raw['y'];
  if (typeof x !== 'number' || !Number.isFinite(x) || typeof y !== 'number' || !Number.isFinite(y)) {
    return null;
  }
  const labelRaw = raw['label'];
  const label =
    typeof labelRaw === 'string' && labelRaw.trim().length > 0
      ? labelRaw.trim().slice(0, 24)
      : undefined;
  return {
    id: Math.max(0, Math.round(finiteNum(raw['id'], fallbackId))),
    x: clamp(x, 0.5, width - 0.5),
    y: clamp(y, 0.5, height - 0.5),
    width: clamp(finiteNum(raw['width'], 2.5), 0.8, width),
    height: clamp(finiteNum(raw['height'], 4.0), 0.8, height),
    angle: cleanZero(finiteNum(raw['angle'], 0)),
    ...(label !== undefined ? { label } : {}),
    ...sanitizeScheduleFields(raw),
  };
}

function sanitizeLavaZone(
  raw: unknown,
  fallbackId: number,
  width: number,
  height: number,
): LavaZoneSpec | null {
  if (!isRecord(raw)) return null;
  const x = raw['x'];
  const y = raw['y'];
  if (typeof x !== 'number' || !Number.isFinite(x) || typeof y !== 'number' || !Number.isFinite(y)) {
    return null;
  }
  const mode: LavaZoneMode = raw['mode'] === 'rising' ? 'rising' : 'static';
  const dirRaw = raw['direction'];
  const direction: LavaZoneDirection | undefined =
    dirRaw === 'right' ? 'right' : dirRaw === 'up' ? 'up' : mode === 'rising' ? 'up' : undefined;
  const riseSpeedRaw = raw['riseSpeed'];
  const riseSpeed =
    typeof riseSpeedRaw === 'number' && Number.isFinite(riseSpeedRaw)
      ? clamp(riseSpeedRaw, 0.1, 15)
      : mode === 'rising'
        ? 1.8
        : undefined;
  const maxRiseRaw = raw['maxRise'];
  const maxRise =
    typeof maxRiseRaw === 'number' && Number.isFinite(maxRiseRaw)
      ? clamp(maxRiseRaw, 0, Math.max(width, height))
      : mode === 'rising'
        ? Math.min(24, height * 0.5)
        : undefined;
  const onsetRaw = raw['onsetTime'];
  const onsetTime =
    typeof onsetRaw === 'number' && Number.isFinite(onsetRaw) ? clamp(onsetRaw, 0, 300) : undefined;

  return {
    id: Math.max(0, Math.round(finiteNum(raw['id'], fallbackId))),
    x: clamp(x, 0, width),
    y: clamp(y, 0, height),
    width: clamp(finiteNum(raw['width'], 12), 1.0, width + 4),
    height: clamp(finiteNum(raw['height'], 3.0), 0.6, height + 4),
    mode,
    ...(direction !== undefined ? { direction } : {}),
    ...(riseSpeed !== undefined ? { riseSpeed } : {}),
    ...(maxRise !== undefined ? { maxRise } : {}),
    ...(onsetTime !== undefined ? { onsetTime } : {}),
    ...sanitizeScheduleFields(raw),
  };
}

function sanitizeBlackHole(
  raw: unknown,
  fallbackId: number,
  width: number,
  height: number,
): BlackHoleSpec | null {
  if (!isRecord(raw)) return null;
  const cx = raw['centerX'];
  const cy = raw['centerY'];
  if (typeof cx !== 'number' || !Number.isFinite(cx) || typeof cy !== 'number' || !Number.isFinite(cy)) {
    return null;
  }
  const pullRadius = clamp(finiteNum(raw['pullRadius'], 6.5), 1.2, 32);
  const killRadius = clamp(finiteNum(raw['killRadius'], 0.9), 0.25, Math.max(0.25, pullRadius - 0.4));
  const onsetRaw = raw['onsetTime'];
  const onsetTime =
    typeof onsetRaw === 'number' && Number.isFinite(onsetRaw) ? clamp(onsetRaw, 0, 300) : undefined;
  return {
    id: Math.max(0, Math.round(finiteNum(raw['id'], fallbackId))),
    centerX: clamp(cx, 0.5, width - 0.5),
    centerY: clamp(cy, 0.5, height - 0.5),
    pullRadius,
    killRadius,
    strength: clamp(finiteNum(raw['strength'], 1.8), 0.2, 6.0),
    ...(onsetTime !== undefined ? { onsetTime } : {}),
    ...sanitizeScheduleFields(raw),
  };
}

function sanitizeLaserBeam(
  raw: unknown,
  fallbackId: number,
  width: number,
  height: number,
): LaserBeamSpec | null {
  if (!isRecord(raw)) return null;
  const ox = raw['originX'];
  const oy = raw['originY'];
  if (typeof ox !== 'number' || !Number.isFinite(ox) || typeof oy !== 'number' || !Number.isFinite(oy)) {
    return null;
  }
  const maxDim = Math.hypot(width, height);
  const sweepAngleRaw = raw['sweepAngle'];
  const sweepAngle =
    typeof sweepAngleRaw === 'number' && Number.isFinite(sweepAngleRaw)
      ? clamp(sweepAngleRaw, 0, Math.PI)
      : undefined;
  const sweepSpeedRaw = raw['sweepSpeed'];
  const sweepSpeed =
    typeof sweepSpeedRaw === 'number' && Number.isFinite(sweepSpeedRaw)
      ? clamp(sweepSpeedRaw, 0, 10)
      : undefined;
  const onsetRaw = raw['onsetTime'];
  const onsetTime =
    typeof onsetRaw === 'number' && Number.isFinite(onsetRaw) ? clamp(onsetRaw, 0, 300) : undefined;
  const pulseRaw = raw['pulseIntervalSec'];
  const pulseIntervalSec =
    typeof pulseRaw === 'number' && Number.isFinite(pulseRaw) ? clamp(pulseRaw, 0, 30) : undefined;
  const dutyRaw = raw['dutyCycle'];
  const dutyCycle =
    typeof dutyRaw === 'number' && Number.isFinite(dutyRaw) ? clamp(dutyRaw, 0.15, 1.0) : undefined;

  return {
    id: Math.max(0, Math.round(finiteNum(raw['id'], fallbackId))),
    originX: clamp(ox, 0, width),
    originY: clamp(oy, 0, height),
    angle: cleanZero(finiteNum(raw['angle'], 0)),
    length: clamp(finiteNum(raw['length'], 18), 1.5, maxDim),
    ...(sweepAngle !== undefined ? { sweepAngle } : {}),
    ...(sweepSpeed !== undefined ? { sweepSpeed } : {}),
    ...(onsetTime !== undefined ? { onsetTime } : {}),
    ...(pulseIntervalSec !== undefined ? { pulseIntervalSec } : {}),
    ...(dutyCycle !== undefined ? { dutyCycle } : {}),
    ...sanitizeScheduleFields(raw),
  };
}

function sanitizeSuddenDeathGate(
  raw: unknown,
  fallbackId: number,
  width: number,
  height: number,
): SuddenDeathGateSpec | null {
  if (!isRecord(raw)) return null;
  const x = raw['x'];
  const y = raw['y'];
  if (typeof x !== 'number' || !Number.isFinite(x) || typeof y !== 'number' || !Number.isFinite(y)) {
    return null;
  }
  return {
    id: Math.max(0, Math.round(finiteNum(raw['id'], fallbackId))),
    x: clamp(x, 0.5, width - 0.5),
    y: clamp(y, 0.5, height - 0.5),
    width: clamp(finiteNum(raw['width'], 14), 2.0, Math.max(width, height)),
    height: clamp(finiteNum(raw['height'], 1.8), 0.6, 8.0),
    angle: cleanZero(finiteNum(raw['angle'], 0)),
    onsetTime: clamp(finiteNum(raw['onsetTime'], 20), 0, 300),
    closeDuration: clamp(finiteNum(raw['closeDuration'], 10), 0.5, 120),
    ...sanitizeScheduleFields(raw),
  };
}

function sanitizeStageRules(raw: unknown): StageGlobalRulesSpec | undefined {
  if (!isRecord(raw)) return undefined;
  let infection: StageInfectionRuleSpec | undefined;
  if (typeof raw['infection'] === 'boolean') {
    infection = { enabled: raw['infection'] };
  } else if (isRecord(raw['infection'])) {
    const r = raw['infection'];
    const initInf = r['initialInfected'];
    const spd = r['speedBoost'];
    infection = {
      enabled: typeof r['enabled'] === 'boolean' ? r['enabled'] : true,
      ...(typeof initInf === 'number' && Number.isFinite(initInf)
        ? { initialInfected: Math.round(clamp(initInf, 1, 10)) }
        : {}),
      ...(typeof spd === 'number' && Number.isFinite(spd)
        ? { speedBoost: Math.round(clamp(spd, 1.0, 1.5) * 100) / 100 }
        : {}),
    };
  }

  let sizeGrowth: StageSizeGrowthRuleSpec | undefined;
  if (typeof raw['sizeGrowth'] === 'boolean') {
    sizeGrowth = { enabled: raw['sizeGrowth'] };
  } else if (isRecord(raw['sizeGrowth'])) {
    const r = raw['sizeGrowth'];
    const gpb = r['growthPerBounce'];
    const maxR = r['maxRadius'];
    const cd = r['cooldownMs'];
    sizeGrowth = {
      enabled: typeof r['enabled'] === 'boolean' ? r['enabled'] : true,
      ...(typeof gpb === 'number' && Number.isFinite(gpb)
        ? { growthPerBounce: Math.round(clamp(gpb, 0.2, 2.0) * 10) / 10 }
        : {}),
      ...(typeof maxR === 'number' && Number.isFinite(maxR)
        ? { maxRadius: Math.round(clamp(maxR, 18, 48)) }
        : {}),
      ...(typeof cd === 'number' && Number.isFinite(cd)
        ? { cooldownMs: Math.round(clamp(cd, 50, 500)) }
        : {}),
    };
  }

  let gravityFlip: StageGravityFlipRuleSpec | undefined;
  if (typeof raw['gravityFlip'] === 'boolean') {
    gravityFlip = { enabled: raw['gravityFlip'] };
  } else if (isRecord(raw['gravityFlip'])) {
    const r = raw['gravityFlip'];
    const onset = r['onsetTime'];
    const iv = r['intervalSec'];
    const dur = r['flipDurationSec'];
    const warn = r['warningSec'];
    const str = r['flipStrength'];
    const dir = r['shiftDir'];
    const validDir: GravityShiftDirection | undefined =
      dir === 'left' || dir === 'right' || dir === 'up' ? dir : undefined;
    gravityFlip = {
      enabled: typeof r['enabled'] === 'boolean' ? r['enabled'] : true,
      ...(typeof onset === 'number' && Number.isFinite(onset)
        ? { onsetTime: clamp(onset, 0, 120) }
        : {}),
      ...(typeof iv === 'number' && Number.isFinite(iv)
        ? { intervalSec: clamp(iv, 6, 45) }
        : {}),
      ...(typeof dur === 'number' && Number.isFinite(dur)
        ? { flipDurationSec: clamp(dur, 2, 12) }
        : {}),
      ...(typeof warn === 'number' && Number.isFinite(warn)
        ? { warningSec: clamp(warn, 1.0, 3.0) }
        : {}),
      ...(typeof str === 'number' && Number.isFinite(str)
        ? { flipStrength: Math.round(clamp(str, 0.6, 1.6) * 10) / 10 }
        : {}),
      ...(validDir !== undefined ? { shiftDir: validDir } : {}),
    };
  }

  if (!infection && !sizeGrowth && !gravityFlip) return undefined;
  return {
    ...(infection ? { infection } : {}),
    ...(sizeGrowth ? { sizeGrowth } : {}),
    ...(gravityFlip ? { gravityFlip } : {}),
  };
}

/**
 * Strictly validates and clamps any unknown input into a safe `StageBlueprint`.
 * Returns `null` only if the root input is not a plain object or has an unsupported version.
 */
export function sanitizeStageBlueprint(input: unknown): StageBlueprint | null {
  if (!isRecord(input)) return null;
  const ver = input['version'];
  if (ver !== undefined && !SUPPORTED_STAGE_BLUEPRINT_VERSIONS.includes(ver as number)) return null;

  const width = clamp(finiteNum(input['width'], 32), STAGE_LIMITS.width.min, STAGE_LIMITS.width.max);
  const height = clamp(
    finiteNum(input['height'], 64),
    STAGE_LIMITS.height.min,
    STAGE_LIMITS.height.max,
  );
  const orientation: ArenaOrientation =
    input['orientation'] === 'horizontal' ? 'horizontal' : 'vertical';

  const idRaw = input['id'];
  const id =
    typeof idRaw === 'string' && idRaw.trim().length > 0
      ? idRaw.trim().slice(0, 64)
      : 'custom-stage';
  const nameRaw = input['name'];
  const name =
    typeof nameRaw === 'string' && nameRaw.trim().length > 0
      ? nameRaw.trim().slice(0, 64)
      : 'Custom Stage';

  const spawnZones: SpawnZoneBounds[] = [];
  if (Array.isArray(input['spawnZones'])) {
    for (let i = 0; i < input['spawnZones'].length && spawnZones.length < STAGE_LIMITS.maxSpawnZones; i++) {
      const zRaw = input['spawnZones'][i];
      const z = sanitizeBounds(zRaw, width, height);
      if (z) {
        spawnZones.push({
          ...z,
          ...(isRecord(zRaw) ? sanitizeScheduleFields(zRaw) : {}),
        });
      }
    }
  }
  if (spawnZones.length === 0) {
    spawnZones.push({
      minX: Math.min(2, width * 0.1),
      maxX: Math.max(width - 2, width * 0.9),
      minY: 1,
      maxY: Math.min(height - 2, 10),
    });
  }

  const finishGates: StageFinishGate[] = [];
  if (Array.isArray(input['finishGates'])) {
    for (let i = 0; i < input['finishGates'].length && finishGates.length < STAGE_LIMITS.maxFinishGates; i++) {
      const fg = sanitizeFinishGate(input['finishGates'][i], i + 1, width, height);
      if (fg) finishGates.push(fg);
    }
  }

  const staticObstacles: StaticObstacleShape[] = [];
  if (Array.isArray(input['staticObstacles'])) {
    for (
      let i = 0;
      i < input['staticObstacles'].length && staticObstacles.length < STAGE_LIMITS.maxStatics;
      i++
    ) {
      const st = sanitizeStaticObstacle(input['staticObstacles'][i], i + 1, width, height);
      if (st) staticObstacles.push(st);
    }
  }

  const spinners: StageSpinnerBlueprint[] = [];
  if (Array.isArray(input['spinners'])) {
    for (let i = 0; i < input['spinners'].length && spinners.length < STAGE_LIMITS.maxSpinners; i++) {
      const sp = sanitizeSpinner(input['spinners'][i], i + 1, width, height);
      if (sp) spinners.push(sp);
    }
  }

  const pistons: StagePistonBlueprint[] = [];
  if (Array.isArray(input['pistons'])) {
    for (let i = 0; i < input['pistons'].length && pistons.length < STAGE_LIMITS.maxPistons; i++) {
      const ps = sanitizePiston(input['pistons'][i], i + 1, width, height);
      if (ps) pistons.push(ps);
    }
  }

  const boostPads: BoostPadObstacle[] = [];
  if (Array.isArray(input['boostPads'])) {
    for (let i = 0; i < input['boostPads'].length && boostPads.length < STAGE_LIMITS.maxBoostPads; i++) {
      const bp = sanitizeBoostPad(input['boostPads'][i], i + 1, width, height);
      if (bp) boostPads.push(bp);
    }
  }

  const conveyorBelts: ConveyorBeltObstacle[] = [];
  if (Array.isArray(input['conveyorBelts'])) {
    for (
      let i = 0;
      i < input['conveyorBelts'].length && conveyorBelts.length < STAGE_LIMITS.maxConveyorBelts;
      i++
    ) {
      const cb = sanitizeConveyorBelt(input['conveyorBelts'][i], i + 1, width, height);
      if (cb) conveyorBelts.push(cb);
    }
  }

  const sawblades: StageSawbladeBlueprint[] = [];
  if (Array.isArray(input['sawblades'])) {
    for (let i = 0; i < input['sawblades'].length && sawblades.length < MAX_SAWBLADES; i++) {
      const sb = sanitizeSawblade(input['sawblades'][i], i + 1, width, height);
      if (sb) sawblades.push(sb);
    }
  }

  const windZones: StageWindZoneBlueprint[] = [];
  if (Array.isArray(input['windZones'])) {
    for (let i = 0; i < input['windZones'].length && windZones.length < MAX_WIND_ZONES; i++) {
      const wz = sanitizeWindZone(input['windZones'][i], i + 1, width, height);
      if (wz) windZones.push(wz);
    }
  }

  const closingWalls: StageClosingWallBlueprint[] = [];
  if (Array.isArray(input['closingWalls'])) {
    for (
      let i = 0;
      i < input['closingWalls'].length && closingWalls.length < MAX_CLOSING_WALLS;
      i++
    ) {
      const cw = sanitizeClosingWall(input['closingWalls'][i], i + 1, width, height);
      if (cw) closingWalls.push(cw);
    }
  }

  const lavaZones: LavaZoneSpec[] = [];
  if (Array.isArray(input['lavaZones'])) {
    for (let i = 0; i < input['lavaZones'].length && lavaZones.length < MAX_LAVA_ZONES; i++) {
      const lz = sanitizeLavaZone(input['lavaZones'][i], i + 1, width, height);
      if (lz) lavaZones.push(lz);
    }
  }

  const blackHoles: BlackHoleSpec[] = [];
  if (Array.isArray(input['blackHoles'])) {
    for (let i = 0; i < input['blackHoles'].length && blackHoles.length < MAX_BLACK_HOLES; i++) {
      const bh = sanitizeBlackHole(input['blackHoles'][i], i + 1, width, height);
      if (bh) blackHoles.push(bh);
    }
  }

  const laserBeams: LaserBeamSpec[] = [];
  if (Array.isArray(input['laserBeams'])) {
    for (let i = 0; i < input['laserBeams'].length && laserBeams.length < MAX_LASER_BEAMS; i++) {
      const lb = sanitizeLaserBeam(input['laserBeams'][i], i + 1, width, height);
      if (lb) laserBeams.push(lb);
    }
  }

  const suddenDeathGates: SuddenDeathGateSpec[] = [];
  if (Array.isArray(input['suddenDeathGates'])) {
    for (
      let i = 0;
      i < input['suddenDeathGates'].length && suddenDeathGates.length < MAX_SUDDEN_DEATH_GATES;
      i++
    ) {
      const sdg = sanitizeSuddenDeathGate(input['suddenDeathGates'][i], i + 1, width, height);
      if (sdg) suddenDeathGates.push(sdg);
    }
  }

  const stageRules = sanitizeStageRules(input['stageRules']);

  const rawConveyorSpeed = input['conveyorSpeed'];
  const conveyorSpeed =
    typeof rawConveyorSpeed === 'number' && Number.isFinite(rawConveyorSpeed)
      ? clamp(rawConveyorSpeed, CONVEYOR_SPEED_MIN, CONVEYOR_SPEED_MAX)
      : undefined;

  const rawFinishLineX = input['finishLineX'];
  const finishLineX =
    typeof rawFinishLineX === 'number' && Number.isFinite(rawFinishLineX)
      ? clamp(rawFinishLineX, 1, width - 0.5)
      : rawFinishLineX === null
        ? null
        : undefined;

  const rawGateZoneY = input['gateZoneY'];
  const gateZoneY =
    typeof rawGateZoneY === 'number' && Number.isFinite(rawGateZoneY)
      ? clamp(rawGateZoneY, 2, height - 2)
      : undefined;

  return {
    version: STAGE_BLUEPRINT_VERSION,
    id,
    name,
    orientation,
    width,
    height,
    spawnZones,
    finishGates,
    ...(conveyorSpeed !== undefined ? { conveyorSpeed } : {}),
    ...(finishLineX !== undefined ? { finishLineX } : {}),
    ...(gateZoneY !== undefined ? { gateZoneY } : {}),
    staticObstacles,
    spinners,
    pistons,
    boostPads,
    conveyorBelts,
    sawblades,
    windZones,
    closingWalls,
    ...(lavaZones.length > 0 ? { lavaZones } : {}),
    ...(blackHoles.length > 0 ? { blackHoles } : {}),
    ...(laserBeams.length > 0 ? { laserBeams } : {}),
    ...(suddenDeathGates.length > 0 ? { suddenDeathGates } : {}),
    ...(stageRules !== undefined ? { stageRules } : {}),
  };
}

/** Deep-clones a `StageBlueprint` via pure structural copy (bit-exact; zero float re-normalization). */
export function cloneStageBlueprint(bp: StageBlueprint): StageBlueprint {
  const clonedRules: StageGlobalRulesSpec | undefined = bp.stageRules
    ? {
        ...(bp.stageRules.infection ? { infection: { ...bp.stageRules.infection } } : {}),
        ...(bp.stageRules.sizeGrowth ? { sizeGrowth: { ...bp.stageRules.sizeGrowth } } : {}),
        ...(bp.stageRules.gravityFlip ? { gravityFlip: { ...bp.stageRules.gravityFlip } } : {}),
      }
    : undefined;

  return {
    version: bp.version,
    id: bp.id,
    name: bp.name,
    orientation: bp.orientation,
    width: bp.width,
    height: bp.height,
    spawnZones: bp.spawnZones.map((z) => ({ ...z })),
    finishGates: bp.finishGates.map((fg) => ({ ...fg })),
    ...(bp.conveyorSpeed !== undefined ? { conveyorSpeed: bp.conveyorSpeed } : {}),
    ...(bp.finishLineX !== undefined ? { finishLineX: bp.finishLineX } : {}),
    ...(bp.gateZoneY !== undefined ? { gateZoneY: bp.gateZoneY } : {}),
    staticObstacles: bp.staticObstacles.map((st) => ({
      ...st,
      points: st.points.map((p) => ({ x: p.x, y: p.y })),
    })),
    spinners: bp.spinners.map((sp) => ({ ...sp })),
    pistons: bp.pistons.map((ps) => ({ ...ps })),
    boostPads: bp.boostPads.map((b) => ({ ...b })),
    conveyorBelts: bp.conveyorBelts.map((cb) => ({ ...cb })),
    sawblades: bp.sawblades.map((sb) => ({ ...sb })),
    windZones: bp.windZones.map((wz) => ({ ...wz })),
    closingWalls: bp.closingWalls.map((cw) => ({ ...cw })),
    ...(bp.lavaZones && bp.lavaZones.length > 0
      ? { lavaZones: bp.lavaZones.map((lz) => ({ ...lz })) }
      : {}),
    ...(bp.blackHoles && bp.blackHoles.length > 0
      ? { blackHoles: bp.blackHoles.map((bh) => ({ ...bh })) }
      : {}),
    ...(bp.laserBeams && bp.laserBeams.length > 0
      ? { laserBeams: bp.laserBeams.map((lb) => ({ ...lb })) }
      : {}),
    ...(bp.suddenDeathGates && bp.suddenDeathGates.length > 0
      ? { suddenDeathGates: bp.suddenDeathGates.map((sdg) => ({ ...sdg })) }
      : {}),
    ...(clonedRules && Object.keys(clonedRules).length > 0 ? { stageRules: clonedRules } : {}),
  };
}

/** Serializes a sanitized `StageBlueprint` to pretty JSON. */
export function serializeStageBlueprint(bp: StageBlueprint): string {
  const clean = sanitizeStageBlueprint(bp);
  if (!clean) {
    throw new Error('StageBlueprint: cannot serialize invalid blueprint');
  }
  return JSON.stringify(clean, null, 2);
}

/** Parses and sanitizes a JSON string into a validated `StageBlueprint`. */
export function deserializeStageBlueprint(json: string): StageBlueprintParseResult {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return { ok: false, error: 'Invalid JSON syntax in stage blueprint.' };
  }
  if (!isRecord(raw)) {
    return { ok: false, error: 'Stage blueprint root must be a JSON object.' };
  }
  if (
    raw['version'] !== STAGE_BLUEPRINT_VERSION &&
    !SUPPORTED_STAGE_BLUEPRINT_VERSIONS.includes(raw['version'] as number)
  ) {
    return {
      ok: false,
      error: `Unsupported stage blueprint version: ${String(raw['version'])}. Expected ${SUPPORTED_STAGE_BLUEPRINT_VERSIONS.join(' or ')}.`,
    };
  }
  const blueprint = sanitizeStageBlueprint(raw);
  if (!blueprint) {
    return { ok: false, error: 'Failed to sanitize stage blueprint.' };
  }
  return { ok: true, blueprint };
}
