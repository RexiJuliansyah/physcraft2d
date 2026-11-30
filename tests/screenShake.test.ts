import { describe, expect, it } from 'vitest';
import { DEFAULT_SIM_CONFIG } from '../src/engine/constants';
import { SimulationEngine } from '../src/engine/SimulationEngine';
import { buildProceduralTrack } from '../src/obstacles/ProceduralTrackGen';
import {
  COLLISION_SHAKE_COOLDOWN_SEC,
  COLLISION_SHAKE_IMPULSE_THRESHOLD,
  ELIMINATION_SHAKE_COOLDOWN_SEC,
  MAX_SHAKE_PX_AT_1X,
  ScreenShakeController,
  computeCollisionShakeTrauma,
  computeEliminationShakeTrauma,
  computeMilestoneShakeTrauma,
} from '../src/render/ScreenShake';
import { RuleRegistry } from '../src/rules/RulePlugin';

describe('ScreenShakeController (Anti-Earthquake Cinematic Micro-Shake)', () => {
  it('uses peak-hold + per-category cooldowns instead of additive trauma stacking', () => {
    const shake = new ScreenShakeController();

    // 50 simultaneous collisions must fire ONCE and hold peak (never stack to 1.0)
    let accepted = 0;
    for (let i = 0; i < 50; i++) {
      if (shake.trigger(0.24, 'collision')) accepted += 1;
    }
    expect(accepted).toBe(1);
    expect(shake.currentTrauma).toBeCloseTo(0.24, 6);

    // Still suppressed before collision cooldown (>= 0.25s) expires
    shake.step(0.15, 1920, 1080);
    expect(shake.trigger(0.28, 'collision')).toBe(false);

    // Allowed after cooldown expires
    shake.step(COLLISION_SHAKE_COOLDOWN_SEC, 1920, 1080);
    expect(shake.trigger(0.28, 'collision')).toBe(true);
    expect(shake.currentTrauma).toBeCloseTo(0.28, 6);

    // 50 simultaneous lava eliminations must fire ONCE and stay capped at peak
    shake.reset();
    let elimAccepted = 0;
    for (let i = 0; i < 50; i++) {
      if (shake.trigger(0.18, 'elimination')) elimAccepted += 1;
    }
    expect(elimAccepted).toBe(1);
    expect(shake.currentTrauma).toBeCloseTo(0.18, 6);

    shake.step(0.2, 1920, 1080);
    expect(shake.trigger(0.2, 'elimination')).toBe(false);
    shake.step(ELIMINATION_SHAKE_COOLDOWN_SEC, 1920, 1080);
    expect(shake.trigger(0.2, 'elimination')).toBe(true);
  });

  it('enforces selective trauma ceilings across collision, elimination, and milestone triggers', () => {
    // Routine bounces never trigger shake
    expect(computeCollisionShakeTrauma(0)).toBe(0);
    expect(computeCollisionShakeTrauma(12)).toBe(0);
    expect(computeCollisionShakeTrauma(COLLISION_SHAKE_IMPULSE_THRESHOLD - 0.1)).toBe(0);

    // Extreme outlier collision stays <= 0.30
    const extreme = computeCollisionShakeTrauma(COLLISION_SHAKE_IMPULSE_THRESHOLD + 5);
    expect(extreme).toBeGreaterThan(0);
    expect(extreme).toBeLessThanOrEqual(0.3);
    expect(computeCollisionShakeTrauma(120)).toBeLessThanOrEqual(0.3);

    // Eliminations: <= 0.22 while alive > 15, ramping cleanly up to <= 0.45 for final 15
    expect(computeEliminationShakeTrauma(200)).toBeLessThanOrEqual(0.22);
    expect(computeEliminationShakeTrauma(16)).toBeLessThanOrEqual(0.22);
    const at15 = computeEliminationShakeTrauma(15);
    const at1 = computeEliminationShakeTrauma(1);
    expect(at15).toBeGreaterThan(computeEliminationShakeTrauma(16));
    expect(at1).toBeGreaterThan(at15);
    expect(at1).toBeLessThanOrEqual(0.45);

    // Milestones sit in [0.55, 0.75]
    for (const kind of ['stage', 'heavyStage', 'winner'] as const) {
      const t = computeMilestoneShakeTrauma(kind);
      expect(t).toBeGreaterThanOrEqual(0.55);
      expect(t).toBeLessThanOrEqual(0.75);
    }
  });

  it('caps displacement to <= 5px (viewport-scaled), settles within ~0.25s, and is deterministic', () => {
    const a = new ScreenShakeController();
    const b = new ScreenShakeController();

    a.trigger(1.0, 'milestone');
    b.trigger(1.0, 'milestone');

    let maxMag1080 = 0;
    let settledFrame = -1;
    for (let f = 0; f < 30; f++) {
      const oa = a.step(1 / 60, 1920, 1080);
      const ob = b.step(1 / 60, 1920, 1080);
      expect(oa.x).toBe(ob.x);
      expect(oa.y).toBe(ob.y);

      const mag = Math.hypot(oa.x, oa.y);
      if (mag > maxMag1080) maxMag1080 = mag;
      if (f > 0 && mag === 0 && settledFrame < 0) settledFrame = f;
    }

    expect(maxMag1080).toBeGreaterThan(0);
    expect(maxMag1080).toBeLessThanOrEqual(MAX_SHAKE_PX_AT_1X + 1e-6);
    // Settled by frame <= 16 (~0.26s even from theoretical 1.0 trauma; winner 0.75 settles in <= 12 frames)
    expect(settledFrame).toBeGreaterThan(0);
    expect(settledFrame).toBeLessThanOrEqual(16);

    // 9:16 Shorts (1080x1920) scales by width / 1080 = 1.0 -> <= 5px
    a.reset();
    a.trigger(0.75, 'milestone');
    const shortsFirst = a.step(1 / 60, 1080, 1920);
    expect(Math.hypot(shortsFirst.x, shortsFirst.y)).toBeLessThanOrEqual(MAX_SHAKE_PX_AT_1X + 1e-6);

    // 4K (3840x2160) scales cleanly by 2.0 -> <= 10px
    a.reset();
    a.trigger(1.0, 'milestone');
    const uhdFirst = a.step(1 / 60, 3840, 2160);
    expect(Math.hypot(uhdFirst.x, uhdFirst.y)).toBeLessThanOrEqual(MAX_SHAKE_PX_AT_1X * 2 + 1e-6);
  });

  it('keeps 250-orb normal falling/bouncing rock-steady on Seed #9421', async () => {
    const engine = await SimulationEngine.create(
      buildProceduralTrack,
      DEFAULT_SIM_CONFIG,
      new RuleRegistry(),
    );
    const shake = new ScreenShakeController();

    let collisionTriggers = 0;
    let maxImpulseSeen = 0;
    engine.events.on('collision', (ev) => {
      if (ev.impulse > maxImpulseSeen) maxImpulseSeen = ev.impulse;
      const t = computeCollisionShakeTrauma(ev.impulse);
      if (t > 0 && shake.trigger(t, 'collision')) {
        collisionTriggers += 1;
      }
    });

    let steadyFrames = 0;
    let maxDispPx = 0;
    const totalFrames = 900; // 15 seconds of 250-orb cascade
    for (let i = 0; i < totalFrames; i++) {
      engine.stepFixed();
      const off = shake.step(1 / 60, 1920, 1080);
      const disp = Math.hypot(off.x, off.y);
      if (disp > maxDispPx) maxDispPx = disp;
      if (disp < 0.01) steadyFrames += 1;
    }
    engine.dispose();

    // Normal 250-orb cascade must be overwhelmingly rock-steady (never continuous earthquake)
    expect(steadyFrames / totalFrames).toBeGreaterThanOrEqual(0.85);
    expect(maxDispPx).toBeLessThanOrEqual(0.5);
    expect(collisionTriggers).toBeLessThanOrEqual(12);
    expect(maxImpulseSeen).toBeGreaterThan(10);
  });
});
