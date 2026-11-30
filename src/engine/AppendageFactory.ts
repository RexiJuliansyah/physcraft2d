import { COLLISION_MASK } from './CollisionGroups';
import type {
  AppendageConfig,
  AppendagePartSnapshot,
  EntityRecord,
  RapierModule,
  RapierWorld,
} from './types';

type RigidBody = ReturnType<RapierWorld['createRigidBody']>;
type RevoluteImpulseJoint = InstanceType<RapierModule['RevoluteImpulseJoint']>;

/** Bounded motor torques (Guardrail #3: prevents tunneling/NaNs when orbs grow up to 48px). */
const LEG_MOTOR_MAX_FORCE = 8.0;
const LEG_MOTOR_STIFFNESS = 22.0;
const LEG_MOTOR_DAMPING = 3.8;
const LEG_STRIDE_FREQ = 11.0;
const LEG_STRIDE_AMP = 0.68;

const WHEEL_MOTOR_MAX_FORCE = 6.0;
const WHEEL_TARGET_VEL = 16.0;
const WHEEL_DAMPING = 2.4;

const WING_FLAP_INTERVAL_TICKS = 24; // 0.40s deterministic cycle
const WING_FLAP_IMPULSE_SCALE = 3.2; // multiplied by orb mass for consistent lift across sizes

/**
 * Pure headless procedural appendage builder & pre-step motor driver.
 * Enforces `COLLISION_MASK.APPENDAGE` (WORLD_STATIC only) + `joint.setContactsEnabled(false)`
 * so appendages never collide with parent orbs, other appendages, or hazard sensors.
 */
export function attachAppendages(
  world: RapierWorld,
  rapier: RapierModule,
  orbBody: RigidBody,
  orbX: number,
  orbY: number,
  orbRadius: number,
  config: AppendageConfig,
  bodyHandlesOut: number[],
  jointHandlesOut: number[],
  partsOut: AppendagePartSnapshot[],
): void {
  if (config.legged) {
    const legR = Math.max(0.06, orbRadius * 0.24);
    const legHalfH = Math.max(0.08, orbRadius * 0.34);
    const hipOffsetX = orbRadius * 0.42;
    const hipOffsetY = orbRadius * 0.65;

    for (let legIndex = 0; legIndex < 2; legIndex++) {
      const sign = legIndex === 0 ? -1 : 1;
      const anchorOnOrb = { x: sign * hipOffsetX, y: hipOffsetY };
      const anchorOnLeg = { x: 0, y: -legHalfH };
      const legX = orbX + anchorOnOrb.x;
      const legY = orbY + anchorOnOrb.y + legHalfH;

      const legBody = world.createRigidBody(
        rapier.RigidBodyDesc.dynamic()
          .setTranslation(legX, legY)
          .setCanSleep(false)
          .setLinearDamping(0.05)
          .setAngularDamping(0.4),
      );
      world.createCollider(
        rapier.ColliderDesc.capsule(legHalfH, legR)
          .setDensity(0.22)
          .setFriction(0.75)
          .setRestitution(0.15)
          .setCollisionGroups(COLLISION_MASK.APPENDAGE),
        legBody,
      );

      const jointData = rapier.JointData.revolute(anchorOnOrb, anchorOnLeg);
      const joint = world.createImpulseJoint(jointData, orbBody, legBody, true);
      joint.setContactsEnabled(false);
      if (joint instanceof rapier.RevoluteImpulseJoint) {
        joint.setLimits(-0.85, 0.85);
        joint.setMotorMaxForce(LEG_MOTOR_MAX_FORCE);
      }

      bodyHandlesOut.push(legBody.handle);
      jointHandlesOut.push(joint.handle);
      partsOut.push({
        kind: 'leg',
        bodyHandle: legBody.handle,
        jointHandle: joint.handle,
        legIndex,
        radius: legR,
        halfHeight: legHalfH,
        prevX: legX,
        prevY: legY,
        prevAngle: 0,
        x: legX,
        y: legY,
        angle: 0,
      });
    }
  }

  if (config.miniWheel) {
    const wheelR = Math.max(0.09, orbRadius * 0.42);
    const anchorOnOrb = { x: 0, y: orbRadius * 0.85 };
    const wheelX = orbX;
    const wheelY = orbY + anchorOnOrb.y;

    const wheelBody = world.createRigidBody(
      rapier.RigidBodyDesc.dynamic()
        .setTranslation(wheelX, wheelY)
        .setCanSleep(false)
        .setLinearDamping(0.04),
    );
    world.createCollider(
      rapier.ColliderDesc.ball(wheelR)
        .setDensity(0.28)
        .setFriction(1.2)
        .setRestitution(0.15)
        .setCollisionGroups(COLLISION_MASK.APPENDAGE),
      wheelBody,
    );

    const jointData = rapier.JointData.revolute(anchorOnOrb, { x: 0, y: 0 });
    const joint = world.createImpulseJoint(jointData, orbBody, wheelBody, true);
    joint.setContactsEnabled(false);
    if (joint instanceof rapier.RevoluteImpulseJoint) {
      joint.setMotorMaxForce(WHEEL_MOTOR_MAX_FORCE);
      joint.configureMotorVelocity(WHEEL_TARGET_VEL, WHEEL_DAMPING);
    }

    bodyHandlesOut.push(wheelBody.handle);
    jointHandlesOut.push(joint.handle);
    partsOut.push({
      kind: 'wheel',
      bodyHandle: wheelBody.handle,
      jointHandle: joint.handle,
      legIndex: 0,
      radius: wheelR,
      halfHeight: 0,
      prevX: wheelX,
      prevY: wheelY,
      prevAngle: 0,
      x: wheelX,
      y: wheelY,
      angle: 0,
    });
  }
}

/** Drive sinusoidal leg motors and periodic wing lift impulses before `world.step()`. */
export function driveAppendagesPreStep(
  world: RapierWorld,
  entities: readonly EntityRecord[],
  simTime: number,
  tick: number,
): void {
  for (const e of entities) {
    if (!e.alive) continue;

    // 1. Motorized sinusoidal leg stride
    for (const part of e.appendageParts) {
      if (part.kind !== 'leg') continue;
      const joint = world.getImpulseJoint(part.jointHandle) as RevoluteImpulseJoint | null;
      if (!joint) continue;
      const targetAngle =
        Math.sin(simTime * LEG_STRIDE_FREQ + e.phaseOffset + part.legIndex * Math.PI) *
        LEG_STRIDE_AMP;
      joint.configureMotorPosition(targetAngle, LEG_MOTOR_STIFFNESS, LEG_MOTOR_DAMPING);
    }

    // 2. Deterministic periodic Wings lift burst (zero extra joints/bodies)
    if (e.hasWings && (tick + e.wingOffsetTicks) % WING_FLAP_INTERVAL_TICKS === 0) {
      const orb = world.getRigidBody(e.bodyHandle);
      if (!orb) continue;
      // Avoid launching upward endlessly if already rising quickly
      if (e.vy > -3.5) {
        const mass = orb.mass();
        const flutterX = Math.cos(simTime * 3.1 + e.phaseOffset) * mass * 0.65;
        orb.applyImpulse({ x: flutterX, y: -mass * WING_FLAP_IMPULSE_SCALE }, true);
      }
    }
  }
}

/** Scale parent joint anchor1 proportionally when SizeGrowthRule enlarges an orb (Guardrail #3). */
export function rescaleAppendageAnchors(
  world: RapierWorld,
  entity: EntityRecord,
  oldRadius: number,
  newRadius: number,
): void {
  if (entity.appendageParts.length === 0 || oldRadius <= 1e-5) return;
  const ratio = newRadius / oldRadius;
  if (!Number.isFinite(ratio) || ratio <= 0) return;

  for (const part of entity.appendageParts) {
    const joint = world.getImpulseJoint(part.jointHandle);
    if (!joint) continue;
    const prev = joint.anchor1();
    joint.setAnchor1({ x: prev.x * ratio, y: prev.y * ratio });
  }
}
