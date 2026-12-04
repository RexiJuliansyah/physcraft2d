/**
 * Pure Deterministic Per-Object Schedule Helpers (Layer 0/1).
 * Evaluates timed appearance / disappearance windows for every stage obstacle,
 * hazard, and zone strictly as a function of `simTime`.
 * Zero React, PixiJS, Zustand, DOM, Rapier WASM, Math.random, or Date.now.
 */
import { APPEAR_FADE_SEC, DEFAULT_TELEGRAPH_SEC } from './constants';
import type { ScheduledFields } from './types';

export type { ScheduledFields } from './types';

/** Discrete render/telegraph lifecycle phase of a scheduled object at a given `simTime`. */
export type SchedulePhase = 'inactive' | 'telegraph' | 'appearing' | 'active' | 'gone';

/** True when the object's active window contains `simTime`. Unscheduled objects are always active. */
export function isScheduledActive(o: ScheduledFields | undefined | null, simTime: number): boolean {
  if (!o) return true;
  const appear = o.appearAtSec ?? 0;
  if (appear > 0 && simTime < appear - 1e-6) return false;
  const disappear = o.disappearAtSec;
  if (
    disappear !== null &&
    disappear !== undefined &&
    Number.isFinite(disappear) &&
    simTime >= disappear - 1e-6
  ) {
    return false;
  }
  return true;
}

/** True when the object carries any schedule at all (fast path guard for renderers / physics). */
export function hasSchedule(o: ScheduledFields | undefined | null): boolean {
  return !!o && ((o.appearAtSec ?? 0) > 0 || (o.disappearAtSec ?? null) !== null);
}

/**
 * Deterministic lifecycle phase at `simTime`:
 * - `inactive`  — before the telegraph window (hidden)
 * - `telegraph` — within `telegraphSec` before `appearAtSec` (pulsing ghost)
 * - `appearing` — within `APPEAR_FADE_SEC` after `appearAtSec` (pop-in fade)
 * - `active`    — fully active (default for unscheduled objects)
 * - `gone`      — after `disappearAtSec` (hidden; `disappearAtSec <= appearAtSec` stays gone forever)
 */
export function schedulePhase(o: ScheduledFields | undefined | null, simTime: number): SchedulePhase {
  if (!o || ((o.appearAtSec ?? 0) <= 0 && (o.disappearAtSec ?? null) === null)) return 'active';
  const appear = o.appearAtSec ?? 0;
  const disappear = o.disappearAtSec ?? null;
  const telegraph = Math.max(0, o.telegraphSec ?? DEFAULT_TELEGRAPH_SEC);
  if (appear > 0 && simTime < appear - 1e-6) {
    return telegraph > 0 && simTime >= appear - telegraph - 1e-6 ? 'telegraph' : 'inactive';
  }
  if (disappear !== null && simTime >= disappear - 1e-6) return 'gone';
  if (appear > 0 && simTime < appear + APPEAR_FADE_SEC) return 'appearing';
  return 'active';
}

/** Smooth 0..1 pop-in fade factor for a just-appeared object (1 when fully opaque). */
export function scheduleAppearAlpha(o: ScheduledFields | undefined | null, simTime: number): number {
  const appear = o?.appearAtSec ?? 0;
  if (appear <= 0 || simTime < appear - 1e-6) return 0;
  const elapsed = simTime - appear;
  if (elapsed >= APPEAR_FADE_SEC) return 1;
  return Math.max(0, elapsed / APPEAR_FADE_SEC);
}

/**
 * Combines a schedule's `appearAtSec` with a hazard's own deployment `onsetTime`
 * (`lavaZone` / `blackHole` / `laserBeam` / `suddenDeathGate` / `closingWall`):
 * the hazard may not deploy before either threshold.
 */
export function effectiveAppearSec(o: ScheduledFields | undefined | null, onsetTime?: number): number {
  return Math.max(o?.appearAtSec ?? 0, onsetTime ?? 0);
}

/** Copies optional schedule fields onto a fresh object (absent stays absent for legacy round-trips). */
export function copyScheduleFields(src: ScheduledFields | undefined | null): ScheduledFields {
  const out: { appearAtSec?: number; disappearAtSec?: number | null; telegraphSec?: number } = {};
  if (!src) return out;
  if (src.appearAtSec !== undefined) out.appearAtSec = src.appearAtSec;
  if (src.disappearAtSec !== undefined) out.disappearAtSec = src.disappearAtSec;
  if (src.telegraphSec !== undefined) out.telegraphSec = src.telegraphSec;
  return out;
}
