/**
 * Pure Headless Stage Hazard Pose Evaluators & Global StageRules Bridge (Layer 2).
 * Zero React, PixiJS, Zustand, DOM, Rapier WASM, Math.random, or Date.now.
 */
import {
  DEFAULT_GRAVITY_FLIP_PARAMS,
  clamp,
  createDefaultRuleEntry,
  encodeGravityShiftDir,
  sanitizeRuleEntry,
} from '../engine/constants';
import type {
  BlackHoleObstacle,
  Bounds,
  LaserBeamObstacle,
  LavaZoneObstacle,
  RuleConfigEntry,
  RuleStackConfig,
  SuddenDeathGateObstacle,
} from '../engine/types';
import { isScheduledActive } from '../engine/ObjectSchedule';
import type { StageGlobalRulesSpec } from './StageBlueprint';

/** Evaluates a `LavaZoneObstacle`'s deterministic AABB and active flag at `simTime` in place. */
export function stepLavaZonePose(zone: LavaZoneObstacle, simTime: number): void {
  const t = Math.max(0, simTime);
  const halfW = zone.width * 0.5;
  const halfH = zone.height * 0.5;
  const baseMinX = zone.x - halfW;
  const baseMaxX = zone.x + halfW;
  const baseMinY = zone.y - halfH;
  const baseMaxY = zone.y + halfH;

  if (!isScheduledActive(zone, t)) {
    zone.active = false;
    zone.currentRise = 0;
    zone.curMinX = baseMinX;
    zone.curMaxX = baseMaxX;
    zone.curMinY = baseMinY;
    zone.curMaxY = baseMaxY;
    return;
  }

  if (zone.mode === 'static') {
    // Static pools are lethal from `t = 0`; `onsetTime` only gates rising fronts.
    zone.active = true;
    zone.currentRise = 0;
    zone.curMinX = baseMinX;
    zone.curMaxX = baseMaxX;
    zone.curMinY = baseMinY;
    zone.curMaxY = baseMaxY;
    return;
  }

  // 'rising' mode: activates at `onsetTime` and expands smoothly along `direction` up to `maxRise`
  const onset = Math.max(0, zone.onsetTime);
  if (onset > 1e-6 && t < onset - 1e-6) {
    zone.active = false;
    zone.currentRise = 0;
    zone.curMinX = baseMinX;
    zone.curMaxX = baseMaxX;
    zone.curMinY = baseMinY;
    zone.curMaxY = baseMaxY;
    return;
  }

  zone.active = true;
  const elapsed = Math.max(0, t - onset);
  const rise = clamp(elapsed * Math.max(0, zone.riseSpeed), 0, Math.max(0, zone.maxRise));
  zone.currentRise = rise;
  if (zone.direction === 'right') {
    zone.curMinX = baseMinX;
    zone.curMaxX = baseMaxX + rise;
    zone.curMinY = baseMinY;
    zone.curMaxY = baseMaxY;
  } else {
    // 'up' (-Y)
    zone.curMinX = baseMinX;
    zone.curMaxX = baseMaxX;
    zone.curMinY = baseMinY - rise;
    zone.curMaxY = baseMaxY;
  }
}

/** Evaluates a `BlackHoleObstacle`'s deterministic activation & intensity ramp at `simTime` in place. */
export function stepBlackHoleObstacle(bh: BlackHoleObstacle, simTime: number): void {
  const t = Math.max(0, simTime);
  if (!isScheduledActive(bh, t)) {
    bh.active = false;
    bh.intensity = 0;
    return;
  }
  const onset = Math.max(0, bh.onsetTime);
  if (onset > 1e-6 && t < onset - 1e-6) {
    bh.active = false;
    bh.intensity = 0;
    return;
  }
  bh.active = true;
  if (onset <= 1e-6) {
    bh.intensity = 1;
  } else {
    bh.intensity = clamp(0.25 + ((t - onset) / 1.0) * 0.75, 0.25, 1);
  }
}

/** Clips a finite ray of length `maxLen` starting at `(ox, oy)` along `(dx, dy)` against `bounds`. */
export function clipFiniteLaserRay(
  ox: number,
  oy: number,
  dx: number,
  dy: number,
  maxLen: number,
  bounds: Bounds,
): { readonly endX: number; readonly endY: number } {
  let tHit = Math.max(0.5, maxLen);
  if (dx > 1e-6) {
    const t = (bounds.maxX - ox) / dx;
    if (t > 1e-4 && t < tHit) tHit = t;
  } else if (dx < -1e-6) {
    const t = (bounds.minX - ox) / dx;
    if (t > 1e-4 && t < tHit) tHit = t;
  }
  if (dy > 1e-6) {
    const t = (bounds.maxY - oy) / dy;
    if (t > 1e-4 && t < tHit) tHit = t;
  } else if (dy < -1e-6) {
    const t = (bounds.minY - oy) / dy;
    if (t > 1e-4 && t < tHit) tHit = t;
  }
  return {
    endX: ox + dx * tHit,
    endY: oy + dy * tHit,
  };
}

/** Evaluates a `LaserBeamObstacle`'s deterministic angle, endpoint, and firing/charging phase in place. */
export function stepLaserBeamObstacle(
  lb: LaserBeamObstacle,
  simTime: number,
  bounds: Bounds,
): void {
  const t = Math.max(0, simTime);
  const onset = Math.max(0, lb.onsetTime);

  if (onset > 1e-6 && t < onset - 1e-6) {
    const warnStart = Math.max(0, onset - 0.8);
    lb.phase = t >= warnStart - 1e-6 ? 'charging' : 'idle';
    lb.currentAngle = lb.angle;
    const end = clipFiniteLaserRay(
      lb.originX,
      lb.originY,
      Math.cos(lb.angle),
      Math.sin(lb.angle),
      lb.length,
      bounds,
    );
    lb.endX = end.endX;
    lb.endY = end.endY;
    return;
  }

  // Scheduled-inactive (before appearAtSec / after disappearAtSec): fully idle, no charging telegraph
  if (!isScheduledActive(lb, t)) {
    lb.phase = 'idle';
    lb.currentAngle = lb.angle;
    const end = clipFiniteLaserRay(
      lb.originX,
      lb.originY,
      Math.cos(lb.angle),
      Math.sin(lb.angle),
      lb.length,
      bounds,
    );
    lb.endX = end.endX;
    lb.endY = end.endY;
    return;
  }

  const elapsed = Math.max(0, t - onset);
  const sweeps = lb.sweepAngle > 1e-4 && Math.abs(lb.sweepSpeed) > 1e-4;
  const currentAngle = sweeps
    ? lb.angle + Math.sin(elapsed * lb.sweepSpeed) * lb.sweepAngle
    : lb.angle;
  lb.currentAngle = currentAngle;

  const end = clipFiniteLaserRay(
    lb.originX,
    lb.originY,
    Math.cos(currentAngle),
    Math.sin(currentAngle),
    lb.length,
    bounds,
  );
  lb.endX = end.endX;
  lb.endY = end.endY;

  if (lb.pulseIntervalSec > 0.05 && lb.dutyCycle < 0.999) {
    const period = lb.pulseIntervalSec;
    const activeDur = period * clamp(lb.dutyCycle, 0.15, 1.0);
    const cyc = ((elapsed % period) + period) % period;
    if (cyc < activeDur) {
      lb.phase = 'firing';
    } else if (period - cyc <= Math.min(0.6, period - activeDur)) {
      lb.phase = 'charging';
    } else {
      lb.phase = 'idle';
    }
  } else {
    lb.phase = 'firing';
  }
}

/** Evaluates a `SuddenDeathGateObstacle`'s deterministic `active` and `progress` (`0..1`) in place. */
export function stepSuddenDeathGateObstacle(
  gate: SuddenDeathGateObstacle,
  simTime: number,
): void {
  const t = Math.max(0, simTime);
  if (!isScheduledActive(gate, t)) {
    gate.active = false;
    gate.progress = 0;
    return;
  }
  const onset = Math.max(0, gate.onsetTime);
  if (t < onset - 1e-6) {
    gate.active = false;
    gate.progress = 0;
    return;
  }
  gate.active = true;
  const dur = Math.max(0.25, gate.closeDuration);
  gate.progress = clamp((t - onset) / dur, 0, 1);
}

/**
 * Converts a `StageGlobalRulesSpec` (`infection`, `sizeGrowth`, `gravityFlip`) into a clean
 * global-only `RuleStackConfig` for `SimConfig.rules`.
 */
export function stageRulesToRuleStack(stageRules?: StageGlobalRulesSpec): RuleStackConfig {
  if (!stageRules) return [];
  const out: RuleConfigEntry[] = [];

  if (stageRules.infection?.enabled) {
    const def = createDefaultRuleEntry('infection', true);
    out.push(
      sanitizeRuleEntry({
        ...def,
        enabled: true,
        params: {
          ...def.params,
          ...(stageRules.infection.initialInfected !== undefined
            ? { initialInfected: stageRules.infection.initialInfected }
            : {}),
          ...(stageRules.infection.speedBoost !== undefined
            ? { speedBoost: stageRules.infection.speedBoost }
            : {}),
        },
      }),
    );
  }

  if (stageRules.sizeGrowth?.enabled) {
    const def = createDefaultRuleEntry('size-growth', true);
    out.push(
      sanitizeRuleEntry({
        ...def,
        enabled: true,
        params: {
          ...def.params,
          ...(stageRules.sizeGrowth.growthPerBounce !== undefined
            ? { growthPerBounce: stageRules.sizeGrowth.growthPerBounce }
            : {}),
          ...(stageRules.sizeGrowth.maxRadius !== undefined
            ? { maxRadius: stageRules.sizeGrowth.maxRadius }
            : {}),
          ...(stageRules.sizeGrowth.cooldownMs !== undefined
            ? { cooldownMs: stageRules.sizeGrowth.cooldownMs }
            : {}),
        },
      }),
    );
  }

  if (stageRules.gravityFlip?.enabled) {
    const def = createDefaultRuleEntry('gravityFlip', true);
    const gf = stageRules.gravityFlip;
    out.push(
      sanitizeRuleEntry({
        ...def,
        enabled: true,
        params: {
          ...def.params,
          onsetTime: gf.onsetTime ?? DEFAULT_GRAVITY_FLIP_PARAMS.onsetTime,
          intervalSec: gf.intervalSec ?? DEFAULT_GRAVITY_FLIP_PARAMS.intervalSec,
          flipDurationSec: gf.flipDurationSec ?? DEFAULT_GRAVITY_FLIP_PARAMS.flipDurationSec,
          warningSec: gf.warningSec ?? DEFAULT_GRAVITY_FLIP_PARAMS.warningSec,
          flipStrength: gf.flipStrength ?? DEFAULT_GRAVITY_FLIP_PARAMS.flipStrength,
          shiftDir: encodeGravityShiftDir(gf.shiftDir ?? DEFAULT_GRAVITY_FLIP_PARAMS.shiftDir),
        },
      }),
    );
  }

  return out;
}
