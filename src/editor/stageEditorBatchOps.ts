/**
 * Pure multi-selection, mirror, align & distribute helpers for the Stage Editor (Layer 2).
 * Zero React, PixiJS, Zustand, DOM, Rapier WASM, Math.random, or Date.now.
 */
import { canonicalizeConveyorOrientation, cloneStageBlueprint } from '../obstacles/StageBlueprint';
import type { StageBlueprint } from '../obstacles/StageBlueprint';
import {
  addStageObject,
  deleteStageObject,
  duplicateStageObject,
  getStageObjectGeometry,
  getStageObjectSchedule,
  listStageObjects,
  snapValue,
  updateStageObject,
  type EditorSnapStep,
  type StageObjectKind,
  type StageSelectionRef,
} from './stageEditorOps';

export interface WorldAabb {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

export type AlignMode = 'left' | 'centerX' | 'right' | 'top' | 'middleY' | 'bottom';
export type DistributeAxis = 'horizontal' | 'vertical';

/** Objects closer than this to the mirror axis are not duplicated (they already sit on it). */
export const MIRROR_AXIS_EPSILON_M = 0.25;

const r2 = (v: number): number => Math.round(v * 100) / 100;
const cleanZero = (v: number): number => (Object.is(v, -0) || Math.abs(v) < 1e-9 ? 0 : v);

export function refKey(ref: StageSelectionRef): string {
  return `${ref.kind}:${ref.id}`;
}

export function sameRef(a: StageSelectionRef | null, b: StageSelectionRef | null): boolean {
  return a !== null && b !== null && a.kind === b.kind && a.id === b.id;
}

export function containsRef(list: readonly StageSelectionRef[], ref: StageSelectionRef): boolean {
  for (const r of list) if (r.kind === ref.kind && r.id === ref.id) return true;
  return false;
}

/** Normalizes an angle into `(-π, π]`. */
function wrapAngle(a: number): number {
  let x = a;
  while (x > Math.PI) x -= Math.PI * 2;
  while (x <= -Math.PI) x += Math.PI * 2;
  return cleanZero(x);
}

/** World-space axis-aligned bounding box of any placed object (exact for polygons & spawn zones). */
export function getStageObjectAabb(bp: StageBlueprint, ref: StageSelectionRef): WorldAabb | null {
  if (ref.kind === 'wall' || ref.kind === 'ramp' || ref.kind === 'bumper') {
    const st = bp.staticObstacles.find((o) => o.id === ref.id);
    if (st && st.points.length > 0) {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const p of st.points) {
        if (p.x < minX) minX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.x > maxX) maxX = p.x;
        if (p.y > maxY) maxY = p.y;
      }
      return { minX, minY, maxX, maxY };
    }
  }
  if (ref.kind === 'spawnZone') {
    const z = bp.spawnZones[ref.id - 1];
    if (!z) return null;
    return { minX: z.minX, minY: z.minY, maxX: z.maxX, maxY: z.maxY };
  }
  const g = getStageObjectGeometry(bp, ref);
  if (!g) return null;
  if (g.isCircular) {
    const r = g.radius ?? g.width * 0.5;
    return { minX: g.x - r, minY: g.y - r, maxX: g.x + r, maxY: g.y + r };
  }
  const c = Math.abs(Math.cos(g.angle));
  const s = Math.abs(Math.sin(g.angle));
  const hw = (g.width * 0.5) * c + (g.height * 0.5) * s;
  const hh = (g.width * 0.5) * s + (g.height * 0.5) * c;
  return { minX: g.x - hw, minY: g.y - hh, maxX: g.x + hw, maxY: g.y + hh };
}

/** Union AABB of a set of refs (or `null` when none resolve). */
export function getGroupAabb(bp: StageBlueprint, refs: readonly StageSelectionRef[]): WorldAabb | null {
  let out: WorldAabb | null = null;
  for (const ref of refs) {
    const b = getStageObjectAabb(bp, ref);
    if (!b) continue;
    out = out
      ? {
          minX: Math.min(out.minX, b.minX),
          minY: Math.min(out.minY, b.minY),
          maxX: Math.max(out.maxX, b.maxX),
          maxY: Math.max(out.maxY, b.maxY),
        }
      : b;
  }
  return out;
}

/** All refs whose AABB intersects the given world rect (marquee selection). */
export function refsInRect(bp: StageBlueprint, rect: WorldAabb): StageSelectionRef[] {
  const out: StageSelectionRef[] = [];
  for (const item of listStageObjects(bp)) {
    const ref: StageSelectionRef = { kind: item.kind, id: item.id };
    const b = getStageObjectAabb(bp, ref);
    if (!b) continue;
    if (b.maxX >= rect.minX && b.minX <= rect.maxX && b.maxY >= rect.minY && b.minY <= rect.maxY) {
      out.push(ref);
    }
  }
  return out;
}

/** Every placed object ref (Ctrl+A). */
export function allStageRefs(bp: StageBlueprint): StageSelectionRef[] {
  return listStageObjects(bp).map((o) => ({ kind: o.kind, id: o.id }));
}

/** Drops refs that no longer resolve against the blueprint. */
export function pruneRefs(bp: StageBlueprint, refs: readonly StageSelectionRef[]): StageSelectionRef[] {
  return refs.filter((r) => getStageObjectGeometry(bp, r) !== null);
}

/** Translates a single object by `(dx, dy)` relative to its current geometry center. */
function translateOne(bp: StageBlueprint, ref: StageSelectionRef, dx: number, dy: number): StageBlueprint {
  if (Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9) return bp;
  const g = getStageObjectGeometry(bp, ref);
  if (!g) return bp;
  return updateStageObject(bp, ref, { x: g.x + dx, y: g.y + dy });
}

/**
 * Group move from a baseline blueprint: the `anchor` snaps to the grid, every other ref receives
 * the identical delta (relative spacing preserved). The delta is clamped against the group AABB
 * so objects at the walls never get squashed by per-object clamping.
 */
export function moveStageObjects(
  baseline: StageBlueprint,
  refs: readonly StageSelectionRef[],
  dx: number,
  dy: number,
  snapStepM: EditorSnapStep = 0,
  anchor: StageSelectionRef | null = null,
): StageBlueprint {
  if (refs.length === 0) return baseline;
  let ddx = dx;
  let ddy = dy;
  const anchorRef = anchor && containsRef(refs, anchor) ? anchor : (refs[0] as StageSelectionRef);
  const ag = getStageObjectGeometry(baseline, anchorRef);
  if (ag && snapStepM > 0) {
    ddx = snapValue(ag.x + dx, snapStepM) - ag.x;
    ddy = snapValue(ag.y + dy, snapStepM) - ag.y;
  }
  const box = getGroupAabb(baseline, refs);
  if (box) {
    const W = baseline.width;
    const H = baseline.height;
    const loX = -box.minX;
    const hiX = W - box.maxX;
    const loY = -box.minY;
    const hiY = H - box.maxY;
    ddx = loX <= hiX ? Math.min(hiX, Math.max(loX, ddx)) : 0;
    ddy = loY <= hiY ? Math.min(hiY, Math.max(loY, ddy)) : 0;
  }
  let next = baseline;
  for (const ref of refs) next = translateOne(next, ref, ddx, ddy);
  return next;
}

export interface BatchMutationResult {
  readonly blueprint: StageBlueprint;
  readonly selection: StageSelectionRef[];
}

/** Duplicates every ref by `offsetM`; returns the new copies as the selection. */
export function duplicateStageObjects(
  bp: StageBlueprint,
  refs: readonly StageSelectionRef[],
  offsetM = 2.0,
): BatchMutationResult {
  let next = bp;
  const copies: StageSelectionRef[] = [];
  for (const ref of refs) {
    const res = duplicateStageObject(next, ref, offsetM);
    next = res.blueprint;
    if (res.selected && !sameRef(res.selected, ref)) copies.push(res.selected);
  }
  return { blueprint: next, selection: copies.length > 0 ? copies : [...refs] };
}

/** Deletes every ref (spawn zones highest index first; the last spawn zone is always kept). */
export function deleteStageObjects(bp: StageBlueprint, refs: readonly StageSelectionRef[]): StageBlueprint {
  const spawn = refs.filter((r) => r.kind === 'spawnZone').sort((a, b) => b.id - a.id);
  const rest = refs.filter((r) => r.kind !== 'spawnZone');
  let next = bp;
  for (const ref of rest) next = deleteStageObject(next, ref).blueprint;
  for (const ref of spawn) next = deleteStageObject(next, ref).blueprint;
  return next;
}

export interface BatchSchedulePatch {
  readonly appearAtSec?: number;
  readonly disappearAtSec?: number | null;
  readonly telegraphSec?: number;
}

/** Applies the same schedule patch to every ref. */
export function updateStageObjectsSchedule(
  bp: StageBlueprint,
  refs: readonly StageSelectionRef[],
  patch: BatchSchedulePatch,
): StageBlueprint {
  let next = bp;
  for (const ref of refs) next = updateStageObject(next, ref, patch);
  return next;
}

/** Shared schedule value across refs, or `'mixed'` when they differ. */
export function commonScheduleValue<K extends keyof BatchSchedulePatch>(
  bp: StageBlueprint,
  refs: readonly StageSelectionRef[],
  key: K,
  fallback: NonNullable<BatchSchedulePatch[K]> | null,
): BatchSchedulePatch[K] | null | 'mixed' {
  let first = true;
  let value: BatchSchedulePatch[K] | null = null;
  for (const ref of refs) {
    const s = getStageObjectSchedule(bp, ref);
    const raw = (s?.[key] ?? fallback) as BatchSchedulePatch[K] | null;
    if (first) {
      value = raw;
      first = false;
    } else if (raw !== value) {
      return 'mixed';
    }
  }
  return value;
}

/** Aligns every ref's AABB edge/center to the group's extreme/mean (requires >= 2 refs). */
export function alignStageObjects(
  bp: StageBlueprint,
  refs: readonly StageSelectionRef[],
  mode: AlignMode,
): StageBlueprint {
  if (refs.length < 2) return bp;
  const group = getGroupAabb(bp, refs);
  if (!group) return bp;
  const cx = (group.minX + group.maxX) * 0.5;
  const cy = (group.minY + group.maxY) * 0.5;
  let next = bp;
  for (const ref of refs) {
    const b = getStageObjectAabb(next, ref);
    if (!b) continue;
    let dx = 0;
    let dy = 0;
    switch (mode) {
      case 'left':
        dx = group.minX - b.minX;
        break;
      case 'right':
        dx = group.maxX - b.maxX;
        break;
      case 'centerX':
        dx = cx - (b.minX + b.maxX) * 0.5;
        break;
      case 'top':
        dy = group.minY - b.minY;
        break;
      case 'bottom':
        dy = group.maxY - b.maxY;
        break;
      case 'middleY':
        dy = cy - (b.minY + b.maxY) * 0.5;
        break;
    }
    next = translateOne(next, ref, dx, dy);
  }
  return next;
}

/** Equalizes the gaps between AABBs along an axis, keeping both extreme objects fixed (>= 3 refs). */
export function distributeStageObjects(
  bp: StageBlueprint,
  refs: readonly StageSelectionRef[],
  axis: DistributeAxis,
): StageBlueprint {
  if (refs.length < 3) return bp;
  const items = refs
    .map((ref) => ({ ref, box: getStageObjectAabb(bp, ref) }))
    .filter((it): it is { ref: StageSelectionRef; box: WorldAabb } => it.box !== null);
  if (items.length < 3) return bp;
  const lo = (b: WorldAabb): number => (axis === 'horizontal' ? b.minX : b.minY);
  const hi = (b: WorldAabb): number => (axis === 'horizontal' ? b.maxX : b.maxY);
  items.sort((a, b) => (lo(a.box) + hi(a.box)) - (lo(b.box) + hi(b.box)));
  const first = items[0] as { box: WorldAabb };
  const last = items[items.length - 1] as { box: WorldAabb };
  const span = hi(last.box) - lo(first.box);
  let sizes = 0;
  for (const it of items) sizes += hi(it.box) - lo(it.box);
  const gap = (span - sizes) / (items.length - 1);
  let cursor = lo(first.box);
  let next = bp;
  for (let i = 0; i < items.length; i++) {
    const it = items[i] as { ref: StageSelectionRef; box: WorldAabb };
    const size = hi(it.box) - lo(it.box);
    if (i > 0 && i < items.length - 1) {
      const delta = cursor - lo(it.box);
      next =
        axis === 'horizontal'
          ? translateOne(next, it.ref, delta, 0)
          : translateOne(next, it.ref, 0, delta);
    }
    cursor += size + gap;
  }
  return next;
}

/**
 * Writes an X-mirrored version of `src` (about vertical axis `x = axisX`) onto `target`'s slot.
 * Mirror rules: polygon points reflected + winding reversed; spinner/sawblade spin inverted;
 * piston/sawblade/closing-wall `axisX` negated; conveyor/boost/wind `dirX` negated (+ canonicalized);
 * laser `angle → π − angle`; gates `angle → −angle`; spawn zone `[minX,maxX]` reflected.
 * Schedule fields are carried over untouched (the target already copied them).
 */
function writeMirroredObject(
  bp: StageBlueprint,
  src: StageSelectionRef,
  target: StageSelectionRef,
  axisX: number,
): StageBlueprint {
  const mx = (x: number): number => r2(2 * axisX - x);
  const next = cloneStageBlueprint(bp);
  const replaceIn = <T extends { id: number }>(list: readonly T[], make: (s: T) => T): T[] => {
    const s = list.find((o) => o.id === src.id);
    if (!s) return [...list];
    return list.map((o) => (o.id === target.id ? { ...make(s), id: target.id } : o));
  };
  switch (src.kind) {
    case 'wall':
    case 'ramp':
    case 'bumper':
      return {
        ...next,
        staticObstacles: replaceIn(next.staticObstacles, (s) => ({
          ...s,
          points: s.points.map((p) => ({ x: mx(p.x), y: p.y })).reverse(),
        })),
      };
    case 'spinner':
      return {
        ...next,
        spinners: replaceIn(next.spinners, (s) => ({
          ...s,
          centerX: mx(s.centerX),
          omega: cleanZero(-s.omega),
          phase: wrapAngle(Math.PI - s.phase),
        })),
      };
    case 'piston':
      return {
        ...next,
        pistons: replaceIn(next.pistons, (s) => ({
          ...s,
          originX: mx(s.originX),
          axisX: cleanZero(-s.axisX),
        })),
      };
    case 'conveyorBelt':
      return {
        ...next,
        conveyorBelts: replaceIn(next.conveyorBelts, (s) => {
          const canon = canonicalizeConveyorOrientation(-s.dirX, s.dirY, s.speed);
          return {
            ...s,
            x: mx(s.x),
            dirX: canon.dirX,
            dirY: canon.dirY,
            angle: canon.angle,
            speed: canon.speed,
          };
        }),
      };
    case 'boostPad':
      return {
        ...next,
        boostPads: replaceIn(next.boostPads, (s) => ({
          ...s,
          x: mx(s.x),
          dirX: cleanZero(-s.dirX),
          angle: cleanZero(Math.atan2(s.dirY, -s.dirX)),
        })),
      };
    case 'sawblade':
      return {
        ...next,
        sawblades: replaceIn(next.sawblades, (s) => ({
          ...s,
          originX: mx(s.originX),
          axisX: cleanZero(-s.axisX),
          spinRadPerSec: cleanZero(-s.spinRadPerSec),
        })),
      };
    case 'windZone':
      return {
        ...next,
        windZones: replaceIn(next.windZones, (s) => ({
          ...s,
          x: mx(s.x),
          dirX: cleanZero(-s.dirX),
          angle: cleanZero(Math.atan2(s.dirY, -s.dirX)),
        })),
      };
    case 'closingWall':
      return {
        ...next,
        closingWalls: replaceIn(next.closingWalls, (s) => ({
          ...s,
          originX: mx(s.originX),
          axisX: cleanZero(-s.axisX),
        })),
      };
    case 'lavaZone':
      return { ...next, lavaZones: replaceIn(next.lavaZones ?? [], (s) => ({ ...s, x: mx(s.x) })) };
    case 'blackHole':
      return {
        ...next,
        blackHoles: replaceIn(next.blackHoles ?? [], (s) => ({ ...s, centerX: mx(s.centerX) })),
      };
    case 'laserBeam':
      return {
        ...next,
        laserBeams: replaceIn(next.laserBeams ?? [], (s) => ({
          ...s,
          originX: mx(s.originX),
          angle: wrapAngle(Math.PI - s.angle),
        })),
      };
    case 'suddenDeathGate':
      return {
        ...next,
        suddenDeathGates: replaceIn(next.suddenDeathGates ?? [], (s) => ({
          ...s,
          x: mx(s.x),
          angle: cleanZero(-s.angle),
        })),
      };
    case 'finishGate':
      return {
        ...next,
        finishGates: replaceIn(next.finishGates, (s) => ({ ...s, x: mx(s.x), angle: cleanZero(-s.angle) })),
      };
    case 'spawnZone': {
      const s = next.spawnZones[src.id - 1];
      const ti = target.id - 1;
      if (!s || !next.spawnZones[ti]) return next;
      const list = [...next.spawnZones];
      list[ti] = { ...s, minX: mx(s.maxX), maxX: mx(s.minX) };
      return { ...next, spawnZones: list };
    }
  }
}

/** Geometry center X used to decide whether an object already lies on the mirror axis. */
function centerX(bp: StageBlueprint, ref: StageSelectionRef): number | null {
  return getStageObjectGeometry(bp, ref)?.x ?? null;
}

/**
 * Creates an X-mirrored counterpart of `ref` about `x = axisX` (defaults to the arena center).
 * Returns `mirror: null` when the object sits on the axis or the kind's pool limit is reached.
 */
export function mirrorStageObjectX(
  bp: StageBlueprint,
  ref: StageSelectionRef,
  axisX: number = bp.width * 0.5,
): { readonly blueprint: StageBlueprint; readonly mirror: StageSelectionRef | null } {
  const cx = centerX(bp, ref);
  if (cx === null || Math.abs(cx - axisX) < MIRROR_AXIS_EPSILON_M) return { blueprint: bp, mirror: null };
  const dup = duplicateStageObject(bp, ref, 0);
  if (!dup.selected || sameRef(dup.selected, ref)) return { blueprint: bp, mirror: null };
  return { blueprint: writeMirroredObject(dup.blueprint, ref, dup.selected, axisX), mirror: dup.selected };
}

/** Mirrors every ref; returns originals + their new counterparts as the selection. */
export function mirrorStageObjectsX(
  bp: StageBlueprint,
  refs: readonly StageSelectionRef[],
  axisX: number = bp.width * 0.5,
): BatchMutationResult {
  let next = bp;
  const selection: StageSelectionRef[] = [...refs];
  for (const ref of refs) {
    const res = mirrorStageObjectX(next, ref, axisX);
    next = res.blueprint;
    if (res.mirror) selection.push(res.mirror);
  }
  return { blueprint: next, selection };
}

/** Palette placement that optionally also creates the X-mirrored counterpart. */
export function addStageObjectWithMirror(
  bp: StageBlueprint,
  kind: StageObjectKind,
  x: number,
  y: number,
  snapStepM: EditorSnapStep,
  mirrorEnabled: boolean,
): { readonly blueprint: StageBlueprint; readonly selected: StageSelectionRef | null; readonly selection: StageSelectionRef[] } {
  const res = addStageObject(bp, kind, x, y, snapStepM);
  if (!mirrorEnabled || !res.selected) {
    return { blueprint: res.blueprint, selected: res.selected, selection: res.selected ? [res.selected] : [] };
  }
  const m = mirrorStageObjectX(res.blueprint, res.selected);
  return {
    blueprint: m.blueprint,
    selected: res.selected,
    selection: m.mirror ? [res.selected, m.mirror] : [res.selected],
  };
}
