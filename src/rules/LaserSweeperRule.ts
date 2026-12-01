import {
  PIXELS_PER_METER,
  clamp,
  decodeLaserSweeperParams,
} from '../engine/constants';
import type {
  Arena,
  Bounds,
  LaserBeamState,
  LaserSweeperMode,
  LaserSweeperPhase,
  LaserSweeperRuleParams,
  LaserSweeperViewState,
  RuleContext,
  RuleHazardInfo,
  RulePlugin,
} from '../engine/types';

/** Per-(entityId, beamIdx) deflection cooldown in fixed 60 Hz ticks (0.4s). */
const DEFLECT_COOLDOWN_TICKS = 24;
/** Bounded perpendicular impulse speed (m/s) applied in `'deflect'` mode. */
const DEFLECT_IMPULSE_MPS = 21.0;
/** Hard maximum entity speed (m/s) after laser deflection (prevents wall tunneling). */
const MAX_DEFLECT_SPEED_MPS = 30.0;
/** Sweep half-arc angle (radians, ~55 deg) for wall-mounted vertical emitters. */
const VERTICAL_SWEEP_HALF_ARC = 0.96;
/** Sweep half-arc angle (radians, ~47 deg) for ceiling-mounted horizontal emitters. */
const HORIZONTAL_SWEEP_HALF_ARC = 0.82;
/** Minimum vertical clearance (meters) maintained above an active Rising Lava surface. */
const LAVA_CLEARANCE_M = 6.0;

export interface LaserSweeperCycleEval {
  readonly phase: LaserSweeperPhase;
  readonly phaseProgress: number;
  readonly targetCycleIdx: number;
}

/**
 * Pure deterministic phase evaluator for `LaserSweeperRule`.
 * Guardrail #1: handles `simTime < onsetTime` explicitly (zero negative JS modulo) and assigns
 * `targetCycleIdx = 0` for pre-onset charging, `cycleIdx` for firing, and `cycleIdx + 1` for
 * post-onset charging so the targeting sightline locks onto the exact imminent ignition angle.
 */
export function evaluateLaserSweeperCycle(
  simTime: number,
  params: LaserSweeperRuleParams,
): LaserSweeperCycleEval {
  const t = Math.max(0, simTime);
  const { onsetTime, intervalSec, chargeSec, sweepDurationSec } = params;

  // Explicit pre-onset branch (zero negative modulo)
  if (t < onsetTime) {
    const remaining = onsetTime - t;
    if (remaining <= chargeSec + 1e-6) {
      const effCharge = Math.min(chargeSec, onsetTime);
      const elapsed = effCharge > 1e-6 ? effCharge - remaining : 0;
      const phaseProgress = effCharge > 1e-6 ? clamp(elapsed / effCharge, 0, 1) : 1;
      return { phase: 'charging', phaseProgress, targetCycleIdx: 0 };
    }
    return { phase: 'idle', phaseProgress: 0, targetCycleIdx: 0 };
  }

  // Post-onset (t >= onsetTime): strictly non-negative cycleIdx & cyclePos
  const elapsed = t - onsetTime;
  const cycleIdx = Math.floor(elapsed / intervalSec);
  const cyclePos = elapsed - cycleIdx * intervalSec;

  if (cyclePos < sweepDurationSec) {
    return {
      phase: 'firing',
      phaseProgress: clamp(cyclePos / Math.max(1e-6, sweepDurationSec), 0, 1),
      targetCycleIdx: cycleIdx,
    };
  }

  const untilNextFire = intervalSec - cyclePos;
  if (untilNextFire <= chargeSec + 1e-6) {
    return {
      phase: 'charging',
      phaseProgress: clamp((chargeSec - untilNextFire) / Math.max(1e-6, chargeSec), 0, 1),
      targetCycleIdx: cycleIdx + 1,
    };
  }

  return { phase: 'idle', phaseProgress: 0, targetCycleIdx: cycleIdx + 1 };
}

/**
 * Pure O(1) analytical ray-AABB intersection against `bounds` checking EXITING slabs only.
 * Guardrail #3: wall-mounted emitters sit directly on `minX`, `maxX`, or `minY`, so checking only
 * exiting boundary slabs with `t > 1e-4` guarantees rays never clip at `t = 0` or produce `NaN`.
 */
export function clipRayToBounds(
  ox: number,
  oy: number,
  dx: number,
  dy: number,
  bounds: Bounds,
): { readonly endX: number; readonly endY: number } {
  let tMin = Number.POSITIVE_INFINITY;

  if (dx > 1e-6) {
    const t = (bounds.maxX - ox) / dx;
    if (t > 1e-4 && t < tMin) tMin = t;
  } else if (dx < -1e-6) {
    const t = (bounds.minX - ox) / dx;
    if (t > 1e-4 && t < tMin) tMin = t;
  }

  if (dy > 1e-6) {
    const t = (bounds.maxY - oy) / dy;
    if (t > 1e-4 && t < tMin) tMin = t;
  } else if (dy < -1e-6) {
    const t = (bounds.minY - oy) / dy;
    if (t > 1e-4 && t < tMin) tMin = t;
  }

  if (!Number.isFinite(tMin) || tMin <= 1e-4) {
    tMin = 1.0;
  }

  return {
    endX: clamp(ox + dx * tMin, bounds.minX, bounds.maxX),
    endY: clamp(oy + dy * tMin, bounds.minY, bounds.maxY),
  };
}

/** Pure point-to-segment distance and unit normal pointing from closest point on segment to (px, py). */
export function pointToSegmentDistance(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): { readonly dist: number; readonly nx: number; readonly ny: number } {
  const vx = bx - ax;
  const vy = by - ay;
  const lenSq = vx * vx + vy * vy;
  let t = 0;
  if (lenSq > 1e-8) {
    t = clamp(((px - ax) * vx + (py - ay) * vy) / lenSq, 0, 1);
  }
  const cx = ax + vx * t;
  const cy = ay + vy * t;
  const rx = px - cx;
  const ry = py - cy;
  const dist = Math.hypot(rx, ry);
  if (dist > 1e-5) {
    return { dist, nx: rx / dist, ny: ry / dist };
  }
  // Exact on-beam fallback normal perpendicular to segment
  const segLen = Math.sqrt(Math.max(1e-8, lenSq));
  return { dist: 0, nx: -vy / segLen, ny: vx / segLen };
}

/**
 * Rule Plugin #7: Industrial Laser Sweeper (`laserSweeper`).
 *
 * Pure headless TypeScript — zero DOM, PixiJS, React, `Math.random()`, or `Date.now()`.
 * Supports both vertical shafts (wall-mounted emitters sweeping across the shaft) and
 * horizontal gauntlets (ceiling-mounted emitters sweeping across the corridor), in both
 * `'eliminate'` (deferred vaporize) and `'deflect'` (bounded perpendicular knockback) modes.
 */
export class LaserSweeperRule implements RulePlugin {
  readonly id = 'laserSweeper' as const;
  readonly label = 'Laser Sweeper';
  enabled: boolean;
  params: Record<string, number>;

  private phase: LaserSweeperPhase = 'idle';
  private prevPhase: LaserSweeperPhase = 'idle';
  private phaseProgress = 0;
  private mode: LaserSweeperMode = 'eliminate';
  private beamHalfWidthM = 6 / PIXELS_PER_METER;
  private beams: LaserBeamState[] = [];
  private lockedCycleIdx = -1;
  private lockedAnchor = 0;
  private readonly deflectCooldowns = new Map<number, number>();

  constructor(enabled: boolean, params: Record<string, number>) {
    this.enabled = enabled;
    this.params = { ...params };
  }

  /** Resets all internal state cleanly (cooldowns, locked anchors, phase history). */
  reset(): void {
    this.phase = 'idle';
    this.prevPhase = 'idle';
    this.phaseProgress = 0;
    this.beams = [];
    this.lockedCycleIdx = -1;
    this.lockedAnchor = 0;
    this.deflectCooldowns.clear();
  }

  onInit(ctx: RuleContext): void {
    this.reset();
    const p = decodeLaserSweeperParams(this.params);
    this.mode = p.mode;
    this.beamHalfWidthM = (p.beamWidth * 0.5) / PIXELS_PER_METER;
    // Initialize phase cleanly at simTime = 0 without emitting bogus idle transitions
    if (this.enabled) {
      const initial = evaluateLaserSweeperCycle(ctx.simTime, p);
      this.phase = initial.phase;
      this.phaseProgress = initial.phaseProgress;
      if (initial.phase !== 'idle') {
        this.ensureLockedAnchor(ctx, initial.targetCycleIdx);
        this.beams = this.computeBeams(ctx.arena, p, initial);
      }
    }
  }

  onPreStep(ctx: RuleContext): void {
    if (!this.enabled) {
      this.phase = 'idle';
      this.prevPhase = 'idle';
      this.phaseProgress = 0;
      this.beams = [];
      return;
    }

    const p = decodeLaserSweeperParams(this.params);
    this.mode = p.mode;
    this.beamHalfWidthM = (p.beamWidth * 0.5) / PIXELS_PER_METER;

    const evalState = evaluateLaserSweeperCycle(ctx.simTime, p);
    const nextPhase = evalState.phase;
    const prev = this.prevPhase;

    this.phase = nextPhase;
    this.phaseProgress = evalState.phaseProgress;

    if (nextPhase !== 'idle') {
      this.ensureLockedAnchor(ctx, evalState.targetCycleIdx);
      this.beams = this.computeBeams(ctx.arena, p, evalState);
    } else {
      this.beams = [];
    }

    // Emit phase transition events & banners strictly on genuine transitions (never at tick 0 idle)
    if (nextPhase !== prev) {
      this.prevPhase = nextPhase;
      ctx.emit('laserPhaseChanged', { phase: nextPhase, prevPhase: prev });
      if (nextPhase === 'charging') {
        ctx.emit('stageChanged', {
          stage: 2,
          label: 'LASER SWEEPER CHARGING',
          triggerSlowMo: false,
        });
      } else if (nextPhase === 'firing') {
        ctx.emit('stageChanged', {
          stage: 2,
          label: 'LASER SWEEP ACTIVE',
          triggerSlowMo: false,
        });
      }
    }
  }

  onPostStep(ctx: RuleContext): void {
    if (!this.enabled || this.phase !== 'firing' || this.beams.length === 0) return;

    const halfW = this.beamHalfWidthM;
    const tick = ctx.tick;
    const entities = ctx.entities.all;
    const beams = this.beams;
    const isEliminate = this.mode === 'eliminate';

    // Iterate alive entities in ascending id order for strict determinism
    for (let ei = 0; ei < entities.length; ei++) {
      const e = entities[ei];
      if (!e?.alive) continue;
      const hitThreshold = halfW + e.radius * 0.75;

      for (let bi = 0; bi < beams.length; bi++) {
        const beam = beams[bi] as LaserBeamState;
        const { dist, nx, ny } = pointToSegmentDistance(
          e.x,
          e.y,
          beam.originX,
          beam.originY,
          beam.endX,
          beam.endY,
        );
        if (dist > hitThreshold) continue;

        if (isEliminate) {
          ctx.queueEntityRemoval(e.id, 'laser');
          break;
        }

        // Deflect mode: enforce deterministic 24-tick per-(entityId, beamIdx) cooldown
        const cdKey = e.id * 8 + bi;
        const nextAllowed = this.deflectCooldowns.get(cdKey);
        if (nextAllowed !== undefined && tick < nextAllowed) continue;

        const body = ctx.world.getRigidBody(e.bodyHandle);
        if (!body) continue;

        const v = body.linvel();
        const vx0 = Number.isFinite(v.x) ? v.x : 0;
        const vy0 = Number.isFinite(v.y) ? v.y : 0;
        let nextVx = vx0 * 0.35 + nx * DEFLECT_IMPULSE_MPS;
        let nextVy = vy0 * 0.35 + ny * DEFLECT_IMPULSE_MPS;
        const spd = Math.hypot(nextVx, nextVy);
        if (!Number.isFinite(spd) || spd <= 1e-6) {
          nextVx = nx * DEFLECT_IMPULSE_MPS;
          nextVy = ny * DEFLECT_IMPULSE_MPS;
        } else if (spd > MAX_DEFLECT_SPEED_MPS) {
          const s = MAX_DEFLECT_SPEED_MPS / spd;
          nextVx *= s;
          nextVy *= s;
        }

        body.setLinvel({ x: nextVx, y: nextVy }, true);
        e.vx = nextVx;
        e.vy = nextVy;
        e.speed = Math.hypot(nextVx, nextVy);
        this.deflectCooldowns.set(cdKey, tick + DEFLECT_COOLDOWN_TICKS);

        ctx.emit('laserDeflect', {
          entityId: e.id,
          x: e.x,
          y: e.y,
          nx,
          ny,
          colorHex: e.colorHex,
        });
      }
    }
  }

  getHazardLevel(): RuleHazardInfo {
    // Guardrail #5: toggling OFF immediately clears hazards.laserSweeper even when paused
    if (!this.enabled || this.phase === 'idle' || this.beams.length === 0) {
      return { active: false, stage: 0, laserSweeper: null };
    }
    const state: LaserSweeperViewState = {
      active: true,
      phase: this.phase,
      phaseProgress: this.phaseProgress,
      mode: this.mode,
      beamHalfWidth: this.beamHalfWidthM,
      beams: this.beams,
    };
    return {
      active: this.phase === 'firing',
      stage: this.phase === 'firing' ? 2 : 1,
      laserSweeper: state,
    };
  }

  /**
   * Guardrail #2: computes emitter anchor once per `targetCycleIdx` upon entering `'charging'`
   * (or immediate `'firing'` at `onsetTime = 0`) and holds it bolted in place through `'firing'`.
   * On vertical arenas, strictly clamps `anchorY` safely above any active Rising Lava surface.
   */
  private ensureLockedAnchor(ctx: RuleContext, targetCycleIdx: number): void {
    if (this.lockedCycleIdx === targetCycleIdx) return;

    const arena = ctx.arena;
    const b = arena.bounds;
    const entities = ctx.entities.all;

    if (arena.orientation === 'horizontal') {
      let sumX = 0;
      let count = 0;
      for (const e of entities) {
        if (!e.alive) continue;
        sumX += e.x;
        count += 1;
      }
      const lavaDir = ctx.activeLavaDirection ?? 'bottom';
      const lavaFront = ctx.activeLavaFront ?? null;
      let maxAnchorX = (arena.finishLineX ?? b.maxX) - 10;
      let minAnchorX = Math.min(maxAnchorX, b.minX + 12);
      if (lavaFront !== null && lavaDir === 'left') {
        minAnchorX = Math.min(maxAnchorX, Math.max(minAnchorX, lavaFront + LAVA_CLEARANCE_M));
      } else if (lavaFront !== null && lavaDir === 'right') {
        maxAnchorX = Math.max(minAnchorX, Math.min(maxAnchorX, lavaFront - LAVA_CLEARANCE_M));
      }
      const rawX = count > 0 ? sumX / count : (minAnchorX + maxAnchorX) * 0.5;
      this.lockedAnchor = clamp(rawX, minAnchorX, maxAnchorX);
    } else {
      let sumY = 0;
      let count = 0;
      for (const e of entities) {
        if (!e.alive) continue;
        sumY += e.y;
        count += 1;
      }
      const lavaDir = ctx.activeLavaDirection ?? 'bottom';
      const lavaFront = ctx.activeLavaFront ?? ctx.activeLavaY ?? null;
      let minAnchorY = b.minY + 10;
      let maxAnchorY = b.maxY - 8;
      if (lavaFront !== null && lavaDir === 'bottom') {
        maxAnchorY = Math.max(minAnchorY, Math.min(maxAnchorY, lavaFront - LAVA_CLEARANCE_M));
      } else if (lavaFront !== null && lavaDir === 'top') {
        minAnchorY = Math.min(maxAnchorY, Math.max(minAnchorY, lavaFront + LAVA_CLEARANCE_M));
      }
      const rawY = count > 0 ? sumY / count : (minAnchorY + maxAnchorY) * 0.5;
      this.lockedAnchor = clamp(rawY, minAnchorY, maxAnchorY);
    }

    this.lockedCycleIdx = targetCycleIdx;
  }

  private computeBeams(
    arena: Arena,
    params: LaserSweeperRuleParams,
    evalState: LaserSweeperCycleEval,
  ): LaserBeamState[] {
    const b = arena.bounds;
    const sweepT = evalState.phase === 'firing' ? evalState.phaseProgress : 0;
    const reverse = (evalState.targetCycleIdx & 1) === 1;
    const s = reverse ? 1 - sweepT : sweepT;
    const out: LaserBeamState[] = [];

    if (arena.orientation === 'horizontal') {
      // Emitter 1 mounted on ceiling girder sweeping downward across corridor
      const baseAngle = Math.PI * 0.5;
      const a1 = baseAngle - HORIZONTAL_SWEEP_HALF_ARC + s * HORIZONTAL_SWEEP_HALF_ARC * 2;
      const dx1 = Math.cos(a1);
      const dy1 = Math.sin(a1);
      const ox1 = this.lockedAnchor;
      const oy1 = b.minY;
      const end1 = clipRayToBounds(ox1, oy1, dx1, dy1, b);
      out.push({ originX: ox1, originY: oy1, endX: end1.endX, endY: end1.endY, angle: a1 });

      if (params.dualEmitter) {
        // Emitter 2 offset downrange along ceiling girder sweeping counter-phase
        const maxAnchorX = (arena.finishLineX ?? b.maxX) - 8;
        const minAnchorX = b.minX + 10;
        const ox2 =
          ox1 + 12 <= maxAnchorX
            ? ox1 + 12
            : clamp(ox1 - 12, minAnchorX, maxAnchorX);
        const oy2 = b.minY;
        const s2 = 1 - s;
        const a2 = baseAngle - HORIZONTAL_SWEEP_HALF_ARC + s2 * HORIZONTAL_SWEEP_HALF_ARC * 2;
        const dx2 = Math.cos(a2);
        const dy2 = Math.sin(a2);
        const end2 = clipRayToBounds(ox2, oy2, dx2, dy2, b);
        out.push({ originX: ox2, originY: oy2, endX: end2.endX, endY: end2.endY, angle: a2 });
      }
      return out;
    }

    // Vertical arena: Emitter 1 on left wall (`minX`) sweeping across the shaft
    const a1 = -VERTICAL_SWEEP_HALF_ARC + s * VERTICAL_SWEEP_HALF_ARC * 2;
    const dx1 = Math.cos(a1);
    const dy1 = Math.sin(a1);
    const ox1 = b.minX;
    const oy1 = this.lockedAnchor;
    const end1 = clipRayToBounds(ox1, oy1, dx1, dy1, b);
    out.push({ originX: ox1, originY: oy1, endX: end1.endX, endY: end1.endY, angle: a1 });

    if (params.dualEmitter) {
      // Emitter 2 on opposing right wall (`maxX`) sweeping counter-direction across the shaft
      const ox2 = b.maxX;
      const oy2 = this.lockedAnchor;
      const a2 = Math.PI + VERTICAL_SWEEP_HALF_ARC - s * VERTICAL_SWEEP_HALF_ARC * 2;
      const dx2 = Math.cos(a2);
      const dy2 = Math.sin(a2);
      const end2 = clipRayToBounds(ox2, oy2, dx2, dy2, b);
      out.push({ originX: ox2, originY: oy2, endX: end2.endX, endY: end2.endY, angle: a2 });
    }

    return out;
  }
}
