/**
 * Headless Rapier2D Stage Builder & Lossless Preset Exporter (Layer 2).
 * Pure ES2022 + Rapier2D WASM — ZERO React, PixiJS, Zustand, DOM, Math.random, or Date.now.
 */
import { COLLISION_MASK } from '../engine/CollisionGroups';
import {
  STAGE_BLUEPRINT_VERSION,
  getPistonLocalDims,
} from '../engine/constants';
import { copyScheduleFields, hasSchedule, isScheduledActive } from '../engine/ObjectSchedule';
import type {
  Arena,
  BlackHoleObstacle,
  BoostPadObstacle,
  Bounds,
  ClosingWallObstacle,
  ConveyorBeltObstacle,
  KinematicObstacle,
  LaserBeamObstacle,
  LavaZoneObstacle,
  ObstaclePresetId,
  PistonMotionProfile,
  PistonObstacle,
  RapierModule,
  RapierWorld,
  SawbladeObstacle,
  ScheduledFields,
  SpawnZoneBounds,
  StageFinishGate,
  StaticObstacleShape,
  SuddenDeathGateObstacle,
  Vec2,
  WindZoneObstacle,
} from '../engine/types';
import { stepClosingWallPose } from '../rules/ClosingWallsRule';
import { stepSawbladePose } from '../rules/SawbladesRule';
import { stepWindZoneState } from '../rules/WindZonesRule';
import { TRACK_CONSTANTS as P } from './ObstaclePresets';
import {
  CRUSHER_DWELL_START,
  computePistonPhase01,
  evalCrusherProfile,
  isCrusherInCrushWindow,
} from './ProceduralTrackGen';
import {
  canonicalizeConveyorOrientation,
  sanitizeStageBlueprint,
  type BlackHoleSpec,
  type LaserBeamSpec,
  type LavaZoneSpec,
  type StageBlueprint,
  type StageClosingWallBlueprint,
  type StagePistonBlueprint,
  type StageSawbladeBlueprint,
  type StageSpinnerBlueprint,
  type StageWindZoneBlueprint,
  type SuddenDeathGateSpec,
} from './StageBlueprint';
import {
  stepBlackHoleObstacle,
  stepLaserBeamObstacle,
  stepLavaZonePose,
  stepSuddenDeathGateObstacle,
} from './StageHazards';

type RigidBody = ReturnType<RapierWorld['createRigidBody']>;
type Collider = ReturnType<RapierWorld['createCollider']>;

const MAX_SINE_PISTON_PEAK_SPEED_MPS = 6.5;

interface SpinnerRuntime {
  readonly obstacle: KinematicObstacle;
  readonly body: RigidBody;
  readonly phase: number;
  readonly omega: number;
  wasScheduledActive: boolean;
}

interface PistonRuntime {
  readonly obstacle: PistonObstacle;
  readonly body: RigidBody;
  wasScheduledActive: boolean;
}

interface ClosingWallRuntime {
  readonly obstacle: ClosingWallObstacle;
  readonly body: RigidBody;
  readonly onsetTime: number;
  wasScheduledActive: boolean;
}

/** Scheduled interior static collider toggled via `Collider.setEnabled()` in `preStep`. */
interface ScheduledStaticRuntime {
  readonly collider: Collider;
  readonly shape: ScheduledFields;
  wasActive: boolean;
}

interface SuddenDeathGateRuntime {
  readonly obstacle: SuddenDeathGateObstacle;
  readonly leftBody: RigidBody;
  readonly leftCollider: Collider;
  readonly rightBody: RigidBody;
  readonly rightCollider: Collider;
  wasActive: boolean;
}

function rotateVec(x: number, y: number, a: number): Vec2 {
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
    const p = rotateVec(lx as number, ly as number, angle);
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

function polygonCenterAndRadius(pts: readonly Vec2[]): { cx: number; cy: number; r: number } {
  let sx = 0;
  let sy = 0;
  for (const p of pts) {
    sx += p.x;
    sy += p.y;
  }
  const n = Math.max(1, pts.length);
  const cx = sx / n;
  const cy = sy / n;
  let maxDist = 0;
  for (const p of pts) {
    const d = Math.hypot(p.x - cx, p.y - cy);
    if (d > maxDist) maxDist = d;
  }
  return { cx, cy, r: Math.max(0.25, maxDist) };
}

/**
 * Guardrail #3 helper: detects the 4 outer enclosure boundary boxes (`wall` / `basin`) that lie
 * strictly outside/flush with `arena.bounds` so `exportArenaToStageBlueprint()` -> `buildArenaFromBlueprint()`
 * NEVER duplicates outer boundary walls.
 */
function isOuterBoundaryBox(shape: StaticObstacleShape, bounds: Bounds): boolean {
  if (shape.kind !== 'wall' && shape.kind !== 'basin') return false;
  if (shape.points.length < 3) return false;
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const pt of shape.points) {
    if (pt.x < minX) minX = pt.x;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.y > maxY) maxY = pt.y;
  }
  const eps = 0.08;
  return (
    maxX <= bounds.minX + eps ||
    minX >= bounds.maxX - eps ||
    maxY <= bounds.minY + eps ||
    minY >= bounds.maxY - eps
  );
}

/**
 * Builds a complete headless Rapier2D `Arena` from a sanitized JSON `StageBlueprint`.
 * - Constructs outer boundary walls around `[0..width] × [0..height]` exactly once.
 * - Uses shared `getPistonLocalDims()` for multi-axis/angled pistons (Guardrail #2).
 * - Canonicalizes conveyor belts via `canonicalizeConveyorOrientation()` (Guardrail #1).
 * - Constructs stage-placed kinematic `closingWalls` directly at `(originX, originY)` (zero warp impulse)
 *   and steps them with their optional `onsetTime` inside `arena.preStep()` (Guardrail #4).
 */
export function buildArenaFromBlueprint(
  world: RapierWorld,
  rapier: RapierModule,
  rawBlueprint: StageBlueprint,
  presetIdFallback: ObstaclePresetId = 'abyssal-plunge',
): Arena {
  const bp = sanitizeStageBlueprint(rawBlueprint);
  if (!bp) {
    throw new Error('StageBuilder: invalid StageBlueprint');
  }

  const W = bp.width;
  const H = bp.height;
  const wt = P.wallThickness;
  const bounds: Bounds = { minX: 0, minY: 0, maxX: W, maxY: H };

  const fixed = world.createRigidBody(rapier.RigidBodyDesc.fixed());

  const statics: StaticObstacleShape[] = [];
  const spinners: SpinnerRuntime[] = [];
  const pistons: PistonRuntime[] = [];
  const boostPads: BoostPadObstacle[] = [];
  const conveyorBelts: ConveyorBeltObstacle[] = [];
  const sawblades: SawbladeObstacle[] = [];
  const windZones: WindZoneObstacle[] = [];
  const closingWalls: ClosingWallRuntime[] = [];
  const lavaZones: LavaZoneObstacle[] = [];
  const blackHoles: BlackHoleObstacle[] = [];
  const laserBeams: LaserBeamObstacle[] = [];
  const suddenDeathGates: SuddenDeathGateRuntime[] = [];

  let nextId = 1;

  const addBoundaryBox = (
    kind: 'wall' | 'basin',
    cx: number,
    cy: number,
    hw: number,
    hh: number,
    restitution: number,
  ): void => {
    world.createCollider(
      rapier.ColliderDesc.cuboid(hw, hh)
        .setTranslation(cx, cy)
        .setFriction(P.staticFriction)
        .setRestitution(restitution)
        .setCollisionGroups(COLLISION_MASK.WORLD_STATIC),
      fixed,
    );
    statics.push({ id: nextId++, kind, points: boxCorners(cx, cy, hw, hh, 0) });
  };

  // 1. Interior static obstacles from blueprint (skip any stray outer boundary boxes — Guardrail #3)
  const scheduledStatics: ScheduledStaticRuntime[] = [];
  // Conveyor belts own static Rapier deck colliders too, so their deck must toggle together
  // with their force-drive schedule (not merely skip `applyConveyorDrive`).
  const scheduledConveyorColliders: ScheduledStaticRuntime[] = [];
  for (const st of bp.staticObstacles) {
    if (isOuterBoundaryBox(st, bounds)) continue;
    const id = nextId++;
    if (st.kind === 'peg') {
      const { cx, cy, r } = polygonCenterAndRadius(st.points);
      const collider = world.createCollider(
        rapier.ColliderDesc.ball(r)
          .setTranslation(cx, cy)
          .setFriction(0.1)
          .setRestitution(P.pegRestitution)
          .setCollisionGroups(COLLISION_MASK.WORLD_STATIC),
        fixed,
      );
      statics.push({ id, kind: 'peg', points: circlePoly(cx, cy, r, 12), ...copyScheduleFields(st) });
      if (hasSchedule(st)) scheduledStatics.push({ collider, shape: st, wasActive: true });
    } else {
      const flat = new Float32Array(st.points.length * 2);
      for (let i = 0; i < st.points.length; i++) {
        const pt = st.points[i] as Vec2;
        flat[i * 2] = pt.x;
        flat[i * 2 + 1] = pt.y;
      }
      const desc = rapier.ColliderDesc.convexHull(flat);
      if (!desc) continue;
      const collider = world.createCollider(
        desc
          .setFriction(P.staticFriction)
          .setRestitution(P.staticRestitution)
          .setCollisionGroups(COLLISION_MASK.WORLD_STATIC),
        fixed,
      );
      statics.push({
        id,
        kind: st.kind,
        points: st.points.map((p) => ({ x: p.x, y: p.y })),
        ...copyScheduleFields(st),
      });
      if (hasSchedule(st)) scheduledStatics.push({ collider, shape: st, wasActive: true });
    }
  }

  // 2. Placeable Conveyor Belts (static Rapier cuboids + canonical orientation — Guardrail #1)
  for (const rawBelt of bp.conveyorBelts) {
    const canon = canonicalizeConveyorOrientation(rawBelt.dirX, rawBelt.dirY, rawBelt.speed);
    const id = nextId++;
    const belt: ConveyorBeltObstacle = {
      id,
      kind: 'conveyorBelt',
      x: rawBelt.x,
      y: rawBelt.y,
      width: rawBelt.width,
      height: rawBelt.height,
      dirX: canon.dirX,
      dirY: canon.dirY,
      angle: canon.angle,
      speed: canon.speed,
      ...copyScheduleFields(rawBelt),
    };
    const collider = world.createCollider(
      rapier.ColliderDesc.cuboid(belt.width * 0.5, belt.height * 0.5)
        .setTranslation(belt.x, belt.y)
        .setRotation(belt.angle)
        .setFriction(0.35)
        .setRestitution(0.18)
        .setCollisionGroups(COLLISION_MASK.WORLD_STATIC),
      fixed,
    );
    if (hasSchedule(belt)) {
      scheduledConveyorColliders.push({ collider, shape: belt, wasActive: true });
    }
    conveyorBelts.push(belt);
  }

  // 3. Kinematic Spinners
  for (const sp of bp.spinners) {
    const body = world.createRigidBody(
      rapier.RigidBodyDesc.kinematicPositionBased()
        .setTranslation(sp.centerX, sp.centerY)
        .setRotation(sp.phase),
    );
    const bladeHalfThick = 0.32;
    const localPolygons: Vec2[][] = [];
    for (let i = 0; i < sp.blades; i++) {
      const a = (i * Math.PI) / sp.blades;
      world.createCollider(
        rapier.ColliderDesc.cuboid(sp.radius, bladeHalfThick)
          .setRotation(a)
          .setFriction(0.2)
          .setRestitution(0.45)
          .setCollisionGroups(COLLISION_MASK.WORLD_STATIC),
        body,
      );
      localPolygons.push(boxCorners(0, 0, sp.radius, bladeHalfThick, a));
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
        centerX: sp.centerX,
        centerY: sp.centerY,
        radius: sp.radius,
        localPolygons,
        omega: sp.omega,
        blades: sp.blades,
        phase: sp.phase,
        angle: sp.phase,
        ...copyScheduleFields(sp),
      },
      body,
      phase: sp.phase,
      omega: sp.omega,
      wasScheduledActive: true,
    });
  }

  // 4. Kinematic Multi-Axis Pistons (shared getPistonLocalDims — Guardrail #2)
  for (const ps of bp.pistons) {
    const axisLen = Math.hypot(ps.axisX, ps.axisY);
    const ax = axisLen > 1e-6 ? ps.axisX / axisLen : 0;
    const ay = axisLen > 1e-6 ? ps.axisY / axisLen : 1;
    const safeTravel = Math.max(0.2, ps.travel);
    const motionProfile: PistonMotionProfile = ps.motionProfile === 'crusher' ? 'crusher' : 'sine';
    const crushEnabled = ps.crushEnabled ?? ps.crushesOrbs;
    const safeSpeed =
      motionProfile === 'crusher'
        ? Math.min(Math.max(0.4, ps.speedRadPerSec), 4.0)
        : Math.min(
            Math.max(0.2, ps.speedRadPerSec),
            (2 * MAX_SINE_PISTON_PEAK_SPEED_MPS) / safeTravel,
          );
    const dims = getPistonLocalDims({
      width: ps.width,
      height: ps.height,
      axisX: ax,
      axisY: ay,
    });
    const anvilY = ps.anvilY ?? ps.originY + ay * safeTravel + dims.depth * 0.5;
    const initPhase01 = computePistonPhase01(0, safeSpeed, ps.phaseOffset);
    const initExt01 =
      motionProfile === 'crusher'
        ? evalCrusherProfile(initPhase01)
        : 0.5 * (1 - Math.cos(ps.phaseOffset));
    const initExt = initExt01 * safeTravel;
    const initX = ps.originX + ax * initExt;
    const initY = ps.originY + ay * initExt;

    const body = world.createRigidBody(
      rapier.RigidBodyDesc.kinematicPositionBased()
        .setTranslation(initX, initY)
        .setRotation(dims.angle),
    );
    const collider = world.createCollider(
      rapier.ColliderDesc.cuboid(dims.depth * 0.5, dims.span * 0.5)
        .setFriction(0.2)
        .setRestitution(ps.restitution)
        .setCollisionGroups(COLLISION_MASK.WORLD_STATIC),
      body,
    );

    const inCrushWindow =
      crushEnabled &&
      (motionProfile === 'crusher' ? isCrusherInCrushWindow(initPhase01) : initExt01 >= 0.35);

    const pistonObs: PistonObstacle = {
      id: nextId++,
      kind: 'piston',
      colliderHandle: collider.handle,
      originX: ps.originX,
      originY: ps.originY,
      width: ps.width,
      height: ps.height,
      axisX: ax,
      axisY: ay,
      travel: safeTravel,
      speedRadPerSec: safeSpeed,
      phaseOffset: ps.phaseOffset,
      restitution: ps.restitution,
      motionProfile,
      crushesOrbs: crushEnabled,
      crushEnabled,
      anvilY,
      ...(ps.anvilPos !== undefined && ps.anvilPos !== null ? { anvilPos: ps.anvilPos } : {}),
      phase01: initPhase01,
      inCrushWindow,
      prevX: initX,
      prevY: initY,
      x: initX,
      y: initY,
      ...copyScheduleFields(ps),
    };
    pistons.push({ obstacle: pistonObs, body, wasScheduledActive: true });
  }

  // 5. Boost Pads
  for (const pad of bp.boostPads) {
    boostPads.push({
      ...pad,
      id: nextId++,
    });
  }

  // 6. Stage-Placed Circular Sawblades
  for (const sb of bp.sawblades) {
    const saw: SawbladeObstacle = {
      id: nextId++,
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
      ...copyScheduleFields(sb),
    };
    stepSawbladePose(saw, 0, true);
    sawblades.push(saw);
  }

  // 7. Stage-Placed Wind Zones
  for (const wz of bp.windZones) {
    const zone: WindZoneObstacle = {
      id: nextId++,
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
      intensity: 1,
      ...copyScheduleFields(wz),
    };
    stepWindZoneState(zone, 0, 0);
    windZones.push(zone);
  }

  // 8. Stage-Placed Kinematic Closing Walls (constructed directly at originX/originY — Guardrail #4)
  for (const cw of bp.closingWalls) {
    const onsetTime = cw.onsetTime ?? 0;
    const wall: ClosingWallObstacle = {
      id: nextId++,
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
      onsetTime,
      x: cw.originX,
      y: cw.originY,
      prevX: cw.originX,
      prevY: cw.originY,
      travel: 0,
      prevTravel: 0,
      state: 'inactive',
      ...copyScheduleFields(cw),
    };
    stepClosingWallPose(wall, 0, onsetTime, true);
    const body = world.createRigidBody(
      rapier.RigidBodyDesc.kinematicPositionBased().setTranslation(wall.x, wall.y),
    );
    world.createCollider(
      rapier.ColliderDesc.cuboid(wall.width * 0.5, wall.height * 0.5)
        .setFriction(0.2)
        .setRestitution(0.25)
        .setCollisionGroups(COLLISION_MASK.WORLD_STATIC),
      body,
    );
    closingWalls.push({ obstacle: wall, body, onsetTime, wasScheduledActive: true });
  }

  // 8b. Stage-Placed Lava Zones (`static` or `rising`)
  for (const lz of bp.lavaZones ?? []) {
    const zone: LavaZoneObstacle = {
      id: nextId++,
      kind: 'lavaZone',
      x: lz.x,
      y: lz.y,
      width: lz.width,
      height: lz.height,
      mode: lz.mode,
      direction: lz.direction ?? 'up',
      riseSpeed: lz.riseSpeed ?? 1.8,
      maxRise: lz.maxRise ?? Math.min(24, H * 0.5),
      onsetTime: lz.onsetTime ?? 0,
      active: lz.mode === 'static',
      currentRise: 0,
      curMinX: lz.x - lz.width * 0.5,
      curMaxX: lz.x + lz.width * 0.5,
      curMinY: lz.y - lz.height * 0.5,
      curMaxY: lz.y + lz.height * 0.5,
      ...copyScheduleFields(lz),
    };
    stepLavaZonePose(zone, 0);
    lavaZones.push(zone);
  }

  // 8c. Stage-Placed Black Hole Singularities
  for (const bh of bp.blackHoles ?? []) {
    const hole: BlackHoleObstacle = {
      id: nextId++,
      kind: 'blackHole',
      centerX: bh.centerX,
      centerY: bh.centerY,
      pullRadius: bh.pullRadius,
      killRadius: bh.killRadius,
      strength: bh.strength,
      onsetTime: bh.onsetTime ?? 0,
      active: false,
      intensity: 0,
      ...copyScheduleFields(bh),
    };
    stepBlackHoleObstacle(hole, 0);
    blackHoles.push(hole);
  }

  // 8d. Stage-Placed Static / Sweeping Laser Beams
  for (const lb of bp.laserBeams ?? []) {
    const beam: LaserBeamObstacle = {
      id: nextId++,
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
      phase: 'idle',
      currentAngle: lb.angle,
      endX: lb.originX + Math.cos(lb.angle) * lb.length,
      endY: lb.originY + Math.sin(lb.angle) * lb.length,
      ...copyScheduleFields(lb),
    };
    stepLaserBeamObstacle(beam, 0, bounds);
    laserBeams.push(beam);
  }

  // 8e. Stage-Placed Oriented Sudden Death Gates (opposing Rapier kinematic jaws)
  for (const sdg of bp.suddenDeathGates ?? []) {
    const gate: SuddenDeathGateObstacle = {
      id: nextId++,
      kind: 'suddenDeathGate',
      x: sdg.x,
      y: sdg.y,
      width: sdg.width,
      height: sdg.height,
      angle: sdg.angle,
      onsetTime: sdg.onsetTime,
      closeDuration: sdg.closeDuration,
      active: false,
      progress: 0,
      ...copyScheduleFields(sdg),
    };
    stepSuddenDeathGateObstacle(gate, 0);

    const maxJawLen = gate.width * 0.5;
    const jawHalfH = gate.height * 0.5;
    const initActive = gate.progress > 1e-4;
    const initHalfW = initActive ? Math.max(0.06, maxJawLen * gate.progress * 0.5) : 0.1;
    const ux = Math.cos(gate.angle);
    const uy = Math.sin(gate.angle);
    const leftOff = -maxJawLen + initHalfW;
    const rightOff = maxJawLen - initHalfW;

    const leftBody = world.createRigidBody(
      rapier.RigidBodyDesc.kinematicPositionBased()
        .setTranslation(gate.x + ux * leftOff, gate.y + uy * leftOff)
        .setRotation(gate.angle),
    );
    const leftCollider = world.createCollider(
      rapier.ColliderDesc.cuboid(initHalfW, jawHalfH)
        .setEnabled(initActive)
        .setFriction(0.25)
        .setRestitution(0.25)
        .setCollisionGroups(COLLISION_MASK.WORLD_STATIC),
      leftBody,
    );

    const rightBody = world.createRigidBody(
      rapier.RigidBodyDesc.kinematicPositionBased()
        .setTranslation(gate.x + ux * rightOff, gate.y + uy * rightOff)
        .setRotation(gate.angle),
    );
    const rightCollider = world.createCollider(
      rapier.ColliderDesc.cuboid(initHalfW, jawHalfH)
        .setEnabled(initActive)
        .setFriction(0.25)
        .setRestitution(0.25)
        .setCollisionGroups(COLLISION_MASK.WORLD_STATIC),
      rightBody,
    );

    suddenDeathGates.push({
      obstacle: gate,
      leftBody,
      leftCollider,
      rightBody,
      rightCollider,
      wasActive: initActive,
    });
  }

  // 9. Outer Boundary Enclosure Walls (created exactly once around [0..W] × [0..H] — Guardrail #3)
  const floorHalfH = bp.orientation === 'horizontal' ? 1.0 : 1.5;
  const ceilingHalfH = bp.orientation === 'horizontal' ? 0.5 : 0.75;
  const floorRest = bp.orientation === 'horizontal' ? 0.16 : P.staticRestitution;
  addBoundaryBox('basin', W / 2, H + floorHalfH, W / 2 + wt, floorHalfH, floorRest);
  addBoundaryBox('wall', W / 2, -ceilingHalfH, W / 2 + wt, ceilingHalfH, P.staticRestitution);
  const wallTop = -2 * ceilingHalfH;
  const wallBottom = H + 2 * floorHalfH;
  const wallHalfH = (wallBottom - wallTop) / 2;
  const wallCy = (wallTop + wallBottom) / 2;
  addBoundaryBox('wall', -wt / 2, wallCy, wt / 2, wallHalfH, P.staticRestitution);
  addBoundaryBox('wall', W + wt / 2, wallCy, wt / 2, wallHalfH, P.staticRestitution);

  const spawnZones: SpawnZoneBounds[] = bp.spawnZones.map((z) => ({ ...z }));
  const finishGates: StageFinishGate[] = bp.finishGates.map((fg) => ({ ...fg }));

  const preStep: Arena['preStep'] = (
    nextSimTime: number,
    onPistonSlam?: (piston: PistonObstacle) => void,
  ): void => {
    for (const sp of spinners) {
      if (!isScheduledActive(sp.obstacle, nextSimTime)) {
        if (sp.wasScheduledActive) {
          sp.body.setEnabled(false);
          sp.wasScheduledActive = false;
        }
        continue;
      }
      if (!sp.wasScheduledActive) {
        sp.body.setEnabled(true);
        sp.wasScheduledActive = true;
      }
      const angle = sp.phase + sp.omega * nextSimTime;
      sp.body.setNextKinematicRotation(angle);
      sp.obstacle.angle = angle;
    }

    for (const ps of pistons) {
      const o = ps.obstacle;
      o.prevX = o.x;
      o.prevY = o.y;
      const prevPhase01 = o.phase01;
      const nextPhase01 = computePistonPhase01(nextSimTime, o.speedRadPerSec, o.phaseOffset);
      o.phase01 = nextPhase01;

      if (!isScheduledActive(o, nextSimTime)) {
        // Scheduled-inactive: park the ram at its mount and disable its collider
        if (ps.wasScheduledActive) {
          ps.body.setEnabled(false);
          ps.wasScheduledActive = false;
        }
        o.inCrushWindow = false;
        ps.body.setNextKinematicTranslation({ x: o.originX, y: o.originY });
        o.x = o.originX;
        o.y = o.originY;
        continue;
      }
      if (!ps.wasScheduledActive) {
        ps.body.setEnabled(true);
        ps.wasScheduledActive = true;
      }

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

      const crushOn = o.crushEnabled ?? o.crushesOrbs;
      if (crushOn && o.motionProfile === 'crusher') {
        o.inCrushWindow = isCrusherInCrushWindow(nextPhase01);
        const crossedSlam =
          (prevPhase01 < CRUSHER_DWELL_START && nextPhase01 >= CRUSHER_DWELL_START) ||
          (prevPhase01 > nextPhase01 && nextPhase01 >= CRUSHER_DWELL_START);
        if (crossedSlam && onPistonSlam) {
          onPistonSlam(o);
        }
      } else if (crushOn) {
        const advAlong = (nx - o.prevX) * o.axisX + (ny - o.prevY) * o.axisY;
        o.inCrushWindow = ext01 >= 0.35 && advAlong >= -1e-4;
      } else {
        o.inCrushWindow = false;
      }
    }

    for (let si = 0; si < sawblades.length; si++) {
      const saw = sawblades[si] as SawbladeObstacle;
      if (!isScheduledActive(saw, nextSimTime)) {
        saw.state = 'inactive';
        saw.prevX = saw.originX;
        saw.prevY = saw.originY;
        saw.x = saw.originX;
        saw.y = saw.originY;
        continue;
      }
      stepSawbladePose(saw, nextSimTime, false);
    }

    for (let wi = 0; wi < windZones.length; wi++) {
      const wz = windZones[wi] as WindZoneObstacle;
      if (!isScheduledActive(wz, nextSimTime)) {
        wz.deployed = false;
        wz.intensity = 0;
        continue;
      }
      stepWindZoneState(wz, nextSimTime, 0);
    }

    for (let ci = 0; ci < closingWalls.length; ci++) {
      const cw = closingWalls[ci] as ClosingWallRuntime;
      if (!isScheduledActive(cw.obstacle, nextSimTime)) {
        // Scheduled-inactive: park the slab flush at its mount and disable its collider
        if (cw.wasScheduledActive) {
          cw.body.setEnabled(false);
          cw.wasScheduledActive = false;
        }
        cw.obstacle.state = 'inactive';
        cw.obstacle.prevX = cw.obstacle.originX;
        cw.obstacle.prevY = cw.obstacle.originY;
        cw.obstacle.x = cw.obstacle.originX;
        cw.obstacle.y = cw.obstacle.originY;
        cw.obstacle.prevTravel = cw.obstacle.travel;
        cw.obstacle.travel = 0;
        continue;
      }
      if (!cw.wasScheduledActive) {
        cw.body.setEnabled(true);
        cw.wasScheduledActive = true;
      }
      stepClosingWallPose(cw.obstacle, nextSimTime, cw.onsetTime, false);
      cw.body.setNextKinematicTranslation({ x: cw.obstacle.x, y: cw.obstacle.y });
    }

    for (let li = 0; li < lavaZones.length; li++) {
      stepLavaZonePose(lavaZones[li] as LavaZoneObstacle, nextSimTime);
    }

    for (let bi = 0; bi < blackHoles.length; bi++) {
      stepBlackHoleObstacle(blackHoles[bi] as BlackHoleObstacle, nextSimTime);
    }

    for (let rbi = 0; rbi < laserBeams.length; rbi++) {
      stepLaserBeamObstacle(laserBeams[rbi] as LaserBeamObstacle, nextSimTime, bounds);
    }

    for (let gi = 0; gi < suddenDeathGates.length; gi++) {
      const g = suddenDeathGates[gi] as SuddenDeathGateRuntime;
      const obs = g.obstacle;
      stepSuddenDeathGateObstacle(obs, nextSimTime);
      if (obs.progress <= 1e-4) {
        if (g.wasActive) {
          g.leftCollider.setEnabled(false);
          g.rightCollider.setEnabled(false);
          g.wasActive = false;
        }
        continue;
      }

      const maxJawLen = obs.width * 0.5;
      const curHalfW = Math.max(0.06, maxJawLen * obs.progress * 0.5);
      const jawHalfH = obs.height * 0.5;
      const ux = Math.cos(obs.angle);
      const uy = Math.sin(obs.angle);
      const leftOff = -maxJawLen + curHalfW;
      const rightOff = maxJawLen - curHalfW;
      const lx = obs.x + ux * leftOff;
      const ly = obs.y + uy * leftOff;
      const rx = obs.x + ux * rightOff;
      const ry = obs.y + uy * rightOff;

      g.leftCollider.setHalfExtents({ x: curHalfW, y: jawHalfH });
      g.rightCollider.setHalfExtents({ x: curHalfW, y: jawHalfH });

      if (!g.wasActive) {
        g.leftCollider.setEnabled(true);
        g.rightCollider.setEnabled(true);
        g.leftBody.setTranslation({ x: lx, y: ly }, false);
        g.leftBody.setRotation(obs.angle, false);
        g.rightBody.setTranslation({ x: rx, y: ry }, false);
        g.rightBody.setRotation(obs.angle, false);
        g.wasActive = true;
      } else {
        g.leftBody.setNextKinematicTranslation({ x: lx, y: ly });
        g.rightBody.setNextKinematicTranslation({ x: rx, y: ry });
      }
    }

    // Scheduled interior statics: toggle colliders exactly when the active window flips
    for (let qi = 0; qi < scheduledStatics.length; qi++) {
      const sq = scheduledStatics[qi] as ScheduledStaticRuntime;
      const active = isScheduledActive(sq.shape, nextSimTime);
      if (active !== sq.wasActive) {
        sq.collider.setEnabled(active);
        sq.wasActive = active;
      }
    }
    for (let qi = 0; qi < scheduledConveyorColliders.length; qi++) {
      const sq = scheduledConveyorColliders[qi] as ScheduledStaticRuntime;
      const active = isScheduledActive(sq.shape, nextSimTime);
      if (active !== sq.wasActive) {
        sq.collider.setEnabled(active);
        sq.wasActive = active;
      }
    }
  };

  return {
    presetId: presetIdFallback,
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
    kinematics: spinners.map((s) => s.obstacle),
    pistons: pistons.map((p) => p.obstacle),
    boostPads,
    conveyorBelts,
    sawblades,
    windZones,
    closingWalls: closingWalls.map((c) => c.obstacle),
    lavaZones,
    blackHoles,
    laserBeams,
    suddenDeathGates: suddenDeathGates.map((g) => g.obstacle),
    preStep,
  };
}

/**
 * Losslessly exports any built `Arena` (including all 5 built-in presets) into a pure JSON-serializable
 * `StageBlueprint`, stripping Rapier runtime handles and excluding the 4 outer enclosure walls so
 * rebuilding via `buildArenaFromBlueprint()` NEVER duplicates outer walls (Guardrail #3).
 */
export function exportArenaToStageBlueprint(
  arena: Arena,
  meta?: { readonly id?: string; readonly name?: string },
): StageBlueprint {
  const b = arena.bounds;
  const dx = -b.minX;
  const dy = -b.minY;
  const width = b.maxX - b.minX;
  const height = b.maxY - b.minY;

  const staticObstacles: StaticObstacleShape[] = [];
  for (const st of arena.statics) {
    if (isOuterBoundaryBox(st, b)) continue;
    staticObstacles.push({
      id: st.id,
      kind: st.kind,
      points: st.points.map((p) => ({ x: p.x + dx, y: p.y + dy })),
      ...copyScheduleFields(st),
    });
  }

  const spinners: StageSpinnerBlueprint[] = arena.kinematics.map((k) => ({
    id: k.id,
    centerX: k.centerX + dx,
    centerY: k.centerY + dy,
    radius: k.radius,
    omega: k.omega ?? 1.8,
    blades: k.blades ?? Math.max(2, k.localPolygons.length - 1),
    phase: k.phase ?? k.angle,
    ...copyScheduleFields(k),
  }));

  const pistons: StagePistonBlueprint[] = arena.pistons.map((p) => {
    const shiftedAnvilPos =
      p.anvilPos !== undefined && p.anvilPos !== null
        ? p.anvilPos + dx * p.axisX + dy * p.axisY
        : undefined;
    return {
      id: p.id,
      originX: p.originX + dx,
      originY: p.originY + dy,
      width: p.width,
      height: p.height,
      axisX: p.axisX,
      axisY: p.axisY,
      travel: p.travel,
      speedRadPerSec: p.speedRadPerSec,
      phaseOffset: p.phaseOffset,
      restitution: p.restitution,
      motionProfile: p.motionProfile,
      crushesOrbs: p.crushesOrbs,
      ...(p.crushEnabled !== undefined ? { crushEnabled: p.crushEnabled } : {}),
      anvilY: p.anvilY + dy,
      ...(shiftedAnvilPos !== undefined ? { anvilPos: shiftedAnvilPos } : {}),
      ...copyScheduleFields(p),
    };
  });

  const boostPads: BoostPadObstacle[] = arena.boostPads.map((bp) => ({
    ...bp,
    x: bp.x + dx,
    y: bp.y + dy,
  }));

  const conveyorBelts: ConveyorBeltObstacle[] = arena.conveyorBelts.map((cb) => ({
    ...cb,
    x: cb.x + dx,
    y: cb.y + dy,
  }));

  const sawblades: StageSawbladeBlueprint[] = arena.sawblades.map((sb) => ({
    id: sb.id,
    originX: sb.originX + dx,
    originY: sb.originY + dy,
    axisX: sb.axisX,
    axisY: sb.axisY,
    travel: sb.travel,
    patrolSpeed: sb.patrolSpeed,
    phaseOffset: sb.phaseOffset,
    radius: sb.radius,
    spinRadPerSec: sb.spinRadPerSec,
    ...copyScheduleFields(sb),
  }));

  const windZones: StageWindZoneBlueprint[] = arena.windZones.map((wz) => ({
    id: wz.id,
    x: wz.x + dx,
    y: wz.y + dy,
    width: wz.width,
    height: wz.height,
    dirX: wz.dirX,
    dirY: wz.dirY,
    angle: wz.angle,
    accel: wz.accel,
    pulseIntervalSec: wz.pulseIntervalSec,
    dutyCycle: wz.dutyCycle,
    phaseOffset: wz.phaseOffset,
    ...copyScheduleFields(wz),
  }));

  const closingWalls: StageClosingWallBlueprint[] = arena.closingWalls.map((cw) => ({
    id: cw.id,
    originX: cw.originX + dx,
    originY: cw.originY + dy,
    width: cw.width,
    height: cw.height,
    axisX: cw.axisX,
    axisY: cw.axisY,
    maxTravel: cw.maxTravel,
    closeSpeed: cw.closeSpeed,
    lethalOnTouch: cw.lethalOnTouch,
    ...(cw.onsetTime !== undefined ? { onsetTime: cw.onsetTime } : {}),
    ...copyScheduleFields(cw),
  }));

  const lavaZones: LavaZoneSpec[] = (arena.lavaZones ?? []).map((lz) => ({
    id: lz.id,
    x: lz.x + dx,
    y: lz.y + dy,
    width: lz.width,
    height: lz.height,
    mode: lz.mode,
    ...(lz.mode === 'rising'
      ? {
          direction: lz.direction,
          riseSpeed: lz.riseSpeed,
          maxRise: lz.maxRise,
        }
      : {}),
    ...(lz.onsetTime > 0 ? { onsetTime: lz.onsetTime } : {}),
    ...copyScheduleFields(lz),
  }));

  const blackHoles: BlackHoleSpec[] = (arena.blackHoles ?? []).map((bh) => ({
    id: bh.id,
    centerX: bh.centerX + dx,
    centerY: bh.centerY + dy,
    pullRadius: bh.pullRadius,
    killRadius: bh.killRadius,
    strength: bh.strength,
    ...(bh.onsetTime > 0 ? { onsetTime: bh.onsetTime } : {}),
    ...copyScheduleFields(bh),
  }));

  const laserBeams: LaserBeamSpec[] = (arena.laserBeams ?? []).map((lb) => ({
    id: lb.id,
    originX: lb.originX + dx,
    originY: lb.originY + dy,
    angle: lb.angle,
    length: lb.length,
    ...(lb.sweepAngle > 0 ? { sweepAngle: lb.sweepAngle } : {}),
    ...(lb.sweepSpeed !== 0 ? { sweepSpeed: lb.sweepSpeed } : {}),
    ...(lb.onsetTime > 0 ? { onsetTime: lb.onsetTime } : {}),
    ...(lb.pulseIntervalSec > 0 ? { pulseIntervalSec: lb.pulseIntervalSec } : {}),
    ...(lb.dutyCycle < 1.0 ? { dutyCycle: lb.dutyCycle } : {}),
    ...copyScheduleFields(lb),
  }));

  const suddenDeathGates: SuddenDeathGateSpec[] = (arena.suddenDeathGates ?? []).map((sdg) => ({
    id: sdg.id,
    x: sdg.x + dx,
    y: sdg.y + dy,
    width: sdg.width,
    height: sdg.height,
    angle: sdg.angle,
    onsetTime: sdg.onsetTime,
    closeDuration: sdg.closeDuration,
    ...copyScheduleFields(sdg),
  }));

  const spawnZones: SpawnZoneBounds[] = (
    arena.spawnZones.length > 0 ? arena.spawnZones : [arena.spawn]
  ).map((z) => ({
    minX: z.minX + dx,
    minY: z.minY + dy,
    maxX: z.maxX + dx,
    maxY: z.maxY + dy,
    ...copyScheduleFields(z as SpawnZoneBounds),
  }));

  const finishGates: StageFinishGate[] = arena.finishGates.map((fg) => ({
    ...fg,
    x: fg.x + dx,
    y: fg.y + dy,
  }));

  const raw: StageBlueprint = {
    version: STAGE_BLUEPRINT_VERSION,
    id: meta?.id ?? `clone-${arena.presetId}`,
    name: meta?.name ?? arena.label,
    orientation: arena.orientation,
    width,
    height,
    spawnZones,
    finishGates,
    conveyorSpeed: arena.conveyorSpeed,
    finishLineX: arena.finishLineX !== null ? arena.finishLineX + dx : null,
    gateZoneY: arena.gateZoneY + dy,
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
  };

  return sanitizeStageBlueprint(raw) as StageBlueprint;
}
