import { PIXELS_PER_METER } from '../engine/constants';
import type { RuleContext, RulePlugin } from '../engine/types';

/** Hard ceiling from FSD §6.2 (48px converted to meters). */
const HARD_MAX_RADIUS_M = 48 / PIXELS_PER_METER;
/** Minimum contact force (N) to count as a real bounce (ignores resting piles ~3–15 N). */
const MIN_BOUNCE_FORCE = 24.0;
/** Minimum entity speed (m/s) so static resting piles under heavy weight never inflate. */
const MIN_BOUNCE_SPEED = 2.8;

/**
 * Size Growth on Bounce (`size-growth`).
 * Listens to Rapier `CONTACT_FORCE_EVENTS`, enforces per-entity cooldown and `maxRadius` cap,
 * and queues collider radius growth for safe post-step execution.
 */
export class SizeGrowthRule implements RulePlugin {
  readonly id = 'size-growth' as const;
  readonly label = 'Size Growth on Bounce';
  enabled: boolean;
  params: Record<string, number>;

  constructor(enabled: boolean, params: Record<string, number>) {
    this.enabled = enabled;
    this.params = { ...params };
  }

  onContactForce(
    ctx: RuleContext,
    aHandle: number,
    bHandle: number,
    forceMagnitude: number,
  ): void {
    if (!this.enabled || forceMagnitude < MIN_BOUNCE_FORCE) return;

    const growthPx = this.params['growthPerBounce'] ?? 0.5;
    const maxRadiusPx = Math.min(48, this.params['maxRadius'] ?? 32);
    const cooldownMs = Math.max(50, this.params['cooldownMs'] ?? 150);

    const growthM = growthPx / PIXELS_PER_METER;
    const maxRadiusM = Math.min(HARD_MAX_RADIUS_M, maxRadiusPx / PIXELS_PER_METER);
    const cooldownTicks = Math.max(1, Math.round((cooldownMs / 1000) * 60));

    const candidates = [ctx.entities.byCollider(aHandle), ctx.entities.byCollider(bHandle)];
    for (const e of candidates) {
      if (!e?.alive) continue;
      if (e.speed < MIN_BOUNCE_SPEED) continue;
      if (e.radius >= maxRadiusM - 1e-5) continue;
      if (e.lastGrowthTick >= 0 && ctx.tick - e.lastGrowthTick < cooldownTicks) continue;

      const nextRadius = Math.min(maxRadiusM, e.radius + growthM);
      e.lastGrowthTick = ctx.tick;
      ctx.queueRadiusUpdate(e.id, nextRadius);
    }
  }
}
