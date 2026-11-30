---
name: rapier2d-physics-engine
description: Implements and debugs deterministic 2D physics using @dimforge/rapier2d-compat (WASM) in Physcraft Studio. Use when editing src/engine/, src/rules/, src/obstacles/, src/camera/, or headless physics Vitest suites—including world initialization, fixed-timestep stepping, collision/contact-force events, deferred body removal, CollisionGroups bitmasks, RevoluteJoint appendages, and safe collider resizing. Do not use for PixiJS rendering, React UI styling, or WebCodecs video encoding.
---

# Rapier2D Physics Engine (`@dimforge/rapier2d-compat`)

Patterns and hard safeguards for running deterministic, 250–500 entity 2D simulations in Physcraft Studio without WASM memory leaks or borrow-checker panics.

---

## 1. Initialization & WASM Memory Lifecycle

Initialize Rapier once with an idempotent guard, and explicitly free WASM heap allocations on every simulation reset.

```ts
import RAPIER from '@dimforge/rapier2d-compat';

let rapierReady: Promise<void> | null = null;

export function ensureRapierInit(): Promise<void> {
  if (!rapierReady) {
    rapierReady = RAPIER.init();
  }
  return rapierReady;
}
```

When resetting or switching seeds in `SimulationEngine.reset()`:
1. Call `this.eventQueue?.free()` and `this.world?.free()` before creating new instances.
2. Construct a fresh `new RAPIER.World({ x: 0, y: config.gravity })` and `new RAPIER.EventQueue(true)`.
3. Lock the fixed timestep immediately: `this.world.timestep = 1 / 60`.
4. Reset the seeded `Mulberry32` PRNG and clear all handle-to-entity maps (`Map<number, number>`).

---

## 2. Canonical Tick & Deferred Mutation Pattern

Never remove, recreate, or resize a `RigidBody` or `Collider` inside `drainCollisionEvents()` or `drainContactForceEvents()`. Rapier WASM holds an active borrow during queue draining and will panic or corrupt handles.

```ts
stepFixed(): void {
  this.snapshotPrevTransforms();           // Save prevX, prevY, prevAngle for slow-mo lerp
  this.rules.onPreStep(this.ctx);

  this.world.step(this.eventQueue);

  this.eventQueue.drainCollisionEvents((h1, h2, started) => {
    if (started) this.pendingCollisions.push([h1, h2]);
  });
  this.eventQueue.drainContactForceEvents((ev) => {
    this.pendingContactForces.push({
      h1: ev.collider1(),
      h2: ev.collider2(),
      force: ev.totalForceMagnitude(),
    });
  });

  this.processQueuedEvents();              // Runs RulePlugin.onCollision & emits EventBus cues
  this.flushDeferredWorldMutations();      // ONLY safe place to remove bodies / resize shapes

  this.rules.onPostStep(this.ctx);
  this.syncCurrentTransforms();            // Read body.translation() & body.rotation()
  this.tick += 1;
}
```

When flushing `pendingRemovals`:
1. Deduplicate entity IDs (`Set<number>`) so simultaneous multi-contact hits on the same tick never double-remove a handle.
2. Remove attached joints first via `world.removeImpulseJoint(joint, true)`, then appendage bodies, then the main orb body via `world.removeRigidBody(body)`.
3. Delete all associated collider/body handles from lookup maps immediately.

---

## 3. Collision Events vs. Contact Force Events

Attach explicit event flags to `ColliderDesc`—Rapier suppresses events by default for performance:

- **Creatures (dynamic orbs):**
  ```ts
  const desc = RAPIER.ColliderDesc.ball(radius)
    .setRestitution(elasticity)
    .setActiveEvents(
      RAPIER.ActiveEvents.COLLISION_EVENTS | RAPIER.ActiveEvents.CONTACT_FORCE_EVENTS
    )
    .setContactForceEventThreshold(15.0);
  ```
- **Hazard Sensors (Rising Lava, Elimination Zones):**
  ```ts
  const lavaDesc = RAPIER.ColliderDesc.cuboid(halfW, halfH)
    .setSensor(true)
    .setActiveEvents(RAPIER.ActiveEvents.COLLISION_EVENTS);
  ```
- Use `COLLISION_EVENTS` for binary state transitions (`Rising Lava` elimination, `Infection on Touch`).
- Use `CONTACT_FORCE_EVENTS` (or fallback relative velocity magnitude) for intensity-scaled behaviors (`Size Growth on Bounce` threshold, `Screen Shake`, and `Collision Pop-Synth` pitch/gain).

---

## 4. CollisionGroups Bitmask (Appendages & Sensors)

Rapier2D encodes `CollisionGroups` as a single 32-bit unsigned integer: upper 16 bits = `membership`, lower 16 bits = `filter`. Two colliders interact only when `(A.membership & B.filter) !== 0 && (B.membership & A.filter) !== 0`.

```ts
export const CG = {
  WORLD_STATIC:  0x0001,
  CREATURE:      0x0002,
  APPENDAGE:     0x0004,
  HAZARD_SENSOR: 0x0008,
} as const;

export const packCollisionGroups = (membership: number, filter: number): number =>
  ((membership & 0xffff) << 16) | (filter & 0xffff);

export const COLLISION_MASK = {
  WORLD_STATIC:  packCollisionGroups(CG.WORLD_STATIC,  CG.CREATURE | CG.APPENDAGE),
  CREATURE:      packCollisionGroups(CG.CREATURE,      CG.WORLD_STATIC | CG.CREATURE | CG.HAZARD_SENSOR),
  APPENDAGE:     packCollisionGroups(CG.APPENDAGE,     CG.WORLD_STATIC | CG.HAZARD_SENSOR),
  HAZARD_SENSOR: packCollisionGroups(CG.HAZARD_SENSOR, CG.CREATURE),
} as const;
```

Always apply `.setCollisionGroups(COLLISION_MASK.APPENDAGE)` to leg and wheel colliders so they never collide with their parent orb or tangle with neighboring orbs.

---

## 5. Lightweight Procedural Appendages (`AppendageFactory.ts`)

Keep appendages simple (1–2 joints max) and bounded in torque to preserve stability at 250–500 creatures:

- **Legged Marbles:**
  1. Spawn 2 small capsule bodies (`ColliderDesc.capsule(halfH, r)`) with `COLLISION_MASK.APPENDAGE` and low mass/density (`0.25`) so legs do not dominate orb inertia.
  2. Attach each leg to the orb via `RAPIER.JointData.revolute(anchorOnOrb, anchorOnLeg)` and store the returned `RevoluteImpulseJoint` handle.
  3. On `onPreStep`, drive oscillating stride deterministically:
     ```ts
     const targetAngle = Math.sin(simTime * 11 + entity.phaseOffset + legIndex * Math.PI) * 0.75;
     joint.configureMotorPosition(targetAngle, 28, 4.5);
     ```
- **Mini Wheel:**
  1. Spawn 1 small ball collider below the orb with `COLLISION_MASK.APPENDAGE` and higher friction (`1.2`).
  2. Connect via `RAPIER.JointData.revolute({ x: 0, y: orbRadius * 0.85 }, { x: 0, y: 0 })`.
  3. Set constant angular drive once on spawn: `joint.configureMotorVelocity(18.0, 2.5)`.
- **Wings:**
  1. Do NOT create extra rigid bodies or joints.
  2. In `onPreStep`, check deterministic tick modulo `(tick + entity.wingOffsetTicks) % flapIntervalTicks === 0` and apply a gentle vertical `body.applyImpulse({ x: 0, y: -flapImpulse }, true)`.

---

## 6. Safe Collider Resizing (`Size Growth on Bounce`)

Resize inside `flushDeferredWorldMutations()` using `collider.setShape(...)` so the existing `collider.handle` stays valid and maps remain intact:

```ts
const collider = this.world.getCollider(entity.colliderHandle);
if (collider) {
  const clamped = Math.min(maxRadius, entity.radius + growthDelta);
  collider.setShape(new RAPIER.Ball(clamped));
  entity.radius = clamped;
}
```

Enforce per-entity tick cooldown (`tick - entity.lastGrowthTick >= cooldownTicks`) and hard `maxRadius` (`<= 48px` world-equivalent) to prevent infinite expansion inside narrow gates.

---

## 7. Determinism & Headless Vitest Rules

- **Zero Non-Deterministic APIs:** Never call `Math.random()`, `Date.now()`, or `performance.now()` inside physics or rule logic.
- **Stable Iteration Order:** Always iterate entities by ascending numeric `entity.id` (never `Object.keys` on unsorted string maps or `Set` insertion order derived from UI events).
- **Kinematic Obstacles (Spinners, Rising Lava, Sudden Death Gate):** Always use `RigidBodyDesc.kinematicPositionBased()` and update positions via `setNextKinematicTranslation(...)` / `setNextKinematicRotation(...)` inside `onPreStep`—never teleport dynamic/fixed bodies directly.
- **Headless Vitest Verification:** `@dimforge/rapier2d-compat` runs natively in Node/Vitest after `await RAPIER.init()`. Verify determinism by running two fresh engine instances with identical seed (`#9421`) for `600` ticks (one simulating `1x`, one simulating `8x` batching) and asserting exact `x`, `y`, `alive`, and `eliminatedAtTick` equality.

---

## 8. Gotchas (High-Severity Traps)

1. **WASM Heap Leak on Reset:** Failing to call `world.free()` and `eventQueue.free()` before replacing them leaks WASM linear memory on every `Auto-Restart on Winner` cycle until the tab crashes.
2. **Sensors Never Fire Contact Force Events:** `Rising Lava` and sensor gates ONLY emit `COLLISION_EVENTS`, never `CONTACT_FORCE_EVENTS`. Always handle sensor eliminations inside `drainCollisionEvents`.
3. **Sleeping Bodies Ignore Kinematic Movers:** If an orb falls asleep on a flat surface before `Sudden Death Gate` or a spinner arrives, wake affected bodies (`body.wakeUp()`) or disable sleeping on creatures (`bodyDesc.setCanSleep(false)`) during active survival runs.
4. **Pixel vs. Physics Scale Instability:** Rapier2D is tuned for meter-scale coordinates (`~0.1–10.0` units). Never feed raw `1920px` coordinates directly into Rapier—define a single `PIXELS_PER_METER` constant (e.g., `40`) in `src/engine/constants.ts` and convert cleanly only at the PixiJS renderer boundary.
5. **Kinematic Body Velocity Missing:** Using `setTranslation` instead of `setNextKinematicTranslation` on rotating gears or moving crushers teleports them without imparting surface impulse, causing orbs to clip through spinners.
6. **Stale Handles After Removal:** Always check `world.getRigidBody(handle)` / `world.getCollider(handle)` for null/undefined before dereferencing if multiple rules queued actions against the same entity in a single tick.