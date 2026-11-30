import type { RuleContext, RulePlugin } from '../engine/types';

/**
 * Infection on Touch (`infection`).
 * Deterministically infects `initialInfected` creatures at tick 0 using the seeded PRNG,
 * spreads infection on creature-to-creature collisions, and grants a bounded speed boost.
 */
export class InfectionRule implements RulePlugin {
  readonly id = 'infection' as const;
  readonly label = 'Infection on Touch';
  enabled: boolean;
  params: Record<string, number>;

  constructor(enabled: boolean, params: Record<string, number>) {
    this.enabled = enabled;
    this.params = { ...params };
  }

  onInit(ctx: RuleContext): void {
    if (!this.enabled) return;
    const total = ctx.entities.all.length;
    if (total === 0) return;

    const count = Math.min(total, Math.max(1, Math.round(this.params['initialInfected'] ?? 1)));
    const ids = ctx.entities.all.map((e) => e.id);
    ctx.rng.shuffle(ids);
    for (let i = 0; i < count; i++) {
      const id = ids[i];
      if (id !== undefined) ctx.entities.markInfected(id);
    }
  }

  onPreStep(ctx: RuleContext): void {
    if (!this.enabled) return;
    const boost = this.params['speedBoost'] ?? 1.15;
    if (boost <= 1.001) return;

    // Gentle deterministic acceleration along current velocity vector, capped to prevent instability.
    const gain = (boost - 1) * 1.4;
    const maxBoostSpeed = 16 * boost;
    for (const e of ctx.entities.all) {
      if (!e.alive || !e.infected) continue;
      if (e.speed < 0.35 || e.speed >= maxBoostSpeed) continue;
      const body = ctx.world.getRigidBody(e.bodyHandle);
      if (!body) continue;
      const v = body.linvel();
      const s = Math.hypot(v.x, v.y);
      if (s < 0.35 || s >= maxBoostSpeed) continue;
      const scale = 1 + gain * ctx.dt;
      body.setLinvel({ x: v.x * scale, y: v.y * scale }, true);
    }
  }

  onCollision(ctx: RuleContext, aHandle: number, bHandle: number): void {
    if (!this.enabled) return;
    const a = ctx.entities.byCollider(aHandle);
    const b = ctx.entities.byCollider(bHandle);
    if (!a?.alive || !b?.alive) return;
    if (a.infected === b.infected) return;

    const source = a.infected ? a : b;
    const target = a.infected ? b : a;
    if (ctx.entities.markInfected(target.id)) {
      ctx.emit('infected', {
        sourceId: source.id,
        targetId: target.id,
        x: target.x,
        y: target.y,
      });
    }
  }
}
