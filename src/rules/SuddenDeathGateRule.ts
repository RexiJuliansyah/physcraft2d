import { COLLISION_MASK } from '../engine/CollisionGroups';
import { clamp } from '../engine/constants';
import type {
  Arena,
  RapierWorld,
  RuleContext,
  RuleHazardInfo,
  RulePlugin,
  SuddenDeathGateRenderState,
} from '../engine/types';

type RigidBody = ReturnType<RapierWorld['createRigidBody']>;

const GATE_HALF_H = 1.6;
/** Remaining center gap (meters) when fully closed — narrow enough to pinch stragglers cleanly. */
const CLOSED_GAP_HALF = 0.35;

/**
 * Guardrail #2: selects a clean inter-piston X bay near `minX + (finishX - minX) * 0.55` on
 * horizontal corridors so vertical crusher jaws never visually overlap any hydraulic press head.
 */
function pickClearHorizontalGateX(arena: Arena): number {
  const b = arena.bounds;
  const finishX = arena.finishLineX ?? b.maxX;
  const minSafeX = b.minX + 12;
  const maxSafeX = Math.max(minSafeX, finishX - 10);
  const idealX = clamp(b.minX + (finishX - b.minX) * 0.55, minSafeX, maxSafeX);

  const pistons = arena.pistons;
  if (pistons.length === 0) return idealX;

  const isClear = (cx: number): boolean => {
    for (const p of pistons) {
      if (Math.abs(cx - p.x) < p.width * 0.5 + GATE_HALF_H + 1.0) {
        return false;
      }
    }
    return true;
  };

  if (isClear(idealX)) return idealX;

  // Inspect inter-piston midpoints sorted by proximity to idealX
  const sorted = [...pistons].sort((a, c) => a.x - c.x);
  let bestX = idealX;
  let bestDist = Number.POSITIVE_INFINITY;
  for (let i = 0; i < sorted.length - 1; i++) {
    const pA = sorted[i];
    const pB = sorted[i + 1];
    if (!pA || !pB) continue;
    const mid = (pA.x + pB.x) * 0.5;
    if (mid < minSafeX || mid > maxSafeX) continue;
    if (!isClear(mid)) continue;
    const d = Math.abs(mid - idealX);
    if (d < bestDist) {
      bestDist = d;
      bestX = mid;
    }
  }
  return bestX;
}

/**
 * Sudden Death Gate (`sudden-death-gate`).
 *
 * Orientation-agnostic choke crusher:
 * - **Vertical arenas:** preserves exact original horizontal left/right crusher walls at `gateZoneY`
 *   closing horizontally inward toward `midX` (100% Seed #9421 bit-identical).
 * - **Horizontal corridors:** mounts vertical ceiling/floor crusher jaws in a clear inter-piston
 *   bay (`gateX`) closing vertically inward toward `midY`, reusing `SuddenDeathGateRenderState`
 *   (`leftWall` = top jaw, `rightWall` = bottom jaw) with zero extra `ScrubCache` RAM.
 */
export class SuddenDeathGateRule implements RulePlugin {
  readonly id = 'sudden-death-gate' as const;
  readonly label = 'Sudden Death Gate';
  enabled: boolean;
  params: Record<string, number>;

  private leftBody: RigidBody | null = null;
  private rightBody: RigidBody | null = null;
  private isHorizontal = false;
  private minX = 0;
  private maxX = 48;
  private minY = 0;
  private maxY = 100;
  private gateY = 0;
  private gateX = 50;
  private wallHalfW = 12;
  private jawHalfH = 4;
  private progress = 0;
  private active = false;
  private announced = false;
  private leftCenterX = 0;
  private rightCenterX = 0;
  private topCenterY = 0;
  private bottomCenterY = 0;

  constructor(enabled: boolean, params: Record<string, number>) {
    this.enabled = enabled;
    this.params = { ...params };
  }

  onInit(ctx: RuleContext): void {
    const b = ctx.arena.bounds;
    this.isHorizontal = ctx.arena.orientation === 'horizontal';
    this.minX = b.minX;
    this.maxX = b.maxX;
    this.minY = b.minY;
    this.maxY = b.maxY;
    this.gateY = ctx.arena.gateZoneY;
    this.progress = 0;
    this.active = false;
    this.announced = false;

    if (this.isHorizontal) {
      this.gateX = pickClearHorizontalGateX(ctx.arena);
      const arenaH = Math.max(4, b.maxY - b.minY);
      this.jawHalfH = arenaH * 0.25;
      this.topCenterY = this.minY - this.jawHalfH - 0.5;
      this.bottomCenterY = this.maxY + this.jawHalfH + 0.5;

      this.leftBody = ctx.world.createRigidBody(
        ctx.rapier.RigidBodyDesc.kinematicPositionBased().setTranslation(
          this.gateX,
          this.topCenterY,
        ),
      );
      ctx.world.createCollider(
        ctx.rapier.ColliderDesc.cuboid(GATE_HALF_H, this.jawHalfH)
          .setFriction(0.25)
          .setRestitution(0.25)
          .setCollisionGroups(COLLISION_MASK.WORLD_STATIC),
        this.leftBody,
      );

      this.rightBody = ctx.world.createRigidBody(
        ctx.rapier.RigidBodyDesc.kinematicPositionBased().setTranslation(
          this.gateX,
          this.bottomCenterY,
        ),
      );
      ctx.world.createCollider(
        ctx.rapier.ColliderDesc.cuboid(GATE_HALF_H, this.jawHalfH)
          .setFriction(0.25)
          .setRestitution(0.25)
          .setCollisionGroups(COLLISION_MASK.WORLD_STATIC),
        this.rightBody,
      );
      return;
    }

    // Exact original vertical arena initialization (100% Seed #9421 bit-identical)
    const arenaW = b.maxX - b.minX;
    this.wallHalfW = arenaW * 0.25;
    this.leftCenterX = this.minX - this.wallHalfW - 0.5;
    this.rightCenterX = this.maxX + this.wallHalfW + 0.5;

    this.leftBody = ctx.world.createRigidBody(
      ctx.rapier.RigidBodyDesc.kinematicPositionBased().setTranslation(
        this.leftCenterX,
        this.gateY,
      ),
    );
    ctx.world.createCollider(
      ctx.rapier.ColliderDesc.cuboid(this.wallHalfW, GATE_HALF_H)
        .setFriction(0.25)
        .setRestitution(0.25)
        .setCollisionGroups(COLLISION_MASK.WORLD_STATIC),
      this.leftBody,
    );

    this.rightBody = ctx.world.createRigidBody(
      ctx.rapier.RigidBodyDesc.kinematicPositionBased().setTranslation(
        this.rightCenterX,
        this.gateY,
      ),
    );
    ctx.world.createCollider(
      ctx.rapier.ColliderDesc.cuboid(this.wallHalfW, GATE_HALF_H)
        .setFriction(0.25)
        .setRestitution(0.25)
        .setCollisionGroups(COLLISION_MASK.WORLD_STATIC),
      this.rightBody,
    );
  }

  onPreStep(ctx: RuleContext): void {
    if (!this.leftBody || !this.rightBody) return;
    if (!this.enabled) {
      this.active = false;
      this.progress = 0;
      if (this.isHorizontal) {
        this.topCenterY = this.minY - this.jawHalfH - 0.5;
        this.bottomCenterY = this.maxY + this.jawHalfH + 0.5;
        this.leftBody.setNextKinematicTranslation({ x: this.gateX, y: this.topCenterY });
        this.rightBody.setNextKinematicTranslation({ x: this.gateX, y: this.bottomCenterY });
      } else {
        this.leftCenterX = this.minX - this.wallHalfW - 0.5;
        this.rightCenterX = this.maxX + this.wallHalfW + 0.5;
        this.leftBody.setNextKinematicTranslation({ x: this.leftCenterX, y: this.gateY });
        this.rightBody.setNextKinematicTranslation({ x: this.rightCenterX, y: this.gateY });
      }
      return;
    }

    const triggerTime = this.params['triggerTime'] ?? 55;
    const closeDuration = Math.max(1, this.params['closeDuration'] ?? 15);

    if (ctx.simTime < triggerTime) {
      this.active = false;
      this.progress = 0;
    } else {
      this.active = true;
      this.progress = Math.min(1, (ctx.simTime - triggerTime) / closeDuration);
      if (!this.announced) {
        this.announced = true;
        ctx.emit('stageChanged', {
          stage: 2,
          label: 'SUDDEN DEATH GATE CLOSING!',
          triggerSlowMo: false,
        });
      }
    }

    if (this.isHorizontal) {
      const midY = (this.minY + this.maxY) * 0.5;
      const openTopCy = this.minY - this.jawHalfH - 0.5;
      const openBotCy = this.maxY + this.jawHalfH + 0.5;
      const closedTopCy = midY - CLOSED_GAP_HALF - this.jawHalfH;
      const closedBotCy = midY + CLOSED_GAP_HALF + this.jawHalfH;

      this.topCenterY = openTopCy + (closedTopCy - openTopCy) * this.progress;
      this.bottomCenterY = openBotCy + (closedBotCy - openBotCy) * this.progress;

      this.leftBody.setNextKinematicTranslation({ x: this.gateX, y: this.topCenterY });
      this.rightBody.setNextKinematicTranslation({ x: this.gateX, y: this.bottomCenterY });
      return;
    }

    const midX = (this.minX + this.maxX) * 0.5;
    const openLeftCx = this.minX - this.wallHalfW - 0.5;
    const openRightCx = this.maxX + this.wallHalfW + 0.5;
    const closedLeftCx = midX - CLOSED_GAP_HALF - this.wallHalfW;
    const closedRightCx = midX + CLOSED_GAP_HALF + this.wallHalfW;

    this.leftCenterX = openLeftCx + (closedLeftCx - openLeftCx) * this.progress;
    this.rightCenterX = openRightCx + (closedRightCx - openRightCx) * this.progress;

    this.leftBody.setNextKinematicTranslation({ x: this.leftCenterX, y: this.gateY });
    this.rightBody.setNextKinematicTranslation({ x: this.rightCenterX, y: this.gateY });
  }

  onPostStep(ctx: RuleContext): void {
    if (!this.enabled || !this.active || this.progress < 0.05) return;

    if (this.isHorizontal) {
      const left = this.gateX - GATE_HALF_H;
      const right = this.gateX + GATE_HALF_H;
      const topInnerEdge = this.topCenterY + this.jawHalfH;
      const bottomInnerEdge = this.bottomCenterY - this.jawHalfH;

      for (const e of ctx.entities.all) {
        if (!e.alive) continue;
        if (e.x < left || e.x > right) continue;
        const inTop = e.y < topInnerEdge - e.radius * 0.25;
        const inBottom = e.y > bottomInnerEdge + e.radius * 0.25;
        const pinched =
          this.progress >= 0.85 &&
          bottomInnerEdge - topInnerEdge < e.radius * 1.6 &&
          e.y >= topInnerEdge - e.radius &&
          e.y <= bottomInnerEdge + e.radius;
        if (inTop || inBottom || pinched) {
          ctx.queueEntityRemoval(e.id, 'Sudden Death Gate');
        }
      }
      return;
    }

    const top = this.gateY - GATE_HALF_H;
    const bottom = this.gateY + GATE_HALF_H;
    const leftInnerEdge = this.leftCenterX + this.wallHalfW;
    const rightInnerEdge = this.rightCenterX - this.wallHalfW;

    for (const e of ctx.entities.all) {
      if (!e.alive) continue;
      if (e.y < top || e.y > bottom) continue;
      const inLeft = e.x < leftInnerEdge - e.radius * 0.25;
      const inRight = e.x > rightInnerEdge + e.radius * 0.25;
      const pinched =
        this.progress >= 0.85 &&
        rightInnerEdge - leftInnerEdge < e.radius * 1.6 &&
        e.x >= leftInnerEdge - e.radius &&
        e.x <= rightInnerEdge + e.radius;
      if (inLeft || inRight || pinched) {
        ctx.queueEntityRemoval(e.id, 'Sudden Death Gate');
      }
    }
  }

  getHazardLevel(): RuleHazardInfo {
    const state: SuddenDeathGateRenderState = this.isHorizontal
      ? {
          active: this.enabled && this.active,
          progress: this.progress,
          leftWall: {
            x: this.gateX - GATE_HALF_H,
            y: this.topCenterY - this.jawHalfH,
            width: GATE_HALF_H * 2,
            height: this.jawHalfH * 2,
          },
          rightWall: {
            x: this.gateX - GATE_HALF_H,
            y: this.bottomCenterY - this.jawHalfH,
            width: GATE_HALF_H * 2,
            height: this.jawHalfH * 2,
          },
        }
      : {
          active: this.enabled && this.active,
          progress: this.progress,
          leftWall: {
            x: this.leftCenterX - this.wallHalfW,
            y: this.gateY - GATE_HALF_H,
            width: this.wallHalfW * 2,
            height: GATE_HALF_H * 2,
          },
          rightWall: {
            x: this.rightCenterX - this.wallHalfW,
            y: this.gateY - GATE_HALF_H,
            width: this.wallHalfW * 2,
            height: GATE_HALF_H * 2,
          },
        };
    return {
      active: this.enabled && this.active,
      stage: this.active ? 2 : 0,
      suddenDeathGate: state,
    };
  }
}
