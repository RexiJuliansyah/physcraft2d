import { describe, expect, it } from 'vitest';
import {
  addStageObject,
  createStarterStageBlueprint,
  getStageObjectGeometry,
  getStageObjectSchedule,
  resizeStageObject,
  rotateStageObject,
  type StageObjectKind,
  type StageSelectionRef,
} from '../src/editor/stageEditorOps';
import {
  addStageObjectWithMirror,
  alignStageObjects,
  commonScheduleValue,
  deleteStageObjects,
  distributeStageObjects,
  duplicateStageObjects,
  findMirrorCounterpart,
  findMirrorCounterpartX,
  getStageObjectAabb,
  mirrorSelectedStageObjects,
  mirrorStageObjectAxis,
  mirrorStageObjectX,
  moveStageObjects,
  refsInRect,
  syncMirroredCounterpart,
  syncMirroredCounterpartX,
  updateStageObjectsSchedule,
} from '../src/editor/stageEditorBatchOps';
import { sanitizeStageBlueprint, type StageBlueprint } from '../src/obstacles/StageBlueprint';
import { useStageEditorStore } from '../src/store/stageEditorStore';

const ALL_KINDS: readonly StageObjectKind[] = [
  'wall',
  'ramp',
  'bumper',
  'spinner',
  'piston',
  'conveyorBelt',
  'boostPad',
  'sawblade',
  'windZone',
  'closingWall',
  'lavaZone',
  'blackHole',
  'laserBeam',
  'suddenDeathGate',
  'spawnZone',
  'finishGate',
];

function place(bp: StageBlueprint, kind: StageObjectKind, x: number, y: number) {
  const res = addStageObject(bp, kind, x, y, 0);
  expect(res.selected).not.toBeNull();
  return { bp: res.blueprint, ref: res.selected as StageSelectionRef };
}

function rawWithoutId(bp: StageBlueprint, ref: StageSelectionRef): string {
  const raw = getStageObjectSchedule(bp, ref) as Record<string, unknown> | null;
  expect(raw).not.toBeNull();
  const { id: _id, ...rest } = raw as Record<string, unknown>;
  void _id;
  return JSON.stringify(rest, (_k, v: unknown) =>
    typeof v === 'number' ? Math.round(v * 100) / 100 + 0 : v,
  );
}

describe('stageEditorBatchOps — group move', () => {
  it('moves every ref by the same delta and keeps relative spacing', () => {
    let bp = createStarterStageBlueprint('horizontal');
    const a = place(bp, 'bumper', 10, 10);
    bp = a.bp;
    const b = place(bp, 'spinner', 16, 14);
    bp = b.bp;
    const ga = getStageObjectGeometry(bp, a.ref)!;
    const gb = getStageObjectGeometry(bp, b.ref)!;
    const moved = moveStageObjects(bp, [a.ref, b.ref], 3, -2, 0, a.ref);
    const ma = getStageObjectGeometry(moved, a.ref)!;
    const mb = getStageObjectGeometry(moved, b.ref)!;
    expect(ma.x - ga.x).toBeCloseTo(3, 1);
    expect(ma.y - ga.y).toBeCloseTo(-2, 1);
    expect(mb.x - ma.x).toBeCloseTo(gb.x - ga.x, 1);
    expect(mb.y - ma.y).toBeCloseTo(gb.y - ga.y, 1);
  });

  it('clamps the group delta at the arena walls without squashing spacing', () => {
    let bp = createStarterStageBlueprint('horizontal');
    const a = place(bp, 'bumper', 10, 10);
    bp = a.bp;
    const b = place(bp, 'bumper', 14, 10);
    bp = b.bp;
    const gap0 = getStageObjectGeometry(bp, b.ref)!.x - getStageObjectGeometry(bp, a.ref)!.x;
    const moved = moveStageObjects(bp, [a.ref, b.ref], -500, 0);
    const gap1 =
      getStageObjectGeometry(moved, b.ref)!.x - getStageObjectGeometry(moved, a.ref)!.x;
    expect(gap1).toBeCloseTo(gap0, 1);
    expect(getStageObjectAabb(moved, a.ref)!.minX).toBeGreaterThanOrEqual(-0.01);
  });
});

describe('stageEditorBatchOps — align & distribute', () => {
  it('aligns left edges and vertical centers', () => {
    let bp = createStarterStageBlueprint('horizontal');
    const refs: StageSelectionRef[] = [];
    for (const [x, y] of [
      [8, 8],
      [14, 12],
      [20, 16],
    ] as const) {
      const p = place(bp, 'bumper', x, y);
      bp = p.bp;
      refs.push(p.ref);
    }
    const left = alignStageObjects(bp, refs, 'left');
    const minXs = refs.map((r) => getStageObjectAabb(left, r)!.minX);
    for (const v of minXs) expect(v).toBeCloseTo(minXs[0] as number, 1);
    const mid = alignStageObjects(bp, refs, 'middleY');
    const cys = refs.map((r) => {
      const b = getStageObjectAabb(mid, r)!;
      return (b.minY + b.maxY) / 2;
    });
    for (const v of cys) expect(v).toBeCloseTo(cys[0] as number, 1);
  });

  it('distributes horizontal gaps evenly with fixed extremes', () => {
    let bp = createStarterStageBlueprint('horizontal');
    const refs: StageSelectionRef[] = [];
    for (const x of [6, 9, 30]) {
      const p = place(bp, 'bumper', x, 12);
      bp = p.bp;
      refs.push(p.ref);
    }
    const out = distributeStageObjects(bp, refs, 'horizontal');
    const xs = refs.map((r) => getStageObjectGeometry(out, r)!.x);
    expect(xs[0]).toBeCloseTo(getStageObjectGeometry(bp, refs[0]!)!.x, 2);
    expect(xs[2]).toBeCloseTo(getStageObjectGeometry(bp, refs[2]!)!.x, 2);
    expect((xs[1] as number) - (xs[0] as number)).toBeCloseTo((xs[2] as number) - (xs[1] as number), 1);
  });
});

describe('stageEditorBatchOps — batch duplicate / delete / schedule', () => {
  it('duplicates and deletes many objects in one op, keeping the last spawn zone', () => {
    let bp = createStarterStageBlueprint('horizontal');
    const a = place(bp, 'ramp', 10, 10);
    bp = a.bp;
    const b = place(bp, 'spinner', 18, 12);
    bp = b.bp;
    const dup = duplicateStageObjects(bp, [a.ref, b.ref]);
    expect(dup.selection).toHaveLength(2);
    expect(dup.blueprint.spinners.length).toBe(bp.spinners.length + 1);
    const spawnRefs = dup.blueprint.spawnZones.map((_, i) => ({ kind: 'spawnZone' as const, id: i + 1 }));
    const del = deleteStageObjects(dup.blueprint, [...dup.selection, ...spawnRefs]);
    expect(del.spinners.length).toBe(bp.spinners.length);
    expect(del.spawnZones.length).toBeGreaterThanOrEqual(1);
  });

  it('applies schedule patches to every ref and reports mixed values', () => {
    let bp = createStarterStageBlueprint('horizontal');
    const a = place(bp, 'ramp', 10, 10);
    bp = a.bp;
    const b = place(bp, 'sawblade', 18, 12);
    bp = b.bp;
    const refs = [a.ref, b.ref];
    const out = updateStageObjectsSchedule(bp, refs, { appearAtSec: 15, disappearAtSec: 40 });
    expect(getStageObjectSchedule(out, a.ref)?.appearAtSec).toBe(15);
    expect(getStageObjectSchedule(out, b.ref)?.disappearAtSec).toBe(40);
    expect(commonScheduleValue(out, refs, 'appearAtSec', 0)).toBe(15);
    const mixed = updateStageObjectsSchedule(out, [a.ref], { appearAtSec: 5 });
    expect(commonScheduleValue(mixed, refs, 'appearAtSec', 0)).toBe('mixed');
  });
});

describe('stageEditorBatchOps — mirror X', () => {
  it.each(ALL_KINDS)('mirroring %s twice restores the original and stays sanitizable', (kind) => {
    const base = createStarterStageBlueprint('horizontal');
    // Closing walls auto-snap to the nearest arena edge — place near the left wall
    const px = kind === 'closingWall' ? base.width * 0.05 : base.width * 0.27;
    const p = place(base, kind, px, base.height * 0.55);
    const once = mirrorStageObjectX(p.bp, p.ref);
    expect(once.mirror).not.toBeNull();
    const g0 = getStageObjectGeometry(once.blueprint, p.ref)!;
    const g1 = getStageObjectGeometry(once.blueprint, once.mirror!)!;
    expect(g0.x + g1.x).toBeCloseTo(base.width, 1);
    expect(g1.y).toBeCloseTo(g0.y, 1);
    expect(sanitizeStageBlueprint(once.blueprint)).not.toBeNull();

    const twice = mirrorStageObjectX(once.blueprint, once.mirror!);
    expect(twice.mirror).not.toBeNull();
    expect(rawWithoutId(twice.blueprint, twice.mirror!)).toBe(rawWithoutId(p.bp, p.ref));
  });

  it('inverts directional fields (ramp winding, spinner spin, conveyor & wind direction)', () => {
    let bp = createStarterStageBlueprint('horizontal');
    const sp = place(bp, 'spinner', 10, 10);
    bp = sp.bp;
    const m = mirrorStageObjectX(bp, sp.ref);
    const a = bp.spinners.find((s) => s.id === sp.ref.id)!;
    const b = m.blueprint.spinners.find((s) => s.id === m.mirror!.id)!;
    expect(b.omega).toBeCloseTo(-a.omega, 6);

    const wz = place(bp, 'windZone', 10, 10);
    const mw = mirrorStageObjectX(wz.bp, wz.ref);
    const wa = wz.bp.windZones.find((s) => s.id === wz.ref.id)!;
    const wb = mw.blueprint.windZones.find((s) => s.id === mw.mirror!.id)!;
    expect(wb.dirX).toBeCloseTo(-wa.dirX, 6);
    expect(wb.dirY).toBeCloseTo(wa.dirY, 6);

    const cb = place(bp, 'conveyorBelt', 10, 10);
    const mc = mirrorStageObjectX(cb.bp, cb.ref);
    const ca = cb.bp.conveyorBelts.find((s) => s.id === cb.ref.id)!;
    const cbm = mc.blueprint.conveyorBelts.find((s) => s.id === mc.mirror!.id)!;
    // Flow vector (dir * speed) mirrors across X
    expect(cbm.dirX * cbm.speed).toBeCloseTo(-ca.dirX * ca.speed, 4);
    expect(cbm.dirY * cbm.speed).toBeCloseTo(ca.dirY * ca.speed, 4);
  });

  it('skips objects sitting on the mirror axis', () => {
    const base = createStarterStageBlueprint('horizontal');
    const p = place(base, 'bumper', base.width / 2, 10);
    const m = mirrorStageObjectX(p.bp, p.ref);
    expect(m.mirror).toBeNull();
  });

  it('addStageObjectWithMirror returns both refs as selection', () => {
    const base = createStarterStageBlueprint('horizontal');
    const res = addStageObjectWithMirror(base, 'ramp', 8, 10, 0, true);
    expect(res.selection).toHaveLength(2);
  });
});

describe('stageEditorBatchOps — live mirror pair sync', () => {
  const degToRad = (deg: number): number => (deg * Math.PI) / 180;

  function makeRampPair() {
    const base = createStarterStageBlueprint('horizontal');
    const res = addStageObjectWithMirror(base, 'ramp', 8, 10, 0, true);
    expect(res.selection).toHaveLength(2);
    const [source, mirror] = res.selection as [StageSelectionRef, StageSelectionRef];
    return { base, bp: res.blueprint, source, mirror };
  }

  it('locates the counterpart of a mirrored ramp in both directions', () => {
    const { bp, source, mirror } = makeRampPair();
    expect(findMirrorCounterpartX(bp, source)).toEqual(mirror);
    expect(findMirrorCounterpartX(bp, mirror)).toEqual(source);
  });

  it('keeps the mirror ramp symmetric after rotating the source', () => {
    const { base, bp, source, mirror } = makeRampPair();
    const rotated = rotateStageObject(bp, source, degToRad(20), 0);
    const synced = syncMirroredCounterpartX(bp, rotated, source);
    const a = getStageObjectAabb(synced, source)!;
    const b = getStageObjectAabb(synced, mirror)!;
    expect(b.minX).toBeCloseTo(2 * (base.width / 2) - a.maxX, 1);
    expect(b.maxX).toBeCloseTo(2 * (base.width / 2) - a.minX, 1);
    expect(b.minY).toBeCloseTo(a.minY, 4);
    expect(b.maxY).toBeCloseTo(a.maxY, 4);
  });

  it('keeps the mirror ramp symmetric after resizing the source', () => {
    const { base, bp, source, mirror } = makeRampPair();
    const resized = resizeStageObject(bp, source, 6.5, 2.5, 0);
    const synced = syncMirroredCounterpartX(bp, resized, source);
    const ga = getStageObjectGeometry(synced, source)!;
    const gb = getStageObjectGeometry(synced, mirror)!;
    expect(gb.width).toBeCloseTo(ga.width, 4);
    expect(gb.height).toBeCloseTo(ga.height, 4);
    expect(gb.x).toBeCloseTo(2 * (base.width / 2) - ga.x, 1);
    expect(gb.y).toBeCloseTo(ga.y, 6);
  });

  it('keeps the mirror ramp symmetric after moving only the source', () => {
    const { base, bp, source, mirror } = makeRampPair();
    const moved = moveStageObjects(bp, [source], 3, 2, 0, source);
    const synced = syncMirroredCounterpartX(bp, moved, source);
    const ga = getStageObjectGeometry(synced, source)!;
    const gb = getStageObjectGeometry(synced, mirror)!;
    expect(gb.x).toBeCloseTo(2 * (base.width / 2) - ga.x, 1);
    expect(gb.y).toBeCloseTo(ga.y, 6);
  });
});

describe('stageEditorBatchOps — mirror Y axis', () => {
  const degToRad = (deg: number): number => (deg * Math.PI) / 180;

  it('reflects Y across the horizontal centerline and keeps X unchanged', () => {
    const base = createStarterStageBlueprint('horizontal');
    const p = place(base, 'ramp', 9, base.height * 0.25);
    const m = mirrorStageObjectAxis(p.bp, p.ref, 'y');
    expect(m.mirror).not.toBeNull();
    const g0 = getStageObjectGeometry(m.blueprint, p.ref)!;
    const g1 = getStageObjectGeometry(m.blueprint, m.mirror!)!;
    expect(g1.x).toBeCloseTo(g0.x, 4);
    expect(g0.y + g1.y).toBeCloseTo(base.height, 1);
  });

  it('addStageObjectWithMirror honours the Y axis for the new counterpart', () => {
    const base = createStarterStageBlueprint('horizontal');
    const res = addStageObjectWithMirror(base, 'bumper', 12, 6, 0, true, 'y');
    expect(res.selection).toHaveLength(2);
    const [source, mirror] = res.selection as [StageSelectionRef, StageSelectionRef];
    const g0 = getStageObjectGeometry(res.blueprint, source)!;
    const g1 = getStageObjectGeometry(res.blueprint, mirror)!;
    expect(g1.x).toBeCloseTo(g0.x, 4);
    expect(g1.y).toBeCloseTo(base.height - g0.y, 1);
  });

  it('keeps a Y-mirrored pair symmetric after rotating the source', () => {
    const base = createStarterStageBlueprint('horizontal');
    const res = addStageObjectWithMirror(base, 'ramp', 8, 6, 0, true, 'y');
    const [source, mirror] = res.selection as [StageSelectionRef, StageSelectionRef];
    const rotated = rotateStageObject(res.blueprint, source, degToRad(25), 0);
    const synced = syncMirroredCounterpart(res.blueprint, rotated, source, 'y');
    const a = getStageObjectAabb(synced, source)!;
    const b = getStageObjectAabb(synced, mirror)!;
    expect(b.minY).toBeCloseTo(2 * (base.height / 2) - a.maxY, 1);
    expect(b.maxY).toBeCloseTo(2 * (base.height / 2) - a.minY, 1);
    expect(b.minX).toBeCloseTo(a.minX, 3);
    expect(b.maxX).toBeCloseTo(a.maxX, 3);
  });

  it('findMirrorCounterpart locates the pair about the requested axis only', () => {
    const base = createStarterStageBlueprint('horizontal');
    const res = addStageObjectWithMirror(base, 'bumper', 12, 6, 0, true, 'y');
    const [source, mirror] = res.selection as [StageSelectionRef, StageSelectionRef];
    expect(findMirrorCounterpart(res.blueprint, source, 'y')).toEqual(mirror);
    // Across X there is no counterpart (the object's X-mirror slot is empty).
    expect(findMirrorCounterpart(res.blueprint, source, 'x')).toBeNull();
  });
});

describe('stageEditorBatchOps — mirror selected objects', () => {
  it('creates mirrored counterparts for every selected object', () => {
    let bp = createStarterStageBlueprint('horizontal');
    const a = place(bp, 'bumper', 8, 8);
    bp = a.bp;
    const b = place(bp, 'ramp', 11, 12);
    bp = b.bp;
    const res = mirrorSelectedStageObjects(bp, [a.ref, b.ref], 'x');
    expect(res.selection).toHaveLength(4);
    const aMirror = findMirrorCounterpart(res.blueprint, a.ref, 'x');
    const bMirror = findMirrorCounterpart(res.blueprint, b.ref, 'x');
    expect(aMirror).not.toBeNull();
    expect(bMirror).not.toBeNull();
  });

  it('is idempotent: pressing Mirror again does not duplicate an existing pair', () => {
    const base = createStarterStageBlueprint('horizontal');
    const mk = addStageObjectWithMirror(base, 'bumper', 8, 8, 0, true, 'x');
    const [source, mirror] = mk.selection as [StageSelectionRef, StageSelectionRef];
    const res = mirrorSelectedStageObjects(mk.blueprint, [source, mirror], 'x');
    // No new objects were added — both already have counterparts on the X axis.
    expect(res.selection).toHaveLength(2);
    expect(res.blueprint.staticObstacles).toHaveLength(mk.blueprint.staticObstacles.length);
  });
});

describe('stageEditorBatchOps — marquee & store selection', () => {
  it('refsInRect finds objects intersecting the box', () => {
    let bp = createStarterStageBlueprint('horizontal');
    const a = place(bp, 'bumper', 10, 10);
    bp = a.bp;
    const b = place(bp, 'bumper', 30, 20);
    bp = b.bp;
    const hits = refsInRect(bp, { minX: 8, minY: 8, maxX: 12, maxY: 12 });
    expect(hits.some((r) => r.kind === a.ref.kind && r.id === a.ref.id)).toBe(true);
    expect(hits.some((r) => r.kind === b.ref.kind && r.id === b.ref.id)).toBe(false);
  });

  it('store toggles multi-selection and clears it on undo', () => {
    const s = useStageEditorStore.getState();
    const r1: StageSelectionRef = { kind: 'spinner', id: 101 };
    const r2: StageSelectionRef = { kind: 'ramp', id: 102 };
    s.setSelectedRef(r1);
    useStageEditorStore.getState().toggleSelectedRef(r2);
    expect(useStageEditorStore.getState().selectedRefs).toHaveLength(2);
    expect(useStageEditorStore.getState().selectedRef).toEqual(r2);
    useStageEditorStore.getState().toggleSelectedRef(r2);
    expect(useStageEditorStore.getState().selectedRefs).toEqual([r1]);
    expect(useStageEditorStore.getState().selectedRef).toEqual(r1);
    const draft = useStageEditorStore.getState().draftBlueprint;
    useStageEditorStore.getState().applyEdit({ ...draft, name: 'multi-test' }, [r1, r2]);
    expect(useStageEditorStore.getState().selectedRefs).toHaveLength(2);
    useStageEditorStore.getState().undo();
    expect(useStageEditorStore.getState().selectedRefs).toHaveLength(0);
  });
});
