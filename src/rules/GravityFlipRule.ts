import { clamp, decodeGravityFlipParams } from '../engine/constants';
import type {
  GravityFlipPhase,
  GravityFlipRuleParams,
  GravityFlipViewState,
  GravityShiftDirection,
  RapierWorld,
  RuleContext,
  RuleHazardInfo,
  RulePlugin,
} from '../engine/types';

/** Deterministic directional nudge (m/s) applied on `'flipped'` entry so resting orbs unstick immediately. */
const FLIP_ENTRY_NUDGE_MPS = 0.85;
/** Hard ceiling (m/s) on entity speed when applying the flip-entry wake nudge. */
const MAX_NUDGE_SPEED_MPS = 32.0;

export interface GravityFlipCycleEval {
  readonly phase: GravityFlipPhase;
  readonly phaseProgress: number;
  readonly countdownSec: number;
}

export function computeShiftGravityVector(
  baseGravity: number,
  flipStrength: number,
  shiftDir: GravityShiftDirection,
): { readonly x: number; readonly y: number } {
  const mag = Math.abs(baseGravity) * flipStrength;
  if (shiftDir === 'left') {
    return { x: -mag, y: baseGravity * 0.25 };
  }
  if (shiftDir === 'right') {
    return { x: mag, y: baseGravity * 0.25 };
  }
  return { x: 0, y: -mag };
}

export function getGravityShiftActiveBanner(shiftDir: GravityShiftDirection): string {
  if (shiftDir === 'left') return 'GRAVITY SHIFT: LEFT';
  if (shiftDir === 'right') return 'GRAVITY SHIFT: RIGHT';
  return 'ANTI-GRAVITY ACTIVE';
}

/**
 * Pure deterministic phase evaluator for `GravityFlipRule`.
 * Handles `simTime < onsetTime` explicitly (never runs negative JS modulo).
 */
export function evaluateGravityFlipCycle(
  simTime: number,
  params: GravityFlipRuleParams,
): GravityFlipCycleEval {
  const t = Math.max(0, simTime);
  const { onsetTime, intervalSec, flipDurationSec, warningSec } = params;
  const effWarning = Math.min(warningSec, Math.max(0.5, intervalSec - flipDurationSec - 0.1));

  if (t < onsetTime) {
    const remaining = onsetTime - t;
    if (remaining <= effWarning + 1e-6) {
      const warnSpan = Math.min(effWarning, onsetTime);
      const elapsedInWarn = warnSpan > 1e-6 ? warnSpan - remaining : 0;
      const phaseProgress = warnSpan > 1e-6 ? clamp(elapsedInWarn / warnSpan, 0, 1) : 1;
      return {
        phase: 'warning',
        phaseProgress,
        countdownSec: Math.max(0, remaining),
      };
    }
    const normalSpan = Math.max(1e-6, onsetTime - effWarning);
    return {
      phase: 'normal',
      phaseProgress: clamp(t / normalSpan, 0, 1),
      countdownSec: Math.max(0, remaining),
    };
  }

  const cyclePos = (t - onsetTime) % intervalSec;
  if (cyclePos < flipDurationSec) {
    return {
      phase: 'flipped',
      phaseProgress: clamp(cyclePos / Math.max(1e-6, flipDurationSec), 0, 1),
      countdownSec: Math.max(0, flipDurationSec - cyclePos),
    };
  }

  const untilNextFlip = intervalSec - cyclePos;
  if (untilNextFlip <= effWarning + 1e-6) {
    return {
      phase: 'warning',
      phaseProgress: clamp((effWarning - untilNextFlip) / Math.max(1e-6, effWarning), 0, 1),
      countdownSec: Math.max(0, untilNextFlip),
    };
  }

  const normalDur = Math.max(1e-6, intervalSec - flipDurationSec - effWarning);
  return {
    phase: 'normal',
    phaseProgress: clamp((cyclePos - flipDurationSec) / normalDur, 0, 1),
    countdownSec: Math.max(0, untilNextFlip),
  };
}

/**
 * Rule Plugin #6: Gravity Flip / 3-Way Gravity Shift (`gravityFlip`).
 *
 * Pure headless TypeScript — zero DOM, PixiJS, React, `Math.random()`, or `Date.now()`.
 * Supports `'up'` (anti-gravity, default bit-identical), `'left'` (leftward gravity surge), and
 * `'right'` (rightward gravity surge). Always restores `world.gravity = { x: 0, y: baseGravity }`
 * on `'normal'`, live toggle-off, or `reset()` (Guardrail #4).
 */
export class GravityFlipRule implements RulePlugin {
  readonly id = 'gravityFlip' as const;
  readonly label = 'Gravity Flip';
  enabled: boolean;
  params: Record<string, number>;

  private phase: GravityFlipPhase = 'normal';
  private phaseProgress = 0;
  private countdownSec = 0;
  private effectiveGravityX = 0;
  private effectiveGravityY = 12.0;
  private lastBaseGravity = 12.0;
  private lastShiftDir: GravityShiftDirection = 'up';

  constructor(enabled: boolean, params: Record<string, number>) {
    this.enabled = enabled;
    this.params = { ...params };
  }

  reset(baseGravity = this.lastBaseGravity): void {
    this.lastBaseGravity = baseGravity;
    this.phase = 'normal';
    this.phaseProgress = 0;
    this.countdownSec = 0;
    this.effectiveGravityX = 0;
    this.effectiveGravityY = baseGravity;
    this.lastShiftDir = 'up';
  }

  onInit(ctx: RuleContext): void {
    this.reset(ctx.baseGravity);
    ctx.world.gravity = { x: 0, y: ctx.baseGravity };
    if (this.enabled) {
      const p = decodeGravityFlipParams(this.params);
      this.lastShiftDir = p.shiftDir;
      const initial = evaluateGravityFlipCycle(ctx.simTime, p);
      this.countdownSec = initial.countdownSec;
      this.phaseProgress = initial.phaseProgress;
    }
  }

  /**
   * Guardrail #4: immediately recalculates `(world.gravity.x, world.gravity.y)` and cached view
   * state when `setGravity()` or `syncRules()` runs live (including toggling OFF or switching `shiftDir`).
   */
  syncLiveGravity(world: RapierWorld | null, simTime: number, baseGravity: number): void {
    this.lastBaseGravity = baseGravity;
    if (!this.enabled) {
      this.phase = 'normal';
      this.phaseProgress = 0;
      this.countdownSec = 0;
      this.effectiveGravityX = 0;
      this.effectiveGravityY = baseGravity;
      if (world) world.gravity = { x: 0, y: baseGravity };
      return;
    }

    const p = decodeGravityFlipParams(this.params);
    this.lastShiftDir = p.shiftDir;
    const evalState = evaluateGravityFlipCycle(simTime, p);
    this.phase = evalState.phase;
    this.phaseProgress = evalState.phaseProgress;
    this.countdownSec = evalState.countdownSec;
    if (evalState.phase === 'flipped') {
      const g = computeShiftGravityVector(baseGravity, p.flipStrength, p.shiftDir);
      this.effectiveGravityX = g.x;
      this.effectiveGravityY = g.y;
    } else {
      this.effectiveGravityX = 0;
      this.effectiveGravityY = baseGravity;
    }
    if (world) {
      world.gravity = { x: this.effectiveGravityX, y: this.effectiveGravityY };
    }
  }

  onPreStep(ctx: RuleContext): void {
    this.lastBaseGravity = ctx.baseGravity;
    if (!this.enabled) {
      if (
        this.phase !== 'normal' ||
        this.effectiveGravityX !== 0 ||
        this.effectiveGravityY !== ctx.baseGravity
      ) {
        this.reset(ctx.baseGravity);
        ctx.world.gravity = { x: 0, y: ctx.baseGravity };
      }
      return;
    }

    const p = decodeGravityFlipParams(this.params);
    const evalState = evaluateGravityFlipCycle(ctx.simTime, p);
    const prevPhase = this.phase;
    const prevDir = this.lastShiftDir;
    const nextPhase = evalState.phase;

    const nextG =
      nextPhase === 'flipped'
        ? computeShiftGravityVector(ctx.baseGravity, p.flipStrength, p.shiftDir)
        : { x: 0, y: ctx.baseGravity };

    this.phase = nextPhase;
    this.phaseProgress = evalState.phaseProgress;
    this.countdownSec = evalState.countdownSec;
    this.effectiveGravityX = nextG.x;
    this.effectiveGravityY = nextG.y;
    this.lastShiftDir = p.shiftDir;

    ctx.world.gravity = { x: nextG.x, y: nextG.y };

    if (nextPhase !== prevPhase) {
      ctx.emit('gravityFlipPhaseChanged', {
        phase: nextPhase,
        prevPhase,
        countdownSec: evalState.countdownSec,
        effectiveGravityX: nextG.x,
        effectiveGravityY: nextG.y,
        shiftDir: p.shiftDir,
      });

      if (nextPhase === 'warning') {
        const secs = Math.max(1, Math.ceil(evalState.countdownSec));
        ctx.emit('stageChanged', {
          stage: 2,
          label: `GRAVITY FLIP IN ${secs}s`,
          triggerSlowMo: false,
        });
      } else if (nextPhase === 'flipped') {
        ctx.emit('stageChanged', {
          stage: 2,
          label: getGravityShiftActiveBanner(p.shiftDir),
          triggerSlowMo: false,
        });
        this.wakeAndNudgeEntities(ctx, p.shiftDir);
      } else if (prevPhase === 'flipped') {
        ctx.emit('stageChanged', {
          stage: 2,
          label: 'GRAVITY RESTORED',
          triggerSlowMo: false,
        });
      }
    } else if (nextPhase === 'flipped' && p.shiftDir !== prevDir) {
      // Guardrail #4: live shiftDir change during active flip updates banner & wakes bodies immediately
      ctx.emit('stageChanged', {
        stage: 2,
        label: getGravityShiftActiveBanner(p.shiftDir),
        triggerSlowMo: false,
      });
      this.wakeAndNudgeEntities(ctx, p.shiftDir);
    }
  }

  getHazardLevel(): RuleHazardInfo {
    if (!this.enabled) {
      return {
        active: false,
        stage: 0,
        gravityFlip: null,
      };
    }

    const state: GravityFlipViewState = {
      active: true,
      phase: this.phase,
      phaseProgress: this.phaseProgress,
      countdownSec: this.countdownSec,
      effectiveGravityX: this.effectiveGravityX,
      effectiveGravityY: this.effectiveGravityY,
    };

    return {
      active: this.phase !== 'normal',
      stage: this.phase === 'flipped' ? 2 : this.phase === 'warning' ? 1 : 0,
      gravityFlip: state,
    };
  }

  private wakeAndNudgeEntities(ctx: RuleContext, shiftDir: GravityShiftDirection): void {
    const dvx = shiftDir === 'left' ? -FLIP_ENTRY_NUDGE_MPS : shiftDir === 'right' ? FLIP_ENTRY_NUDGE_MPS : 0;
    const dvy = shiftDir === 'up' ? -FLIP_ENTRY_NUDGE_MPS : 0;

    for (const e of ctx.entities.all) {
      if (!e.alive) continue;
      const body = ctx.world.getRigidBody(e.bodyHandle);
      if (!body) continue;
      body.wakeUp();
      const vel = body.linvel();
      let vx = (Number.isFinite(vel.x) ? vel.x : 0) + dvx;
      let vy = (Number.isFinite(vel.y) ? vel.y : 0) + dvy;
      const spd = Math.hypot(vx, vy);
      if (spd > MAX_NUDGE_SPEED_MPS && spd > 1e-6) {
        const scale = MAX_NUDGE_SPEED_MPS / spd;
        vx *= scale;
        vy *= scale;
      }
      body.setLinvel({ x: vx, y: vy }, true);
    }
  }
}
