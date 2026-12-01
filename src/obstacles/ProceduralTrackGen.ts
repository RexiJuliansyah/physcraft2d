import { COLLISION_MASK } from '../engine/CollisionGroups';
import { stepClosingWallPose } from '../rules/ClosingWallsRule';
import { stepSawbladePose } from '../rules/SawbladesRule';
import { stepWindZoneState } from '../rules/WindZonesRule';
import type {
  Arena,
  ArenaBuildParams,
  ArenaFactory,
  BoostPadObstacle,
  Bounds,
  ClosingWallObstacle,
  KinematicObstacle,
  PistonMotionProfile,
  PistonObstacle,
  SawbladeObstacle,
  StaticObstacleShape,
  Vec2,
  WindZoneObstacle,
} from '../engine/types';
import { OBSTACLE_PRESETS, TRACK_CONSTANTS as P } from './ObstaclePresets';

type RigidBody = ReturnType<ArenaBuildParams['world']['createRigidBody']>;

/** Peak linear speed ceiling (m/s) for non-crushing sine pistons to prevent wall tunneling. */
const MAX_SINE_PISTON_PEAK_SPEED_MPS = 6.5;

const TWO_PI = Math.PI * 2;
export const CRUSHER_HOLD_START = 0.48;
export const CRUSHER_SLAM_START = 0.62;
export const CRUSHER_DWELL_START = 0.74;
export const CRUSHER_LIFT_START = 0.88;
const CRUSHER_LIFT_SPAN = 1 - CRUSHER_LIFT_START + CRUSHER_HOLD_START; // 0.60

/**
 * Computes strictly non-negative normalized cycle phase in `[0, 1)` for a reciprocating piston.
 * Shared by `ProceduralTrackGen` and `ScrubCache` for zero-RAM scrubbing parity.
 */
export function computePistonPhase01(
  simTime: number,
  speedRadPerSec: number,
  phaseOffset: number,
): number {
  const raw = (simTime * speedRadPerSec + phaseOffset) / TWO_PI;
  const mod = raw % 1;
  return mod < 0 ? mod + 1 : mod;
}

/**
 * Deterministic 5-phase crusher motion profile (`[0, 1)` -> extension `[0, 1]`):
 * - `0.48 -> 0.62`: Top Hold / Telegraph (`0`)
 * - `0.62 -> 0.74`: Fast Slam Downward (cubic ease-in `0 -> 1`)
 * - `0.74 -> 0.88`: Crush Dwell on floor anvil (`1`)
 * - `0.88 -> 1.00 -> 0.00 -> 0.48`: Single continuous `0.60`-length cosine-eased lift + retract (`1 -> 0`),
 *   guaranteeing zero discontinuity across the `1.0 -> 0.0` cycle wrap.
 */
export function evalCrusherProfile(phase01: number): number {
  const u = ((phase01 % 1) + 1) % 1;
  if (u >= CRUSHER_HOLD_START && u < CRUSHER_SLAM_START) return 0;
  if (u >= CRUSHER_SLAM_START && u < CRUSHER_DWELL_START) {
    const s = (u - CRUSHER_SLAM_START) / (CRUSHER_DWELL_START - CRUSHER_SLAM_START);
    return s * s * s;
  }
  if (u >= CRUSHER_DWELL_START && u < CRUSHER_LIFT_START) return 1;
  const liftElapsed =
    u >= CRUSHER_LIFT_START ? u - CRUSHER_LIFT_START : u + (1 - CRUSHER_LIFT_START);
  const t = liftElapsed / CRUSHER_LIFT_SPAN;
  const ease = 0.5 * (1 - Math.cos(Math.PI * t));
  return 1 - ease;
}

/** True during the active slam & bottom crush dwell window (`0.62 <= phase01 < 0.88`). */
export function isCrusherInCrushWindow(phase01: number): boolean {
  const u = ((phase01 % 1) + 1) % 1;
  return u >= CRUSHER_SLAM_START && u < CRUSHER_LIFT_START;
}

interface SpinnerRuntime {
  readonly obstacle: KinematicObstacle;
  readonly body: RigidBody;
  readonly phase: number;
  readonly omega: number;
}

interface PistonRuntime {
  readonly obstacle: PistonObstacle;
  readonly body: RigidBody;
}

function rotate(x: number, y: number, a: number): Vec2 {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return { x: x * c - y * s, y: x * s + y * c };
}

function boxCorners(cx: number, cy: number, hw: number, hh: number, angle: number): Vec2[] {
  return [
    [-hw, -hh],
    [hw, -hh],
    [hw, hh],
    [-hw, hh],
  ].map(([lx, ly]) => {
    const p = rotate(lx as number, ly as number, angle);
    return { x: cx + p.x, y: cy + p.y };
  });
}

function circlePoly(cx: number, cy: number, radius: number, segments = 12): Vec2[] {
  const pts: Vec2[] = [];
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    pts.push({ x: cx + Math.cos(a) * radius, y: cy + Math.sin(a) * radius });
  }
  return pts;
}

/** Spawn grid sizing — must mirror EntityManager.spawnAll cell math. */
function spawnCell(radiusM: number): number {
  return Math.max(2 * radiusM * 1.3, 0.7);
}

interface TrackBuilder {
  readonly W: number;
  readonly s: number;
  readonly r: number;
  readonly statics: StaticObstacleShape[];
  readonly spinners: SpinnerRuntime[];
  readonly pistons: PistonRuntime[];
  readonly boostPads: BoostPadObstacle[];
  readonly sawblades: SawbladeObstacle[];
  readonly windZones: WindZoneObstacle[];
  readonly closingWalls: ClosingWallObstacle[];
  addBox(
    kind: StaticObstacleShape['kind'],
    cx: number,
    cy: number,
    hw: number,
    hh: number,
    angle: number,
    restitution?: number,
  ): void;
  addSegment(
    kind: StaticObstacleShape['kind'],
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    restitution?: number,
  ): void;
  addPolygon(kind: StaticObstacleShape['kind'], pts: Vec2[], restitution?: number): void;
  addPeg(cx: number, cy: number, radius: number, restitution?: number): void;
  addSpinner(cx: number, cy: number, radius: number, omega: number, blades: number): void;
  addPiston(spec: {
    originX: number;
    originY: number;
    width: number;
    height: number;
    axisX: number;
    axisY: number;
    travel: number;
    speedRadPerSec: number;
    phaseOffset: number;
    restitution?: number;
    motionProfile?: PistonMotionProfile;
    crushesOrbs?: boolean;
    anvilY?: number;
  }): void;
  addBoostPad(spec: {
    x: number;
    y: number;
    width: number;
    height: number;
    dirX: number;
    dirY: number;
    boostSpeed?: number;
    cooldownTicks?: number;
  }): void;
}

function createBuilder(params: ArenaBuildParams): TrackBuilder {
  const { world, rapier, rng } = params;
  const W = P.width;
  const s = params.spacingM;
  const r = params.creatureRadiusM;
  const statics: StaticObstacleShape[] = [];
  const spinners: SpinnerRuntime[] = [];
  const pistons: PistonRuntime[] = [];
  const boostPads: BoostPadObstacle[] = [];
  const sawblades: SawbladeObstacle[] = [];
  const windZones: WindZoneObstacle[] = [];
  const closingWalls: ClosingWallObstacle[] = [];
  let nextId = 0;

  const fixed = world.createRigidBody(rapier.RigidBodyDesc.fixed());

  const addBox: TrackBuilder['addBox'] = (
    kind,
    cx,
    cy,
    hw,
    hh,
    angle,
    restitution = P.staticRestitution,
  ) => {
    world.createCollider(
      rapier.ColliderDesc.cuboid(hw, hh)
        .setTranslation(cx, cy)
        .setRotation(angle)
        .setFriction(P.staticFriction)
        .setRestitution(restitution)
        .setCollisionGroups(COLLISION_MASK.WORLD_STATIC),
      fixed,
    );
    statics.push({ id: nextId++, kind, points: boxCorners(cx, cy, hw, hh, angle) });
  };

  const addSegment: TrackBuilder['addSegment'] = (kind, x1, y1, x2, y2, restitution) => {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.hypot(dx, dy);
    addBox(
      kind,
      (x1 + x2) / 2,
      (y1 + y2) / 2,
      len / 2,
      P.rampThickness / 2,
      Math.atan2(dy, dx),
      restitution,
    );
  };

  const addPolygon: TrackBuilder['addPolygon'] = (kind, pts, restitution = P.staticRestitution) => {
    const flat = new Float32Array(pts.flatMap((p) => [p.x, p.y]));
    const desc = rapier.ColliderDesc.convexHull(flat);
    if (!desc) throw new Error('ProceduralTrackGen: invalid convex polygon');
    world.createCollider(
      desc
        .setFriction(P.staticFriction)
        .setRestitution(restitution)
        .setCollisionGroups(COLLISION_MASK.WORLD_STATIC),
      fixed,
    );
    statics.push({ id: nextId++, kind, points: pts });
  };

  const addPeg: TrackBuilder['addPeg'] = (cx, cy, radius, restitution = P.pegRestitution) => {
    world.createCollider(
      rapier.ColliderDesc.ball(radius)
        .setTranslation(cx, cy)
        .setFriction(0.1)
        .setRestitution(restitution)
        .setCollisionGroups(COLLISION_MASK.WORLD_STATIC),
      fixed,
    );
    statics.push({ id: nextId++, kind: 'peg', points: circlePoly(cx, cy, radius, 12) });
  };

  const addSpinner: TrackBuilder['addSpinner'] = (cx, cy, radius, omega, blades) => {
    const phase = rng.range(0, Math.PI * 2);
    const body = world.createRigidBody(
      rapier.RigidBodyDesc.kinematicPositionBased().setTranslation(cx, cy).setRotation(phase),
    );
    const bladeHalfThick = 0.32;
    const localPolygons: Vec2[][] = [];
    for (let i = 0; i < blades; i++) {
      const a = (i * Math.PI) / blades;
      world.createCollider(
        rapier.ColliderDesc.cuboid(radius, bladeHalfThick)
          .setRotation(a)
          .setFriction(0.2)
          .setRestitution(0.45)
          .setCollisionGroups(COLLISION_MASK.WORLD_STATIC),
        body,
      );
      localPolygons.push(boxCorners(0, 0, radius, bladeHalfThick, a));
    }
    const hubR = 0.72;
    world.createCollider(
      rapier.ColliderDesc.ball(hubR).setCollisionGroups(COLLISION_MASK.WORLD_STATIC),
      body,
    );
    localPolygons.push(circlePoly(0, 0, hubR, 10));
    spinners.push({
      obstacle: {
        id: nextId++,
        kind: 'spinner',
        centerX: cx,
        centerY: cy,
        radius,
        localPolygons,
        omega,
        blades,
        phase,
        angle: phase,
      },
      body,
      phase,
      omega,
    });
  };

  const addPiston: TrackBuilder['addPiston'] = (spec) => {
    const axisLen = Math.hypot(spec.axisX, spec.axisY);
    const ax = axisLen > 1e-6 ? spec.axisX / axisLen : 1;
    const ay = axisLen > 1e-6 ? spec.axisY / axisLen : 0;
    const safeTravel = Math.max(0.5, spec.travel);
    const motionProfile: PistonMotionProfile = spec.motionProfile ?? 'sine';
    const crushesOrbs = spec.crushesOrbs ?? false;
    const anvilY = spec.anvilY ?? spec.originY + ay * safeTravel + spec.height * 0.5;
    const safeSpeed =
      motionProfile === 'crusher'
        ? Math.min(Math.max(0.4, spec.speedRadPerSec), 4.0)
        : Math.min(
            Math.max(0.2, spec.speedRadPerSec),
            (2 * MAX_SINE_PISTON_PEAK_SPEED_MPS) / safeTravel,
          );
    const restitution = spec.restitution ?? 0.72;

    // Exact tick-0 pose from phaseOffset so pistons never teleport on tick 1
    const initPhase01 = computePistonPhase01(0, safeSpeed, spec.phaseOffset);
    const initExt01 =
      motionProfile === 'crusher'
        ? evalCrusherProfile(initPhase01)
        : 0.5 * (1 - Math.cos(spec.phaseOffset));
    const initExt = initExt01 * safeTravel;
    const initX = spec.originX + ax * initExt;
    const initY = spec.originY + ay * initExt;

    const body = world.createRigidBody(
      rapier.RigidBodyDesc.kinematicPositionBased().setTranslation(initX, initY),
    );
    const collider = world.createCollider(
      rapier.ColliderDesc.cuboid(spec.width * 0.5, spec.height * 0.5)
        .setFriction(0.2)
        .setRestitution(restitution)
        .setCollisionGroups(COLLISION_MASK.WORLD_STATIC),
      body,
    );

    pistons.push({
      obstacle: {
        id: nextId++,
        kind: 'piston',
        colliderHandle: collider.handle,
        originX: spec.originX,
        originY: spec.originY,
        width: spec.width,
        height: spec.height,
        axisX: ax,
        axisY: ay,
        travel: safeTravel,
        speedRadPerSec: safeSpeed,
        phaseOffset: spec.phaseOffset,
        restitution,
        motionProfile,
        crushesOrbs,
        anvilY,
        phase01: initPhase01,
        inCrushWindow: crushesOrbs && isCrusherInCrushWindow(initPhase01),
        prevX: initX,
        prevY: initY,
        x: initX,
        y: initY,
      },
      body,
    });
  };

  /**
   * Registers a directional Boost Pad in world meters.
   * Guardrail #1: strictly derives `angle = Math.atan2(dirY, dirX)` so oriented-box hit detection,
   * 2.5D emitter plate, neon side rails, and scrolling `+X` chevrons remain 100% aligned.
   */
  const addBoostPad: TrackBuilder['addBoostPad'] = (spec) => {
    const len = Math.hypot(spec.dirX, spec.dirY);
    const dx = len > 1e-6 ? spec.dirX / len : 0;
    const dy = len > 1e-6 ? spec.dirY / len : -1;
    const angle = Math.atan2(dy, dx);
    const boostSpeed = Math.max(14, Math.min(22, spec.boostSpeed ?? 18));
    const cooldownTicks = Math.max(6, Math.round(spec.cooldownTicks ?? 18));

    boostPads.push({
      id: nextId++,
      kind: 'boostPad',
      x: spec.x,
      y: spec.y,
      width: Math.max(2.0, spec.width),
      height: Math.max(1.0, spec.height),
      angle,
      dirX: dx,
      dirY: dy,
      boostSpeed,
      cooldownTicks,
    });
  };

  return {
    W,
    s,
    r,
    statics,
    spinners,
    pistons,
    boostPads,
    sawblades,
    windZones,
    closingWalls,
    addBox,
    addSegment,
    addPolygon,
    addPeg,
    addSpinner,
    addPiston,
    addBoostPad,
  };
}

/** Preset 1: The Abyssal Plunge — multi-phase vertical tower tuned for 00:00 → 02:20 pacing. */
function buildAbyssalPlunge(b: TrackBuilder, startY: number): { endY: number; gateZoneY: number } {
  const { W, s } = b;
  const slopeTan = Math.tan(P.minRampSlope);
  const rampX = W * P.rampReach;
  const drop = rampX * slopeTan;
  const clear = 3.8 + 1.4 * s;
  let y = startY;

  // Phase 1: Steep top entry funnel (zero flat corner ledges) + Upper zig-zag cascade
  const funnelGapHalf = 4.0 + s * 0.9;
  b.addSegment('funnel', 0, y - 1.2, W / 2 - funnelGapHalf, y + P.funnelDrop);
  b.addSegment('funnel', W, y - 1.2, W / 2 + funnelGapHalf, y + P.funnelDrop);
  y += P.funnelDrop;

  for (let tier = 0; tier < 4; tier++) {
    y += clear;
    const fromLeft = tier % 2 === 0;
    if (fromLeft) {
      b.addSegment('ramp', 0, y, rampX, y + drop);
      const laneCx = (rampX + W) * 0.5;
      b.addSpinner(laneCx, y + drop + 1.4, P.spinnerRadius, P.spinnerSpeed, 3);
    } else {
      b.addSegment('ramp', W, y, W - rampX, y + drop);
      const laneCx = (W - rampX) * 0.5;
      b.addSpinner(laneCx, y + drop + 1.4, P.spinnerRadius, -P.spinnerSpeed, 3);
    }
    // Staggered bumper pegs above ramp to disperse pack without stalling
    const pegY = y - clear * 0.42;
    for (let k = 1; k <= 4; k++) {
      const px = (W / 5) * k + (tier % 2 === 0 ? 1.26 : -1.26);
      b.addPeg(px, pegY, 0.72);
    }
    y += drop + P.spinnerRadius + 1.4;
  }

  // Phase 2: Mid-Upper Collector V → Sudden Death Gate & Spinner Gate choke
  y += clear;
  const vGapHalf = 3.4 + s * 0.7;
  b.addSegment('funnel', 0, y, W / 2 - vGapHalf, y + 6);
  b.addSegment('funnel', W, y, W / 2 + vGapHalf, y + 6);
  y += 6;

  const gateZoneY = y + 3.8;
  y = gateZoneY + 4.2;

  // Phase 3: Mid-Course Splitter Wedge (0.06m apex micro-offset prevents dead-center stall) + Twin Gears
  const splitX = W / 2 + 0.06;
  b.addPolygon('splitter', [
    { x: splitX, y },
    { x: splitX + P.splitterHalfWidth, y: y + P.splitterHeight },
    { x: splitX - P.splitterHalfWidth, y: y + P.splitterHeight },
  ]);
  y += P.splitterHeight + 2.2 + P.twinSpinnerRadius;
  b.addSpinner(W * 0.24, y, P.twinSpinnerRadius, P.twinSpinnerSpeed, 3);
  b.addSpinner(W * 0.76, y, P.twinSpinnerRadius, -P.twinSpinnerSpeed, 3);
  y += P.twinSpinnerRadius + clear;

  // Phase 4: Lower Baffle Grid + Twin Zig-Zag Ramps
  for (let row = 0; row < 4; row++) {
    const cols = row % 2 === 0 ? 6 : 5;
    const stepX = (W - 8) / cols;
    const offsetX = row % 2 === 0 ? 4 + stepX * 0.5 : 4 + stepX;
    for (let c = 0; c < cols; c++) {
      b.addPeg(offsetX + c * stepX + (row % 2 === 0 ? 0.05 : -0.05), y, 0.78);
    }
    y += 4.2 + s * 0.7;
  }

  // Two final alternating ramps leading into central drop funnel
  for (let t = 0; t < 2; t++) {
    const fromLeft = t % 2 === 0;
    if (fromLeft) b.addSegment('ramp', 0, y, rampX, y + drop);
    else b.addSegment('ramp', W, y, W - rampX, y + drop);
    y += drop + clear;
  }

  // Final central drop funnel toward catch basin
  const dropGapHalf = 3.2 + s * 0.9;
  b.addSegment('funnel', 0, y, W / 2 - dropGapHalf, y + 6.5);
  b.addSegment('funnel', W, y, W / 2 + dropGapHalf, y + 6.5);
  y += 6.5 + 3.5;

  return { endY: y, gateZoneY };
}

/** Preset 2: Spinner Gauntlet — vertical cascade of counter-rotating gears & choke gates. */
function buildSpinnerGauntlet(b: TrackBuilder, startY: number): { endY: number; gateZoneY: number } {
  const { W, s } = b;
  let y = startY;

  // Steep top entry funnel (closes corner ledges)
  const gap = 4.2 + s * 0.8;
  b.addSegment('funnel', 0, y - 1.2, W / 2 - gap, y + 6.5);
  b.addSegment('funnel', W, y - 1.2, W / 2 + gap, y + 6.5);
  y += 6.5 + 4;

  let gateZoneY = y + 60;

  // 7 rows of counter-rotating gears with angled wall kickers
  for (let row = 0; row < 7; row++) {
    const even = row % 2 === 0;
    const rad = even ? 3.4 : 2.9;
    const spd = (even ? 1 : -1) * (1.5 + (row % 3) * 0.25);

    if (even) {
      b.addSpinner(W * 0.28, y, rad, spd, 3);
      b.addSpinner(W * 0.72, y, rad, -spd, 3);
      // Center bumper peg with micro-offset
      b.addPeg(W * 0.5 + (row % 4 === 0 ? 0.08 : -0.08), y - 1.2, 0.9);
    } else {
      b.addSpinner(W * 0.5, y, rad + 0.6, spd, 4);
      // Angled side kickers (steep slope — zero stall)
      b.addSegment('ramp', 0, y - 2.5, W * 0.22, y + 1.8);
      b.addSegment('ramp', W, y - 2.5, W * 0.78, y + 1.8);
    }

    if (row === 3) {
      // Mid-course choke funnel + gate zone
      y += rad + 4 + s * 0.6;
      const chokeGap = 3.6 + s * 0.7;
      b.addSegment('funnel', 0, y, W / 2 - chokeGap, y + 5.5);
      b.addSegment('funnel', W, y, W / 2 + chokeGap, y + 5.5);
      y += 5.5;
      gateZoneY = y + 3.6;
      y = gateZoneY + 5.5 + s * 0.6;
    } else {
      y += rad * 2 + 4.8 + s * 1.1;
    }
  }

  return { endY: y + 4, gateZoneY };
}

/** Preset 3: Pinball Drop — high-restitution peg grid, angled kickers & dual-lane funnels. */
function buildPinballDrop(b: TrackBuilder, startY: number): { endY: number; gateZoneY: number } {
  const { W, s } = b;
  let y = startY;

  // Steep top-corner spawn exit guides so zero orbs can camp at the top corners
  b.addSegment('funnel', 0, y - 1.2, 8.5, y + 4.2, P.pegRestitution);
  b.addSegment('funnel', W, y - 1.2, W - 8.5, y + 4.2, P.pegRestitution);

  // Top center splitter (0.06m micro-offset prevents dead-center stall) distributes into dual pinball fields
  const topSplitX = W / 2 + 0.06;
  b.addPolygon(
    'splitter',
    [
      { x: topSplitX, y: y + 1.2 },
      { x: topSplitX + 5.5, y: y + 5.7 },
      { x: topSplitX - 5.5, y: y + 5.7 },
    ],
    P.pegRestitution,
  );
  y += 9.5;

  const rowGap = 3.8 + s * 0.8;
  // Upper pinball peg field (7 staggered rows + angled side kickers)
  for (let row = 0; row < 7; row++) {
    const even = row % 2 === 0;
    const cols = even ? 7 : 6;
    const margin = 5;
    const stepX = (W - margin * 2) / (cols - 1);
    for (let c = 0; c < cols; c++) {
      const px = margin + c * stepX + (even ? 0 : stepX * 0.12 * (c % 2 === 0 ? 1 : -1));
      b.addPeg(px, y, 0.82, P.pegRestitution);
    }
    if (row === 2 || row === 5) {
      b.addSegment('ramp', 0, y - 1.5, 6.5, y + 2.0, P.pegRestitution);
      b.addSegment('ramp', W, y - 1.5, W - 6.5, y + 2.0, P.pegRestitution);
    }
    y += rowGap;
  }

  // Dual-lane collector funnel → Gate Zone
  const midGap = 3.5 + s * 0.8;
  b.addSegment('funnel', 0, y, W / 2 - midGap, y + 6, P.pegRestitution);
  b.addSegment('funnel', W, y, W / 2 + midGap, y + 6, P.pegRestitution);
  y += 6;
  const gateZoneY = y + 3.6;
  y = gateZoneY + 5;

  // Central kicker spinner + lower high-bounce peg field (7 rows)
  b.addSpinner(W * 0.5, y + 2, 3.2, 2.0, 3);
  y += 8.5;

  for (let row = 0; row < 7; row++) {
    const even = row % 2 === 0;
    const cols = even ? 6 : 7;
    const margin = 5;
    const stepX = (W - margin * 2) / (cols - 1);
    for (let c = 0; c < cols; c++) {
      b.addPeg(margin + c * stepX, y, 0.8, P.pegRestitution);
    }
    if (row === 3) {
      b.addPolygon('splitter', [
        { x: W * 0.3, y: y + 1.2 },
        { x: W * 0.3 + 3.4, y: y + 4.2 },
        { x: W * 0.3 - 3.4, y: y + 4.2 },
      ], P.pegRestitution);
      b.addPolygon('splitter', [
        { x: W * 0.7, y: y + 1.2 },
        { x: W * 0.7 + 3.4, y: y + 4.2 },
        { x: W * 0.7 - 3.4, y: y + 4.2 },
      ], P.pegRestitution);
      y += 3.5;
    }
    y += rowGap;
  }

  return { endY: y + 4, gateZoneY };
}

/**
 * Preset 5: Gravity Chamber — open central zero-obstruction battle chamber engineered for
 * cross-shaft Boost Pads, drifting Black Hole, Gravity Flip anti-gravity collisions, and
 * lower lava-rescue thrusters.
 * Guardrail #2: opposing pads are staggered vertically & aimed away from other pad footprints
 * so orbs never enter infinite 180-degree ping-pong loops when Rising Lava is off.
 */
function buildGravityChamber(b: TrackBuilder, startY: number): { endY: number; gateZoneY: number } {
  const { W, s } = b;
  let y = startY;

  // 1. Steep top entry funnel (zero flat corner ledges)
  const topGap = 4.4 + s * 0.8;
  b.addSegment('funnel', 0, y - 1.2, W / 2 - topGap, y + 6.5);
  b.addSegment('funnel', W, y - 1.2, W / 2 + topGap, y + 6.5);
  y += 6.5 + 3.8 + s * 0.7;

  // 2. Upper staggered launch ramps feeding angled cross-shaft Boost Pads (aimed diagonally down)
  b.addSegment('ramp', 0, y, W * 0.4, y + 4.0);
  b.addBoostPad({
    x: W * 0.42,
    y: y + 2.7,
    width: 5.4,
    height: 1.65,
    dirX: 0.88,
    dirY: 0.47,
    boostSpeed: 18.5,
  });
  b.addPeg(W * 0.78, y + 1.8, 0.82, P.pegRestitution);
  y += 7.2 + s * 1.1;

  b.addSegment('ramp', W, y, W * 0.6, y + 4.0);
  b.addBoostPad({
    x: W * 0.58,
    y: y + 2.7,
    width: 5.4,
    height: 1.65,
    dirX: -0.88,
    dirY: 0.47,
    boostSpeed: 18.5,
  });
  b.addPeg(W * 0.22, y + 1.8, 0.82, P.pegRestitution);
  y += 7.4 + s * 0.9;

  // 3. Wide central zero-obstruction battle chamber (ideal for Black Hole & Gravity Flip chaos)
  // Framed by staggered high-bounce side rebound pegs + vertically staggered mid-chamber side kickers
  const chamberTop = y;
  const chamberH = 24.0 + s * 1.6;
  const sidePegCount = 4;
  for (let i = 0; i < sidePegCount; i++) {
    const py = chamberTop + ((i + 0.5) / sidePegCount) * chamberH;
    const inset = i % 2 === 0 ? 4.0 : 6.4;
    b.addPeg(inset, py, 0.88, P.pegRestitution);
    b.addPeg(W - inset, py + 1.4, 0.88, P.pegRestitution);
  }

  // Mid-chamber angled kick pads staggered by ~9m vertically (aimed into open central void — zero 180-deg loop)
  b.addBoostPad({
    x: 6.4,
    y: chamberTop + chamberH * 0.3,
    width: 5.2,
    height: 1.65,
    dirX: 0.86,
    dirY: -0.51,
    boostSpeed: 17.5,
  });
  b.addBoostPad({
    x: W - 6.4,
    y: chamberTop + chamberH * 0.7,
    width: 5.2,
    height: 1.65,
    dirX: -0.86,
    dirY: -0.51,
    boostSpeed: 17.5,
  });

  y = chamberTop + chamberH + 2.0;

  // 4. Mid-lower collector deflectors -> Sudden Death Gate zone -> splitter wedge & bumper pins
  b.addSegment('funnel', 0, y, W * 0.28, y + 4.8);
  b.addSegment('funnel', W, y, W * 0.72, y + 4.8);
  y += 4.8;

  const gateZoneY = y + 3.8;
  y = gateZoneY + 4.8 + s * 0.6;

  const splitX = W / 2 + 0.06;
  b.addPolygon('splitter', [
    { x: splitX, y },
    { x: splitX + 5.4, y: y + 4.6 },
    { x: splitX - 5.4, y: y + 4.6 },
  ]);
  b.addPeg(W * 0.24, y + 3.4, 0.85, P.pegRestitution);
  b.addPeg(W * 0.76, y + 3.4, 0.85, P.pegRestitution);
  y += 8.4 + s * 0.9;

  // 5. Lower Lava-Rescue upward Boost Pads along left/right edges (staggered vertically, clear of walls)
  b.addBoostPad({
    x: 6.4,
    y: y + 2.4,
    width: 5.6,
    height: 1.75,
    dirX: 0.36,
    dirY: -0.93,
    boostSpeed: 21.0,
  });
  b.addBoostPad({
    x: W - 6.4,
    y: y + 4.2,
    width: 5.6,
    height: 1.75,
    dirX: -0.36,
    dirY: -0.93,
    boostSpeed: 21.0,
  });
  // Center rebound pegs keep basin exits dynamic
  b.addPeg(W * 0.38, y + 3.2, 0.8, P.pegRestitution);
  b.addPeg(W * 0.62, y + 3.2, 0.8, P.pegRestitution);
  y += 7.5;

  return { endY: y, gateZoneY };
}

function createArenaPreStep(b: TrackBuilder): Arena['preStep'] {
  return (nextSimTime: number, onPistonSlam?: (piston: PistonObstacle) => void): void => {
    for (const sp of b.spinners) {
      const angle = sp.phase + sp.omega * nextSimTime;
      sp.body.setNextKinematicRotation(angle);
      sp.obstacle.angle = angle;
    }
    for (const ps of b.pistons) {
      const o = ps.obstacle;
      // Snapshot previous pose for 0.25x Auto Slow-Mo visual interpolation
      o.prevX = o.x;
      o.prevY = o.y;
      const prevPhase01 = o.phase01;
      const nextPhase01 = computePistonPhase01(nextSimTime, o.speedRadPerSec, o.phaseOffset);
      o.phase01 = nextPhase01;

      const ext01 =
        o.motionProfile === 'crusher'
          ? evalCrusherProfile(nextPhase01)
          : 0.5 * (1 - Math.cos(nextSimTime * o.speedRadPerSec + o.phaseOffset));
      const ext = ext01 * o.travel;
      const nx = o.originX + o.axisX * ext;
      const ny = o.originY + o.axisY * ext;
      ps.body.setNextKinematicTranslation({ x: nx, y: ny });
      o.x = nx;
      o.y = ny;

      if (o.crushesOrbs && o.motionProfile === 'crusher') {
        o.inCrushWindow = isCrusherInCrushWindow(nextPhase01);
        const crossedSlam =
          (prevPhase01 < CRUSHER_DWELL_START && nextPhase01 >= CRUSHER_DWELL_START) ||
          (prevPhase01 > nextPhase01 && nextPhase01 >= CRUSHER_DWELL_START);
        if (crossedSlam && onPistonSlam) {
          onPistonSlam(o);
        }
      } else {
        o.inCrushWindow = false;
      }
    }
    for (let si = 0; si < b.sawblades.length; si++) {
      const saw = b.sawblades[si] as SawbladeObstacle;
      stepSawbladePose(saw, nextSimTime, false);
    }
    for (let wi = 0; wi < b.windZones.length; wi++) {
      const zone = b.windZones[wi] as WindZoneObstacle;
      stepWindZoneState(zone, nextSimTime, 0);
    }
    for (let ci = 0; ci < b.closingWalls.length; ci++) {
      const wall = b.closingWalls[ci] as ClosingWallObstacle;
      stepClosingWallPose(wall, nextSimTime, 0, false);
    }
  };
}

/**
 * Preset 4: Hydraulic Crusher — Extended 3-Sector Horizontal Industrial Gauntlet (~108m x 19m).
 * Orbs drop from a left entry hopper onto a 2.65 m/s conveyor-driven steel floor (y = 18.0m)
 * and race left-to-right beneath 12 ceiling-mounted vertical hydraulic presses across 3 escalating
 * sectors toward the FINISH gate (x = 100.0m), tuned for the 28–48s YouTube Shorts sweet spot.
 */
function buildHorizontalHydraulicCrusher(params: ArenaBuildParams, label: string): Arena {
  const b = createBuilder(params);
  const s = b.s;
  const topY = 1.0; // interior ceiling surface (0..1m solid ceiling slab)
  const floorY = 18.0; // interior steel conveyor floor surface (18..19m solid floor slab)
  const wt = P.wallThickness;

  // Dynamic left entry hopper width so spawnCount up to 250 always fits cleanly
  const cell = spawnCell(b.r);
  const spawnMinY = topY + 0.8;
  const spawnMaxY = 12.8;
  const spawnRows = Math.max(1, Math.floor((spawnMaxY - spawnMinY) / cell));
  const requiredCols = Math.ceil(params.spawnCount / spawnRows);
  const spawnMinX = 1.0;
  const spawnW = Math.max(8.4, requiredCols * cell + 0.45);
  const spawnMaxX = spawnMinX + spawnW;
  const spawn: Bounds = { minX: spawnMinX, maxX: spawnMaxX, minY: spawnMinY, maxY: spawnMaxY };

  // Gentle left entry chute below spawn region feeding orbs smoothly rightward onto conveyor floor
  b.addSegment('funnel', 0, 13.7, Math.min(spawnMaxX - 0.6, 8.6), floorY - 0.65, 0.28);

  // Spacing adjustment around default 1.625m (65px) keeps 3-sector proportions clean across slider bounds
  const gapScale = Math.max(0.8, Math.min(1.25, 1 + (s - 1.625) * 0.12));

  // 12 vertical hydraulic presses mounted beneath an armored overhead steel gantry (y = 1.0..5.8m)
  const gantryBottomY = 5.8;
  const pressRamH = 3.4;
  const pressOriginY = gantryBottomY + pressRamH * 0.5 + 0.35; // tucked crisply right beneath gantry
  const slamToleranceM = 0.02;
  const pressTravel = floorY - pressRamH * 0.5 - pressOriginY - slamToleranceM;

  interface PressSpec {
    readonly gapBefore: number;
    readonly width: number;
    readonly speed: number;
    readonly phaseFrac: number;
    readonly floorBumpAfter?: boolean;
    readonly overheadPegAfter?: boolean;
    readonly bumperClusterAfter?: boolean;
  }

  const pressSpecs: readonly PressSpec[] = [
    // Sector 1 — Entry & Wave Rhythm (x ≈ 14m–38m, 4 presses)
    { gapBefore: 1.4, width: 2.9, speed: 1.95, phaseFrac: 0.2, floorBumpAfter: true },
    { gapBefore: 3.4, width: 3.1, speed: 1.95, phaseFrac: 0.7, overheadPegAfter: true },
    { gapBefore: 3.5, width: 3.2, speed: 2.1, phaseFrac: 0.35, floorBumpAfter: true },
    { gapBefore: 3.5, width: 3.0, speed: 2.1, phaseFrac: 0.85, bumperClusterAfter: true },

    // Sector 2 — Bumper Chokepoint & Twin Crushers (x ≈ 42m–70m, 4 presses)
    { gapBefore: 6.8, width: 3.4, speed: 2.25, phaseFrac: 0.15, floorBumpAfter: true },
    { gapBefore: 3.8, width: 3.2, speed: 2.4, phaseFrac: 0.62, bumperClusterAfter: true },
    { gapBefore: 6.6, width: 3.0, speed: 2.65, phaseFrac: 0.08 },
    { gapBefore: 1.6, width: 3.0, speed: 2.65, phaseFrac: 0.56, floorBumpAfter: true },

    // Sector 3 — High-Speed Gauntlet & Final Colossus (x ≈ 74m–96m, 4 presses)
    { gapBefore: 4.0, width: 3.1, speed: 2.85, phaseFrac: 0.28, overheadPegAfter: true },
    { gapBefore: 3.4, width: 3.2, speed: 3.05, phaseFrac: 0.76, floorBumpAfter: true },
    { gapBefore: 3.3, width: 3.4, speed: 3.15, phaseFrac: 0.18, overheadPegAfter: true },
    { gapBefore: 3.4, width: 4.8, speed: 2.35, phaseFrac: 0.5 },
  ];

  const baseStartX = Math.max(12.0, spawnMaxX + 1.4);
  const gantryStartX = baseStartX - 0.2;
  let cursorX = baseStartX;
  const pressCenters: { readonly x: number; readonly halfW: number }[] = [];

  for (let i = 0; i < pressSpecs.length; i++) {
    const spec = pressSpecs[i] as PressSpec;
    const gap = spec.gapBefore * gapScale;
    const cx = cursorX + gap + spec.width * 0.5;
    pressCenters.push({ x: cx, halfW: spec.width * 0.5 });

    b.addPiston({
      originX: cx,
      originY: pressOriginY,
      width: spec.width,
      height: pressRamH,
      axisX: 0,
      axisY: 1,
      travel: pressTravel,
      speedRadPerSec: spec.speed,
      phaseOffset: spec.phaseFrac * TWO_PI,
      restitution: 0.22,
      motionProfile: 'crusher',
      crushesOrbs: true,
      anvilY: floorY,
    });

    cursorX = cx + spec.width * 0.5;
  }

  const finishLineX = Math.max(100.0, cursorX + 4.0);
  const corridorW = Math.max(106.5, finishLineX + 6.5);

  // Overhead armored steel press gantry spanning all 12 press bays (y = 1.0..5.8m)
  const gantryEndX = cursorX + 1.6;
  const gantryW = gantryEndX - gantryStartX;
  const gantryH = gantryBottomY - topY;
  b.addBox(
    'wall',
    gantryStartX + gantryW * 0.5,
    topY + gantryH * 0.5,
    gantryW * 0.5,
    gantryH * 0.5,
    0,
    0.2,
  );

  // Inter-bay floor speed-bumps, overhead deflectors & Sector 2 staggered rebound bumper clusters
  for (let i = 0; i < pressSpecs.length - 1; i++) {
    const spec = pressSpecs[i] as PressSpec;
    const leftPress = pressCenters[i] as { readonly x: number; readonly halfW: number };
    const rightPress = pressCenters[i + 1] as { readonly x: number; readonly halfW: number };
    const leftEdge = leftPress.x + leftPress.halfW;
    const rightEdge = rightPress.x - rightPress.halfW;
    const bayGap = rightEdge - leftEdge;
    if (bayGap < 1.8) continue;
    const midX = (leftEdge + rightEdge) * 0.5;

    if (spec.bumperClusterAfter && bayGap >= 4.4) {
      // Staggered rebound bumper cluster slows runaway leaders & bunches rivals for overtakes
      const cx1 = leftEdge + bayGap * 0.32;
      const cx2 = leftEdge + bayGap * 0.68;
      b.addPeg(cx1, floorY - 3.6, 0.52, 0.62);
      b.addPeg(midX, floorY - 1.65, 0.48, 0.58);
      b.addPeg(cx2, floorY - 3.4, 0.52, 0.62);
      b.addPeg(midX, floorY - 5.6, 0.54, 0.55);
    } else {
      if (spec.floorBumpAfter) {
        // Low-profile floor speed-bump keeps orbs jostling without trapping them
        b.addPeg(midX, floorY - 0.06, 0.34, 0.42);
      }
      if (spec.overheadPegAfter) {
        // Mid-corridor deflector keeps airborne bounces inside the press tunnel
        b.addPeg(midX, 11.8, 0.54, 0.52);
      }
    }
  }

  // Solid steel conveyor floor (y = 18..20m), ceiling slab (y = 0..1m), left & right catch walls
  const floorHalfH = 1.0;
  b.addBox('basin', corridorW / 2, floorY + floorHalfH, corridorW / 2 + wt, floorHalfH, 0, 0.16);
  const ceilingHalfH = 0.5;
  b.addBox('wall', corridorW / 2, topY - ceilingHalfH, corridorW / 2 + wt, ceilingHalfH, 0);
  const wallTop = topY - 2 * ceilingHalfH;
  const wallBottom = floorY + 2 * floorHalfH;
  const wallHalfH = (wallBottom - wallTop) / 2;
  const wallCy = (wallTop + wallBottom) / 2;
  b.addBox('wall', -wt / 2, wallCy, wt / 2, wallHalfH, 0);
  b.addBox('wall', corridorW + wt / 2, wallCy, wt / 2, wallHalfH, 0);

  return {
    presetId: params.presetId,
    label,
    orientation: 'horizontal',
    conveyorSpeed: 2.65,
    finishLineX,
    bounds: { minX: 0, minY: topY, maxX: corridorW, maxY: floorY },
    spawn,
    spawnZones: [spawn],
    finishGates: [],
    gateZoneY: (topY + floorY) * 0.55,
    statics: b.statics,
    kinematics: b.spinners.map((sp) => sp.obstacle),
    pistons: b.pistons.map((ps) => ps.obstacle),
    boostPads: b.boostPads,
    conveyorBelts: [],
    sawblades: b.sawblades,
    windZones: b.windZones,
    closingWalls: b.closingWalls,
    preStep: createArenaPreStep(b),
  };
}

/**
 * Builds Rapier geometry for all arena presets. All static colliders hang off one fixed body;
 * spinners and pistons are kinematic position-based bodies updated deterministically in `preStep`.
 */
export const buildProceduralTrack: ArenaFactory = (params: ArenaBuildParams): Arena => {
  const presetInfo = OBSTACLE_PRESETS.find((p) => p.id === params.presetId);
  const label = presetInfo?.label ?? 'The Abyssal Plunge';

  if (params.presetId === 'hydraulic-crusher') {
    return buildHorizontalHydraulicCrusher(params, label);
  }

  const b = createBuilder(params);

  // ---- Spawn chamber (sized to fit `spawnCount` creatures cleanly) ----
  const cell = spawnCell(b.r);
  const spawnMinX = 2;
  const spawnMaxX = b.W - 2;
  const cols = Math.max(1, Math.floor((spawnMaxX - spawnMinX) / cell));
  const rows = Math.ceil(params.spawnCount / cols) + 1;
  const spawn: Bounds = { minX: spawnMinX, maxX: spawnMaxX, minY: 1, maxY: 1 + rows * cell + 0.01 };

  const startY = spawn.maxY + 1.5;
  let layout: { endY: number; gateZoneY: number };

  switch (params.presetId) {
    case 'spinner-gauntlet':
      layout = buildSpinnerGauntlet(b, startY);
      break;
    case 'pinball-drop':
      layout = buildPinballDrop(b, startY);
      break;
    case 'gravity-chamber':
      layout = buildGravityChamber(b, startY);
      break;
    case 'abyssal-plunge':
    default:
      layout = buildAbyssalPlunge(b, startY);
      break;
  }

  // ---- Closed catch basin (solid floor sized for full population) ----
  const footprint = 2 * b.r * (2 * b.r) * 1.5;
  const basinDepth = Math.max(12, Math.ceil((params.spawnCount * footprint) / b.W) + 6);
  const floorY = layout.endY + basinDepth;
  const wt = P.wallThickness;
  const floorHalfH = 1.5;
  b.addBox('basin', b.W / 2, floorY + floorHalfH, b.W / 2 + wt, floorHalfH, 0);

  // ---- Enclosure: ceiling + full-height side walls (nothing can escape) ----
  const topY = 0;
  const ceilingHalfH = 0.75;
  b.addBox('wall', b.W / 2, topY - ceilingHalfH, b.W / 2 + wt, ceilingHalfH, 0);
  const wallTop = topY - 2 * ceilingHalfH;
  const wallBottom = floorY + 2 * floorHalfH;
  const wallHalfH = (wallBottom - wallTop) / 2;
  const wallCy = (wallTop + wallBottom) / 2;
  b.addBox('wall', -wt / 2, wallCy, wt / 2, wallHalfH, 0);
  b.addBox('wall', b.W + wt / 2, wallCy, wt / 2, wallHalfH, 0);

  return {
    presetId: params.presetId,
    label,
    orientation: 'vertical',
    conveyorSpeed: 0,
    finishLineX: null,
    bounds: { minX: 0, minY: topY, maxX: b.W, maxY: floorY },
    spawn,
    spawnZones: [spawn],
    finishGates: [],
    gateZoneY: layout.gateZoneY,
    statics: b.statics,
    kinematics: b.spinners.map((sp) => sp.obstacle),
    pistons: b.pistons.map((ps) => ps.obstacle),
    boostPads: b.boostPads,
    conveyorBelts: [],
    sawblades: b.sawblades,
    windZones: b.windZones,
    closingWalls: b.closingWalls,
    preStep: createArenaPreStep(b),
  };
};
