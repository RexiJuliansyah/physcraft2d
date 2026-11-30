import { COLLISION_MASK } from '../engine/CollisionGroups';
import type {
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
 * Sudden Death Gate (`sudden-death-gate`).
 * Activates two opposing kinematic crusher walls at `triggerTime` that smoothly close over
 * `closeDuration`, narrowing the arena choke and eliminating creatures pinched inside.
 */
export class SuddenDeathGateRule implements RulePlugin {
  readonly id = 'sudden-death-gate' as const;
  readonly label = 'Sudden Death Gate';
  enabled: boolean;
  params: Record<string, number>;

  private leftBody: RigidBody | null = null;
  private rightBody: RigidBody | null = null;
  private minX = 0;
  private maxX = 48;
  private gateY = 0;
  private wallHalfW = 12;
  private progress = 0;
  private active = false;
  private announced = false;
  private leftCenterX = 0;
  private rightCenterX = 0;

  constructor(enabled: boolean, params: Record<string, number>) {
    this.enabled = enabled;
    this.params = { ...params };
  }

  onInit(ctx: RuleContext): void {
    const b = ctx.arena.bounds;
    this.minX = b.minX;
    this.maxX = b.maxX;
    this.gateY = ctx.arena.gateZoneY;
    const arenaW = b.maxX - b.minX;
    this.wallHalfW = arenaW * 0.25;
    this.progress = 0;
    this.active = false;
    this.announced = false;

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
      this.leftCenterX = this.minX - this.wallHalfW - 0.5;
      this.rightCenterX = this.maxX + this.wallHalfW + 0.5;
      this.leftBody.setNextKinematicTranslation({ x: this.leftCenterX, y: this.gateY });
      this.rightBody.setNextKinematicTranslation({ x: this.rightCenterX, y: this.gateY });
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
    const top = this.gateY - GATE_HALF_H;
    const bottom = this.gateY + GATE_HALF_H;
    const leftInnerEdge = this.leftCenterX + this.wallHalfW;
    const rightInnerEdge = this.rightCenterX - this.wallHalfW;

    // Eliminate creatures crushed inside either solid wall or pinched in the final seam.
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
    const state: SuddenDeathGateRenderState = {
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
