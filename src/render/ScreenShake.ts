/**
 * Cinematic, deterministic screen-space camera shake controller.
 *
 * Anti-earthquake design:
 * - Peak-hold (`Math.max`) instead of additive stacking so 50 simultaneous impacts
 *   produce a single crisp thump rather than pinning trauma at 1.0.
 * - Per-category deterministic cooldowns (collision >= 0.25s, elimination >= 0.30s)
 *   clocked strictly by accumulated render `dt` (zero `Date.now()` / `Math.random()`).
 * - Micro-amplitude cap (`<= 5px` scaled by viewport), quadratic falloff (`trauma^2`),
 *   fast decay (`4.2/s`, settles within ~0.24s), and smooth trigonometric oscillation.
 */

export type ShakeCategory = 'collision' | 'elimination' | 'milestone';

/** Outlier relative-speed threshold (m/s); routine bounces & ramp slides never trigger shake. */
export const COLLISION_SHAKE_IMPULSE_THRESHOLD = 30;
export const COLLISION_SHAKE_COOLDOWN_SEC = 0.28;
export const ELIMINATION_SHAKE_COOLDOWN_SEC = 0.32;
export const FINAL_STAKES_ALIVE_THRESHOLD = 15;

export const MAX_SHAKE_PX_AT_1X = 5;
export const SHAKE_DECAY_PER_SEC = 4.2;
const SHAKE_OSC_SPEED = 42;

/** Returns target trauma (<= 0.30) only for extreme outlier impacts; 0 for routine bounces. */
export function computeCollisionShakeTrauma(impulse: number): number {
  if (!Number.isFinite(impulse) || impulse < COLLISION_SHAKE_IMPULSE_THRESHOLD) return 0;
  return Math.min(0.3, 0.16 + (impulse - COLLISION_SHAKE_IMPULSE_THRESHOLD) * 0.014);
}

/**
 * Returns subtle elimination trauma (<= 0.22) while `aliveCount > 15`, ramping smoothly up
 * to `<= 0.45` only during high-stakes final eliminations (`aliveCount <= 15`).
 */
export function computeEliminationShakeTrauma(aliveCount: number): number {
  if (aliveCount > FINAL_STAKES_ALIVE_THRESHOLD) return 0.18;
  const clampedAlive = Math.max(1, aliveCount);
  const stakesT = (FINAL_STAKES_ALIVE_THRESHOLD - clampedAlive) / (FINAL_STAKES_ALIVE_THRESHOLD - 1);
  return 0.26 + stakesT * 0.19; // [0.26, 0.45]
}

/** Stronger punchy shakes (0.55–0.75) reserved for discrete timeline/winner milestones. */
export function computeMilestoneShakeTrauma(kind: 'stage' | 'heavyStage' | 'winner'): number {
  if (kind === 'winner') return 0.75;
  if (kind === 'heavyStage') return 0.7;
  return 0.58;
}

export class ScreenShakeController {
  private enabled = true;
  private trauma = 0;
  private phase = 0;
  private clockSec = 0;
  private lastCollisionAtSec = -Infinity;
  private lastEliminationAtSec = -Infinity;
  private offsetX = 0;
  private offsetY = 0;

  get x(): number {
    return this.offsetX;
  }

  get y(): number {
    return this.offsetY;
  }

  get currentTrauma(): number {
    return this.trauma;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.trauma = 0;
      this.offsetX = 0;
      this.offsetY = 0;
    }
  }

  reset(): void {
    this.trauma = 0;
    this.phase = 0;
    this.clockSec = 0;
    this.lastCollisionAtSec = -Infinity;
    this.lastEliminationAtSec = -Infinity;
    this.offsetX = 0;
    this.offsetY = 0;
  }

  /**
   * Peak-clamped trigger with per-category cooldown.
   * Returns `true` if the trigger passed cooldown/enabled guards, `false` if suppressed.
   */
  trigger(targetTrauma: number, category: ShakeCategory = 'milestone'): boolean {
    if (!this.enabled || !Number.isFinite(targetTrauma) || targetTrauma <= 0) return false;

    if (category === 'collision') {
      if (this.clockSec - this.lastCollisionAtSec < COLLISION_SHAKE_COOLDOWN_SEC) return false;
      this.lastCollisionAtSec = this.clockSec;
    } else if (category === 'elimination') {
      if (this.clockSec - this.lastEliminationAtSec < ELIMINATION_SHAKE_COOLDOWN_SEC) return false;
      this.lastEliminationAtSec = this.clockSec;
    }

    const clamped = Math.min(1, targetTrauma);
    this.trauma = Math.max(this.trauma, clamped);
    return true;
  }

  /** Advances deterministic oscillator & fast quadratic decay in viewport screen-space pixels. */
  step(dtSec: number, viewportWidth: number, viewportHeight: number): { readonly x: number; readonly y: number } {
    const safeDt = Number.isFinite(dtSec) && dtSec > 0 ? dtSec : 0;
    this.clockSec += safeDt;

    if (!this.enabled || this.trauma <= 0.002) {
      this.trauma = 0;
      this.offsetX = 0;
      this.offsetY = 0;
      return { x: 0, y: 0 };
    }

    this.phase += safeDt * SHAKE_OSC_SPEED;
    const viewportScale =
      viewportHeight > viewportWidth ? viewportWidth / 1080 : viewportWidth / 1920;
    const maxPx = MAX_SHAKE_PX_AT_1X * viewportScale;
    const mag = this.trauma * this.trauma * maxPx;

    const ox = Math.sin(this.phase * 1.13);
    const oy = Math.cos(this.phase * 1.47);
    const len = Math.hypot(ox, oy);
    const norm = len > 1 ? 1 / len : 1;

    this.offsetX = ox * norm * mag;
    this.offsetY = oy * norm * mag;
    this.trauma = Math.max(0, this.trauma - safeDt * SHAKE_DECAY_PER_SEC);
    return { x: this.offsetX, y: this.offsetY };
  }
}
