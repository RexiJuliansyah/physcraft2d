import { COLLISION_MASK } from '../engine/CollisionGroups';
import type { RapierWorld, RuleContext, RuleHazardInfo, RulePlugin } from '../engine/types';

type RigidBody = ReturnType<RapierWorld['createRigidBody']>;

const SENSOR_HALF_H = 12;

/**
 * Rising Lava Hazard (`rising-lava`).
 * Spawns a bottom kinematic sensor cuboid that begins rising at `onsetTime` and escalates
 * across Stage 1 → 2 → 3. Never mutates Rapier inside `drainCollisionEvents`.
 */
export class RisingLavaRule implements RulePlugin {
  readonly id = 'rising-lava' as const;
  readonly label = 'Rising Lava Hazard';
  enabled: boolean;
  params: Record<string, number>;

  private body: RigidBody | null = null;
  private sensorHandle: number | null = null;
  private lavaY = 0;
  private centerX = 0;
  private minY = 0;
  private active = false;
  private stage = 0;
  private bannerText: string | null = null;

  constructor(enabled: boolean, params: Record<string, number>) {
    this.enabled = enabled;
    this.params = { ...params };
  }

  onInit(ctx: RuleContext): void {
    const b = ctx.arena.bounds;
    const width = b.maxX - b.minX;
    this.centerX = (b.minX + b.maxX) * 0.5;
    this.minY = b.minY - 2;
    this.lavaY = b.maxY + 1.5;
    this.active = false;
    this.stage = 0;
    this.bannerText = null;

    const body = ctx.world.createRigidBody(
      ctx.rapier.RigidBodyDesc.kinematicPositionBased().setTranslation(
        this.centerX,
        this.lavaY + SENSOR_HALF_H,
      ),
    );
    const collider = ctx.world.createCollider(
      ctx.rapier.ColliderDesc.cuboid(width * 0.5 + 4, SENSOR_HALF_H)
        .setSensor(true)
        .setCollisionGroups(COLLISION_MASK.HAZARD_SENSOR)
        .setActiveEvents(ctx.rapier.ActiveEvents.COLLISION_EVENTS),
      body,
    );
    this.body = body;
    this.sensorHandle = collider.handle;
  }

  onPreStep(ctx: RuleContext): void {
    if (!this.enabled || !this.body) {
      this.active = false;
      return;
    }

    const onsetTime = this.params['onsetTime'] ?? 25;
    const baseSpeed = this.params['baseSpeed'] ?? 2.8;

    if (ctx.simTime < onsetTime) {
      this.active = false;
      this.stage = 0;
      this.bannerText = null;
      this.body.setNextKinematicTranslation({ x: this.centerX, y: this.lavaY + SENSOR_HALF_H });
      return;
    }

    this.active = true;
    const elapsed = ctx.simTime - onsetTime;

    // Stage 1 (0.55x) → Stage 2 (0.90x after +40s) → Stage 3 (1.35x at >= 105s or +80s)
    let nextStage = 1;
    let speedMul = 0.55;
    if (ctx.simTime >= 105 || elapsed >= 80) {
      nextStage = 3;
      speedMul = 1.35;
    } else if (elapsed >= 40) {
      nextStage = 2;
      speedMul = 0.9;
    }

    if (nextStage !== this.stage) {
      this.stage = nextStage;
      this.bannerText = `LEVEL HAZARD: RISING LAVA (STAGE ${nextStage})`;
      ctx.emit('stageChanged', {
        stage: nextStage,
        label: this.bannerText,
        triggerSlowMo: nextStage >= 3,
      });
    }

    const nextY = Math.max(this.minY, this.lavaY - baseSpeed * speedMul * ctx.dt);
    this.lavaY = nextY;
    this.body.setNextKinematicTranslation({ x: this.centerX, y: this.lavaY + SENSOR_HALF_H });
  }

  onCollision(ctx: RuleContext, aHandle: number, bHandle: number): void {
    if (!this.enabled || !this.active || this.sensorHandle === null) return;
    let otherHandle: number | null = null;
    if (aHandle === this.sensorHandle) otherHandle = bHandle;
    else if (bHandle === this.sensorHandle) otherHandle = aHandle;
    if (otherHandle === null) return;

    const entity = ctx.entities.byCollider(otherHandle);
    if (entity?.alive) {
      ctx.queueEntityRemoval(entity.id, 'Lava');
    }
  }

  onPostStep(ctx: RuleContext): void {
    if (!this.enabled || !this.active) return;
    // Safeguard: catch any creature whose center crossed below lavaY even if sensor missed.
    for (const e of ctx.entities.all) {
      if (!e.alive) continue;
      if (e.y + e.radius * 0.5 >= this.lavaY) {
        ctx.queueEntityRemoval(e.id, 'Lava');
      }
    }
  }

  getHazardLevel(): RuleHazardInfo {
    const info: RuleHazardInfo = {
      active: this.enabled && this.active,
      stage: this.stage,
      ...(this.enabled && this.active ? { lavaY: this.lavaY } : {}),
      ...(this.enabled && this.active && this.bannerText ? { bannerText: this.bannerText } : {}),
    };
    return info;
  }
}
