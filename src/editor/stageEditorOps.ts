/**
 * Pure Headless Stage Editor Operations & Zero-WASM Preview Builder.
 * Zero DOM, React, PixiJS, Zustand, Rapier WASM, Math.random, or Date.now.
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
  STAGE_LIMITS,
  clamp,
  getPistonLocalDims,
} from '../engine/constants';
import { copyScheduleFields } from '../engine/ObjectSchedule';
import type {
  Arena,
  ArenaOrientation,
  BlackHoleObstacle,
  BoostPadObstacle,
  Bounds,
  ClosingWallObstacle,
  ConveyorBeltObstacle,
  HazardRenderState,
  KinematicObstacle,
  LaserBeamObstacle,
  LavaZoneDirection,
  LavaZoneMode,
  LavaZoneObstacle,
  PistonObstacle,
  SawbladeObstacle,
  ScheduledFields,
  SimulationView,
  SpawnZoneBounds,
  StageFinishGate,
  StaticObstacleShape,
  SuddenDeathGateObstacle,
  Vec2,
  WindZoneObstacle,
} from '../engine/types';
import { TRACK_CONSTANTS as P } from '../obstacles/ObstaclePresets';
import { computePistonPhase01, evalCrusherProfile } from '../obstacles/ProceduralTrackGen';
import { pointToSegmentDistance } from '../rules/LaserSweeperRule';
import {
  canonicalizeConveyorOrientation,
  cloneStageBlueprint,
  sanitizeStageBlueprint,
  type BlackHoleSpec,
  type LaserBeamSpec,
  type LavaZoneSpec,
  type StageBlueprint,
  type StageClosingWallBlueprint,
  type StageGlobalRulesSpec,
  type StagePistonBlueprint,
  type StageSawbladeBlueprint,
  type StageSpinnerBlueprint,
  type StageWindZoneBlueprint,
  type SuddenDeathGateSpec,
} from '../obstacles/StageBlueprint';
import { clipFiniteLaserRay } from '../obstacles/StageHazards';

export type StageObjectKind =
  | 'wall'
  | 'ramp'
  | 'bumper'
  | 'spinner'
  | 'piston'
  | 'conveyorBelt'
  | 'boostPad'
  | 'sawblade'
  | 'windZone'
  | 'closingWall'
  | 'lavaZone'
  | 'blackHole'
  | 'laserBeam'
  | 'suddenDeathGate'
  | 'spawnZone'
  | 'finishGate';

export type EditorSnapStep = 0 | 0.5 | 1.0;

export interface StageSelectionRef {
  readonly kind: StageObjectKind;
  readonly id: number;
}

export interface StageObjectSummary {
  readonly kind: StageObjectKind;
  readonly id: number;
  readonly label: string;
  readonly x: number;
  readonly y: number;
}

export interface StageObjectGeometry {
  readonly kind: StageObjectKind;
  readonly id: number;
  readonly x: number;
  readonly y: number;
  /** Local X extent (aligned with `angle`) in world meters. */
  readonly width: number;
  /** Local Y extent (perpendicular to `angle`) in world meters. */
  readonly height: number;
  /** Radius in world meters for circular kinds (`bumper`, `spinner`, `sawblade`), else `null`. */
  readonly radius: number | null;
  /** Orientation angle in radians. */
  readonly angle: number;
  readonly rotatable: boolean;
  readonly isCircular: boolean;
  /** Optional directional vector guide (Piston stroke, Sawblade rail, Wind flow, Closing Wall advance). */
  readonly guideVector?: {
    readonly fromX: number;
    readonly fromY: number;
    readonly toX: number;
    readonly toY: number;
    readonly color: string;
  };
}

export interface StageObjectMutationResult {
  readonly blueprint: StageBlueprint;
  readonly selected: StageSelectionRef | null;
}

export const STAGE_OBJECT_LABELS: Readonly<Record<StageObjectKind, string>> = {
  wall: 'Wall',
  ramp: 'Ramp',
  bumper: 'Bumper',
  spinner: 'Spinner',
  piston: 'Crush Piston',
  conveyorBelt: 'Conveyor Belt',
  boostPad: 'Boost Pad',
  sawblade: 'Sawblade',
  windZone: 'Wind Jet',
  closingWall: 'Closing Wall',
  lavaZone: 'Lava Zone',
  blackHole: 'Black Hole',
  laserBeam: 'Laser Sweeper',
  suddenDeathGate: 'Sudden Death Gate',
  spawnZone: 'Spawn Zone',
  finishGate: 'Finish Gate',
};

const EMPTY_HAZARDS: HazardRenderState = {
  lavaActive: false,
  lavaDirection: 'bottom',
  lavaFront: null,
  lavaY: null,
  lavaStage: 0,
  bannerText: null,
  suddenDeathGate: null,
  blackHole: null,
  gravityFlip: null,
  laserSweeper: null,
};

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function cleanZero(v: number): number {
  return Math.abs(v) < 1e-9 ? 0 : v;
}

function rotateVec(x: number, y: number, a: number): Vec2 {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return { x: x * c - y * s, y: x * s + y * c };
}

export function makeBoxPoints(
  cx: number,
  cy: number,
  width: number,
  height: number,
  angle: number,
): Vec2[] {
  const hw = width * 0.5;
  const hh = height * 0.5;
  return [
    [-hw, -hh],
    [hw, -hh],
    [hw, hh],
    [-hw, hh],
  ].map(([lx, ly]) => {
    const p = rotateVec(lx as number, ly as number, angle);
    return { x: round2(cx + p.x), y: round2(cy + p.y) };
  });
}

/**
 * Resolves a crusher piston's opposing crush surface (`anvilPos`) as the axis projection of the
 * FIRST solid surface ahead of the head: static walls / ramps / basins / funnels / splitters /
 * pegs and conveyor belt decks whose silhouette overlaps the head's transverse span. Falls back
 * to the arena-boundary projection when no obstacle sits fully ahead of the head's rest position.
 */
function computeCrushAnvilPos(
  bp: StageBlueprint,
  originX: number,
  originY: number,
  axisX: number,
  axisY: number,
  depthM: number,
  spanM: number,
): number {
  const originT = originX * axisX + originY * axisY;
  let boundaryT = Number.POSITIVE_INFINITY;
  if (axisX > 1e-5) boundaryT = Math.min(boundaryT, (bp.width - originX) / axisX);
  else if (axisX < -1e-5) boundaryT = Math.min(boundaryT, (0 - originX) / axisX);
  if (axisY > 1e-5) boundaryT = Math.min(boundaryT, (bp.height - originY) / axisY);
  else if (axisY < -1e-5) boundaryT = Math.min(boundaryT, (0 - originY) / axisY);
  if (!Number.isFinite(boundaryT)) return round2(originT + depthM * 0.5);
  boundaryT = Math.max(0, originT + boundaryT); // arena-boundary projection in absolute axis coords

  const minAnvilT = originT + depthM * 0.5 + 0.15;
  const headSMin = -originX * axisY + originY * axisX - spanM * 0.5;
  const headSMax = -originX * axisY + originY * axisX + spanM * 0.5;
  const bandEps = 0.02;

  let bestT = boundaryT;
  const considerPolygon = (points: readonly Vec2[]): void => {
    if (points.length < 2) return;
    let contactT = Number.POSITIVE_INFINITY;
    for (let i = 0; i < points.length; i++) {
      const p = points[i] as Vec2;
      const q = points[(i + 1) % points.length] as Vec2;
      const sp = -p.x * axisY + p.y * axisX;
      const sq = -q.x * axisY + q.y * axisX;
      const segLo = Math.min(sp, sq);
      const segHi = Math.max(sp, sq);
      const bandHit = segHi >= headSMin - bandEps && segLo <= headSMax + bandEps;
      if (bandHit) {
        const tp = p.x * axisX + p.y * axisY;
        const tq = q.x * axisX + q.y * axisY;
        // First-hit surface along +axis = minimum projection of the edge inside the head band
        const tAt = (s: number): number => {
          if (Math.abs(sq - sp) < 1e-9) return Math.min(tp, tq);
          const u = (s - sp) / (sq - sp);
          return tp + (tq - tp) * u;
        };
        const clipLo = Math.max(segLo, headSMin - bandEps);
        const clipHi = Math.min(segHi, headSMax + bandEps);
        const tEdge = Math.min(tAt(clipLo), tAt(clipHi));
        if (tEdge < contactT) contactT = tEdge;
      }
      const ps = -p.x * axisY + p.y * axisX;
      if (ps >= headSMin - bandEps && ps <= headSMax + bandEps) {
        const tP = p.x * axisX + p.y * axisY;
        if (tP < contactT) contactT = tP;
      }
    }
    if (!Number.isFinite(contactT)) return;
    if (contactT < minAnvilT || contactT > boundaryT) return;
    if (contactT < bestT) bestT = contactT;
  };

  for (const st of bp.staticObstacles) considerPolygon(st.points);
  for (const cb of bp.conveyorBelts) {
    considerPolygon(makeBoxPoints(cb.x, cb.y, cb.width, cb.height, cb.angle));
  }

  return round2(bestT);
}

/**
 * Recomputes a piston's opposing crush surface (`anvilPos`) against the solids ahead of its head
 * and clamps `travel` for crushers so the ram stops exactly at that surface instead of bulldozing
 * through to the arena boundary. Sine-profile pistons keep their authored travel untouched.
 */
function resolvePistonCrush(
  bp: StageBlueprint,
  ps: StagePistonBlueprint,
): Pick<StagePistonBlueprint, 'travel' | 'anvilY' | 'anvilPos'> {
  const dims = getPistonLocalDims(ps);
  const ax = Number.isFinite(ps.axisX) ? ps.axisX : 0;
  const ay = Number.isFinite(ps.axisY) ? ps.axisY : 1;
  const anvilPos = computeCrushAnvilPos(bp, ps.originX, ps.originY, ax, ay, dims.depth, dims.span);
  const crushOn = ps.crushEnabled ?? ps.crushesOrbs;
  const originProj = ps.originX * ax + ps.originY * ay;
  const travel = crushOn
    ? round2(clamp(ps.travel, 0.5, Math.max(0.5, anvilPos - originProj - dims.depth * 0.5)))
    : ps.travel;
  return {
    travel,
    anvilY: round2(ps.originY + ay * travel + dims.depth * 0.5),
    anvilPos,
  };
}

export function makeCirclePoints(cx: number, cy: number, radius: number, segments = 12): Vec2[] {
  const pts: Vec2[] = [];
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    pts.push({
      x: round2(cx + Math.cos(a) * radius),
      y: round2(cy + Math.sin(a) * radius),
    });
  }
  return pts;
}

/** Snaps a world-meter scalar to `0`, `0.5`, or `1.0` meter increments. */
export function snapValue(val: number, stepM: EditorSnapStep): number {
  if (!Number.isFinite(val)) return 0;
  if (stepM <= 0) return round2(val);
  return round2(Math.round(val / stepM) * stepM);
}

/** Maps a `StaticObstacleShape['kind']` to its editor `StageObjectKind`. */
function staticKindToEditorKind(kind: StaticObstacleShape['kind']): 'wall' | 'ramp' | 'bumper' {
  if (kind === 'peg') return 'bumper';
  if (kind === 'ramp' || kind === 'funnel' || kind === 'splitter') return 'ramp';
  return 'wall';
}

/** Extracts center, local width/height, radius, and orientation angle from any convex static polygon. */
function analyzeStaticPolygon(shape: StaticObstacleShape): {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly radius: number;
  readonly angle: number;
} {
  const pts = shape.points;
  let sx = 0;
  let sy = 0;
  for (const p of pts) {
    sx += p.x;
    sy += p.y;
  }
  const n = Math.max(1, pts.length);
  const cx = sx / n;
  const cy = sy / n;

  if (shape.kind === 'peg') {
    let maxR = 0.4;
    for (const p of pts) {
      const d = Math.hypot(p.x - cx, p.y - cy);
      if (d > maxR) maxR = d;
    }
    const r = round2(maxR);
    return { x: round2(cx), y: round2(cy), width: r * 2, height: r * 2, radius: r, angle: 0 };
  }

  // Oriented 4-corner box (standard walls & ramps)
  if (pts.length === 4) {
    const p0 = pts[0] as Vec2;
    const p1 = pts[1] as Vec2;
    const p2 = pts[2] as Vec2;
    const w = Math.max(0.4, Math.hypot(p1.x - p0.x, p1.y - p0.y));
    const h = Math.max(0.4, Math.hypot(p2.x - p1.x, p2.y - p1.y));
    const angle = cleanZero(Math.atan2(p1.y - p0.y, p1.x - p0.x));
    return {
      x: round2(cx),
      y: round2(cy),
      width: round2(w),
      height: round2(h),
      radius: round2(Math.max(w, h) * 0.5),
      angle,
    };
  }

  // Generic polygon fallback (e.g., triangular splitter from cloned preset)
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  const w = Math.max(0.5, maxX - minX);
  const h = Math.max(0.5, maxY - minY);
  return {
    x: round2(cx),
    y: round2(cy),
    width: round2(w),
    height: round2(h),
    radius: round2(Math.max(w, h) * 0.5),
    angle: 0,
  };
}

/** Returns strictly monotonically unique next integer ID across all blueprint arrays. */
export function nextStageObjectId(bp: StageBlueprint): number {
  let maxId = 0;
  const scan = (arr: readonly { readonly id: number }[]): void => {
    for (let i = 0; i < arr.length; i++) {
      const id = arr[i]?.id ?? 0;
      if (id > maxId) maxId = id;
    }
  };
  scan(bp.staticObstacles);
  scan(bp.spinners);
  scan(bp.pistons);
  scan(bp.boostPads);
  scan(bp.conveyorBelts);
  scan(bp.sawblades);
  scan(bp.windZones);
  scan(bp.closingWalls);
  if (bp.lavaZones) scan(bp.lavaZones);
  if (bp.blackHoles) scan(bp.blackHoles);
  if (bp.laserBeams) scan(bp.laserBeams);
  if (bp.suddenDeathGates) scan(bp.suddenDeathGates);
  scan(bp.finishGates);
  return maxId + 1;
}

/**
 * Clean starter arena blueprint ready for immediate `▶ TEST RUN` testing:
 * - Horizontal: `80m × 24m` with 1 Spawn Zone, 1 Finish Gate, angled Conveyor Belt, and Crush Piston.
 * - Vertical: `32m × 56m` with 1 Spawn Zone, 1 Finish Gate, angled Ramp, and Turbine Spinner.
 */
export function createStarterStageBlueprint(orientation: ArenaOrientation): StageBlueprint {
  if (orientation === 'horizontal') {
    const raw: StageBlueprint = {
      version: STAGE_BLUEPRINT_VERSION,
      id: 'custom-horizontal-starter',
      name: 'Custom Horizontal Stage',
      orientation: 'horizontal',
      width: 80,
      height: 24,
      spawnZones: [{ minX: 2, minY: 4, maxX: 11, maxY: 14 }],
      finishGates: [{ id: 1, x: 74, y: 12, width: 3, height: 18, angle: 0, label: 'FINISH' }],
      conveyorSpeed: 0,
      finishLineX: null,
      gateZoneY: 12,
      staticObstacles: [
        {
          id: 2,
          kind: 'ramp',
          points: makeBoxPoints(9, 17.5, 14, 0.9, 0.22),
        },
      ],
      spinners: [],
      pistons: [
        {
          id: 3,
          originX: 44,
          originY: 4.5,
          width: 4.0,
          height: 3.2,
          axisX: 0,
          axisY: 1,
          travel: 15.8,
          speedRadPerSec: 1.8,
          phaseOffset: 0.4,
          restitution: 0.35,
          motionProfile: 'crusher',
          crushesOrbs: true,
          crushEnabled: true,
          anvilY: 24,
          anvilPos: 24,
        },
      ],
      boostPads: [],
      conveyorBelts: [
        {
          id: 4,
          kind: 'conveyorBelt',
          x: 28,
          y: 20.5,
          width: 24,
          height: 1.1,
          dirX: 1,
          dirY: 0,
          angle: 0,
          speed: 7.5,
        },
      ],
      sawblades: [],
      windZones: [],
      closingWalls: [],
    };
    return sanitizeStageBlueprint(raw) as StageBlueprint;
  }

  const raw: StageBlueprint = {
    version: STAGE_BLUEPRINT_VERSION,
    id: 'custom-vertical-starter',
    name: 'Custom Vertical Stage',
    orientation: 'vertical',
    width: 32,
    height: 56,
    spawnZones: [{ minX: 4, minY: 2, maxX: 28, maxY: 9 }],
    finishGates: [{ id: 1, x: 16, y: 51, width: 22, height: 3, angle: 0, label: 'FINISH' }],
    conveyorSpeed: 0,
    finishLineX: null,
    gateZoneY: 28,
    staticObstacles: [
      {
        id: 2,
        kind: 'ramp',
        points: makeBoxPoints(11, 20, 18, 0.9, 0.28),
      },
    ],
    spinners: [
      {
        id: 3,
        centerX: 21,
        centerY: 32,
        radius: 3.2,
        omega: -2.0,
        blades: 3,
        phase: 0.3,
      },
    ],
    pistons: [],
    boostPads: [],
    conveyorBelts: [],
    sawblades: [],
    windZones: [],
    closingWalls: [],
  };
  return sanitizeStageBlueprint(raw) as StageBlueprint;
}

/**
 * Creates a sensible, bounds-clamped default object for any of the 12 palette kinds
 * and returns the updated immutable `StageBlueprint` + new `StageSelectionRef`.
 */
export function addStageObject(
  bp: StageBlueprint,
  kind: StageObjectKind,
  rawX: number,
  rawY: number,
  snapStepM: EditorSnapStep = 0,
): StageObjectMutationResult {
  const next = cloneStageBlueprint(bp);
  const id = nextStageObjectId(next);
  const cx = clamp(snapValue(rawX, snapStepM), 1.5, next.width - 1.5);
  const cy = clamp(snapValue(rawY, snapStepM), 1.5, next.height - 1.5);

  switch (kind) {
    case 'wall': {
      if (next.staticObstacles.length >= STAGE_LIMITS.maxStatics) {
        return { blueprint: next, selected: null };
      }
      const w = 8;
      const h = 1.2;
      const shape: StaticObstacleShape = {
        id,
        kind: 'wall',
        points: makeBoxPoints(cx, cy, w, h, 0),
      };
      return {
        blueprint: { ...next, staticObstacles: [...next.staticObstacles, shape] },
        selected: { kind: 'wall', id },
      };
    }

    case 'ramp': {
      if (next.staticObstacles.length >= STAGE_LIMITS.maxStatics) {
        return { blueprint: next, selected: null };
      }
      const shape: StaticObstacleShape = {
        id,
        kind: 'ramp',
        points: makeBoxPoints(cx, cy, 10, 0.9, 0.26),
      };
      return {
        blueprint: { ...next, staticObstacles: [...next.staticObstacles, shape] },
        selected: { kind: 'ramp', id },
      };
    }

    case 'bumper': {
      if (next.staticObstacles.length >= STAGE_LIMITS.maxStatics) {
        return { blueprint: next, selected: null };
      }
      const shape: StaticObstacleShape = {
        id,
        kind: 'peg',
        points: makeCirclePoints(cx, cy, 1.2, 12),
      };
      return {
        blueprint: { ...next, staticObstacles: [...next.staticObstacles, shape] },
        selected: { kind: 'bumper', id },
      };
    }

    case 'spinner': {
      if (next.spinners.length >= STAGE_LIMITS.maxSpinners) {
        return { blueprint: next, selected: null };
      }
      const sp: StageSpinnerBlueprint = {
        id,
        centerX: cx,
        centerY: cy,
        radius: 3.0,
        omega: 2.0,
        blades: 3,
        phase: 0,
      };
      return {
        blueprint: { ...next, spinners: [...next.spinners, sp] },
        selected: { kind: 'spinner', id },
      };
    }

    case 'piston': {
      if (next.pistons.length >= STAGE_LIMITS.maxPistons) {
        return { blueprint: next, selected: null };
      }
      const isHoriz = next.orientation === 'horizontal';
      const axisX = isHoriz ? 0 : 1;
      const axisY = isHoriz ? 1 : 0;
      const width = isHoriz ? 3.2 : 2.8;
      const height = isHoriz ? 2.8 : 3.2;
      const rawTravel = isHoriz
        ? round2(clamp(next.height - cy - height * 0.5 - 0.5, 2, 16))
        : round2(clamp(next.width - cx - width * 0.5 - 0.5, 2, 14));
      const draft: StagePistonBlueprint = {
        id,
        originX: cx,
        originY: cy,
        width,
        height,
        axisX,
        axisY,
        travel: rawTravel,
        speedRadPerSec: 1.8,
        phaseOffset: 0,
        restitution: 0.35,
        motionProfile: 'crusher',
        crushesOrbs: true,
        crushEnabled: true,
      };
      const ps: StagePistonBlueprint = { ...draft, ...resolvePistonCrush(next, draft) };
      return {
        blueprint: { ...next, pistons: [...next.pistons, ps] },
        selected: { kind: 'piston', id },
      };
    }

    case 'conveyorBelt': {
      if (next.conveyorBelts.length >= STAGE_LIMITS.maxConveyorBelts) {
        return { blueprint: next, selected: null };
      }
      const canon = canonicalizeConveyorOrientation(1, 0, 7.0);
      const cb: ConveyorBeltObstacle = {
        id,
        kind: 'conveyorBelt',
        x: cx,
        y: cy,
        width: 12,
        height: 1.0,
        dirX: canon.dirX,
        dirY: canon.dirY,
        angle: canon.angle,
        speed: canon.speed,
      };
      return {
        blueprint: { ...next, conveyorBelts: [...next.conveyorBelts, cb] },
        selected: { kind: 'conveyorBelt', id },
      };
    }

    case 'boostPad': {
      if (next.boostPads.length >= STAGE_LIMITS.maxBoostPads) {
        return { blueprint: next, selected: null };
      }
      const pad: BoostPadObstacle = {
        id,
        kind: 'boostPad',
        x: cx,
        y: cy,
        width: 4.0,
        height: 1.6,
        dirX: 1,
        dirY: 0,
        angle: 0,
        boostSpeed: 18,
        cooldownTicks: 18,
      };
      return {
        blueprint: { ...next, boostPads: [...next.boostPads, pad] },
        selected: { kind: 'boostPad', id },
      };
    }

    case 'sawblade': {
      if (next.sawblades.length >= MAX_SAWBLADES) {
        return { blueprint: next, selected: null };
      }
      const isHoriz = next.orientation === 'horizontal';
      const sb: StageSawbladeBlueprint = {
        id,
        originX: cx,
        originY: cy,
        axisX: isHoriz ? 0 : 1,
        axisY: isHoriz ? 1 : 0,
        travel: 6.0,
        patrolSpeed: 1.6,
        phaseOffset: 0,
        radius: 1.0,
        spinRadPerSec: 14,
      };
      return {
        blueprint: { ...next, sawblades: [...next.sawblades, sb] },
        selected: { kind: 'sawblade', id },
      };
    }

    case 'windZone': {
      if (next.windZones.length >= MAX_WIND_ZONES) {
        return { blueprint: next, selected: null };
      }
      const wz: StageWindZoneBlueprint = {
        id,
        x: cx,
        y: cy,
        width: 9,
        height: 4,
        dirX: 1,
        dirY: 0,
        angle: 0,
        accel: 18,
        pulseIntervalSec: 0,
        dutyCycle: 1,
        phaseOffset: 0,
      };
      return {
        blueprint: { ...next, windZones: [...next.windZones, wz] },
        selected: { kind: 'windZone', id },
      };
    }

    case 'closingWall': {
      if (next.closingWalls.length >= MAX_CLOSING_WALLS) {
        return { blueprint: next, selected: null };
      }
      // Snap automatically to the nearest arena edge facing inward
      const dLeft = cx;
      const dRight = next.width - cx;
      const dTop = cy;
      const dBot = next.height - cy;
      const minD = Math.min(dLeft, dRight, dTop, dBot);
      const thick = 1.6;
      let cw: StageClosingWallBlueprint;
      if (minD === dLeft) {
        cw = {
          id,
          originX: thick * 0.5,
          originY: next.height * 0.5,
          width: thick,
          height: next.height,
          axisX: 1,
          axisY: 0,
          maxTravel: round2(next.width * 0.4),
          closeSpeed: 1.2,
          lethalOnTouch: false,
          onsetTime: 5,
        };
      } else if (minD === dRight) {
        cw = {
          id,
          originX: round2(next.width - thick * 0.5),
          originY: next.height * 0.5,
          width: thick,
          height: next.height,
          axisX: -1,
          axisY: 0,
          maxTravel: round2(next.width * 0.4),
          closeSpeed: 1.2,
          lethalOnTouch: false,
          onsetTime: 5,
        };
      } else if (minD === dTop) {
        cw = {
          id,
          originX: next.width * 0.5,
          originY: thick * 0.5,
          width: next.width,
          height: thick,
          axisX: 0,
          axisY: 1,
          maxTravel: round2(next.height * 0.4),
          closeSpeed: 1.2,
          lethalOnTouch: false,
          onsetTime: 5,
        };
      } else {
        cw = {
          id,
          originX: next.width * 0.5,
          originY: round2(next.height - thick * 0.5),
          width: next.width,
          height: thick,
          axisX: 0,
          axisY: -1,
          maxTravel: round2(next.height * 0.4),
          closeSpeed: 1.2,
          lethalOnTouch: false,
          onsetTime: 5,
        };
      }
      return {
        blueprint: { ...next, closingWalls: [...next.closingWalls, cw] },
        selected: { kind: 'closingWall', id },
      };
    }

    case 'spawnZone': {
      if (next.spawnZones.length >= STAGE_LIMITS.maxSpawnZones) {
        return { blueprint: next, selected: null };
      }
      const halfW = 4;
      const halfH = 3;
      const minX = round2(clamp(cx - halfW, 0.5, next.width - 2.5));
      const maxX = round2(clamp(minX + halfW * 2, minX + 2, next.width - 0.5));
      const minY = round2(clamp(cy - halfH, 0.5, next.height - 2.5));
      const maxY = round2(clamp(minY + halfH * 2, minY + 2, next.height - 0.5));
      const nextZones = [...next.spawnZones, { minX, minY, maxX, maxY }];
      return {
        blueprint: { ...next, spawnZones: nextZones },
        selected: { kind: 'spawnZone', id: nextZones.length },
      };
    }

    case 'finishGate': {
      if (next.finishGates.length >= STAGE_LIMITS.maxFinishGates) {
        return { blueprint: next, selected: null };
      }
      const isHoriz = next.orientation === 'horizontal';
      const fg: StageFinishGate = {
        id,
        x: cx,
        y: cy,
        width: isHoriz ? 3 : 16,
        height: isHoriz ? 14 : 3,
        angle: 0,
        label: 'FINISH',
      };
      return {
        blueprint: { ...next, finishGates: [...next.finishGates, fg] },
        selected: { kind: 'finishGate', id },
      };
    }

    case 'lavaZone': {
      const cur = next.lavaZones ?? [];
      if (cur.length >= MAX_LAVA_ZONES) {
        return { blueprint: next, selected: null };
      }
      const lz: LavaZoneSpec = {
        id,
        x: cx,
        y: cy,
        width: 12,
        height: 3.5,
        mode: 'static',
      };
      return {
        blueprint: { ...next, lavaZones: [...cur, lz] },
        selected: { kind: 'lavaZone', id },
      };
    }

    case 'blackHole': {
      const cur = next.blackHoles ?? [];
      if (cur.length >= MAX_BLACK_HOLES) {
        return { blueprint: next, selected: null };
      }
      const bh: BlackHoleSpec = {
        id,
        centerX: cx,
        centerY: cy,
        pullRadius: 6.0,
        killRadius: 0.9,
        strength: 1.8,
        onsetTime: 0,
      };
      return {
        blueprint: { ...next, blackHoles: [...cur, bh] },
        selected: { kind: 'blackHole', id },
      };
    }

    case 'laserBeam': {
      const cur = next.laserBeams ?? [];
      if (cur.length >= MAX_LASER_BEAMS) {
        return { blueprint: next, selected: null };
      }
      const isHoriz = next.orientation === 'horizontal';
      const lb: LaserBeamSpec = {
        id,
        originX: cx,
        originY: cy,
        angle: isHoriz ? round2(Math.PI * 0.5) : 0,
        length: isHoriz ? Math.min(22, next.height) : Math.min(24, next.width),
        sweepAngle: 0.55,
        sweepSpeed: 1.4,
        onsetTime: 0,
      };
      return {
        blueprint: { ...next, laserBeams: [...cur, lb] },
        selected: { kind: 'laserBeam', id },
      };
    }

    case 'suddenDeathGate': {
      const cur = next.suddenDeathGates ?? [];
      if (cur.length >= MAX_SUDDEN_DEATH_GATES) {
        return { blueprint: next, selected: null };
      }
      const isHoriz = next.orientation === 'horizontal';
      const sdg: SuddenDeathGateSpec = {
        id,
        x: cx,
        y: cy,
        width: isHoriz ? Math.min(18, next.height - 2) : Math.min(18, next.width - 2),
        height: 1.8,
        angle: isHoriz ? round2(Math.PI * 0.5) : 0,
        onsetTime: 15,
        closeDuration: 10,
      };
      return {
        blueprint: { ...next, suddenDeathGates: [...cur, sdg] },
        selected: { kind: 'suddenDeathGate', id },
      };
    }
  }
}

/** Alias matching spec naming — returns the created object blueprint + selection ref cleanly. */
export const createDefaultStageObject = addStageObject;

/** Returns exact local/world geometry for any selected object (shared by Inspector & SVG Overlay). */
export function getStageObjectGeometry(
  bp: StageBlueprint,
  ref: StageSelectionRef,
): StageObjectGeometry | null {
  switch (ref.kind) {
    case 'wall':
    case 'ramp':
    case 'bumper': {
      const st = bp.staticObstacles.find((o) => o.id === ref.id);
      if (!st) return null;
      const g = analyzeStaticPolygon(st);
      const isBumper = st.kind === 'peg';
      return {
        kind: staticKindToEditorKind(st.kind),
        id: st.id,
        x: g.x,
        y: g.y,
        width: g.width,
        height: g.height,
        radius: isBumper ? g.radius : null,
        angle: g.angle,
        rotatable: !isBumper,
        isCircular: isBumper,
      };
    }

    case 'spinner': {
      const sp = bp.spinners.find((o) => o.id === ref.id);
      if (!sp) return null;
      return {
        kind: 'spinner',
        id: sp.id,
        x: sp.centerX,
        y: sp.centerY,
        width: sp.radius * 2,
        height: sp.radius * 2,
        radius: sp.radius,
        angle: sp.phase,
        rotatable: true,
        isCircular: true,
      };
    }

    case 'piston': {
      const ps = bp.pistons.find((o) => o.id === ref.id);
      if (!ps) return null;
      const dims = getPistonLocalDims(ps);
      return {
        kind: 'piston',
        id: ps.id,
        x: ps.originX,
        y: ps.originY,
        width: dims.depth,
        height: dims.span,
        radius: null,
        angle: dims.angle,
        rotatable: true,
        isCircular: false,
        guideVector: {
          fromX: ps.originX,
          fromY: ps.originY,
          toX: ps.originX + ps.axisX * ps.travel,
          toY: ps.originY + ps.axisY * ps.travel,
          color: '#f59e0b',
        },
      };
    }

    case 'conveyorBelt': {
      const cb = bp.conveyorBelts.find((o) => o.id === ref.id);
      if (!cb) return null;
      const dirSign = cb.speed < 0 ? -1 : 1;
      const arrowLen = Math.min(cb.width * 0.4, 5);
      return {
        kind: 'conveyorBelt',
        id: cb.id,
        x: cb.x,
        y: cb.y,
        width: cb.width,
        height: cb.height,
        radius: null,
        angle: cb.angle,
        rotatable: true,
        isCircular: false,
        guideVector: {
          fromX: cb.x,
          fromY: cb.y,
          toX: cb.x + cb.dirX * dirSign * arrowLen,
          toY: cb.y + cb.dirY * dirSign * arrowLen,
          color: '#22d3ee',
        },
      };
    }

    case 'boostPad': {
      const pad = bp.boostPads.find((o) => o.id === ref.id);
      if (!pad) return null;
      return {
        kind: 'boostPad',
        id: pad.id,
        x: pad.x,
        y: pad.y,
        width: pad.width,
        height: pad.height,
        radius: null,
        angle: pad.angle,
        rotatable: true,
        isCircular: false,
        guideVector: {
          fromX: pad.x,
          fromY: pad.y,
          toX: pad.x + pad.dirX * (pad.width * 0.5 + 2.5),
          toY: pad.y + pad.dirY * (pad.width * 0.5 + 2.5),
          color: '#10b981',
        },
      };
    }

    case 'sawblade': {
      const sb = bp.sawblades.find((o) => o.id === ref.id);
      if (!sb) return null;
      const angle = sb.travel > 1e-4 ? Math.atan2(sb.axisY, sb.axisX) : 0;
      return {
        kind: 'sawblade',
        id: sb.id,
        x: sb.originX,
        y: sb.originY,
        width: sb.radius * 2,
        height: sb.radius * 2,
        radius: sb.radius,
        angle,
        rotatable: true,
        isCircular: true,
        ...(sb.travel > 0.05
          ? {
              guideVector: {
                fromX: sb.originX,
                fromY: sb.originY,
                toX: sb.originX + sb.axisX * sb.travel,
                toY: sb.originY + sb.axisY * sb.travel,
                color: '#f97316',
              },
            }
          : {}),
      };
    }

    case 'windZone': {
      const wz = bp.windZones.find((o) => o.id === ref.id);
      if (!wz) return null;
      return {
        kind: 'windZone',
        id: wz.id,
        x: wz.x,
        y: wz.y,
        width: wz.width,
        height: wz.height,
        radius: null,
        angle: wz.angle,
        rotatable: true,
        isCircular: false,
        guideVector: {
          fromX: wz.x - wz.dirX * wz.width * 0.45,
          fromY: wz.y - wz.dirY * wz.width * 0.45,
          toX: wz.x + wz.dirX * wz.width * 0.55,
          toY: wz.y + wz.dirY * wz.width * 0.55,
          color: '#38bdf8',
        },
      };
    }

    case 'closingWall': {
      const cw = bp.closingWalls.find((o) => o.id === ref.id);
      if (!cw) return null;
      const isHoriz = Math.abs(cw.axisX) > 0.5;
      const depth = isHoriz ? cw.width : cw.height;
      const span = isHoriz ? cw.height : cw.width;
      const angle = Math.atan2(cw.axisY, cw.axisX);
      return {
        kind: 'closingWall',
        id: cw.id,
        x: cw.originX,
        y: cw.originY,
        width: depth,
        height: span,
        radius: null,
        angle,
        rotatable: true,
        isCircular: false,
        guideVector: {
          fromX: cw.originX,
          fromY: cw.originY,
          toX: cw.originX + cw.axisX * Math.max(2, cw.maxTravel),
          toY: cw.originY + cw.axisY * Math.max(2, cw.maxTravel),
          color: '#f43f5e',
        },
      };
    }

    case 'spawnZone': {
      const z = bp.spawnZones[ref.id - 1];
      if (!z) return null;
      return {
        kind: 'spawnZone',
        id: ref.id,
        x: round2((z.minX + z.maxX) * 0.5),
        y: round2((z.minY + z.maxY) * 0.5),
        width: round2(z.maxX - z.minX),
        height: round2(z.maxY - z.minY),
        radius: null,
        angle: 0,
        rotatable: false,
        isCircular: false,
      };
    }

    case 'finishGate': {
      const fg = bp.finishGates.find((o) => o.id === ref.id);
      if (!fg) return null;
      return {
        kind: 'finishGate',
        id: fg.id,
        x: fg.x,
        y: fg.y,
        width: fg.width,
        height: fg.height,
        radius: null,
        angle: fg.angle,
        rotatable: true,
        isCircular: false,
      };
    }

    case 'lavaZone': {
      const lz = (bp.lavaZones ?? []).find((o) => o.id === ref.id);
      if (!lz) return null;
      const isRising = lz.mode === 'rising';
      const dir = lz.direction ?? 'up';
      const rise = Math.max(2, lz.maxRise ?? 12);
      return {
        kind: 'lavaZone',
        id: lz.id,
        x: lz.x,
        y: lz.y,
        width: lz.width,
        height: lz.height,
        radius: null,
        angle: 0,
        rotatable: false,
        isCircular: false,
        ...(isRising
          ? {
              guideVector: {
                fromX: lz.x,
                fromY: lz.y,
                toX: dir === 'right' ? lz.x + lz.width * 0.5 + rise : lz.x,
                toY: dir === 'up' ? lz.y - lz.height * 0.5 - rise : lz.y,
                color: '#f97316',
              },
            }
          : {}),
      };
    }

    case 'blackHole': {
      const bh = (bp.blackHoles ?? []).find((o) => o.id === ref.id);
      if (!bh) return null;
      return {
        kind: 'blackHole',
        id: bh.id,
        x: bh.centerX,
        y: bh.centerY,
        width: bh.pullRadius * 2,
        height: bh.pullRadius * 2,
        radius: bh.pullRadius,
        angle: 0,
        rotatable: false,
        isCircular: true,
      };
    }

    case 'laserBeam': {
      const lb = (bp.laserBeams ?? []).find((o) => o.id === ref.id);
      if (!lb) return null;
      const dx = Math.cos(lb.angle);
      const dy = Math.sin(lb.angle);
      return {
        kind: 'laserBeam',
        id: lb.id,
        x: lb.originX,
        y: lb.originY,
        width: 1.8,
        height: 1.8,
        radius: null,
        angle: lb.angle,
        rotatable: true,
        isCircular: false,
        guideVector: {
          fromX: lb.originX,
          fromY: lb.originY,
          toX: lb.originX + dx * lb.length,
          toY: lb.originY + dy * lb.length,
          color: '#ef4444',
        },
      };
    }

    case 'suddenDeathGate': {
      const g = (bp.suddenDeathGates ?? []).find((o) => o.id === ref.id);
      if (!g) return null;
      return {
        kind: 'suddenDeathGate',
        id: g.id,
        x: g.x,
        y: g.y,
        width: g.width,
        height: g.height,
        radius: null,
        angle: g.angle,
        rotatable: true,
        isCircular: false,
      };
    }
  }
}

export interface StageObjectPatch {
  readonly x?: number;
  readonly y?: number;
  readonly width?: number;
  readonly height?: number;
  readonly radius?: number;
  readonly angle?: number;
  // Piston
  readonly travel?: number;
  readonly speedRadPerSec?: number;
  readonly phaseOffset?: number;
  readonly crushEnabled?: boolean;
  // Conveyor
  readonly speed?: number;
  // Spinner
  readonly omega?: number;
  readonly blades?: number;
  // Boost Pad
  readonly boostSpeed?: number;
  // Sawblade
  readonly patrolSpeed?: number;
  readonly spinRadPerSec?: number;
  // Wind Jet
  readonly accel?: number;
  readonly pulseIntervalSec?: number;
  // Closing Wall
  readonly maxTravel?: number;
  readonly closeSpeed?: number;
  readonly onsetTime?: number;
  readonly lethalOnTouch?: boolean;
  // Lava Zone
  readonly lavaMode?: LavaZoneMode;
  readonly lavaDirection?: LavaZoneDirection;
  readonly riseSpeed?: number;
  readonly maxRise?: number;
  // Black Hole
  readonly pullRadius?: number;
  readonly killRadius?: number;
  readonly strength?: number;
  // Laser Sweeper
  readonly length?: number;
  readonly sweepAngle?: number;
  readonly sweepSpeed?: number;
  readonly dutyCycle?: number;
  // Sudden Death Gate
  readonly closeDuration?: number;
  // Finish Gate
  readonly label?: string;
  // Schedule / Timing (all kinds; `disappearAtSec: null` = never disappears)
  readonly appearAtSec?: number;
  readonly disappearAtSec?: number | null;
  readonly telegraphSec?: number;
}

/** Mutable schedule update (explicit deletion handled via `clearAppear` + key delete). */
interface ScheduleUpdate {
  clearAppear?: boolean;
  appearAtSec?: number;
  disappearAtSec?: number | null;
  telegraphSec?: number;
}

/**
 * Extracts only the schedule fields present on the patch. `appearAtSec: 0` explicitly CLEARS
 * the schedule (= active from start); `disappearAtSec: null` clears the disappearance deadline.
 */
function schedulePatchFields(patch: StageObjectPatch): ScheduleUpdate {
  const out: ScheduleUpdate = {};
  if (patch.appearAtSec !== undefined) {
    const v = round2(clamp(patch.appearAtSec, 0, OBJECT_SCHEDULE_LIMITS.appearAtSec.max));
    if (v > 0) out.appearAtSec = v;
    else out.clearAppear = true;
  }
  if (patch.disappearAtSec !== undefined) {
    out.disappearAtSec =
      patch.disappearAtSec === null
        ? null
        : round2(clamp(patch.disappearAtSec, 0, OBJECT_SCHEDULE_LIMITS.disappearAtSec.max));
  }
  if (patch.telegraphSec !== undefined) {
    out.telegraphSec = round2(clamp(patch.telegraphSec, 0, OBJECT_SCHEDULE_LIMITS.telegraphSec.max));
  }
  return out;
}

/** Merges a schedule update onto an existing schedulable object (deletes cleared keys). */
function mergeSchedule<T extends ScheduledFields>(cur: T, upd: ScheduleUpdate): T {
  const merged: Record<string, unknown> = { ...(cur as Record<string, unknown>) };
  if (upd.clearAppear) delete merged['appearAtSec'];
  else if (upd.appearAtSec !== undefined) merged['appearAtSec'] = upd.appearAtSec;
  if (upd.disappearAtSec !== undefined) merged['disappearAtSec'] = upd.disappearAtSec;
  if (upd.telegraphSec !== undefined) merged['telegraphSec'] = upd.telegraphSec;
  return merged as T;
}

/**
 * Generic post-pass for `updateStageObject`: merges schedule patch fields onto whichever
 * blueprint list the selection kind belongs to (single source of truth for all 16 kinds).
 */
function applySchedulePatchToBlueprint(
  bp: StageBlueprint,
  ref: StageSelectionRef,
  patch: StageObjectPatch,
): StageBlueprint {
  const upd = schedulePatchFields(patch);
  const hasSchedulePatch =
    patch.appearAtSec !== undefined ||
    patch.disappearAtSec !== undefined ||
    patch.telegraphSec !== undefined;
  if (!hasSchedulePatch) {
    return bp;
  }
  switch (ref.kind) {
    case 'wall':
    case 'ramp':
    case 'bumper': {
      const idx = bp.staticObstacles.findIndex((o) => o.id === ref.id);
      if (idx < 0) return bp;
      const list = [...bp.staticObstacles];
      list[idx] = mergeSchedule(list[idx] as StaticObstacleShape, upd);
      return { ...bp, staticObstacles: list };
    }
    case 'spinner': {
      const idx = bp.spinners.findIndex((o) => o.id === ref.id);
      if (idx < 0) return bp;
      const list = [...bp.spinners];
      list[idx] = mergeSchedule(list[idx] as StageSpinnerBlueprint, upd);
      return { ...bp, spinners: list };
    }
    case 'piston': {
      const idx = bp.pistons.findIndex((o) => o.id === ref.id);
      if (idx < 0) return bp;
      const list = [...bp.pistons];
      list[idx] = mergeSchedule(list[idx] as StagePistonBlueprint, upd);
      return { ...bp, pistons: list };
    }
    case 'conveyorBelt': {
      const idx = bp.conveyorBelts.findIndex((o) => o.id === ref.id);
      if (idx < 0) return bp;
      const list = [...bp.conveyorBelts];
      list[idx] = mergeSchedule(list[idx] as ConveyorBeltObstacle, upd);
      return { ...bp, conveyorBelts: list };
    }
    case 'boostPad': {
      const idx = bp.boostPads.findIndex((o) => o.id === ref.id);
      if (idx < 0) return bp;
      const list = [...bp.boostPads];
      list[idx] = mergeSchedule(list[idx] as BoostPadObstacle, upd);
      return { ...bp, boostPads: list };
    }
    case 'sawblade': {
      const idx = bp.sawblades.findIndex((o) => o.id === ref.id);
      if (idx < 0) return bp;
      const list = [...bp.sawblades];
      list[idx] = mergeSchedule(list[idx] as StageSawbladeBlueprint, upd);
      return { ...bp, sawblades: list };
    }
    case 'windZone': {
      const idx = bp.windZones.findIndex((o) => o.id === ref.id);
      if (idx < 0) return bp;
      const list = [...bp.windZones];
      list[idx] = mergeSchedule(list[idx] as StageWindZoneBlueprint, upd);
      return { ...bp, windZones: list };
    }
    case 'closingWall': {
      const idx = bp.closingWalls.findIndex((o) => o.id === ref.id);
      if (idx < 0) return bp;
      const list = [...bp.closingWalls];
      list[idx] = mergeSchedule(list[idx] as StageClosingWallBlueprint, upd);
      return { ...bp, closingWalls: list };
    }
    case 'lavaZone': {
      const cur = bp.lavaZones ?? [];
      const idx = cur.findIndex((o) => o.id === ref.id);
      if (idx < 0) return bp;
      const list = [...cur];
      list[idx] = mergeSchedule(list[idx] as LavaZoneSpec, upd);
      return { ...bp, lavaZones: list };
    }
    case 'blackHole': {
      const cur = bp.blackHoles ?? [];
      const idx = cur.findIndex((o) => o.id === ref.id);
      if (idx < 0) return bp;
      const list = [...cur];
      list[idx] = mergeSchedule(list[idx] as BlackHoleSpec, upd);
      return { ...bp, blackHoles: list };
    }
    case 'laserBeam': {
      const cur = bp.laserBeams ?? [];
      const idx = cur.findIndex((o) => o.id === ref.id);
      if (idx < 0) return bp;
      const list = [...cur];
      list[idx] = mergeSchedule(list[idx] as LaserBeamSpec, upd);
      return { ...bp, laserBeams: list };
    }
    case 'suddenDeathGate': {
      const cur = bp.suddenDeathGates ?? [];
      const idx = cur.findIndex((o) => o.id === ref.id);
      if (idx < 0) return bp;
      const list = [...cur];
      list[idx] = mergeSchedule(list[idx] as SuddenDeathGateSpec, upd);
      return { ...bp, suddenDeathGates: list };
    }
    case 'spawnZone': {
      const idx = ref.id - 1;
      const z = bp.spawnZones[idx];
      if (!z) return bp;
      const list = [...bp.spawnZones];
      list[idx] = mergeSchedule(z as SpawnZoneBounds, upd);
      return { ...bp, spawnZones: list };
    }
    case 'finishGate': {
      const idx = bp.finishGates.findIndex((o) => o.id === ref.id);
      if (idx < 0) return bp;
      const list = [...bp.finishGates];
      list[idx] = mergeSchedule(list[idx] as StageFinishGate, upd);
      return { ...bp, finishGates: list };
    }
    default:
      return bp;
  }
}

/**
 * Reads the schedule fields of any placed object (for Inspector defaults & canvas badges).
 * Returns `null` when the selection does not exist.
 */
export function getStageObjectSchedule(
  bp: StageBlueprint,
  ref: StageSelectionRef,
): ScheduledFields | null {
  switch (ref.kind) {
    case 'wall':
    case 'ramp':
    case 'bumper':
      return bp.staticObstacles.find((o) => o.id === ref.id) ?? null;
    case 'spinner':
      return bp.spinners.find((o) => o.id === ref.id) ?? null;
    case 'piston':
      return bp.pistons.find((o) => o.id === ref.id) ?? null;
    case 'conveyorBelt':
      return bp.conveyorBelts.find((o) => o.id === ref.id) ?? null;
    case 'boostPad':
      return bp.boostPads.find((o) => o.id === ref.id) ?? null;
    case 'sawblade':
      return bp.sawblades.find((o) => o.id === ref.id) ?? null;
    case 'windZone':
      return bp.windZones.find((o) => o.id === ref.id) ?? null;
    case 'closingWall':
      return bp.closingWalls.find((o) => o.id === ref.id) ?? null;
    case 'lavaZone':
      return (bp.lavaZones ?? []).find((o) => o.id === ref.id) ?? null;
    case 'blackHole':
      return (bp.blackHoles ?? []).find((o) => o.id === ref.id) ?? null;
    case 'laserBeam':
      return (bp.laserBeams ?? []).find((o) => o.id === ref.id) ?? null;
    case 'suddenDeathGate':
      return (bp.suddenDeathGates ?? []).find((o) => o.id === ref.id) ?? null;
    case 'spawnZone':
      return bp.spawnZones[ref.id - 1] ?? null;
    case 'finishGate':
      return bp.finishGates.find((o) => o.id === ref.id) ?? null;
    default:
      return null;
  }
}

/** Pure immutable property updater for any selected object kind. */
export function updateStageObject(
  bp: StageBlueprint,
  ref: StageSelectionRef,
  patch: StageObjectPatch,
): StageBlueprint {
  const updated = updateStageObjectInner(bp, ref, patch);
  return applySchedulePatchToBlueprint(updated, ref, patch);
}

function updateStageObjectInner(
  bp: StageBlueprint,
  ref: StageSelectionRef,
  patch: StageObjectPatch,
): StageBlueprint {
  const next = cloneStageBlueprint(bp);
  const W = next.width;
  const H = next.height;

  switch (ref.kind) {
    case 'wall':
    case 'ramp':
    case 'bumper': {
      const idx = next.staticObstacles.findIndex((o) => o.id === ref.id);
      if (idx < 0) return next;
      const cur = next.staticObstacles[idx] as StaticObstacleShape;
      const g = analyzeStaticPolygon(cur);
      const nx = round2(clamp(patch.x ?? g.x, 0.5, W - 0.5));
      const ny = round2(clamp(patch.y ?? g.y, 0.5, H - 0.5));

      let updated: StaticObstacleShape;
      if (cur.kind === 'peg') {
        const nr = round2(clamp(patch.radius ?? g.radius, 0.4, 8));
        updated = {
          id: cur.id,
          kind: 'peg',
          points: makeCirclePoints(nx, ny, nr, 12),
          ...copyScheduleFields(cur),
        };
      } else if (cur.points.length === 4 || patch.width !== undefined || patch.height !== undefined) {
        const nw = round2(clamp(patch.width ?? g.width, 0.6, W));
        const nh = round2(clamp(patch.height ?? g.height, 0.4, H));
        const na = cleanZero(patch.angle ?? g.angle);
        updated = {
          id: cur.id,
          kind: cur.kind,
          points: makeBoxPoints(nx, ny, nw, nh, na),
          ...copyScheduleFields(cur),
        };
      } else {
        // Translate/rotate generic convex polygon (e.g. splitter triangle)
        const dx = nx - g.x;
        const dy = ny - g.y;
        const da = (patch.angle ?? g.angle) - g.angle;
        const pts = cur.points.map((pt) => {
          const rot = da !== 0 ? rotateVec(pt.x - g.x, pt.y - g.y, da) : { x: pt.x - g.x, y: pt.y - g.y };
          return { x: round2(g.x + dx + rot.x), y: round2(g.y + dy + rot.y) };
        });
        updated = { id: cur.id, kind: cur.kind, points: pts, ...copyScheduleFields(cur) };
      }
      const list = [...next.staticObstacles];
      list[idx] = updated;
      return { ...next, staticObstacles: list };
    }

    case 'spinner': {
      const idx = next.spinners.findIndex((o) => o.id === ref.id);
      if (idx < 0) return next;
      const cur = next.spinners[idx] as StageSpinnerBlueprint;
      const list = [...next.spinners];
      list[idx] = {
        ...cur,
        centerX: round2(clamp(patch.x ?? cur.centerX, 0.5, W - 0.5)),
        centerY: round2(clamp(patch.y ?? cur.centerY, 0.5, H - 0.5)),
        radius: round2(clamp(patch.radius ?? cur.radius, 0.8, 12)),
        omega: round2(clamp(patch.omega ?? cur.omega, -10, 10)),
        blades: Math.round(clamp(patch.blades ?? cur.blades, 2, 6)),
        phase: round2(patch.angle ?? cur.phase),
      };
      return { ...next, spinners: list };
    }

    case 'piston': {
      const idx = next.pistons.findIndex((o) => o.id === ref.id);
      if (idx < 0) return next;
      const cur = next.pistons[idx] as StagePistonBlueprint;
      const dims = getPistonLocalDims(cur);
      const nextAngle = patch.angle !== undefined ? patch.angle : dims.angle;
      const ax = cleanZero(Math.cos(nextAngle));
      const ay = cleanZero(Math.sin(nextAngle));
      const nextDepth = round2(clamp(patch.width ?? dims.depth, 0.8, 16));
      const nextSpan = round2(clamp(patch.height ?? dims.span, 0.8, 16));
      const horizontalDominant = Math.abs(ax) >= Math.abs(ay);
      const storedW = horizontalDominant ? nextDepth : nextSpan;
      const storedH = horizontalDominant ? nextSpan : nextDepth;
      const nx = round2(clamp(patch.x ?? cur.originX, 0.5, W - 0.5));
      const ny = round2(clamp(patch.y ?? cur.originY, 0.5, H - 0.5));
      const crushOn = patch.crushEnabled ?? cur.crushEnabled ?? cur.crushesOrbs;
      const rawTravel = round2(clamp(patch.travel ?? cur.travel, 0.5, Math.max(W, H)));
      const draft: StagePistonBlueprint = {
        ...cur,
        originX: nx,
        originY: ny,
        width: storedW,
        height: storedH,
        axisX: round2(ax),
        axisY: round2(ay),
        travel: rawTravel,
        speedRadPerSec: round2(clamp(patch.speedRadPerSec ?? cur.speedRadPerSec, 0.2, 6)),
        phaseOffset: round2(patch.phaseOffset ?? cur.phaseOffset),
        motionProfile: crushOn ? 'crusher' : 'sine',
        crushesOrbs: crushOn,
        crushEnabled: crushOn,
      };
      // Opposing crush surface snaps to the nearest wall / ramp / conveyor deck ahead of the head
      // (falls back to the arena boundary) and crusher travel stops exactly at that surface
      const list = [...next.pistons];
      list[idx] = { ...draft, ...resolvePistonCrush(next, draft) };
      return { ...next, pistons: list };
    }

    case 'conveyorBelt': {
      const idx = next.conveyorBelts.findIndex((o) => o.id === ref.id);
      if (idx < 0) return next;
      const cur = next.conveyorBelts[idx] as ConveyorBeltObstacle;
      const rawAngle = patch.angle ?? cur.angle;
      const rawSpeed = clamp(patch.speed ?? cur.speed, CONVEYOR_SPEED_MIN, CONVEYOR_SPEED_MAX);
      const canon = canonicalizeConveyorOrientation(Math.cos(rawAngle), Math.sin(rawAngle), rawSpeed);
      const list = [...next.conveyorBelts];
      list[idx] = {
        ...cur,
        x: round2(clamp(patch.x ?? cur.x, 0.5, W - 0.5)),
        y: round2(clamp(patch.y ?? cur.y, 0.5, H - 0.5)),
        width: round2(clamp(patch.width ?? cur.width, 1.5, W)),
        height: round2(clamp(patch.height ?? cur.height, 0.5, 4.0)),
        dirX: canon.dirX,
        dirY: canon.dirY,
        angle: canon.angle,
        speed: round2(canon.speed),
      };
      return { ...next, conveyorBelts: list };
    }

    case 'boostPad': {
      const idx = next.boostPads.findIndex((o) => o.id === ref.id);
      if (idx < 0) return next;
      const cur = next.boostPads[idx] as BoostPadObstacle;
      const a = cleanZero(patch.angle ?? cur.angle);
      const list = [...next.boostPads];
      list[idx] = {
        ...cur,
        x: round2(clamp(patch.x ?? cur.x, 0.5, W - 0.5)),
        y: round2(clamp(patch.y ?? cur.y, 0.5, H - 0.5)),
        width: round2(clamp(patch.width ?? cur.width, 1.2, 24)),
        height: round2(clamp(patch.height ?? cur.height, 0.6, 12)),
        dirX: cleanZero(Math.cos(a)),
        dirY: cleanZero(Math.sin(a)),
        angle: a,
        boostSpeed: round2(clamp(patch.boostSpeed ?? cur.boostSpeed, 10, 26)),
      };
      return { ...next, boostPads: list };
    }

    case 'sawblade': {
      const idx = next.sawblades.findIndex((o) => o.id === ref.id);
      if (idx < 0) return next;
      const cur = next.sawblades[idx] as StageSawbladeBlueprint;
      const curAngle = cur.travel > 1e-4 ? Math.atan2(cur.axisY, cur.axisX) : 0;
      const a = patch.angle !== undefined ? patch.angle : curAngle;
      const travel = round2(clamp(patch.travel ?? cur.travel, 0, Math.max(W, H)));
      const list = [...next.sawblades];
      list[idx] = {
        ...cur,
        originX: round2(clamp(patch.x ?? cur.originX, 0.5, W - 0.5)),
        originY: round2(clamp(patch.y ?? cur.originY, 0.5, H - 0.5)),
        axisX: travel > 1e-4 ? cleanZero(Math.cos(a)) : 0,
        axisY: travel > 1e-4 ? cleanZero(Math.sin(a)) : 0,
        travel,
        radius: round2(clamp(patch.radius ?? cur.radius, 0.4, 3.0)),
        patrolSpeed: round2(clamp(patch.patrolSpeed ?? cur.patrolSpeed, 0, 6)),
        phaseOffset: round2(patch.phaseOffset ?? cur.phaseOffset),
        spinRadPerSec: round2(clamp(patch.spinRadPerSec ?? cur.spinRadPerSec, -35, 35)),
      };
      return { ...next, sawblades: list };
    }

    case 'windZone': {
      const idx = next.windZones.findIndex((o) => o.id === ref.id);
      if (idx < 0) return next;
      const cur = next.windZones[idx] as StageWindZoneBlueprint;
      const a = cleanZero(patch.angle ?? cur.angle);
      const pulse = round2(clamp(patch.pulseIntervalSec ?? cur.pulseIntervalSec, 0, 20));
      const list = [...next.windZones];
      list[idx] = {
        ...cur,
        x: round2(clamp(patch.x ?? cur.x, 0.5, W - 0.5)),
        y: round2(clamp(patch.y ?? cur.y, 0.5, H - 0.5)),
        width: round2(clamp(patch.width ?? cur.width, 1.5, Math.max(W, H))),
        height: round2(clamp(patch.height ?? cur.height, 1.2, Math.max(W, H))),
        dirX: cleanZero(Math.cos(a)),
        dirY: cleanZero(Math.sin(a)),
        angle: a,
        accel: round2(clamp(patch.accel ?? cur.accel, 4, 40)),
        pulseIntervalSec: pulse,
        dutyCycle: pulse > 0 ? 0.6 : 1.0,
      };
      return { ...next, windZones: list };
    }

    case 'closingWall': {
      const idx = next.closingWalls.findIndex((o) => o.id === ref.id);
      if (idx < 0) return next;
      const cur = next.closingWalls[idx] as StageClosingWallBlueprint;
      const curAngle = Math.atan2(cur.axisY, cur.axisX);
      const curIsHoriz = Math.abs(cur.axisX) > 0.5;
      const curDepth = curIsHoriz ? cur.width : cur.height;
      const curSpan = curIsHoriz ? cur.height : cur.width;

      // Snap closing wall axis to nearest 90° cardinal inward direction
      let ax = cur.axisX;
      let ay = cur.axisY;
      if (patch.angle !== undefined) {
        const snappedDeg = ((Math.round((patch.angle * 180) / Math.PI / 90) * 90) % 360 + 360) % 360;
        if (snappedDeg === 0) {
          ax = 1;
          ay = 0;
        } else if (snappedDeg === 90) {
          ax = 0;
          ay = 1;
        } else if (snappedDeg === 180) {
          ax = -1;
          ay = 0;
        } else {
          ax = 0;
          ay = -1;
        }
      } else if (Math.hypot(ax, ay) < 0.5) {
        ax = Math.cos(curAngle);
        ay = Math.sin(curAngle);
      }

      const nextIsHoriz = Math.abs(ax) > 0.5;
      const nextDepth = round2(clamp(patch.width ?? curDepth, 0.8, 12));
      const nextSpan = round2(clamp(patch.height ?? curSpan, 2.0, nextIsHoriz ? H : W));
      const storedW = nextIsHoriz ? nextDepth : nextSpan;
      const storedH = nextIsHoriz ? nextSpan : nextDepth;
      const list = [...next.closingWalls];
      list[idx] = {
        ...cur,
        originX: round2(clamp(patch.x ?? cur.originX, 0.4, W - 0.4)),
        originY: round2(clamp(patch.y ?? cur.originY, 0.4, H - 0.4)),
        width: storedW,
        height: storedH,
        axisX: ax,
        axisY: ay,
        maxTravel: round2(clamp(patch.maxTravel ?? cur.maxTravel, 0.5, Math.max(W, H))),
        closeSpeed: round2(clamp(patch.closeSpeed ?? cur.closeSpeed, 0.1, 10)),
        onsetTime: round2(clamp(patch.onsetTime ?? cur.onsetTime ?? 0, 0, 180)),
        lethalOnTouch: patch.lethalOnTouch ?? cur.lethalOnTouch,
      };
      return { ...next, closingWalls: list };
    }

    case 'spawnZone': {
      const idx = ref.id - 1;
      const cur = next.spawnZones[idx];
      if (!cur) return next;
      const curW = cur.maxX - cur.minX;
      const curH = cur.maxY - cur.minY;
      const nw = round2(clamp(patch.width ?? curW, 1.5, W - 1));
      const nh = round2(clamp(patch.height ?? curH, 1.5, H - 1));
      const cx = clamp(patch.x ?? (cur.minX + cur.maxX) * 0.5, nw * 0.5 + 0.5, W - nw * 0.5 - 0.5);
      const cy = clamp(patch.y ?? (cur.minY + cur.maxY) * 0.5, nh * 0.5 + 0.5, H - nh * 0.5 - 0.5);
      const list = [...next.spawnZones];
      list[idx] = {
        minX: round2(cx - nw * 0.5),
        maxX: round2(cx + nw * 0.5),
        minY: round2(cy - nh * 0.5),
        maxY: round2(cy + nh * 0.5),
        ...copyScheduleFields(cur as SpawnZoneBounds),
      };
      return { ...next, spawnZones: list };
    }

    case 'finishGate': {
      const idx = next.finishGates.findIndex((o) => o.id === ref.id);
      if (idx < 0) return next;
      const cur = next.finishGates[idx] as StageFinishGate;
      const list = [...next.finishGates];
      list[idx] = {
        ...cur,
        x: round2(clamp(patch.x ?? cur.x, 0.5, W - 0.5)),
        y: round2(clamp(patch.y ?? cur.y, 0.5, H - 0.5)),
        width: round2(clamp(patch.width ?? cur.width, 1.0, W)),
        height: round2(clamp(patch.height ?? cur.height, 1.0, H)),
        angle: cleanZero(patch.angle ?? cur.angle),
        ...(patch.label !== undefined ? { label: patch.label.trim().slice(0, 24) || 'FINISH' } : {}),
      };
      return { ...next, finishGates: list };
    }

    case 'lavaZone': {
      const list = [...(next.lavaZones ?? [])];
      const idx = list.findIndex((o) => o.id === ref.id);
      if (idx < 0) return next;
      const cur = list[idx] as LavaZoneSpec;
      const mode: LavaZoneMode = patch.lavaMode ?? cur.mode;
      const direction: LavaZoneDirection = patch.lavaDirection ?? cur.direction ?? 'up';
      const riseSpeed = round2(clamp(patch.riseSpeed ?? cur.riseSpeed ?? 1.8, 0.2, 15));
      const maxRise = round2(clamp(patch.maxRise ?? cur.maxRise ?? 12, 0.5, Math.max(W, H)));
      const onsetTime = round2(clamp(patch.onsetTime ?? cur.onsetTime ?? 0, 0, 180));
      list[idx] = {
        id: cur.id,
        x: round2(clamp(patch.x ?? cur.x, 0, W)),
        y: round2(clamp(patch.y ?? cur.y, 0, H)),
        width: round2(clamp(patch.width ?? cur.width, 1.0, W + 4)),
        height: round2(clamp(patch.height ?? cur.height, 0.6, H + 4)),
        mode,
        ...(mode === 'rising' ? { direction, riseSpeed, maxRise } : {}),
        ...(onsetTime > 0 ? { onsetTime } : {}),
        ...copyScheduleFields(cur),
      };
      return { ...next, lavaZones: list };
    }

    case 'blackHole': {
      const list = [...(next.blackHoles ?? [])];
      const idx = list.findIndex((o) => o.id === ref.id);
      if (idx < 0) return next;
      const cur = list[idx] as BlackHoleSpec;
      const pullRadius = round2(clamp(patch.pullRadius ?? patch.radius ?? cur.pullRadius, 1.5, 32));
      const killRadius = round2(
        clamp(patch.killRadius ?? cur.killRadius, 0.3, Math.max(0.3, pullRadius - 0.4)),
      );
      const onsetTime = round2(clamp(patch.onsetTime ?? cur.onsetTime ?? 0, 0, 180));
      list[idx] = {
        id: cur.id,
        centerX: round2(clamp(patch.x ?? cur.centerX, 0.5, W - 0.5)),
        centerY: round2(clamp(patch.y ?? cur.centerY, 0.5, H - 0.5)),
        pullRadius,
        killRadius,
        strength: round2(clamp(patch.strength ?? cur.strength, 0.4, 5.0)),
        ...(onsetTime > 0 ? { onsetTime } : {}),
        ...copyScheduleFields(cur),
      };
      return { ...next, blackHoles: list };
    }

    case 'laserBeam': {
      const list = [...(next.laserBeams ?? [])];
      const idx = list.findIndex((o) => o.id === ref.id);
      if (idx < 0) return next;
      const cur = list[idx] as LaserBeamSpec;
      const maxDim = Math.hypot(W, H);
      const sweepAngle = round2(clamp(patch.sweepAngle ?? cur.sweepAngle ?? 0, 0, Math.PI));
      const sweepSpeed = round2(clamp(patch.sweepSpeed ?? cur.sweepSpeed ?? 1.4, 0, 8));
      const onsetTime = round2(clamp(patch.onsetTime ?? cur.onsetTime ?? 0, 0, 180));
      const pulse = round2(clamp(patch.pulseIntervalSec ?? cur.pulseIntervalSec ?? 0, 0, 20));
      const duty = round2(clamp(patch.dutyCycle ?? cur.dutyCycle ?? (pulse > 0 ? 0.65 : 1), 0.2, 1));
      list[idx] = {
        id: cur.id,
        originX: round2(clamp(patch.x ?? cur.originX, 0, W)),
        originY: round2(clamp(patch.y ?? cur.originY, 0, H)),
        angle: cleanZero(round2(patch.angle ?? cur.angle)),
        length: round2(clamp(patch.length ?? cur.length, 2.0, maxDim)),
        ...(sweepAngle > 0 ? { sweepAngle, sweepSpeed } : {}),
        ...(onsetTime > 0 ? { onsetTime } : {}),
        ...(pulse > 0 ? { pulseIntervalSec: pulse, dutyCycle: duty } : {}),
        ...copyScheduleFields(cur),
      };
      return { ...next, laserBeams: list };
    }

    case 'suddenDeathGate': {
      const list = [...(next.suddenDeathGates ?? [])];
      const idx = list.findIndex((o) => o.id === ref.id);
      if (idx < 0) return next;
      const cur = list[idx] as SuddenDeathGateSpec;
      list[idx] = {
        id: cur.id,
        x: round2(clamp(patch.x ?? cur.x, 0.5, W - 0.5)),
        y: round2(clamp(patch.y ?? cur.y, 0.5, H - 0.5)),
        width: round2(clamp(patch.width ?? cur.width, 2.0, Math.max(W, H))),
        height: round2(clamp(patch.height ?? cur.height, 0.8, 8.0)),
        angle: cleanZero(round2(patch.angle ?? cur.angle)),
        onsetTime: round2(clamp(patch.onsetTime ?? cur.onsetTime, 0, 180)),
        closeDuration: round2(clamp(patch.closeDuration ?? cur.closeDuration, 1, 60)),
        ...copyScheduleFields(cur),
      };
      return { ...next, suddenDeathGates: list };
    }
  }
}

export function moveStageObject(
  bp: StageBlueprint,
  ref: StageSelectionRef,
  targetX: number,
  targetY: number,
  snapStepM: EditorSnapStep = 0,
): StageBlueprint {
  return updateStageObject(bp, ref, {
    x: snapValue(targetX, snapStepM),
    y: snapValue(targetY, snapStepM),
  });
}

export function resizeStageObject(
  bp: StageBlueprint,
  ref: StageSelectionRef,
  nextWidth: number,
  nextHeight: number,
  snapStepM: EditorSnapStep = 0,
): StageBlueprint {
  const geom = getStageObjectGeometry(bp, ref);
  if (!geom) return bp;
  if (geom.isCircular) {
    const r = Math.max(0.4, snapValue(Math.max(nextWidth, nextHeight) * 0.5, snapStepM));
    return updateStageObject(bp, ref, { radius: r });
  }
  if (ref.kind === 'laserBeam') {
    const len = Math.max(2.0, snapValue(Math.max(nextWidth, nextHeight) * 0.5, snapStepM));
    return updateStageObject(bp, ref, { length: len });
  }
  const w = Math.max(0.6, snapValue(nextWidth, snapStepM));
  const h = Math.max(0.4, snapValue(nextHeight, snapStepM));
  return updateStageObject(bp, ref, { width: w, height: h });
}

export function rotateStageObject(
  bp: StageBlueprint,
  ref: StageSelectionRef,
  angleRad: number,
  snapDegStep = 0,
): StageBlueprint {
  let finalAngle = angleRad;
  if (snapDegStep > 0) {
    const deg = (angleRad * 180) / Math.PI;
    const snapped = Math.round(deg / snapDegStep) * snapDegStep;
    finalAngle = (snapped * Math.PI) / 180;
  }
  return updateStageObject(bp, ref, { angle: cleanZero(finalAngle) });
}

/** Duplicates the selected object with an optional offset (default `+2m`, clamped inside bounds). */
export function duplicateStageObject(
  bp: StageBlueprint,
  ref: StageSelectionRef,
  offsetM = 2.0,
): StageObjectMutationResult {
  const next = cloneStageBlueprint(bp);
  const id = nextStageObjectId(next);
  const W = next.width;
  const H = next.height;

  switch (ref.kind) {
    case 'wall':
    case 'ramp':
    case 'bumper': {
      if (next.staticObstacles.length >= STAGE_LIMITS.maxStatics) {
        return { blueprint: next, selected: ref };
      }
      const src = next.staticObstacles.find((o) => o.id === ref.id);
      if (!src) return { blueprint: next, selected: null };
      const g = analyzeStaticPolygon(src);
      const dx = clamp(g.x + offsetM, 1, W - 1) - g.x;
      const dy = clamp(g.y + offsetM, 1, H - 1) - g.y;
      const copy: StaticObstacleShape = {
        id,
        kind: src.kind,
        points: src.points.map((pt) => ({ x: round2(pt.x + dx), y: round2(pt.y + dy) })),
        ...copyScheduleFields(src),
      };
      return {
        blueprint: { ...next, staticObstacles: [...next.staticObstacles, copy] },
        selected: { kind: staticKindToEditorKind(src.kind), id },
      };
    }

    case 'spinner': {
      if (next.spinners.length >= STAGE_LIMITS.maxSpinners) return { blueprint: next, selected: ref };
      const src = next.spinners.find((o) => o.id === ref.id);
      if (!src) return { blueprint: next, selected: null };
      const copy: StageSpinnerBlueprint = {
        ...src,
        id,
        centerX: round2(clamp(src.centerX + offsetM, 1, W - 1)),
        centerY: round2(clamp(src.centerY + offsetM, 1, H - 1)),
      };
      return {
        blueprint: { ...next, spinners: [...next.spinners, copy] },
        selected: { kind: 'spinner', id },
      };
    }

    case 'piston': {
      if (next.pistons.length >= STAGE_LIMITS.maxPistons) return { blueprint: next, selected: ref };
      const src = next.pistons.find((o) => o.id === ref.id);
      if (!src) return { blueprint: next, selected: null };
      const copy: StagePistonBlueprint = {
        ...src,
        id,
        originX: round2(clamp(src.originX + offsetM, 1, W - 1)),
        originY: round2(clamp(src.originY + offsetM, 1, H - 1)),
      };
      return {
        blueprint: { ...next, pistons: [...next.pistons, { ...copy, ...resolvePistonCrush(next, copy) }] },
        selected: { kind: 'piston', id },
      };
    }

    case 'conveyorBelt': {
      if (next.conveyorBelts.length >= STAGE_LIMITS.maxConveyorBelts) {
        return { blueprint: next, selected: ref };
      }
      const src = next.conveyorBelts.find((o) => o.id === ref.id);
      if (!src) return { blueprint: next, selected: null };
      const copy: ConveyorBeltObstacle = {
        ...src,
        id,
        x: round2(clamp(src.x + offsetM, 1, W - 1)),
        y: round2(clamp(src.y + offsetM, 1, H - 1)),
      };
      return {
        blueprint: { ...next, conveyorBelts: [...next.conveyorBelts, copy] },
        selected: { kind: 'conveyorBelt', id },
      };
    }

    case 'boostPad': {
      if (next.boostPads.length >= STAGE_LIMITS.maxBoostPads) return { blueprint: next, selected: ref };
      const src = next.boostPads.find((o) => o.id === ref.id);
      if (!src) return { blueprint: next, selected: null };
      const copy: BoostPadObstacle = {
        ...src,
        id,
        x: round2(clamp(src.x + offsetM, 1, W - 1)),
        y: round2(clamp(src.y + offsetM, 1, H - 1)),
      };
      return {
        blueprint: { ...next, boostPads: [...next.boostPads, copy] },
        selected: { kind: 'boostPad', id },
      };
    }

    case 'sawblade': {
      if (next.sawblades.length >= MAX_SAWBLADES) return { blueprint: next, selected: ref };
      const src = next.sawblades.find((o) => o.id === ref.id);
      if (!src) return { blueprint: next, selected: null };
      const copy: StageSawbladeBlueprint = {
        ...src,
        id,
        originX: round2(clamp(src.originX + offsetM, 1, W - 1)),
        originY: round2(clamp(src.originY + offsetM, 1, H - 1)),
      };
      return {
        blueprint: { ...next, sawblades: [...next.sawblades, copy] },
        selected: { kind: 'sawblade', id },
      };
    }

    case 'windZone': {
      if (next.windZones.length >= MAX_WIND_ZONES) return { blueprint: next, selected: ref };
      const src = next.windZones.find((o) => o.id === ref.id);
      if (!src) return { blueprint: next, selected: null };
      const copy: StageWindZoneBlueprint = {
        ...src,
        id,
        x: round2(clamp(src.x + offsetM, 1, W - 1)),
        y: round2(clamp(src.y + offsetM, 1, H - 1)),
      };
      return {
        blueprint: { ...next, windZones: [...next.windZones, copy] },
        selected: { kind: 'windZone', id },
      };
    }

    case 'closingWall': {
      if (next.closingWalls.length >= MAX_CLOSING_WALLS) return { blueprint: next, selected: ref };
      const src = next.closingWalls.find((o) => o.id === ref.id);
      if (!src) return { blueprint: next, selected: null };
      const copy: StageClosingWallBlueprint = {
        ...src,
        id,
        originX: round2(clamp(src.originX + offsetM, 0.8, W - 0.8)),
        originY: round2(clamp(src.originY + offsetM, 0.8, H - 0.8)),
      };
      return {
        blueprint: { ...next, closingWalls: [...next.closingWalls, copy] },
        selected: { kind: 'closingWall', id },
      };
    }

    case 'spawnZone': {
      if (next.spawnZones.length >= STAGE_LIMITS.maxSpawnZones) {
        return { blueprint: next, selected: ref };
      }
      const src = next.spawnZones[ref.id - 1];
      if (!src) return { blueprint: next, selected: null };
      const zw = src.maxX - src.minX;
      const zh = src.maxY - src.minY;
      const nMinX = round2(clamp(src.minX + offsetM, 0.5, Math.max(0.5, W - zw - 0.5)));
      const nMinY = round2(clamp(src.minY + offsetM, 0.5, Math.max(0.5, H - zh - 0.5)));
      const list = [
        ...next.spawnZones,
        {
          minX: nMinX,
          minY: nMinY,
          maxX: round2(nMinX + zw),
          maxY: round2(nMinY + zh),
          ...copyScheduleFields(src as SpawnZoneBounds),
        },
      ];
      return {
        blueprint: { ...next, spawnZones: list },
        selected: { kind: 'spawnZone', id: list.length },
      };
    }

    case 'finishGate': {
      if (next.finishGates.length >= STAGE_LIMITS.maxFinishGates) {
        return { blueprint: next, selected: ref };
      }
      const src = next.finishGates.find((o) => o.id === ref.id);
      if (!src) return { blueprint: next, selected: null };
      const copy: StageFinishGate = {
        ...src,
        id,
        x: round2(clamp(src.x + offsetM, 1, W - 1)),
        y: round2(clamp(src.y + offsetM, 1, H - 1)),
      };
      return {
        blueprint: { ...next, finishGates: [...next.finishGates, copy] },
        selected: { kind: 'finishGate', id },
      };
    }

    case 'lavaZone': {
      const cur = next.lavaZones ?? [];
      if (cur.length >= MAX_LAVA_ZONES) return { blueprint: next, selected: ref };
      const src = cur.find((o) => o.id === ref.id);
      if (!src) return { blueprint: next, selected: null };
      const copy: LavaZoneSpec = {
        ...src,
        id,
        x: round2(clamp(src.x + offsetM, 1, W - 1)),
        y: round2(clamp(src.y + offsetM, 1, H - 1)),
      };
      return {
        blueprint: { ...next, lavaZones: [...cur, copy] },
        selected: { kind: 'lavaZone', id },
      };
    }

    case 'blackHole': {
      const cur = next.blackHoles ?? [];
      if (cur.length >= MAX_BLACK_HOLES) return { blueprint: next, selected: ref };
      const src = cur.find((o) => o.id === ref.id);
      if (!src) return { blueprint: next, selected: null };
      const copy: BlackHoleSpec = {
        ...src,
        id,
        centerX: round2(clamp(src.centerX + offsetM, 1, W - 1)),
        centerY: round2(clamp(src.centerY + offsetM, 1, H - 1)),
      };
      return {
        blueprint: { ...next, blackHoles: [...cur, copy] },
        selected: { kind: 'blackHole', id },
      };
    }

    case 'laserBeam': {
      const cur = next.laserBeams ?? [];
      if (cur.length >= MAX_LASER_BEAMS) return { blueprint: next, selected: ref };
      const src = cur.find((o) => o.id === ref.id);
      if (!src) return { blueprint: next, selected: null };
      const copy: LaserBeamSpec = {
        ...src,
        id,
        originX: round2(clamp(src.originX + offsetM, 0.5, W - 0.5)),
        originY: round2(clamp(src.originY + offsetM, 0.5, H - 0.5)),
      };
      return {
        blueprint: { ...next, laserBeams: [...cur, copy] },
        selected: { kind: 'laserBeam', id },
      };
    }

    case 'suddenDeathGate': {
      const cur = next.suddenDeathGates ?? [];
      if (cur.length >= MAX_SUDDEN_DEATH_GATES) return { blueprint: next, selected: ref };
      const src = cur.find((o) => o.id === ref.id);
      if (!src) return { blueprint: next, selected: null };
      const copy: SuddenDeathGateSpec = {
        ...src,
        id,
        x: round2(clamp(src.x + offsetM, 1, W - 1)),
        y: round2(clamp(src.y + offsetM, 1, H - 1)),
      };
      return {
        blueprint: { ...next, suddenDeathGates: [...cur, copy] },
        selected: { kind: 'suddenDeathGate', id },
      };
    }
  }
}

/** Deletes the selected object while strictly preserving at least 1 `spawnZone`. */
export function deleteStageObject(
  bp: StageBlueprint,
  ref: StageSelectionRef,
): StageObjectMutationResult {
  const next = cloneStageBlueprint(bp);
  switch (ref.kind) {
    case 'wall':
    case 'ramp':
    case 'bumper':
      return {
        blueprint: {
          ...next,
          staticObstacles: next.staticObstacles.filter((o) => o.id !== ref.id),
        },
        selected: null,
      };
    case 'spinner':
      return {
        blueprint: { ...next, spinners: next.spinners.filter((o) => o.id !== ref.id) },
        selected: null,
      };
    case 'piston':
      return {
        blueprint: { ...next, pistons: next.pistons.filter((o) => o.id !== ref.id) },
        selected: null,
      };
    case 'conveyorBelt':
      return {
        blueprint: { ...next, conveyorBelts: next.conveyorBelts.filter((o) => o.id !== ref.id) },
        selected: null,
      };
    case 'boostPad':
      return {
        blueprint: { ...next, boostPads: next.boostPads.filter((o) => o.id !== ref.id) },
        selected: null,
      };
    case 'sawblade':
      return {
        blueprint: { ...next, sawblades: next.sawblades.filter((o) => o.id !== ref.id) },
        selected: null,
      };
    case 'windZone':
      return {
        blueprint: { ...next, windZones: next.windZones.filter((o) => o.id !== ref.id) },
        selected: null,
      };
    case 'closingWall':
      return {
        blueprint: { ...next, closingWalls: next.closingWalls.filter((o) => o.id !== ref.id) },
        selected: null,
      };
    case 'lavaZone': {
      const rem = (next.lavaZones ?? []).filter((o) => o.id !== ref.id);
      return {
        blueprint: cloneStageBlueprint({ ...next, lavaZones: rem }),
        selected: null,
      };
    }
    case 'blackHole': {
      const rem = (next.blackHoles ?? []).filter((o) => o.id !== ref.id);
      return {
        blueprint: cloneStageBlueprint({ ...next, blackHoles: rem }),
        selected: null,
      };
    }
    case 'laserBeam': {
      const rem = (next.laserBeams ?? []).filter((o) => o.id !== ref.id);
      return {
        blueprint: cloneStageBlueprint({ ...next, laserBeams: rem }),
        selected: null,
      };
    }
    case 'suddenDeathGate': {
      const rem = (next.suddenDeathGates ?? []).filter((o) => o.id !== ref.id);
      return {
        blueprint: cloneStageBlueprint({ ...next, suddenDeathGates: rem }),
        selected: null,
      };
    }
    case 'spawnZone': {
      // Strictly preserve >= 1 spawn zone
      if (next.spawnZones.length <= 1) {
        return { blueprint: next, selected: ref };
      }
      const list = next.spawnZones.filter((_, idx) => idx !== ref.id - 1);
      return {
        blueprint: { ...next, spawnZones: list },
        selected: null,
      };
    }
    case 'finishGate':
      return {
        blueprint: { ...next, finishGates: next.finishGates.filter((o) => o.id !== ref.id) },
        selected: null,
      };
  }
}

/** Clears all obstacles & finish gates while keeping 1 clean `spawnZone`. */
export function clearStageObjects(bp: StageBlueprint): StageBlueprint {
  const firstSpawn = bp.spawnZones[0] ?? {
    minX: 2,
    minY: 2,
    maxX: Math.min(bp.width - 2, 12),
    maxY: Math.min(bp.height - 2, 10),
  };
  return cloneStageBlueprint({
    ...bp,
    spawnZones: [{ ...firstSpawn }],
    finishGates: [],
    finishLineX: null,
    conveyorSpeed: 0,
    staticObstacles: [],
    spinners: [],
    pistons: [],
    boostPads: [],
    conveyorBelts: [],
    sawblades: [],
    windZones: [],
    closingWalls: [],
    lavaZones: [],
    blackHoles: [],
    laserBeams: [],
    suddenDeathGates: [],
  });
}

/** Updates optional persisted global-only `stageRules` on `StageBlueprint` cleanly. */
export function updateStageGlobalRules(
  bp: StageBlueprint,
  nextRules: StageGlobalRulesSpec | undefined,
): StageBlueprint {
  const raw: StageBlueprint = {
    ...cloneStageBlueprint(bp),
    ...(nextRules !== undefined ? { stageRules: nextRules } : {}),
  };
  if (nextRules === undefined) {
    const mutable = { ...raw } as { stageRules?: StageGlobalRulesSpec };
    delete mutable.stageRules;
    return sanitizeStageBlueprint(mutable) ?? cloneStageBlueprint(bp);
  }
  return sanitizeStageBlueprint(raw) ?? cloneStageBlueprint(bp);
}

/** Updates arena dimensions (`width` 20–160m, `height` 15–120m editor UI) & clamps objects inside. */
export function resizeArenaBounds(
  bp: StageBlueprint,
  nextWidth: number,
  nextHeight: number,
  nextOrientation?: ArenaOrientation,
): StageBlueprint {
  const width = round2(clamp(nextWidth, STAGE_LIMITS.width.min, STAGE_LIMITS.width.max));
  const height = round2(clamp(nextHeight, STAGE_LIMITS.height.min, STAGE_LIMITS.height.max));
  const updated: StageBlueprint = {
    ...cloneStageBlueprint(bp),
    width,
    height,
    orientation: nextOrientation ?? bp.orientation,
    gateZoneY: round2(clamp(bp.gateZoneY ?? height * 0.5, 2, height - 2)),
  };
  return sanitizeStageBlueprint(updated) as StageBlueprint;
}

/** Flat ordered object list consumed by the right-hand `STAGE OBJECTS` inspector list. */
export function listStageObjects(bp: StageBlueprint): StageObjectSummary[] {
  const out: StageObjectSummary[] = [];

  for (let i = 0; i < bp.spawnZones.length; i++) {
    const z = bp.spawnZones[i] as Bounds;
    out.push({
      kind: 'spawnZone',
      id: i + 1,
      label: `Spawn Zone #${i + 1}`,
      x: round2((z.minX + z.maxX) * 0.5),
      y: round2((z.minY + z.maxY) * 0.5),
    });
  }
  for (const fg of bp.finishGates) {
    out.push({ kind: 'finishGate', id: fg.id, label: `Finish Gate #${fg.id}`, x: fg.x, y: fg.y });
  }
  for (const ps of bp.pistons) {
    out.push({
      kind: 'piston',
      id: ps.id,
      label: `Crush Piston #${ps.id}`,
      x: ps.originX,
      y: ps.originY,
    });
  }
  for (const cb of bp.conveyorBelts) {
    out.push({
      kind: 'conveyorBelt',
      id: cb.id,
      label: `Conveyor Belt #${cb.id}`,
      x: cb.x,
      y: cb.y,
    });
  }
  for (const sb of bp.sawblades) {
    out.push({
      kind: 'sawblade',
      id: sb.id,
      label: `Sawblade #${sb.id}`,
      x: sb.originX,
      y: sb.originY,
    });
  }
  for (const wz of bp.windZones) {
    out.push({ kind: 'windZone', id: wz.id, label: `Wind Jet #${wz.id}`, x: wz.x, y: wz.y });
  }
  for (const cw of bp.closingWalls) {
    out.push({
      kind: 'closingWall',
      id: cw.id,
      label: `Closing Wall #${cw.id}`,
      x: cw.originX,
      y: cw.originY,
    });
  }
  for (const lz of bp.lavaZones ?? []) {
    out.push({
      kind: 'lavaZone',
      id: lz.id,
      label: `Lava Zone #${lz.id}`,
      x: lz.x,
      y: lz.y,
    });
  }
  for (const bh of bp.blackHoles ?? []) {
    out.push({
      kind: 'blackHole',
      id: bh.id,
      label: `Black Hole #${bh.id}`,
      x: bh.centerX,
      y: bh.centerY,
    });
  }
  for (const lb of bp.laserBeams ?? []) {
    out.push({
      kind: 'laserBeam',
      id: lb.id,
      label: `Laser Sweeper #${lb.id}`,
      x: lb.originX,
      y: lb.originY,
    });
  }
  for (const sdg of bp.suddenDeathGates ?? []) {
    out.push({
      kind: 'suddenDeathGate',
      id: sdg.id,
      label: `Sudden Death Gate #${sdg.id}`,
      x: sdg.x,
      y: sdg.y,
    });
  }
  for (const bpPad of bp.boostPads) {
    out.push({
      kind: 'boostPad',
      id: bpPad.id,
      label: `Boost Pad #${bpPad.id}`,
      x: bpPad.x,
      y: bpPad.y,
    });
  }
  for (const sp of bp.spinners) {
    out.push({
      kind: 'spinner',
      id: sp.id,
      label: `Spinner #${sp.id}`,
      x: sp.centerX,
      y: sp.centerY,
    });
  }
  for (const st of bp.staticObstacles) {
    const kind = staticKindToEditorKind(st.kind);
    const g = analyzeStaticPolygon(st);
    out.push({
      kind,
      id: st.id,
      label: `${STAGE_OBJECT_LABELS[kind]} #${st.id}`,
      x: g.x,
      y: g.y,
    });
  }
  return out;
}

/**
 * Pure geometric hit test across all stage objects in world meters.
 * Evaluates exact rotated local boxes and circles, breaking overlaps in favor of
 * smaller / topmost interactive elements so small hazards inside large zones stay selectable.
 */
export function hitTestStageObjects(
  bp: StageBlueprint,
  worldX: number,
  worldY: number,
  toleranceM = 0.45,
): StageSelectionRef | null {
  const summaries = listStageObjects(bp);
  let bestRef: StageSelectionRef | null = null;
  let bestArea = Number.POSITIVE_INFINITY;

  for (let i = 0; i < summaries.length; i++) {
    const item = summaries[i] as StageObjectSummary;
    const ref: StageSelectionRef = { kind: item.kind, id: item.id };
    const g = getStageObjectGeometry(bp, ref);
    if (!g) continue;

    let hit: boolean;
    let area: number;
    if (g.isCircular && g.radius !== null) {
      const rHit = g.radius + toleranceM;
      const dx = worldX - g.x;
      const dy = worldY - g.y;
      hit = dx * dx + dy * dy <= rHit * rHit;
      area = Math.PI * g.radius * g.radius;
    } else {
      const dx = worldX - g.x;
      const dy = worldY - g.y;
      const cosNeg = Math.cos(-g.angle);
      const sinNeg = Math.sin(-g.angle);
      const lx = dx * cosNeg - dy * sinNeg;
      const ly = dx * sinNeg + dy * cosNeg;
      hit =
        Math.abs(lx) <= g.width * 0.5 + toleranceM &&
        Math.abs(ly) <= g.height * 0.5 + toleranceM;
      area = g.width * g.height;
      if (!hit && ref.kind === 'laserBeam' && g.guideVector) {
        const { dist } = pointToSegmentDistance(
          worldX,
          worldY,
          g.guideVector.fromX,
          g.guideVector.fromY,
          g.guideVector.toX,
          g.guideVector.toY,
        );
        if (dist <= 0.65 + toleranceM) {
          hit = true;
          area = 6.0;
        }
      }
    }

    if (hit && area <= bestArea) {
      bestArea = area;
      bestRef = ref;
    }
  }

  return bestRef;
}

/**
 * Zero-WASM preview builder (Guardrail #2): constructs a lightweight read-only `SimulationView`
 * at `t = 0` directly from `draftBlueprint` so `PixiRenderer` renders the exact `2.5D Sci-Fi` /
 * `2D Blueprint` scene with zero Rapier WASM allocations and all hazards visibly previewed
 * (`sawblade.state = 'active'`, `windZone.intensity = 0.85`, `closingWall.state = 'warning'`).
 */
export function buildEditorPreviewView(rawBlueprint: StageBlueprint): SimulationView {
  const bp = sanitizeStageBlueprint(rawBlueprint) ?? createStarterStageBlueprint('horizontal');
  const W = bp.width;
  const H = bp.height;
  const wt = P.wallThickness;
  const bounds: Bounds = { minX: 0, minY: 0, maxX: W, maxY: H };

  // Build interior statics + exact 4 outer enclosure boundary boxes (matching StageBuilder)
  const statics: StaticObstacleShape[] = bp.staticObstacles.map((s) => ({
    id: s.id,
    kind: s.kind,
    points: s.points.map((pt) => ({ x: pt.x, y: pt.y })),
  }));
  const floorHalfH = bp.orientation === 'horizontal' ? 1.0 : 1.5;
  const ceilingHalfH = bp.orientation === 'horizontal' ? 0.5 : 0.75;
  const wallTop = -2 * ceilingHalfH;
  const wallBottom = H + 2 * floorHalfH;
  const wallHalfH = (wallBottom - wallTop) / 2;
  const wallCy = (wallTop + wallBottom) / 2;
  statics.push(
    { id: 900001, kind: 'basin', points: makeBoxPoints(W / 2, H + floorHalfH, W + wt * 2, floorHalfH * 2, 0) },
    { id: 900002, kind: 'wall', points: makeBoxPoints(W / 2, -ceilingHalfH, W + wt * 2, ceilingHalfH * 2, 0) },
    { id: 900003, kind: 'wall', points: makeBoxPoints(-wt / 2, wallCy, wt, wallHalfH * 2, 0) },
    { id: 900004, kind: 'wall', points: makeBoxPoints(W + wt / 2, wallCy, wt, wallHalfH * 2, 0) },
  );

  const kinematics: KinematicObstacle[] = bp.spinners.map((sp) => {
    const bladeHalfThick = 0.32;
    const localPolygons: Vec2[][] = [];
    for (let i = 0; i < sp.blades; i++) {
      const a = (i * Math.PI) / sp.blades;
      localPolygons.push(makeBoxPoints(0, 0, sp.radius * 2, bladeHalfThick * 2, a));
    }
    localPolygons.push(makeCirclePoints(0, 0, 0.72, 10));
    return {
      id: sp.id,
      kind: 'spinner',
      centerX: sp.centerX,
      centerY: sp.centerY,
      radius: sp.radius,
      localPolygons,
      omega: sp.omega,
      blades: sp.blades,
      phase: sp.phase,
      angle: sp.phase,
    };
  });

  const pistons: PistonObstacle[] = bp.pistons.map((ps) => {
    const dims = getPistonLocalDims(ps);
    const crushOn = ps.crushEnabled ?? ps.crushesOrbs;
    const initPhase01 = computePistonPhase01(0, ps.speedRadPerSec, ps.phaseOffset);
    const initExt01 =
      ps.motionProfile === 'crusher'
        ? evalCrusherProfile(initPhase01)
        : 0.5 * (1 - Math.cos(ps.phaseOffset));
    const initX = ps.originX + ps.axisX * initExt01 * ps.travel;
    const initY = ps.originY + ps.axisY * initExt01 * ps.travel;
    return {
      id: ps.id,
      kind: 'piston',
      colliderHandle: -ps.id,
      originX: ps.originX,
      originY: ps.originY,
      width: ps.width,
      height: ps.height,
      axisX: ps.axisX,
      axisY: ps.axisY,
      travel: ps.travel,
      speedRadPerSec: ps.speedRadPerSec,
      phaseOffset: ps.phaseOffset,
      restitution: ps.restitution,
      motionProfile: ps.motionProfile,
      crushesOrbs: crushOn,
      crushEnabled: crushOn,
      anvilY: ps.anvilY ?? ps.originY + ps.axisY * ps.travel + dims.depth * 0.5,
      ...(ps.anvilPos !== undefined && ps.anvilPos !== null ? { anvilPos: ps.anvilPos } : {}),
      phase01: initPhase01,
      inCrushWindow: false,
      prevX: initX,
      prevY: initY,
      x: initX,
      y: initY,
    };
  });

  const conveyorBelts: ConveyorBeltObstacle[] = bp.conveyorBelts.map((cb) => {
    const canon = canonicalizeConveyorOrientation(cb.dirX, cb.dirY, cb.speed);
    return {
      ...cb,
      dirX: canon.dirX,
      dirY: canon.dirY,
      angle: canon.angle,
      speed: canon.speed,
    };
  });

  // Guardrail #2: Force always-visible preview states for Sawblades, Wind Jets & Closing Walls
  const sawblades: SawbladeObstacle[] = bp.sawblades.map((sb) => ({
    id: sb.id,
    kind: 'sawblade',
    originX: sb.originX,
    originY: sb.originY,
    axisX: sb.axisX,
    axisY: sb.axisY,
    travel: sb.travel,
    patrolSpeed: sb.patrolSpeed,
    phaseOffset: sb.phaseOffset,
    radius: sb.radius,
    spinRadPerSec: sb.spinRadPerSec,
    x: sb.originX,
    y: sb.originY,
    prevX: sb.originX,
    prevY: sb.originY,
    angle: sb.phaseOffset,
    prevAngle: sb.phaseOffset,
    state: 'active',
  }));

  const windZones: WindZoneObstacle[] = bp.windZones.map((wz) => ({
    id: wz.id,
    kind: 'windZone',
    x: wz.x,
    y: wz.y,
    width: wz.width,
    height: wz.height,
    dirX: wz.dirX,
    dirY: wz.dirY,
    angle: wz.angle,
    accel: wz.accel,
    pulseIntervalSec: wz.pulseIntervalSec,
    dutyCycle: wz.dutyCycle,
    phaseOffset: wz.phaseOffset,
    deployed: true,
    intensity: 0.85,
  }));

  const closingWalls: ClosingWallObstacle[] = bp.closingWalls.map((cw) => ({
    id: cw.id,
    kind: 'closingWall',
    originX: cw.originX,
    originY: cw.originY,
    width: cw.width,
    height: cw.height,
    axisX: cw.axisX,
    axisY: cw.axisY,
    maxTravel: cw.maxTravel,
    closeSpeed: cw.closeSpeed,
    lethalOnTouch: cw.lethalOnTouch,
    ...(cw.onsetTime !== undefined ? { onsetTime: cw.onsetTime } : {}),
    x: cw.originX,
    y: cw.originY,
    prevX: cw.originX,
    prevY: cw.originY,
    travel: 0,
    prevTravel: 0,
    state: 'warning',
  }));

  const lavaZones: LavaZoneObstacle[] = (bp.lavaZones ?? []).map((lz) => ({
    id: lz.id,
    kind: 'lavaZone',
    x: lz.x,
    y: lz.y,
    width: lz.width,
    height: lz.height,
    mode: lz.mode,
    direction: lz.direction ?? 'up',
    riseSpeed: lz.riseSpeed ?? 1.8,
    maxRise: lz.maxRise ?? 12,
    onsetTime: lz.onsetTime ?? 0,
    active: true,
    currentRise: 0,
    curMinX: lz.x - lz.width * 0.5,
    curMaxX: lz.x + lz.width * 0.5,
    curMinY: lz.y - lz.height * 0.5,
    curMaxY: lz.y + lz.height * 0.5,
  }));

  const blackHoles: BlackHoleObstacle[] = (bp.blackHoles ?? []).map((bh) => ({
    id: bh.id,
    kind: 'blackHole',
    centerX: bh.centerX,
    centerY: bh.centerY,
    pullRadius: bh.pullRadius,
    killRadius: bh.killRadius,
    strength: bh.strength,
    onsetTime: bh.onsetTime ?? 0,
    active: true,
    intensity: 0.9,
  }));

  const laserBeams: LaserBeamObstacle[] = (bp.laserBeams ?? []).map((lb) => {
    const end = clipFiniteLaserRay(
      lb.originX,
      lb.originY,
      Math.cos(lb.angle),
      Math.sin(lb.angle),
      lb.length,
      bounds,
    );
    return {
      id: lb.id,
      kind: 'laserBeam',
      originX: lb.originX,
      originY: lb.originY,
      angle: lb.angle,
      length: lb.length,
      sweepAngle: lb.sweepAngle ?? 0,
      sweepSpeed: lb.sweepSpeed ?? 0,
      onsetTime: lb.onsetTime ?? 0,
      pulseIntervalSec: lb.pulseIntervalSec ?? 0,
      dutyCycle: lb.dutyCycle ?? 1.0,
      phase: 'firing',
      currentAngle: lb.angle,
      endX: end.endX,
      endY: end.endY,
    };
  });

  const suddenDeathGates: SuddenDeathGateObstacle[] = (bp.suddenDeathGates ?? []).map((sdg) => ({
    id: sdg.id,
    kind: 'suddenDeathGate',
    x: sdg.x,
    y: sdg.y,
    width: sdg.width,
    height: sdg.height,
    angle: sdg.angle,
    onsetTime: sdg.onsetTime,
    closeDuration: sdg.closeDuration,
    active: true,
    progress: 0.32,
  }));

  const spawnZones = bp.spawnZones.map((z) => ({ ...z }));
  const finishGates = bp.finishGates.map((fg) => ({ ...fg }));

  const arena: Arena = {
    presetId: 'abyssal-plunge',
    label: bp.name,
    orientation: bp.orientation,
    conveyorSpeed: bp.conveyorSpeed ?? 0,
    finishLineX: bp.finishLineX ?? null,
    bounds,
    spawn: spawnZones[0] as Bounds,
    spawnZones,
    finishGates,
    gateZoneY: bp.gateZoneY ?? H * 0.5,
    statics,
    kinematics,
    pistons,
    boostPads: bp.boostPads.map((p) => ({ ...p })),
    conveyorBelts,
    sawblades,
    windZones,
    closingWalls,
    lavaZones,
    blackHoles,
    laserBeams,
    suddenDeathGates,
    preStep() {
      // Read-only editor preview at t = 0
    },
  };

  const emptyRanking: readonly number[] = [];

  return {
    entities: [],
    arena,
    pistons,
    boostPads: arena.boostPads,
    conveyorBelts,
    sawblades,
    windZones,
    closingWalls,
    lavaZones,
    blackHoles,
    laserBeams,
    suddenDeathGates,
    tick: 0,
    simTime: 0,
    seed: 0,
    aliveCount: 0,
    infectedCount: 0,
    hazards: EMPTY_HAZARDS,
    blackHole: null,
    gravityFlip: null,
    laserSweeper: null,
    winner: null,
    timelineEvents: [],
    getRanking: () => emptyRanking,
  };
}
