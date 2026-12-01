import {
  PIXELS_PER_METER,
  clamp,
  decodeSawbladesParams,
} from '../engine/constants';
import type {
  Arena,
  RuleContext,
  RuleHazardInfo,
  RulePlugin,
  SawbladeObstacle,
  SawbladeState,
  SawbladesRuleParams,
} from '../engine/types';

/** Non-lethal spin-up telegraph duration before sawblades turn lethal. */
export const SAWBLADE_DEPLOY_DURATION_SEC = 0.8;
/** Default blade angular spin speed (rad/s; alternating sign per blade). */
export const SAWBLADE_SPIN_RAD_PER_SEC = 14.0;
/** Extra wall clearance beyond blade radius (world meters, Guardrail #3). */
const SAWBLADE_WALL_CLEARANCE_M = 0.55;
/** ID offset for rule-spawned sawblades so they never collide with Stage Editor IDs (0..999). */
const RULE_SAWBLADE_ID_BASE = 1000;

/**
 * Pure deterministic kinematic pose evaluator shared by `SawbladesRule`, `ProceduralTrackGen`,
 * and Stage Editor sawblades.
 * - Uses smooth sinusoidal rail travel when `travel > 0 && patrolSpeed !== 0`.
 * - Stationary saws (`travel <= 0` or `patrolSpeed === 0`) stay at `(originX, originY)` and
 *   spin continuously on-axis (`angle = simTime * spinRadPerSec + phaseOffset`, monotonic).
 * - Passing `snapPrev = true` aligns `prev*` with current pose at `tick === 0` or layout rebuild.
 */
export function stepSawbladePose(
  saw: SawbladeObstacle,
  simTime: number,
  snapPrev = false,
): void {
  const t = Math.max(0, simTime);
  const moves = saw.travel > 1e-4 && Math.abs(saw.patrolSpeed) > 1e-6;
  const extension = moves
    ? 0.5 * (1 - Math.cos(t * saw.patrolSpeed + saw.phaseOffset)) * saw.travel
    : 0;
  const nx = saw.originX + saw.axisX * extension;
  const ny = saw.originY + saw.axisY * extension;
  // Monotonic angle (zero % TWO_PI wrap) for smooth ScrubCache linear interpolation (Guardrail #2)
  const nAngle = t * saw.spinRadPerSec + saw.phaseOffset;

  if (snapPrev) {
    saw.prevX = nx;
    saw.prevY = ny;
    saw.prevAngle = nAngle;
  } else {
    saw.prevX = saw.x;
    saw.prevY = saw.y;
    saw.prevAngle = saw.angle;
  }
  saw.x = nx;
  saw.y = ny;
  saw.angle = nAngle;
}

/**
 * Pure deterministic lifecycle state evaluator for `SawbladesRule`.
 * - `simTime < Math.max(0, onsetTime - 0.8)` -> `'inactive'`
 * - `[Math.max(0, onsetTime - 0.8), onsetTime)` -> `'deploying'` (visible spin-up, non-lethal)
 * - `simTime >= onsetTime` -> `'active'` (lethal; handles `onsetTime === 0` cleanly)
 */
export function evaluateSawbladeState(simTime: number, onsetTime: number): SawbladeState {
  const t = Math.max(0, simTime);
  const onset = Math.max(0, onsetTime);
  if (t >= onset - 1e-6) return 'active';
  const deployStart = Math.max(0, onset - SAWBLADE_DEPLOY_DURATION_SEC);
  if (t >= deployStart - 1e-6) return 'deploying';
  return 'inactive';
}

function clampOrMid(val: number, minVal: number, maxVal: number): number {
  if (minVal >= maxVal) return (minVal + maxVal) * 0.5;
  return clamp(val, minVal, maxVal);
}

/**
 * Deterministically builds `count` orientation-agnostic `SawbladeObstacle` primitives adapted
 * to `arena.bounds`, `arena.spawn`, and `arena.orientation` (Guardrail #3).
 */
export function buildSawbladeLayout(
  arena: Arena,
  params: SawbladesRuleParams,
  simTime: number,
  initialState: SawbladeState,
): SawbladeObstacle[] {
  const b = arena.bounds;
  const radiusM = params.radiusPx / PIXELS_PER_METER;
  const wallPad = radiusM + SAWBLADE_WALL_CLEARANCE_M;
  const safeMinX = b.minX + wallPad;
  const safeMaxX = b.maxX - wallPad;
  const safeMinY = b.minY + wallPad;
  const safeMaxY = b.maxY - wallPad;

  const isHorizontalArena = arena.orientation === 'horizontal';
  const railMode: 'horizontal' | 'vertical' =
    params.orientation === 1
      ? 'horizontal'
      : params.orientation === 2
        ? 'vertical'
        : isHorizontalArena
          ? 'vertical'
          : 'horizontal';

  const isStationary = params.patrolSpeed <= 1e-4 || params.railSpan <= 1e-4;
  const count = params.count;
  const out: SawbladeObstacle[] = [];

  if (!isHorizontalArena) {
    // Vertical arena: keep strictly below spawn chamber and above bottom catch basin
    let bandTop = Math.max(safeMinY, arena.spawn.maxY + radiusM + 2.2);
    let bandBot = Math.min(safeMaxY, b.maxY - radiusM - 9.0);
    if (bandTop >= bandBot) {
      bandTop = Math.max(safeMinY, arena.spawn.maxY + radiusM + 0.8);
      bandBot = safeMaxY;
    }
    const clampedTop = Math.min(bandTop, safeMaxY);
    const clampedBot = Math.max(clampedTop, Math.min(bandBot, safeMaxY));

    const usableW = Math.max(0, safeMaxX - safeMinX);
    const midX = (safeMinX + safeMaxX) * 0.5;

    for (let i = 0; i < count; i++) {
      const frac = (i + 0.5) / count;
      const phaseOffset = (i % 2) * Math.PI + i * 0.55;
      const spinRadPerSec = (i % 2 === 0 ? 1 : -1) * SAWBLADE_SPIN_RAD_PER_SEC;

      let originX: number;
      let originY: number;
      let axisX: number;
      let axisY: number;
      let travel: number;

      if (railMode === 'horizontal') {
        travel = isStationary ? 0 : usableW * params.railSpan;
        originX = clampOrMid(midX - travel * 0.5, safeMinX, Math.max(safeMinX, safeMaxX - travel));
        originY = clampOrMid(
          clampedTop + (clampedBot - clampedTop) * frac,
          clampedTop,
          clampedBot,
        );
        axisX = travel > 1e-4 ? 1 : 0;
        axisY = 0;
      } else {
        const usableH = Math.max(0, clampedBot - clampedTop);
        travel = isStationary ? 0 : Math.min(usableH, usableH * Math.min(0.65, params.railSpan));
        const xSpreadMin = safeMinX + Math.min(1.5, usableW * 0.08);
        const xSpreadMax = safeMaxX - Math.min(1.5, usableW * 0.08);
        originX = clampOrMid(
          xSpreadMin + Math.max(0, xSpreadMax - xSpreadMin) * frac,
          safeMinX,
          safeMaxX,
        );
        const yRange = Math.max(0, usableH - travel);
        const yFrac = count === 1 ? 0.5 : (i % 2 === 0 ? 0.25 : 0.75) * 0.6 + frac * 0.4;
        originY = clampOrMid(clampedTop + yRange * yFrac, clampedTop, Math.max(clampedTop, clampedBot - travel));
        axisX = 0;
        axisY = travel > 1e-4 ? 1 : 0;
      }

      const saw: SawbladeObstacle = {
        id: RULE_SAWBLADE_ID_BASE + i,
        kind: 'sawblade',
        originX,
        originY,
        axisX,
        axisY,
        travel,
        patrolSpeed: params.patrolSpeed,
        phaseOffset,
        radius: radiusM,
        spinRadPerSec,
        x: originX,
        y: originY,
        prevX: originX,
        prevY: originY,
        angle: phaseOffset,
        prevAngle: phaseOffset,
        state: initialState,
      };
      stepSawbladePose(saw, simTime, true);
      out.push(saw);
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

  const corrMinX = Math.max(safeMinX, Math.max(b.minX + 14.0, arena.spawn.maxX + radiusM + 1.8));
  const finishLimitX = arena.finishLineX !== null ? arena.finishLineX - 6.0 : b.maxX - 6.0;
  const corrMaxX = Math.min(safeMaxX, finishLimitX);
  const clampedMinX = corrMinX >= corrMaxX ? (safeMinX + safeMaxX) * 0.5 : corrMinX;
  const clampedMaxX = corrMinX >= corrMaxX ? clampedMinX : corrMaxX;

  const rawCorrTop = Math.max(safeMinY, gantryBottomY + radiusM + SAWBLADE_WALL_CLEARANCE_M);
  const rawCorrBot = safeMaxY;
  const corrTop = rawCorrTop >= rawCorrBot ? (safeMinY + safeMaxY) * 0.5 : rawCorrTop;
  const corrBot = rawCorrTop >= rawCorrBot ? corrTop : rawCorrBot;
  const usableH = Math.max(0, corrBot - corrTop);
  const midY = (corrTop + corrBot) * 0.5;
  const usableX = Math.max(0, clampedMaxX - clampedMinX);

  for (let i = 0; i < count; i++) {
    const frac = (i + 0.5) / count;
    const phaseOffset = (i % 2) * Math.PI + i * 0.55;
    const spinRadPerSec = (i % 2 === 0 ? 1 : -1) * SAWBLADE_SPIN_RAD_PER_SEC;

    let originX: number;
    let originY: number;
    let axisX: number;
    let axisY: number;
    let travel: number;

    if (railMode === 'vertical') {
      travel = isStationary ? 0 : usableH * params.railSpan;
      originX = clampOrMid(clampedMinX + usableX * frac, safeMinX, safeMaxX);
      originY = clampOrMid(midY - travel * 0.5, corrTop, Math.max(corrTop, corrBot - travel));
      axisX = 0;
      axisY = travel > 1e-4 ? 1 : 0;
    } else {
      const slotW = usableX / count;
      const maxSlotTravel = Math.max(0, slotW - radiusM * 0.6);
      travel = isStationary ? 0 : Math.min(maxSlotTravel, maxSlotTravel * params.railSpan);
      const slotCenterX = clampedMinX + slotW * (i + 0.5);
      originX = clampOrMid(
        slotCenterX - travel * 0.5,
        clampedMinX,
        Math.max(clampedMinX, clampedMaxX - travel),
      );
      const yFrac = count === 1 ? 0.5 : i % 2 === 0 ? 0.34 : 0.66;
      originY = clampOrMid(corrTop + usableH * yFrac, corrTop, corrBot);
      axisX = travel > 1e-4 ? 1 : 0;
      axisY = 0;
    }

    const saw: SawbladeObstacle = {
      id: RULE_SAWBLADE_ID_BASE + i,
      kind: 'sawblade',
      originX,
      originY,
      axisX,
      axisY,
      travel,
      patrolSpeed: params.patrolSpeed,
      phaseOffset,
      radius: radiusM,
      spinRadPerSec,
      x: originX,
      y: originY,
      prevX: originX,
      prevY: originY,
      angle: phaseOffset,
      prevAngle: phaseOffset,
      state: initialState,
    };
    stepSawbladePose(saw, simTime, true);
    out.push(saw);
  }

  return out;
}

/**
 * Rule Plugin #8: Circular Sawblades (`sawblades`).
 *
 * Pure headless TypeScript — zero DOM, PixiJS, React, `Math.random()`, or `Date.now()`.
 * Deploys `1–6` patrolling or stationary industrial sawblades adapted to any vertical or horizontal
 * arena, sharing the exact `SawbladeObstacle` primitive ready for the upcoming Stage Editor.
 */
export class SawbladesRule implements RulePlugin {
  readonly id = 'sawblades' as const;
  readonly label = 'Circular Sawblades';
  enabled: boolean;
  params: Record<string, number>;

  private sawblades: SawbladeObstacle[] = [];
  private layoutSig = '';
  private deployBannerPosted = false;

  constructor(enabled: boolean, params: Record<string, number>) {
    this.enabled = enabled;
    this.params = { ...params };
  }

  onInit(ctx: RuleContext): void {
    this.sawblades = [];
    this.layoutSig = '';
    this.deployBannerPosted = false;
    if (!this.enabled) return;

    const p = decodeSawbladesParams(this.params);
    const state = evaluateSawbladeState(ctx.simTime, p.onsetTime);
    this.sawblades = buildSawbladeLayout(ctx.arena, p, ctx.simTime, state);
    this.layoutSig = this.computeLayoutSig(ctx.arena, p);
  }

  onConfigSync(ctx: RuleContext): void {
    if (!this.enabled) {
      this.sawblades = [];
      this.layoutSig = '';
      this.deployBannerPosted = false;
      return;
    }
    const p = decodeSawbladesParams(this.params);
    const state = evaluateSawbladeState(ctx.simTime, p.onsetTime);
    const sig = this.computeLayoutSig(ctx.arena, p);
    if (sig !== this.layoutSig || this.sawblades.length !== p.count) {
      this.sawblades = buildSawbladeLayout(ctx.arena, p, ctx.simTime, state);
      this.layoutSig = sig;
    } else {
      for (let i = 0; i < this.sawblades.length; i++) {
        const saw = this.sawblades[i] as SawbladeObstacle;
        saw.state = state;
        stepSawbladePose(saw, ctx.simTime, true);
      }
    }
    if (state !== 'active') {
      this.deployBannerPosted = false;
    }
  }

  onPreStep(ctx: RuleContext): void {
    if (!this.enabled) {
      if (this.sawblades.length > 0) {
        this.sawblades = [];
        this.layoutSig = '';
      }
      this.deployBannerPosted = false;
      return;
    }

    const p = decodeSawbladesParams(this.params);
    const nextSimTime = (ctx.tick + 1) * ctx.dt;
    // Evaluate activation at current simTime (handles onsetTime === 0 immediately on tick 0)
    const state = evaluateSawbladeState(ctx.simTime, p.onsetTime);
    const sig = this.computeLayoutSig(ctx.arena, p);

    if (sig !== this.layoutSig || this.sawblades.length !== p.count) {
      this.sawblades = buildSawbladeLayout(ctx.arena, p, ctx.simTime, state);
      this.layoutSig = sig;
    }

    for (let i = 0; i < this.sawblades.length; i++) {
      const saw = this.sawblades[i] as SawbladeObstacle;
      saw.state = state;
      stepSawbladePose(saw, nextSimTime, false);
    }

    if (state === 'active') {
      if (!this.deployBannerPosted) {
        this.deployBannerPosted = true;
        ctx.emit('sawbladeDeploy', { count: this.sawblades.length });
        ctx.emit('stageChanged', {
          stage: 2,
          label: 'SAWBLADES DEPLOYED',
          triggerSlowMo: false,
        });
      }
    } else {
      this.deployBannerPosted = false;
    }
  }

  getHazardLevel(): RuleHazardInfo {
    if (!this.enabled || this.sawblades.length === 0) {
      return { active: false, stage: 0, sawblades: [] };
    }
    let anyActive = false;
    let anyDeploying = false;
    for (let i = 0; i < this.sawblades.length; i++) {
      const st = this.sawblades[i]?.state;
      if (st === 'active') anyActive = true;
      else if (st === 'deploying') anyDeploying = true;
    }
    return {
      active: anyActive,
      stage: anyActive ? 2 : anyDeploying ? 1 : 0,
      sawblades: this.sawblades,
    };
  }

  private computeLayoutSig(arena: Arena, p: SawbladesRuleParams): string {
    const b = arena.bounds;
    return [
      arena.presetId,
      arena.orientation,
      b.minX.toFixed(2),
      b.minY.toFixed(2),
      b.maxX.toFixed(2),
      b.maxY.toFixed(2),
      p.count,
      p.radiusPx,
      p.railSpan,
      p.patrolSpeed,
      p.orientation,
    ].join('|');
  }
}
