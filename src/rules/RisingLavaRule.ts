import { COLLISION_MASK } from '../engine/CollisionGroups';
import { decodeLavaDirectionSetting, resolveLavaDirection } from '../engine/constants';
import type {
  Arena,
  LavaDirection,
  RapierWorld,
  RuleContext,
  RuleHazardInfo,
  RulePlugin,
} from '../engine/types';

type RigidBody = ReturnType<RapierWorld['createRigidBody']>;

const SENSOR_HALF_H = 12;

/**
 * Multi-Direction Rising Lava Hazard (`rising-lava`).
 *
 * Supports `'auto'`, `'bottom'`, `'left'`, `'right'`, and `'top'` sweep directions:
 * - `'auto'` resolves deterministically to `'bottom'` on vertical arenas and `'left'` on horizontal arenas.
 * - `'bottom'` preserves the EXACT original kinematic sensor + float integration + `e.y + e.radius * 0.5 >= lavaY`
 *   path so Seed #9421 baseline determinism remains 100% bit-identical.
 * - `'top'`, `'left'`, and `'right'` park the kinematic sensor outside the arena (zero Rapier world mutations on
 *   live direction toggles) and advance deterministically along the active axis.
 */
export class RisingLavaRule implements RulePlugin {
  readonly id = 'rising-lava' as const;
  readonly label = 'Rising Lava Hazard';
  enabled: boolean;
  params: Record<string, number>;

  private body: RigidBody | null = null;
  private sensorHandle: number | null = null;
  private lavaY = 0;
  private lavaFront = 0;
  private activeDir: LavaDirection = 'bottom';
  private centerX = 0;
  private minY = 0;
  private parkY = 1000;
  private active = false;
  private stage = 0;
  private bannerText: string | null = null;

  constructor(enabled: boolean, params: Record<string, number>) {
    this.enabled = enabled;
    this.params = { ...params };
  }

  private getStartFront(dir: LavaDirection, arena: Arena): number {
    const b = arena.bounds;
    switch (dir) {
      case 'bottom':
        return b.maxY + 1.5;
      case 'top':
        return b.minY;
      case 'left':
        return b.minX;
      case 'right':
        return b.maxX;
    }
  }

  private resolveCurrentDirection(arena: Arena): LavaDirection {
    const setting = decodeLavaDirectionSetting(this.params['direction']);
    return resolveLavaDirection(setting, arena.orientation);
  }

  onInit(ctx: RuleContext): void {
    const b = ctx.arena.bounds;
    const width = b.maxX - b.minX;
    this.centerX = (b.minX + b.maxX) * 0.5;
    this.minY = b.minY - 2;
    this.parkY = b.maxY + 1000;
    this.activeDir = this.resolveCurrentDirection(ctx.arena);
    this.lavaY = b.maxY + 1.5;
    this.lavaFront = this.getStartFront(this.activeDir, ctx.arena);
    this.active = false;
    this.stage = 0;
    this.bannerText = null;

    const initialSensorY =
      this.activeDir === 'bottom' ? this.lavaY + SENSOR_HALF_H : this.parkY;

    const body = ctx.world.createRigidBody(
      ctx.rapier.RigidBodyDesc.kinematicPositionBased().setTranslation(
        this.centerX,
        initialSensorY,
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

  onConfigSync(ctx: RuleContext): void {
    const resolvedDir = this.resolveCurrentDirection(ctx.arena);
    if (!this.enabled) {
      this.active = false;
      this.activeDir = resolvedDir;
      return;
    }

    const onsetTime = this.params['onsetTime'] ?? 25;
    if (ctx.simTime < onsetTime) {
      this.activeDir = resolvedDir;
      this.lavaY = ctx.arena.bounds.maxY + 1.5;
      this.lavaFront = this.getStartFront(resolvedDir, ctx.arena);
      this.active = false;
      this.stage = 0;
      this.bannerText = null;
      this.body?.setTranslation(
        {
          x: this.centerX,
          y: resolvedDir === 'bottom' ? this.lavaY + SENSOR_HALF_H : this.parkY,
        },
        false,
      );
      return;
    }

    if (resolvedDir !== this.activeDir) {
      this.activeDir = resolvedDir;
      this.lavaFront = this.getStartFront(resolvedDir, ctx.arena);
      if (resolvedDir === 'bottom') {
        this.lavaY = this.lavaFront;
      }
      this.body?.setTranslation(
        {
          x: this.centerX,
          y: resolvedDir === 'bottom' ? this.lavaY + SENSOR_HALF_H : this.parkY,
        },
        false,
      );
    }
  }

  onPreStep(ctx: RuleContext): void {
    if (!this.enabled || !this.body) {
      this.active = false;
      return;
    }

    const onsetTime = this.params['onsetTime'] ?? 25;
    const baseSpeed = this.params['baseSpeed'] ?? 2.8;
    const resolvedDir = this.resolveCurrentDirection(ctx.arena);

    // Guardrail #2: if direction changes before onsetTime, keep lava inactive (lavaFront = null)
    // and prepare the starting edge cleanly without activating early.
    if (ctx.simTime < onsetTime) {
      this.activeDir = resolvedDir;
      this.lavaY = ctx.arena.bounds.maxY + 1.5;
      this.lavaFront = this.getStartFront(resolvedDir, ctx.arena);
      this.active = false;
      this.stage = 0;
      this.bannerText = null;
      this.body.setNextKinematicTranslation({
        x: this.centerX,
        y: resolvedDir === 'bottom' ? this.lavaY + SENSOR_HALF_H : this.parkY,
      });
      return;
    }

    // If direction switched live AFTER onsetTime, reset front cleanly to the newly chosen wall.
    if (resolvedDir !== this.activeDir) {
      this.activeDir = resolvedDir;
      this.lavaFront = this.getStartFront(resolvedDir, ctx.arena);
      if (resolvedDir === 'bottom') {
        this.lavaY = this.lavaFront;
      }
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

    const stepDist = baseSpeed * speedMul * ctx.dt;
    const b = ctx.arena.bounds;

    if (this.activeDir === 'bottom') {
      // Exact original float calculation for 100% Seed #9421 bit-identical determinism
      const nextY = Math.max(this.minY, this.lavaY - baseSpeed * speedMul * ctx.dt);
      this.lavaY = nextY;
      this.lavaFront = nextY;
      this.body.setNextKinematicTranslation({ x: this.centerX, y: this.lavaY + SENSOR_HALF_H });
    } else {
      // Park bottom sensor outside arena so no stale bottom cuboid collisions occur
      this.body.setNextKinematicTranslation({ x: this.centerX, y: this.parkY });
      if (this.activeDir === 'top') {
        this.lavaFront = Math.min(b.maxY + 2, this.lavaFront + stepDist);
      } else if (this.activeDir === 'left') {
        const targetX = ctx.arena.finishLineX ?? b.maxX;
        this.lavaFront = Math.min(targetX + 2, this.lavaFront + stepDist);
      } else {
        // 'right': sweeps right -> left
        this.lavaFront = Math.max(b.minX - 2, this.lavaFront - stepDist);
      }
    }
  }

  onCollision(ctx: RuleContext, aHandle: number, bHandle: number): void {
    if (!this.enabled || !this.active || this.sensorHandle === null) return;
    if (this.activeDir !== 'bottom') return;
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

    const front = this.lavaFront;
    if (this.activeDir === 'bottom') {
      // Exact original safeguard threshold for Seed #9421 parity
      for (const e of ctx.entities.all) {
        if (!e.alive) continue;
        if (e.y + e.radius * 0.5 >= this.lavaY) {
          ctx.queueEntityRemoval(e.id, 'Lava');
        }
      }
      return;
    }

    if (this.activeDir === 'top') {
      for (const e of ctx.entities.all) {
        if (!e.alive) continue;
        if (e.y - e.radius * 0.45 <= front) {
          ctx.queueEntityRemoval(e.id, 'Lava');
        }
      }
      return;
    }

    if (this.activeDir === 'left') {
      for (const e of ctx.entities.all) {
        if (!e.alive) continue;
        if (e.x - e.radius * 0.45 <= front) {
          ctx.queueEntityRemoval(e.id, 'Lava');
        }
      }
      return;
    }

    // 'right'
    for (const e of ctx.entities.all) {
      if (!e.alive) continue;
      if (e.x + e.radius * 0.45 >= front) {
        ctx.queueEntityRemoval(e.id, 'Lava');
      }
    }
  }

  getHazardLevel(): RuleHazardInfo {
    const isActive = this.enabled && this.active;
    const info: RuleHazardInfo = {
      active: isActive,
      stage: this.stage,
      lavaDirection: this.activeDir,
      ...(isActive ? { lavaFront: this.lavaFront } : {}),
      ...(isActive && this.activeDir === 'bottom' ? { lavaY: this.lavaY } : {}),
      ...(isActive && this.bannerText ? { bannerText: this.bannerText } : {}),
    };
    return info;
  }
}
