import {
  PIXELS_PER_METER,
  clamp,
  decodeLaserSweeperParams,
  resolveLaserMountWall,
} from '../engine/constants';
import type {
  Arena,
  Bounds,
  LaserBeamState,
  LaserMountWall,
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
/** Sweep half-arc angle (radians, ~55 deg) for left/right wall-mounted emitters. */
const VERTICAL_SWEEP_HALF_ARC = 0.96;
/** Sweep half-arc angle (radians, ~47 deg) for top/bottom wall-mounted emitters. */
const HORIZONTAL_SWEEP_HALF_ARC = 0.82;
/** Minimum clearance (meters) maintained from an active Rising Lava front. */
const LAVA_CLEARANCE_M = 6.0;

export interface LaserSweeperCycleEval {
  readonly phase: LaserSweeperPhase;
  readonly phaseProgress: number;
  readonly targetCycleIdx: number;
}

function safeClampRange(val: number, minVal: number, maxVal: number): number {
  if (minVal >= maxVal) return (minVal + maxVal) * 0.5;
  return clamp(val, minVal, maxVal);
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
 * Wall-mounted emitters sit directly on `minX`, `maxX`, `minY`, or `maxY`, so checking only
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
  const segLen = Math.sqrt(Math.max(1e-8, lenSq));
  return { dist: 0, nx: -vy / segLen, ny: vx / segLen };
}

/**
 * Rule Plugin #7: Industrial Laser Sweeper (`laserSweeper`).
 *
 * Pure headless TypeScript — zero DOM, PixiJS, React, `Math.random()`, or `Date.now()`.
 * Supports all 4 mount walls (`left`, `right`, `top`, `bottom`) + `'auto'` resolution,
 * auto-tracking or fixed normalized `anchorPos` (`0.1–0.9`), single or opposing/offset dual emitters,
 * and both `'eliminate'` (deferred vaporize) and `'deflect'` (bounded perpendicular knockback) modes.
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
  private lockedWall: LaserMountWall | null = null;
  private lockedAnchorPos = -1;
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
    this.lockedWall = null;
    this.lockedAnchorPos = -1;
    this.lockedAnchor = 0;
    this.deflectCooldowns.clear();
  }

  onInit(ctx: RuleContext): void {
    this.reset();
    const p = decodeLaserSweeperParams(this.params);
    this.mode = p.mode;
    this.beamHalfWidthM = (p.beamWidth * 0.5) / PIXELS_PER_METER;
    if (this.enabled) {
      const initial = evaluateLaserSweeperCycle(ctx.simTime, p);
      this.phase = initial.phase;
      this.phaseProgress = initial.phaseProgress;
      if (initial.phase !== 'idle') {
        const wall = resolveLaserMountWall(p.mountWall, ctx.arena.orientation);
        this.ensureLockedAnchor(ctx, initial.targetCycleIdx, wall, p.anchorPos);
        this.beams = this.computeBeams(ctx.arena, p, initial, wall);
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
      const wall = resolveLaserMountWall(p.mountWall, ctx.arena.orientation);
      this.ensureLockedAnchor(ctx, evalState.targetCycleIdx, wall, p.anchorPos);
      this.beams = this.computeBeams(ctx.arena, p, evalState, wall);
    } else {
      this.beams = [];
    }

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
   * Computes emitter anchor once per `(targetCycleIdx, wall, anchorPos)` and holds it bolted through
   * `'charging' -> 'firing'`. Guardrail #3: immediately invalidates locked anchor whenever `mountWall`
   * or `anchorPos` changes live, and safely guards narrow walls (`minBound >= maxBound -> mid`).
   */
  private ensureLockedAnchor(
    ctx: RuleContext,
    targetCycleIdx: number,
    wall: LaserMountWall,
    anchorPos: number,
  ): void {
    if (
      this.lockedCycleIdx === targetCycleIdx &&
      this.lockedWall === wall &&
      this.lockedAnchorPos === anchorPos
    ) {
      return;
    }

    const arena = ctx.arena;
    const b = arena.bounds;
    const entities = ctx.entities.all;
    const lavaDir = ctx.activeLavaDirection ?? 'bottom';
    const lavaFront = ctx.activeLavaFront ?? ctx.activeLavaY ?? null;

    if (wall === 'top' || wall === 'bottom') {
      const effMaxX =
        arena.orientation === 'horizontal' && arena.finishLineX !== null
          ? arena.finishLineX
          : b.maxX;
      const effSpanX = Math.max(0, effMaxX - b.minX);
      const marginMin = Math.min(12, effSpanX * 0.2);
      const marginMax = Math.min(10, effSpanX * 0.2);
      let maxAnchorX = effMaxX - marginMax;
      let minAnchorX = Math.min(maxAnchorX, b.minX + marginMin);
      if (lavaFront !== null && lavaDir === 'left') {
        minAnchorX = Math.min(maxAnchorX, Math.max(minAnchorX, lavaFront + LAVA_CLEARANCE_M));
      } else if (lavaFront !== null && lavaDir === 'right') {
        maxAnchorX = Math.max(minAnchorX, Math.min(maxAnchorX, lavaFront - LAVA_CLEARANCE_M));
      }

      let rawX: number;
      if (anchorPos >= 0.05) {
        rawX = b.minX + effSpanX * anchorPos;
      } else {
        let sumX = 0;
        let count = 0;
        for (const e of entities) {
          if (!e.alive) continue;
          sumX += e.x;
          count += 1;
        }
        rawX = count > 0 ? sumX / count : (minAnchorX + maxAnchorX) * 0.5;
      }
      this.lockedAnchor = safeClampRange(rawX, minAnchorX, maxAnchorX);
    } else {
      // 'left' or 'right' wall mount -> anchor along Y
      const spanY = Math.max(0, b.maxY - b.minY);
      const marginMin = Math.min(10, spanY * 0.22);
      const marginMax = Math.min(8, spanY * 0.22);
      let minAnchorY = b.minY + marginMin;
      let maxAnchorY = b.maxY - marginMax;
      if (lavaFront !== null && lavaDir === 'bottom') {
        maxAnchorY = Math.max(minAnchorY, Math.min(maxAnchorY, lavaFront - LAVA_CLEARANCE_M));
      } else if (lavaFront !== null && lavaDir === 'top') {
        minAnchorY = Math.min(maxAnchorY, Math.max(minAnchorY, lavaFront + LAVA_CLEARANCE_M));
      }

      let rawY: number;
      if (anchorPos >= 0.05) {
        rawY = b.minY + spanY * anchorPos;
      } else {
        let sumY = 0;
        let count = 0;
        for (const e of entities) {
          if (!e.alive) continue;
          sumY += e.y;
          count += 1;
        }
        rawY = count > 0 ? sumY / count : (minAnchorY + maxAnchorY) * 0.5;
      }
      this.lockedAnchor = safeClampRange(rawY, minAnchorY, maxAnchorY);
    }

    this.lockedCycleIdx = targetCycleIdx;
    this.lockedWall = wall;
    this.lockedAnchorPos = anchorPos;
  }

  private computeBeams(
    arena: Arena,
    params: LaserSweeperRuleParams,
    evalState: LaserSweeperCycleEval,
    wall: LaserMountWall,
  ): LaserBeamState[] {
    const b = arena.bounds;
    const sweepT = evalState.phase === 'firing' ? evalState.phaseProgress : 0;
    const reverse = (evalState.targetCycleIdx & 1) === 1;
    const s = reverse ? 1 - sweepT : sweepT;
    const out: LaserBeamState[] = [];

    if (wall === 'top' || wall === 'bottom') {
      const baseAngle = wall === 'top' ? Math.PI * 0.5 : -Math.PI * 0.5;
      const oy = wall === 'top' ? b.minY : b.maxY;
      const a1 = baseAngle - HORIZONTAL_SWEEP_HALF_ARC + s * HORIZONTAL_SWEEP_HALF_ARC * 2;
      const ox1 = this.lockedAnchor;
      const end1 = clipRayToBounds(ox1, oy, Math.cos(a1), Math.sin(a1), b);
      out.push({ originX: ox1, originY: oy, endX: end1.endX, endY: end1.endY, angle: a1 });

      if (params.dualEmitter) {
        // Guardrail #3: deterministic non-overlapping Emitter 2 offset along the wall
        const effMaxX =
          arena.orientation === 'horizontal' && arena.finishLineX !== null
            ? arena.finishLineX
            : b.maxX;
        const effSpanX = Math.max(0, effMaxX - b.minX);
        const maxAnchorX = effMaxX - Math.min(8, effSpanX * 0.15);
        const minAnchorX = b.minX + Math.min(10, effSpanX * 0.15);
        const offset = Math.min(12, Math.max(4, effSpanX * 0.25));
        let ox2: number;
        if (ox1 + offset <= maxAnchorX) {
          ox2 = ox1 + offset;
        } else if (ox1 - offset >= minAnchorX) {
          ox2 = ox1 - offset;
        } else {
          // Narrow wall: pick whichever valid boundary is farther from ox1
          ox2 =
            Math.abs(maxAnchorX - ox1) >= Math.abs(ox1 - minAnchorX) ? maxAnchorX : minAnchorX;
        }
        const s2 = 1 - s;
        const a2 = baseAngle - HORIZONTAL_SWEEP_HALF_ARC + s2 * HORIZONTAL_SWEEP_HALF_ARC * 2;
        const end2 = clipRayToBounds(ox2, oy, Math.cos(a2), Math.sin(a2), b);
        out.push({ originX: ox2, originY: oy, endX: end2.endX, endY: end2.endY, angle: a2 });
      }
      return out;
    }

    // 'left' or 'right' wall mount
    const isLeft = wall === 'left';
    const ox1 = isLeft ? b.minX : b.maxX;
    const oy1 = this.lockedAnchor;
    const a1 = isLeft
      ? -VERTICAL_SWEEP_HALF_ARC + s * VERTICAL_SWEEP_HALF_ARC * 2
      : Math.PI + VERTICAL_SWEEP_HALF_ARC - s * VERTICAL_SWEEP_HALF_ARC * 2;
    const end1 = clipRayToBounds(ox1, oy1, Math.cos(a1), Math.sin(a1), b);
    out.push({ originX: ox1, originY: oy1, endX: end1.endX, endY: end1.endY, angle: a1 });

    if (params.dualEmitter) {
      // Opposing wall counter-sweeping beam
      const ox2 = isLeft ? b.maxX : b.minX;
      const oy2 = this.lockedAnchor;
      const a2 = isLeft
        ? Math.PI + VERTICAL_SWEEP_HALF_ARC - s * VERTICAL_SWEEP_HALF_ARC * 2
        : -VERTICAL_SWEEP_HALF_ARC + s * VERTICAL_SWEEP_HALF_ARC * 2;
      const end2 = clipRayToBounds(ox2, oy2, Math.cos(a2), Math.sin(a2), b);
      out.push({ originX: ox2, originY: oy2, endX: end2.endX, endY: end2.endY, angle: a2 });
    }

    return out;
  }
}
