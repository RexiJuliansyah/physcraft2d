import { COLLISION_MASK } from '../engine/CollisionGroups';
import {
  PIXELS_PER_METER,
  clamp,
  decodeClosingWallAxis,
  decodeClosingWallMode,
  decodeClosingWallsParams,
} from '../engine/constants';
import type {
  Arena,
  ClosingWallAxisSetting,
  ClosingWallObstacle,
  ClosingWallState,
  ClosingWallsRuleParams,
  RapierWorld,
  RuleContext,
  RuleHazardInfo,
  RulePlugin,
} from '../engine/types';

type RigidBody = ReturnType<RapierWorld['createRigidBody']>;

/** Warning telegraph duration before walls begin advancing (seconds). */
export const CLOSING_WALL_WARNING_SEC = 1.2;
/** Armored hydraulic bulkhead slab thickness in world meters (96 world px). */
export const CLOSING_WALL_THICKNESS_M = 2.4;
/** Off-arena parking coordinates for inactive/unused kinematic wall bodies (Guardrail #1). */
const PARK_X = -200;
const PARK_Y = -200;
/** ID offset for rule-spawned closing walls so they never collide with Stage Editor IDs (0..999). */
const RULE_CLOSING_WALL_ID_BASE = 3000;

export interface ClosingWallStepResult {
  readonly state: ClosingWallState;
  readonly travel: number;
}

/**
 * Pure deterministic lifecycle evaluator shared by `ClosingWallsRule` and stage-placed walls.
 * - `'inactive'` before `Math.max(0, onsetTime - 1.2)`
 * - `'warning'` during `[Math.max(0, onsetTime - 1.2), onsetTime)`
 * - `'closing'` for `simTime >= onsetTime` while `travel < maxTravel`
 * - `'holding'` once `travel >= maxTravel`
 */
export function evaluateClosingWallStep(
  simTime: number,
  onsetTime: number,
  closeSpeed: number,
  maxTravel: number,
): ClosingWallStepResult {
  const t = Math.max(0, simTime);
  const onset = Math.max(0, onsetTime);
  const safeMaxTravel = Math.max(0, maxTravel);
  const warnStart = Math.max(0, onset - CLOSING_WALL_WARNING_SEC);

  if (onset > 0 && t < warnStart - 1e-6) {
    return { state: 'inactive', travel: 0 };
  }
  if (onset > 0 && t < onset - 1e-6) {
    return { state: 'warning', travel: 0 };
  }

  const elapsed = Math.max(0, t - onset);
  const travel = clamp(elapsed * Math.max(0, closeSpeed), 0, safeMaxTravel);
  const state: ClosingWallState =
    safeMaxTravel <= 1e-6 || travel >= safeMaxTravel - 1e-5 ? 'holding' : 'closing';
  return { state, travel };
}

/** Updates a `ClosingWallObstacle`'s runtime pose fields in place from `evaluateClosingWallStep`. */
export function stepClosingWallPose(
  wall: ClosingWallObstacle,
  simTime: number,
  onsetTime: number,
  snapPrev: boolean,
): ClosingWallState {
  if (!snapPrev) {
    wall.prevX = wall.x;
    wall.prevY = wall.y;
    wall.prevTravel = wall.travel;
  }

  const res = evaluateClosingWallStep(simTime, onsetTime, wall.closeSpeed, wall.maxTravel);
  wall.state = res.state;
  wall.travel = res.travel;
  wall.x = wall.originX + wall.axisX * res.travel;
  wall.y = wall.originY + wall.axisY * res.travel;

  if (snapPrev) {
    wall.prevX = wall.x;
    wall.prevY = wall.y;
    wall.prevTravel = wall.travel;
  }
  return res.state;
}

/** Resolves `'auto'` axis based on arena orientation (`horizontal` on vertical shafts, `vertical` on horizontal corridors). */
export function resolveClosingWallAxis(
  setting: ClosingWallAxisSetting,
  arena: Arena,
): 'horizontal' | 'vertical' | 'both' {
  if (setting === 'auto') {
    return arena.orientation === 'horizontal' ? 'vertical' : 'horizontal';
  }
  return setting;
}

interface WallSlotSpec {
  readonly slot: 0 | 1 | 2 | 3; // 0=Left, 1=Right, 2=Top, 3=Bottom
  readonly wall: ClosingWallObstacle;
}

function buildClosingWallSpecs(arena: Arena, params: ClosingWallsRuleParams): WallSlotSpec[] {
  const b = arena.bounds;
  const fullSpanX = Math.max(2, b.maxX - b.minX);
  const fullSpanY = Math.max(2, b.maxY - b.minY);
  const midX = (b.minX + b.maxX) * 0.5;
  const midY = (b.minY + b.maxY) * 0.5;
  const closeSpeed = params.closeSpeedPx / PIXELS_PER_METER;
  const lethalOnTouch = decodeClosingWallMode(params.mode) === 'spiked';
  const resolvedAxis = resolveClosingWallAxis(decodeClosingWallAxis(params.axis), arena);

  const specs: WallSlotSpec[] = [];

  if (resolvedAxis === 'horizontal' || resolvedAxis === 'both') {
    const leftEdge = b.minX;
    // On horizontal corridors, clamp right wall start inside finishLineX so walls squeeze the course cleanly
    const rightEdge =
      arena.orientation === 'horizontal' && arena.finishLineX !== null
        ? Math.min(b.maxX, arena.finishLineX)
        : b.maxX;
    const horizSpan = Math.max(0, rightEdge - leftEdge);
    // Guardrail #3: clamp maxTravel so opposing walls never invert past each other
    const maxTravelX = Math.max(0, horizSpan * (1 - params.minGapRatio) * 0.5);

    const leftOriginX = leftEdge - CLOSING_WALL_THICKNESS_M * 0.5;
    specs.push({
      slot: 0,
      wall: {
        id: RULE_CLOSING_WALL_ID_BASE + 0,
        kind: 'closingWall',
        originX: leftOriginX,
        originY: midY,
        width: CLOSING_WALL_THICKNESS_M,
        height: fullSpanY,
        axisX: 1,
        axisY: 0,
        maxTravel: maxTravelX,
        closeSpeed,
        lethalOnTouch,
        x: leftOriginX,
        y: midY,
        prevX: leftOriginX,
        prevY: midY,
        travel: 0,
        prevTravel: 0,
        state: 'inactive',
      },
    });

    const rightOriginX = rightEdge + CLOSING_WALL_THICKNESS_M * 0.5;
    specs.push({
      slot: 1,
      wall: {
        id: RULE_CLOSING_WALL_ID_BASE + 1,
        kind: 'closingWall',
        originX: rightOriginX,
        originY: midY,
        width: CLOSING_WALL_THICKNESS_M,
        height: fullSpanY,
        axisX: -1,
        axisY: 0,
        maxTravel: maxTravelX,
        closeSpeed,
        lethalOnTouch,
        x: rightOriginX,
        y: midY,
        prevX: rightOriginX,
        prevY: midY,
        travel: 0,
        prevTravel: 0,
        state: 'inactive',
      },
    });
  }

  if (resolvedAxis === 'vertical' || resolvedAxis === 'both') {
    // Guardrail #3: clamp maxTravel so top & bottom walls never invert past each other
    const maxTravelY = Math.max(0, fullSpanY * (1 - params.minGapRatio) * 0.5);

    const topOriginY = b.minY - CLOSING_WALL_THICKNESS_M * 0.5;
    specs.push({
      slot: 2,
      wall: {
        id: RULE_CLOSING_WALL_ID_BASE + 2,
        kind: 'closingWall',
        originX: midX,
        originY: topOriginY,
        width: fullSpanX,
        height: CLOSING_WALL_THICKNESS_M,
        axisX: 0,
        axisY: 1,
        maxTravel: maxTravelY,
        closeSpeed,
        lethalOnTouch,
        x: midX,
        y: topOriginY,
        prevX: midX,
        prevY: topOriginY,
        travel: 0,
        prevTravel: 0,
        state: 'inactive',
      },
    });

    const bottomOriginY = b.maxY + CLOSING_WALL_THICKNESS_M * 0.5;
    specs.push({
      slot: 3,
      wall: {
        id: RULE_CLOSING_WALL_ID_BASE + 3,
        kind: 'closingWall',
        originX: midX,
        originY: bottomOriginY,
        width: fullSpanX,
        height: CLOSING_WALL_THICKNESS_M,
        axisX: 0,
        axisY: -1,
        maxTravel: maxTravelY,
        closeSpeed,
        lethalOnTouch,
        x: midX,
        y: bottomOriginY,
        prevX: midX,
        prevY: bottomOriginY,
        travel: 0,
        prevTravel: 0,
        state: 'inactive',
      },
    });
  }

  return specs;
}

/**
 * Rule Plugin #10: Closing / Shrinking Walls (`closingWalls`).
 *
 * Pure headless Layer-2 implementation:
 * - Lazy zero-WASM-body allocation: allocates the 4 kinematic slabs ONLY once enabled, keeping
 *   all 5 default presets 100% bit-identical (`defaultEnabled: false`).
 * - Guardrail #1: uses `body.setTranslation({ x, y }, false)` for all park/unpark warps and
 *   reserves `body.setNextKinematicTranslation({ x, y })` strictly for continuous per-tick advance.
 */
export class ClosingWallsRule implements RulePlugin {
  readonly id = 'closingWalls' as const;
  readonly label = 'Closing Walls';
  enabled: boolean;
  params: Record<string, number>;

  private slots: WallSlotSpec[] = [];
  private walls: ClosingWallObstacle[] = [];
  private bodies: (RigidBody | null)[] = [null, null, null, null];
  private parked: boolean[] = [true, true, true, true];
  private engagedEmitted = false;
  private anyActive = false;

  constructor(enabled: boolean, params: Record<string, number>) {
    this.enabled = enabled;
    this.params = { ...params };
  }

  onInit(ctx: RuleContext): void {
    // Guardrail #1: cleanly reset all lazy Rapier body references on new world / reset()
    this.bodies = [null, null, null, null];
    this.parked = [true, true, true, true];
    this.engagedEmitted = false;
    this.anyActive = false;
    this.slots = [];
    this.walls = [];

    if (!this.enabled) return;

    this.ensureKinematicBodies(ctx);
    this.rebuildWalls(ctx, ctx.simTime, true);
  }

  onConfigSync(ctx: RuleContext): void {
    if (!this.enabled) {
      this.parkAllBodies();
      this.slots = [];
      this.walls = [];
      this.anyActive = false;
      this.engagedEmitted = false;
      return;
    }

    this.ensureKinematicBodies(ctx);
    this.rebuildWalls(ctx, ctx.simTime, true);
  }

  onPreStep(ctx: RuleContext): void {
    if (!this.enabled) {
      if (this.walls.length > 0) {
        this.parkAllBodies();
        this.slots = [];
        this.walls = [];
        this.anyActive = false;
      }
      return;
    }

    if (this.slots.length === 0) {
      this.ensureKinematicBodies(ctx);
      this.rebuildWalls(ctx, ctx.simTime, true);
    }

    const decoded = decodeClosingWallsParams(this.params);
    const nextSimTime = ctx.simTime + ctx.dt;
    let enteredClosing = false;
    let activeNow = false;

    for (let i = 0; i < this.slots.length; i++) {
      const spec = this.slots[i] as WallSlotSpec;
      const wall = spec.wall;
      const prevState = wall.state;
      const nextState = stepClosingWallPose(wall, nextSimTime, decoded.onsetTime, false);
      const body = this.bodies[spec.slot];

      if (nextState === 'inactive') {
        if (body && !this.parked[spec.slot]) {
          // Guardrail #1: zero-impulse warp back to parked coordinates
          body.setTranslation({ x: PARK_X, y: PARK_Y }, false);
          this.parked[spec.slot] = true;
        }
      } else {
        activeNow = true;
        if (body) {
          if (this.parked[spec.slot]) {
            // Guardrail #1: zero-impulse unpark snap from (-200, -200) -> starting edge
            body.setTranslation({ x: wall.x, y: wall.y }, false);
            this.parked[spec.slot] = false;
          } else {
            body.setNextKinematicTranslation({ x: wall.x, y: wall.y });
          }
        }
      }

      if (
        (nextState === 'closing' || nextState === 'holding') &&
        prevState !== 'closing' &&
        prevState !== 'holding'
      ) {
        enteredClosing = true;
      }
    }

    this.anyActive = activeNow;

    if (!this.engagedEmitted && (enteredClosing || (decoded.onsetTime <= 0 && activeNow))) {
      this.engagedEmitted = true;
      const mode = decodeClosingWallMode(decoded.mode);
      ctx.emit('closingWallsEngaged', { count: this.walls.length, mode });
      ctx.emit('stageChanged', {
        stage: 2,
        label: 'CLOSING WALLS ENGAGED',
        triggerSlowMo: false,
      });
    }
  }

  getHazardLevel(): RuleHazardInfo {
    return {
      active: this.enabled && this.anyActive,
      stage: this.anyActive ? 2 : 0,
      closingWalls: this.enabled ? this.walls : [],
    };
  }

  /** Lazily allocates all 4 full-span kinematic wall slabs parked at `(-200, -200)` once enabled. */
  private ensureKinematicBodies(ctx: RuleContext): void {
    if (this.bodies[0] !== null) return;

    const b = ctx.arena.bounds;
    const fullSpanX = Math.max(2, b.maxX - b.minX);
    const fullSpanY = Math.max(2, b.maxY - b.minY);
    const halfThick = CLOSING_WALL_THICKNESS_M * 0.5;

    const halfExtents: readonly (readonly [number, number])[] = [
      [halfThick, fullSpanY * 0.5], // 0: Left
      [halfThick, fullSpanY * 0.5], // 1: Right
      [fullSpanX * 0.5, halfThick], // 2: Top
      [fullSpanX * 0.5, halfThick], // 3: Bottom
    ];

    for (let slot = 0; slot < 4; slot++) {
      const [hx, hy] = halfExtents[slot] as readonly [number, number];
      // Guardrail #1: construct kinematic body already positioned at (-200, -200)
      const body = ctx.world.createRigidBody(
        ctx.rapier.RigidBodyDesc.kinematicPositionBased().setTranslation(PARK_X, PARK_Y),
      );
      ctx.world.createCollider(
        ctx.rapier.ColliderDesc.cuboid(hx, hy)
          .setFriction(0.2)
          .setRestitution(0.25)
          .setCollisionGroups(COLLISION_MASK.WORLD_STATIC),
        body,
      );
      this.bodies[slot] = body;
      this.parked[slot] = true;
    }
  }

  private parkAllBodies(): void {
    for (let slot = 0; slot < 4; slot++) {
      const body = this.bodies[slot];
      if (body && !this.parked[slot]) {
        body.setTranslation({ x: PARK_X, y: PARK_Y }, false);
        this.parked[slot] = true;
      }
    }
  }

  private rebuildWalls(ctx: RuleContext, simTime: number, snapPrev: boolean): void {
    const decoded = decodeClosingWallsParams(this.params);
    const nextSpecs = buildClosingWallSpecs(ctx.arena, decoded);
    const usedSlots = new Set<number>(nextSpecs.map((s) => s.slot));

    // Guardrail #1: park any slot no longer used by the new axis via zero-impulse setTranslation
    for (let slot = 0; slot < 4; slot++) {
      if (!usedSlots.has(slot)) {
        const body = this.bodies[slot];
        if (body && !this.parked[slot]) {
          body.setTranslation({ x: PARK_X, y: PARK_Y }, false);
          this.parked[slot] = true;
        }
      }
    }

    let activeNow = false;
    for (let i = 0; i < nextSpecs.length; i++) {
      const spec = nextSpecs[i] as WallSlotSpec;
      const state = stepClosingWallPose(spec.wall, simTime, decoded.onsetTime, snapPrev);
      const body = this.bodies[spec.slot];
      if (state === 'inactive') {
        if (body && !this.parked[spec.slot]) {
          body.setTranslation({ x: PARK_X, y: PARK_Y }, false);
          this.parked[spec.slot] = true;
        }
      } else {
        activeNow = true;
        if (body) {
          // Guardrail #1: live config sync / initial unpark uses zero-impulse setTranslation
          body.setTranslation({ x: spec.wall.x, y: spec.wall.y }, false);
          this.parked[spec.slot] = false;
        }
      }
    }

    this.slots = nextSpecs;
    this.walls = nextSpecs.map((s) => s.wall);
    this.anyActive = activeNow;
    if (simTime < decoded.onsetTime - 1e-6) {
      this.engagedEmitted = false;
    }
  }
}
