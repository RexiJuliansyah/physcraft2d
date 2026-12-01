import { clamp, decodeWindZonesParams } from '../engine/constants';
import type {
  Arena,
  RuleContext,
  RuleHazardInfo,
  RulePlugin,
  WindZoneObstacle,
  WindZonesRuleParams,
} from '../engine/types';

/** Smooth ramp-in / ramp-out duration for airflow onset and pulsing gusts (seconds). */
export const WIND_RAMP_SEC = 0.35;
/** Active duty cycle fraction for cyclic pulsing jets (`pulseSec > 0`). */
export const WIND_PULSE_DUTY_CYCLE = 0.6;
/** Wall safety margin for generated air jet zones (world meters, Guardrail #4). */
const WIND_WALL_MARGIN_M = 0.35;
/** ID offset for rule-spawned wind zones so they never collide with Stage Editor IDs (0..999). */
const RULE_WIND_ZONE_ID_BASE = 2000;

export interface WindZoneEval {
  readonly deployed: boolean;
  readonly intensity: number;
}

/**
 * Pure deterministic airflow intensity evaluator shared by `WindZonesRule`, `ProceduralTrackGen`,
 * and Stage Editor wind zones.
 * - Guardrail #1: distinguishes `deployed === false` (pre-onset) from `deployed === true && intensity === 0`
 *   (pulsing OFF trough) so the physical turbine nozzle stays mounted while airflow fades out.
 * - Guardrail #4: `onsetTime === 0` deploys immediately at `t = 0` and ramps smoothly `0 -> 1` over `0.35s`.
 */
export function evaluateWindZoneIntensity(
  zone: Pick<WindZoneObstacle, 'pulseIntervalSec' | 'dutyCycle' | 'phaseOffset'>,
  simTime: number,
  onsetTime = 0,
): WindZoneEval {
  const t = Math.max(0, simTime);
  const onset = Math.max(0, onsetTime);
  if (t < onset - 1e-6) {
    return { deployed: false, intensity: 0 };
  }

  const elapsed = Math.max(0, t - onset);
  const onsetRamp = clamp(elapsed / WIND_RAMP_SEC, 0, 1);

  if (zone.pulseIntervalSec <= 0.05 || zone.dutyCycle >= 0.999) {
    return { deployed: true, intensity: onsetRamp };
  }

  const period = zone.pulseIntervalSec;
  const activeDur = period * clamp(zone.dutyCycle, 0.25, 1.0);
  const raw = elapsed + zone.phaseOffset;
  const cyc = ((raw % period) + period) % period;
  if (cyc >= activeDur) {
    return { deployed: true, intensity: 0 };
  }

  const ramp = Math.min(WIND_RAMP_SEC, activeDur * 0.5);
  let env = 1;
  if (ramp > 1e-4) {
    if (cyc < ramp) {
      env = cyc / ramp;
    } else if (cyc > activeDur - ramp) {
      env = (activeDur - cyc) / ramp;
    }
  }
  return { deployed: true, intensity: clamp(Math.min(env, onsetRamp), 0, 1) };
}

/** Updates a `WindZoneObstacle`'s runtime `deployed` & `intensity` fields in place. */
export function stepWindZoneState(
  zone: WindZoneObstacle,
  simTime: number,
  onsetTime = 0,
): void {
  const res = evaluateWindZoneIntensity(zone, simTime, onsetTime);
  zone.deployed = res.deployed;
  zone.intensity = res.intensity;
}

function clampOrMid(val: number, minVal: number, maxVal: number): number {
  if (minVal >= maxVal) return (minVal + maxVal) * 0.5;
  return clamp(val, minVal, maxVal);
}

type CardinalDir = 'up' | 'left' | 'right' | 'down';

function cardinalVector(dir: CardinalDir): { readonly dirX: number; readonly dirY: number } {
  switch (dir) {
    case 'up':
      return { dirX: 0, dirY: -1 };
    case 'left':
      return { dirX: -1, dirY: 0 };
    case 'right':
      return { dirX: 1, dirY: 0 };
    case 'down':
      return { dirX: 0, dirY: 1 };
  }
}

function createClampedWindZone(spec: {
  readonly id: number;
  readonly dir: CardinalDir;
  readonly cx: number;
  readonly cy: number;
  readonly width: number;
  readonly height: number;
  readonly boxMinX: number;
  readonly boxMaxX: number;
  readonly boxMinY: number;
  readonly boxMaxY: number;
  readonly accel: number;
  readonly pulseIntervalSec: number;
  readonly dutyCycle: number;
  readonly phaseOffset: number;
  readonly simTime: number;
  readonly onsetTime: number;
}): WindZoneObstacle {
  const { dirX, dirY } = cardinalVector(spec.dir);
  const isHoriz = Math.abs(dirX) > 0.5;
  const maxSpanX = Math.max(0.4, spec.boxMaxX - spec.boxMinX);
  const maxSpanY = Math.max(0.4, spec.boxMaxY - spec.boxMinY);

  const width = isHoriz
    ? clamp(spec.width, 0.4, maxSpanX)
    : clamp(spec.width, 0.4, maxSpanY);
  const height = isHoriz
    ? clamp(spec.height, 0.4, maxSpanY)
    : clamp(spec.height, 0.4, maxSpanX);

  const halfExtX = (isHoriz ? width : height) * 0.5;
  const halfExtY = (isHoriz ? height : width) * 0.5;
  const x = clampOrMid(spec.cx, spec.boxMinX + halfExtX, spec.boxMaxX - halfExtX);
  const y = clampOrMid(spec.cy, spec.boxMinY + halfExtY, spec.boxMaxY - halfExtY);

  const zone: WindZoneObstacle = {
    id: spec.id,
    kind: 'windZone',
    x,
    y,
    width,
    height,
    dirX,
    dirY,
    angle: Math.atan2(dirY, dirX),
    accel: clamp(spec.accel, 6, 38),
    pulseIntervalSec: spec.pulseIntervalSec,
    dutyCycle: spec.dutyCycle,
    phaseOffset: spec.phaseOffset,
    deployed: false,
    intensity: 0,
  };
  stepWindZoneState(zone, spec.simTime, spec.onsetTime);
  return zone;
}

/**
 * Deterministically builds `count` orientation-agnostic `WindZoneObstacle` primitives adapted
 * to `arena.bounds`, `arena.spawn`, and `arena.orientation` (Guardrail #4).
 */
export function buildWindZoneLayout(
  arena: Arena,
  params: WindZonesRuleParams,
  simTime: number,
): WindZoneObstacle[] {
  const b = arena.bounds;
  const safeMinX = b.minX + WIND_WALL_MARGIN_M;
  const safeMaxX = b.maxX - WIND_WALL_MARGIN_M;
  const safeMinY = b.minY + WIND_WALL_MARGIN_M;
  const safeMaxY = b.maxY - WIND_WALL_MARGIN_M;

  const isHorizontalArena = arena.orientation === 'horizontal';
  const pulseIntervalSec = params.pulseSec > 0.05 ? params.pulseSec : 0;
  const dutyCycle = pulseIntervalSec > 0 ? WIND_PULSE_DUTY_CYCLE : 1.0;
  const count = params.count;
  const explicitDir: CardinalDir | null =
    params.direction === 1
      ? 'up'
      : params.direction === 2
        ? 'left'
        : params.direction === 3
          ? 'right'
          : params.direction === 4
            ? 'down'
            : null;

  const out: WindZoneObstacle[] = [];

  if (!isHorizontalArena) {
    // Vertical arena: keep strictly below spawn chamber and within side/bottom walls
    let bandTop = Math.max(safeMinY, arena.spawn.maxY + 1.4);
    let bandBot = Math.max(bandTop, safeMaxY - 1.15);
    if (bandTop >= bandBot) {
      bandTop = Math.min(safeMaxY, Math.max(safeMinY, arena.spawn.maxY + 0.4));
      bandBot = safeMaxY;
    }
    const usableW = Math.max(0.5, safeMaxX - safeMinX);
    const usableH = Math.max(0.5, bandBot - bandTop);
    const midX = (safeMinX + safeMaxX) * 0.5;

    for (let i = 0; i < count; i++) {
      const frac = (i + 0.5) / count;
      const phaseOffset = pulseIntervalSec > 0 ? (i / count) * pulseIntervalSec : 0;
      const dir: CardinalDir =
        explicitDir ??
        (count === 1
          ? 'up'
          : i === count - 1
            ? 'up'
            : i % 2 === 0
              ? 'right'
              : 'left');

      const isHoriz = dir === 'left' || dir === 'right';
      let cx: number;
      let cy: number;
      let width: number;
      let height: number;

      if (isHoriz) {
        width = usableW * params.jetSpan;
        height = clamp(usableH / (count * 1.45), 2.8, 5.2);
        cx = dir === 'right' ? safeMinX + width * 0.5 + 0.25 : safeMaxX - width * 0.5 - 0.25;
        cy = bandTop + usableH * frac;
      } else {
        // Vertical updraft/downdraft
        width = Math.min(usableH * 0.48, Math.max(4.5, usableW * params.jetSpan * 0.85));
        height = clamp(usableW / Math.max(2.2, count * 0.95), 3.2, 6.2);
        if (explicitDir === null && i === count - 1) {
          // Lower center lava-rescue updraft
          cx = midX;
          cy = bandBot - width * 0.5;
        } else {
          cx = safeMinX + usableW * frac;
          cy =
            dir === 'up'
              ? bandTop + usableH * (0.28 + 0.55 * frac)
              : bandTop + usableH * (0.2 + 0.55 * frac);
        }
      }

      out.push(
        createClampedWindZone({
          id: RULE_WIND_ZONE_ID_BASE + i,
          dir,
          cx,
          cy,
          width,
          height,
          boxMinX: safeMinX,
          boxMaxX: safeMaxX,
          boxMinY: bandTop,
          boxMaxY: bandBot,
          accel: params.strength,
          pulseIntervalSec,
          dutyCycle,
          phaseOffset,
          simTime,
          onsetTime: params.onsetTime,
        }),
      );
    }
    return out;
  }

  // Horizontal corridor arena (e.g. 'hydraulic-crusher'):
  // Derive overhead gantry underside generically from downward ceiling pistons if present
  let gantryBottomY = b.minY;
  for (let pi = 0; pi < arena.pistons.length; pi++) {
    const p = arena.pistons[pi];
    if (p && p.axisY > 0.5) {
      const underside = p.originY - p.height * 0.5 - 0.35;
      if (underside > gantryBottomY) gantryBottomY = underside;
    }
  }

  const rawMinX = Math.max(safeMinX, Math.max(b.minX + 12.0, arena.spawn.maxX + 1.2));
  const finishLimitX = arena.finishLineX !== null ? arena.finishLineX - 6.0 : b.maxX - 6.0;
  const rawMaxX = Math.min(safeMaxX, finishLimitX);
  const corrMinX = rawMinX >= rawMaxX ? (safeMinX + safeMaxX) * 0.5 : rawMinX;
  const corrMaxX = rawMinX >= rawMaxX ? corrMinX : rawMaxX;

  const rawTop = Math.max(safeMinY, gantryBottomY + WIND_WALL_MARGIN_M);
  const rawBot = safeMaxY;
  const corrTop = rawTop >= rawBot ? (safeMinY + safeMaxY) * 0.5 : rawTop;
  const corrBot = rawTop >= rawBot ? corrTop : rawBot;

  const usableX = Math.max(0.5, corrMaxX - corrMinX);
  const usableH = Math.max(0.5, corrBot - corrTop);
  const slotW = usableX / count;

  for (let i = 0; i < count; i++) {
    const phaseOffset = pulseIntervalSec > 0 ? (i / count) * pulseIntervalSec : 0;
    const dir: CardinalDir =
      explicitDir ??
      (i % 2 === 0 ? 'up' : Math.floor(i / 2) % 2 === 0 ? 'left' : 'right');

    const slotCenterX = corrMinX + slotW * (i + 0.5);
    const isHoriz = dir === 'left' || dir === 'right';
    const cx = slotCenterX;
    let cy: number;
    let width: number;
    let height: number;

    if (!isHoriz) {
      width = usableH * params.jetSpan;
      height = clamp(slotW * 0.42, 2.4, 4.8);
      cy = dir === 'up' ? corrBot - width * 0.5 : corrTop + width * 0.5;
    } else {
      const targetLen = Math.max(4.5, usableH * params.jetSpan * 1.4);
      width = Math.min(targetLen, Math.max(2.0, slotW * 0.88));
      height = clamp(usableH * 0.36, 2.2, 4.2);
      cy = corrTop + usableH * (i % 2 === 0 ? 0.62 : 0.4);
    }

    out.push(
      createClampedWindZone({
        id: RULE_WIND_ZONE_ID_BASE + i,
        dir,
        cx,
        cy,
        width,
        height,
        boxMinX: corrMinX,
        boxMaxX: corrMaxX,
        boxMinY: corrTop,
        boxMaxY: corrBot,
        accel: params.strength,
        pulseIntervalSec,
        dutyCycle,
        phaseOffset,
        simTime,
        onsetTime: params.onsetTime,
      }),
    );
  }

  return out;
}

/**
 * Rule Plugin #9: Wind / Air Jets (`windZones`).
 *
 * Pure headless TypeScript — zero DOM, PixiJS, React, `Math.random()`, or `Date.now()`.
 * Deploys `1–6` directional steady or pulsing industrial turbine air jets adapted to any
 * vertical or horizontal arena, sharing the Stage-Editor-ready `WindZoneObstacle` primitive.
 */
export class WindZonesRule implements RulePlugin {
  readonly id = 'windZones' as const;
  readonly label = 'Wind / Air Jets';
  enabled: boolean;
  params: Record<string, number>;

  private zones: WindZoneObstacle[] = [];
  private layoutSig = '';

  constructor(enabled: boolean, params: Record<string, number>) {
    this.enabled = enabled;
    this.params = { ...params };
  }

  onInit(ctx: RuleContext): void {
    this.zones = [];
    this.layoutSig = '';
    if (!this.enabled) return;

    const p = decodeWindZonesParams(this.params);
    this.zones = buildWindZoneLayout(ctx.arena, p, ctx.simTime);
    this.layoutSig = this.computeLayoutSig(ctx.arena, p);
  }

  onConfigSync(ctx: RuleContext): void {
    if (!this.enabled) {
      this.zones = [];
      this.layoutSig = '';
      return;
    }
    const p = decodeWindZonesParams(this.params);
    const sig = this.computeLayoutSig(ctx.arena, p);
    if (sig !== this.layoutSig || this.zones.length !== p.count) {
      this.zones = buildWindZoneLayout(ctx.arena, p, ctx.simTime);
      this.layoutSig = sig;
    } else {
      for (let i = 0; i < this.zones.length; i++) {
        stepWindZoneState(this.zones[i] as WindZoneObstacle, ctx.simTime, p.onsetTime);
      }
    }
  }

  onPreStep(ctx: RuleContext): void {
    if (!this.enabled) {
      if (this.zones.length > 0) {
        this.zones = [];
        this.layoutSig = '';
      }
      return;
    }

    const p = decodeWindZonesParams(this.params);
    const nextSimTime = (ctx.tick + 1) * ctx.dt;
    const sig = this.computeLayoutSig(ctx.arena, p);

    if (sig !== this.layoutSig || this.zones.length !== p.count) {
      this.zones = buildWindZoneLayout(ctx.arena, p, nextSimTime);
      this.layoutSig = sig;
    } else {
      for (let i = 0; i < this.zones.length; i++) {
        stepWindZoneState(this.zones[i] as WindZoneObstacle, nextSimTime, p.onsetTime);
      }
    }
  }

  getHazardLevel(): RuleHazardInfo {
    if (!this.enabled || this.zones.length === 0) {
      return { active: false, stage: 0, windZones: [] };
    }
    let anyActive = false;
    for (let i = 0; i < this.zones.length; i++) {
      const z = this.zones[i];
      if (z && z.deployed && z.intensity > 0.02) {
        anyActive = true;
        break;
      }
    }
    return {
      active: anyActive,
      stage: anyActive ? 1 : 0,
      windZones: this.zones,
    };
  }

  private computeLayoutSig(arena: Arena, p: WindZonesRuleParams): string {
    const b = arena.bounds;
    return [
      arena.presetId,
      arena.orientation,
      b.minX.toFixed(2),
      b.minY.toFixed(2),
      b.maxX.toFixed(2),
      b.maxY.toFixed(2),
      p.count,
      p.strength,
      p.direction,
      p.pulseSec,
      p.jetSpan,
    ].join('|');
  }
}
