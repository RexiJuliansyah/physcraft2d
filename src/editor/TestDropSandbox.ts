/**
 * Stage Editor Quick Test Drop sandbox (Layer 2, isolated from the deterministic engine).
 *
 * A disposable Rapier world built from the current blueprint draft that lets the user drop
 * small marble bursts onto walls, ramps, bumpers, spinners, pistons, scheduled colliders,
 * sudden-death gates and closing walls. It deliberately ignores lava, lasers, black holes,
 * sawblades, wind, boost pads and conveyor forces so it can never influence the main
 * `SimulationEngine`, its seeded PRNG, `ScrubCache`, or the WebCodecs exporter.
 *
 * Constraints:
 * - Never imports React/PixiJS/Zustand/DOM.
 * - Never calls `Math.random()` or `Date.now()`.
 * - Always stepped at the fixed `FIXED_DT = 1/60` timestep.
 * - `dispose()` frees its own Rapier world and is safe to call multiple times.
 */
import RAPIER from '@dimforge/rapier2d-compat';
import { FIXED_DT, getPistonLocalDims } from '../engine/constants';
import { hasSchedule, isScheduledActive } from '../engine/ObjectSchedule';
import type {
  ClosingWallState,
  PistonMotionProfile,
  ScheduledFields,
  SuddenDeathGateObstacle,
  Vec2,
} from '../engine/types';
import {
  computePistonPhase01,
  evalCrusherProfile,
} from '../obstacles/ProceduralTrackGen';
import { sanitizeStageBlueprint, type StageBlueprint } from '../obstacles/StageBlueprint';
import { stepClosingWallPose } from '../rules/ClosingWallsRule';
import { stepSuddenDeathGateObstacle } from '../obstacles/StageHazards';

type RigidBody = ReturnType<RAPIER.World['createRigidBody']>;
type Collider = ReturnType<RAPIER.World['createCollider']>;

/** A single draw-ready marble snapshot in world meters. */
export interface TestDropMarble {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly radius: number;
}

/** Hard cap on live sandbox marbles (oldest recycled first — zero unbounded RAM growth). */
export const TEST_DROP_MARBLE_CAP = 160;
/** Marbles spawned per canvas click. */
export const TEST_DROP_BURST_SIZE = 7;
/** World-space marble radius in meters (`~12.8px` at `PIXELS_PER_METER = 40`). */
export const TEST_DROP_MARBLE_RADIUS_M = 0.32;
/** Default sandbox gravity (matches `DEFAULT_SIM_CONFIG.gravity`). */
export const TEST_DROP_GRAVITY_MPS2 = 12.0;
/** Max physics sub-steps consumed per rendered frame (anti spiral-of-death guard). */
const MAX_STEPS_PER_FRAME = 5;

const GOLDEN_ANGLE = 2.399963229728653;
const BURST_RADIUS_STEP_M = 0.62;
const MAX_SINE_PISTON_PEAK_SPEED_MPS = 6.5;

interface SpinnerRuntime {
  readonly body: RigidBody;
  readonly phase: number;
  readonly omega: number;
  readonly schedule: ScheduledFields;
  active: boolean;
}

interface PistonRuntime {
  readonly body: RigidBody;
  readonly originX: number;
  readonly originY: number;
  readonly axisX: number;
  readonly axisY: number;
  readonly travel: number;
  readonly speedRadPerSec: number;
  readonly phaseOffset: number;
  readonly motionProfile: PistonMotionProfile;
  readonly schedule: ScheduledFields;
  active: boolean;
}

interface ClosingWallRuntime {
  readonly body: RigidBody;
  readonly originX: number;
  readonly originY: number;
  readonly axisX: number;
  readonly axisY: number;
  readonly maxTravel: number;
  readonly closeSpeed: number;
  readonly onsetTime: number;
  readonly schedule: ScheduledFields;
  travel: number;
  state: ClosingWallState;
  active: boolean;
}

interface ScheduledStaticRuntime {
  readonly collider: Collider;
  readonly schedule: ScheduledFields;
  active: boolean;
}

interface GateRuntime {
  readonly obstacle: SuddenDeathGateObstacle;
  readonly leftBody: RigidBody;
  readonly leftCollider: Collider;
  readonly rightBody: RigidBody;
  readonly rightCollider: Collider;
  active: boolean;
}

interface MarbleRuntime {
  readonly id: number;
  body: RigidBody | null;
  radius: number;
  x: number;
  y: number;
}

/**
 * Headless, disposable Test Drop physics world. Build one whenever the draft changes while
 * Test Drop mode is active, then dispose on every exit path.
 */
export class TestDropSandbox {
  private world: RAPIER.World | null = null;
  private readonly marbles: MarbleRuntime[] = [];
  private readonly spinners: SpinnerRuntime[] = [];
  private readonly pistons: PistonRuntime[] = [];
  private readonly closingWalls: ClosingWallRuntime[] = [];
  private readonly scheduledStatics: ScheduledStaticRuntime[] = [];
  private readonly gates: GateRuntime[] = [];
  private tickCount = 0;
  private nextMarbleId = 1;
  private accumulatorSec = 0;
  private disposed = false;

  constructor(
    blueprint: StageBlueprint,
    gravity: number = TEST_DROP_GRAVITY_MPS2,
  ) {
    const bp = sanitizeStageBlueprint(blueprint) ?? blueprint;
    const world = new RAPIER.World({
      x: 0,
      y: Number.isFinite(gravity) ? gravity : TEST_DROP_GRAVITY_MPS2,
    });
    world.timestep = FIXED_DT;
    this.world = world;
    const fixed = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    this.buildArena(bp, fixed);
  }

  get marbleCount(): number {
    return this.marbles.length;
  }

  get simTime(): number {
    return this.tickCount * FIXED_DT;
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  /** Draw-ready marble positions (world meters), in ascending spawn order. */
  snapshot(): TestDropMarble[] {
    const out: TestDropMarble[] = [];
    for (const m of this.marbles) {
      out.push({ id: m.id, x: m.x, y: m.y, radius: m.radius });
    }
    return out;
  }

  /** Removes every live marble but keeps the sandbox world intact. */
  clearMarbles(): void {
    const world = this.world;
    if (!world) return;
    for (const m of this.marbles) {
      if (m.body) {
        try {
          world.removeRigidBody(m.body);
        } catch {
          // Body was already removed by the world teardown path.
        }
      }
    }
    this.marbles.length = 0;
  }

  /** Spawns a deterministic `TEST_DROP_BURST_SIZE` spiral burst centered on the cursor. */
  spawnBurst(worldX: number, worldY: number): void {
    const world = this.world;
    if (!world || this.disposed) return;
    if (!Number.isFinite(worldX) || !Number.isFinite(worldY)) return;

    while (this.marbles.length + TEST_DROP_BURST_SIZE > TEST_DROP_MARBLE_CAP) {
      const oldest = this.marbles.shift();
      if (!oldest) break;
      if (oldest.body) {
        try {
          world.removeRigidBody(oldest.body);
        } catch {
          // Ignore double-free during rapid bursts.
        }
      }
    }

    const radius = TEST_DROP_MARBLE_RADIUS_M;
    for (let i = 0; i < TEST_DROP_BURST_SIZE; i++) {
      const angle = i * GOLDEN_ANGLE;
      const ring = BURST_RADIUS_STEP_M * Math.sqrt((i + 0.5) / TEST_DROP_BURST_SIZE) * 2.4;
      const x = worldX + Math.cos(angle) * ring;
      const y = worldY + Math.sin(angle) * ring;
      const body = world.createRigidBody(
        RAPIER.RigidBodyDesc.dynamic()
          .setTranslation(x, y)
          .setCanSleep(false)
          .setLinearDamping(0.04)
          .setAngularDamping(0.12)
          .setCcdEnabled(true),
      );
      world.createCollider(
        RAPIER.ColliderDesc.ball(radius)
          .setDensity(1.0)
          .setFriction(0.24)
          .setRestitution(0.38),
        body,
      );
      this.marbles.push({ id: this.nextMarbleId++, body, radius, x, y });
    }
  }

  /**
   * Advances physics by one or more fixed ticks to consume `elapsedSec` (max 5 sub-steps/frame).
   * Returns `true` when at least one fixed step ran (caller can then request a redraw).
   */
  advance(elapsedSec: number): boolean {
    if (this.disposed) return false;
    if (!Number.isFinite(elapsedSec) || elapsedSec <= 0) return false;
    this.accumulatorSec = Math.min(this.accumulatorSec + elapsedSec, FIXED_DT * MAX_STEPS_PER_FRAME);
    let stepped = false;
    let steps = 0;
    while (this.accumulatorSec >= FIXED_DT - 1e-9 && steps < MAX_STEPS_PER_FRAME) {
      this.stepFixed();
      this.accumulatorSec -= FIXED_DT;
      steps += 1;
      stepped = true;
    }
    return stepped;
  }

  /** Advances exactly one fixed `1/60` tick. */
  stepFixed(): void {
    const world = this.world;
    if (!world || this.disposed) return;
    const t = this.tickCount * FIXED_DT;
    this.preStepKinematics(t);
    world.step();
    this.syncMarbles();
    this.tickCount += 1;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.marbles.length = 0;
    this.spinners.length = 0;
    this.pistons.length = 0;
    this.closingWalls.length = 0;
    this.scheduledStatics.length = 0;
    this.gates.length = 0;
    if (this.world) {
      this.world.free();
      this.world = null;
    }
  }

  // ---------------------------------------------------------------------------
  // Arena construction (approved physical subset only)
  // ---------------------------------------------------------------------------
  private buildArena(bp: StageBlueprint, fixed: RigidBody): void {
    const world = this.world;
    if (!world) return;
    const W = bp.width;
    const H = bp.height;

    // Outer enclosure: floor, ceiling, left, right (created once; zero duplicate interiors).
    const addBox = (
      cx: number,
      cy: number,
      hw: number,
      hh: number,
      friction: number,
      restitution: number,
    ): Collider =>
      world.createCollider(
        RAPIER.ColliderDesc.cuboid(hw, hh)
          .setTranslation(cx, cy)
          .setFriction(friction)
          .setRestitution(restitution),
        fixed,
      );

    addBox(W * 0.5, H + 1.0, W * 0.5 + 1.5, 1.0, 0.55, 0.16);
    addBox(W * 0.5, -0.5, W * 0.5 + 1.5, 0.5, 0.55, 0.2);
    addBox(-0.5, H * 0.5, 0.5, H * 0.5 + 1.5, 0.55, 0.2);
    addBox(W + 0.5, H * 0.5, 0.5, H * 0.5 + 1.5, 0.55, 0.2);

    // Interior static walls / ramps / bumpers (scheduled ones toggle their own collider).
    for (const st of bp.staticObstacles) {
      if (st.points.length < 3) continue;
      let collider: Collider | null = null;
      if (st.kind === 'peg') {
        const c = polygonCenterAndRadius(st.points);
        collider = world.createCollider(
          RAPIER.ColliderDesc.ball(c.r)
            .setTranslation(c.cx, c.cy)
            .setFriction(0.1)
            .setRestitution(0.6),
          fixed,
        );
      } else {
        const flat = new Float32Array(st.points.length * 2);
        for (let i = 0; i < st.points.length; i++) {
          const pt = st.points[i] as Vec2;
          flat[i * 2] = pt.x;
          flat[i * 2 + 1] = pt.y;
        }
        const desc = RAPIER.ColliderDesc.convexHull(flat);
        if (!desc) continue;
        collider = world.createCollider(desc.setFriction(0.5).setRestitution(0.28), fixed);
      }
      if (collider && hasSchedule(st)) {
        this.scheduledStatics.push({ collider, schedule: st, active: true });
      }
    }

    // Kinematic spinners (blades + hub), schedule-aware.
    for (const sp of bp.spinners) {
      const body = world.createRigidBody(
        RAPIER.RigidBodyDesc.kinematicPositionBased()
          .setTranslation(sp.centerX, sp.centerY)
          .setRotation(sp.phase),
      );
      for (let i = 0; i < sp.blades; i++) {
        const a = (i * Math.PI) / sp.blades;
        world.createCollider(
          RAPIER.ColliderDesc.cuboid(sp.radius, 0.32)
            .setRotation(a)
            .setFriction(0.2)
            .setRestitution(0.45),
          body,
        );
      }
      world.createCollider(RAPIER.ColliderDesc.ball(0.72), body);
      this.spinners.push({
        body,
        phase: sp.phase,
        omega: sp.omega,
        schedule: sp,
        active: true,
      });
    }

    // Kinematic pistons (identical canonical dimensions & motion profiles to StageBuilder).
    for (const ps of bp.pistons) {
      const axisLen = Math.hypot(ps.axisX, ps.axisY);
      const ax = axisLen > 1e-6 ? ps.axisX / axisLen : 0;
      const ay = axisLen > 1e-6 ? ps.axisY / axisLen : 1;
      const safeTravel = Math.max(0.2, ps.travel);
      const motionProfile: PistonMotionProfile =
        ps.motionProfile === 'crusher' ? 'crusher' : 'sine';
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
      const initPhase01 = computePistonPhase01(0, safeSpeed, ps.phaseOffset);
      const initExt01 =
        motionProfile === 'crusher'
          ? evalCrusherProfile(initPhase01)
          : 0.5 * (1 - Math.cos(ps.phaseOffset));
      const initExt = initExt01 * safeTravel;
      const body = world.createRigidBody(
        RAPIER.RigidBodyDesc.kinematicPositionBased()
          .setTranslation(ps.originX + ax * initExt, ps.originY + ay * initExt)
          .setRotation(dims.angle),
      );
      world.createCollider(
        RAPIER.ColliderDesc.cuboid(dims.depth * 0.5, dims.span * 0.5)
          .setFriction(0.2)
          .setRestitution(ps.restitution),
        body,
      );
      this.pistons.push({
        body,
        originX: ps.originX,
        originY: ps.originY,
        axisX: ax,
        axisY: ay,
        travel: safeTravel,
        speedRadPerSec: safeSpeed,
        phaseOffset: ps.phaseOffset,
        motionProfile,
        schedule: ps,
        active: true,
      });
    }

    // Closing walls advance inward over time (crush-only, no marble elimination coupling).
    for (const cw of bp.closingWalls) {
      const onsetTime = Math.max(0, cw.onsetTime ?? 0);
      const wall = {
        originX: cw.originX,
        originY: cw.originY,
        width: cw.width,
        height: cw.height,
        axisX: cw.axisX,
        axisY: cw.axisY,
        maxTravel: cw.maxTravel,
        closeSpeed: cw.closeSpeed,
        lethalOnTouch: cw.lethalOnTouch,
      };
      const runtime = {
        body: null as unknown as RigidBody,
        originX: wall.originX,
        originY: wall.originY,
        axisX: wall.axisX,
        axisY: wall.axisY,
        maxTravel: wall.maxTravel,
        closeSpeed: wall.closeSpeed,
        onsetTime,
        schedule: cw,
        travel: 0,
        state: 'inactive' as ClosingWallState,
        active: true,
      };
      // Pose at t=0 for the initial spawn transform.
      const probe = {
        ...wall,
        kind: 'closingWall' as const,
        id: cw.id,
        x: wall.originX,
        y: wall.originY,
        prevX: wall.originX,
        prevY: wall.originY,
        travel: 0,
        prevTravel: 0,
        state: 'inactive' as ClosingWallState,
      };
      stepClosingWallPose(probe, 0, onsetTime, true);
      const body = world.createRigidBody(
        RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(probe.x, probe.y),
      );
      world.createCollider(
        RAPIER.ColliderDesc.cuboid(wall.width * 0.5, wall.height * 0.5)
          .setFriction(0.2)
          .setRestitution(0.25),
        body,
      );
      runtime.body = body;
      runtime.travel = probe.travel;
      runtime.state = probe.state;
      this.closingWalls.push(runtime);
    }

    // Oriented sudden-death gates (opposing kinematic jaws, schedule + onset aware).
    for (const sdg of bp.suddenDeathGates ?? []) {
      const gate: SuddenDeathGateObstacle = {
        id: sdg.id,
        kind: 'suddenDeathGate',
        x: sdg.x,
        y: sdg.y,
        width: sdg.width,
        height: sdg.height,
        angle: sdg.angle,
        onsetTime: sdg.onsetTime,
        closeDuration: sdg.closeDuration,
        ...(sdg.appearAtSec !== undefined ? { appearAtSec: sdg.appearAtSec } : {}),
        ...(sdg.disappearAtSec !== undefined ? { disappearAtSec: sdg.disappearAtSec } : {}),
        ...(sdg.telegraphSec !== undefined ? { telegraphSec: sdg.telegraphSec } : {}),
        active: false,
        progress: 0,
      };
      stepSuddenDeathGateObstacle(gate, 0);
      const maxJawLen = gate.width * 0.5;
      const jawHalfH = gate.height * 0.5;
      const initHalfW = Math.max(0.06, maxJawLen * gate.progress * 0.5);
      const ux = Math.cos(gate.angle);
      const uy = Math.sin(gate.angle);
      const leftBody = world.createRigidBody(
        RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(
          gate.x + ux * (-maxJawLen + initHalfW),
          gate.y + uy * (-maxJawLen + initHalfW),
        ).setRotation(gate.angle),
      );
      const leftCollider = world.createCollider(
        RAPIER.ColliderDesc.cuboid(Math.max(0.06, initHalfW), jawHalfH)
          .setEnabled(gate.progress > 1e-4)
          .setFriction(0.25)
          .setRestitution(0.25),
        leftBody,
      );
      const rightBody = world.createRigidBody(
        RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(
          gate.x + ux * (maxJawLen - initHalfW),
          gate.y + uy * (maxJawLen - initHalfW),
        ).setRotation(gate.angle),
      );
      const rightCollider = world.createCollider(
        RAPIER.ColliderDesc.cuboid(Math.max(0.06, initHalfW), jawHalfH)
          .setEnabled(gate.progress > 1e-4)
          .setFriction(0.25)
          .setRestitution(0.25),
        rightBody,
      );
      this.gates.push({
        obstacle: gate,
        leftBody,
        leftCollider,
        rightBody,
        rightCollider,
        active: gate.progress > 1e-4,
      });
    }
  }

  // ---------------------------------------------------------------------------
  // Per-tick kinematics
  // ---------------------------------------------------------------------------
  private preStepKinematics(t: number): void {
    for (const st of this.scheduledStatics) {
      const active = isScheduledActive(st.schedule, t);
      if (active !== st.active) {
        st.collider.setEnabled(active);
        st.active = active;
      }
    }

    for (const sp of this.spinners) {
      const active = isScheduledActive(sp.schedule, t);
      if (active !== sp.active) {
        sp.body.setEnabled(active);
        sp.active = active;
      }
      if (!active) continue;
      sp.body.setNextKinematicRotation(sp.phase + sp.omega * t);
    }

    for (const ps of this.pistons) {
      const active = isScheduledActive(ps.schedule, t);
      if (active !== ps.active) {
        ps.body.setEnabled(active);
        ps.active = active;
      }
      if (!active) {
        ps.body.setNextKinematicTranslation({ x: ps.originX, y: ps.originY });
        continue;
      }
      const phase01 = computePistonPhase01(t, ps.speedRadPerSec, ps.phaseOffset);
      const ext01 =
        ps.motionProfile === 'crusher'
          ? evalCrusherProfile(phase01)
          : 0.5 * (1 - Math.cos(t * ps.speedRadPerSec + ps.phaseOffset));
      const ext = ext01 * ps.travel;
      ps.body.setNextKinematicTranslation({
        x: ps.originX + ps.axisX * ext,
        y: ps.originY + ps.axisY * ext,
      });
    }

    for (const cw of this.closingWalls) {
      const active = isScheduledActive(cw.schedule, t);
      if (active !== cw.active) {
        cw.body.setEnabled(active);
        cw.active = active;
      }
      if (!active) {
        cw.body.setNextKinematicTranslation({ x: cw.originX, y: cw.originY });
        cw.travel = 0;
        continue;
      }
      const wall: Parameters<typeof stepClosingWallPose>[0] = {
        id: 0,
        kind: 'closingWall',
        originX: cw.originX,
        originY: cw.originY,
        width: 0,
        height: 0,
        axisX: cw.axisX,
        axisY: cw.axisY,
        maxTravel: cw.maxTravel,
        closeSpeed: cw.closeSpeed,
        lethalOnTouch: false,
        x: cw.originX + cw.axisX * cw.travel,
        y: cw.originY + cw.axisY * cw.travel,
        prevX: cw.originX,
        prevY: cw.originY,
        travel: cw.travel,
        prevTravel: cw.travel,
        state: cw.state,
      };
      cw.state = stepClosingWallPose(wall, t, cw.onsetTime, false);
      cw.travel = wall.travel;
      cw.body.setNextKinematicTranslation({ x: wall.x, y: wall.y });
    }

    for (const g of this.gates) {
      const obs = g.obstacle;
      stepSuddenDeathGateObstacle(obs, t);
      if (obs.progress <= 1e-4) {
        if (g.active) {
          g.leftCollider.setEnabled(false);
          g.rightCollider.setEnabled(false);
          g.active = false;
        }
        continue;
      }
      const maxJawLen = obs.width * 0.5;
      const curHalfW = Math.max(0.06, maxJawLen * obs.progress * 0.5);
      const jawHalfH = obs.height * 0.5;
      const ux = Math.cos(obs.angle);
      const uy = Math.sin(obs.angle);
      const lx = obs.x + ux * (-maxJawLen + curHalfW);
      const ly = obs.y + uy * (-maxJawLen + curHalfW);
      const rx = obs.x + ux * (maxJawLen - curHalfW);
      const ry = obs.y + uy * (maxJawLen - curHalfW);
      g.leftCollider.setHalfExtents({ x: curHalfW, y: jawHalfH });
      g.rightCollider.setHalfExtents({ x: curHalfW, y: jawHalfH });
      if (!g.active) {
        g.leftCollider.setEnabled(true);
        g.rightCollider.setEnabled(true);
        g.leftBody.setTranslation({ x: lx, y: ly }, false);
        g.leftBody.setRotation(obs.angle, false);
        g.rightBody.setTranslation({ x: rx, y: ry }, false);
        g.rightBody.setRotation(obs.angle, false);
        g.active = true;
      } else {
        g.leftBody.setNextKinematicTranslation({ x: lx, y: ly });
        g.rightBody.setNextKinematicTranslation({ x: rx, y: ry });
      }
    }
  }

  private syncMarbles(): void {
    for (const m of this.marbles) {
      if (!m.body) continue;
      const t = m.body.translation();
      m.x = t.x;
      m.y = t.y;
    }
  }
}

function polygonCenterAndRadius(points: readonly Vec2[]): { cx: number; cy: number; r: number } {
  let sx = 0;
  let sy = 0;
  for (const p of points) {
    sx += p.x;
    sy += p.y;
  }
  const n = Math.max(1, points.length);
  const cx = sx / n;
  const cy = sy / n;
  let maxDist = 0;
  for (const p of points) {
    const d = Math.hypot(p.x - cx, p.y - cy);
    if (d > maxDist) maxDist = d;
  }
  return { cx, cy, r: Math.max(0.25, maxDist) };
}
