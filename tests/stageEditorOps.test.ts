import { describe, expect, it } from 'vitest';
import {
  addStageObject,
  buildEditorPreviewView,
  clearStageObjects,
  createStarterStageBlueprint,
  deleteStageObject,
  duplicateStageObject,
  getStageObjectGeometry,
  hitTestStageObjects,
  listStageObjects,
  moveStageObject,
  resizeArenaBounds,
  resizeStageObject,
  rotateStageObject,
  snapValue,
  updateStageObject,
  type StageObjectKind,
  type StageSelectionRef,
} from '../src/editor/stageEditorOps';
import {
  deserializeStageBlueprint,
  sanitizeStageBlueprint,
  serializeStageBlueprint,
} from '../src/obstacles/StageBlueprint';
import { EDITOR_HISTORY_CAP, useStageEditorStore } from '../src/store/stageEditorStore';

const ALL_12_KINDS: readonly StageObjectKind[] = [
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
  'spawnZone',
  'finishGate',
];

describe('Stage Editor Phase C: stageEditorOps & stageEditorStore', () => {
  it('builds valid horizontal & vertical starter blueprints that round-trip cleanly', () => {
    for (const ori of ['horizontal', 'vertical'] as const) {
      const bp = createStarterStageBlueprint(ori);
      expect(bp.orientation).toBe(ori);
      expect(bp.spawnZones.length).toBe(1);
      expect(bp.finishGates.length).toBe(1);
      expect(listStageObjects(bp).length).toBeGreaterThanOrEqual(4);

      const json = serializeStageBlueprint(bp);
      const parsed = deserializeStageBlueprint(json);
      expect(parsed.ok).toBe(true);
      if (parsed.ok) {
        expect(parsed.blueprint).toEqual(bp);
      }
    }
  });

  it('creates all 12 palette objects with unique IDs, snaps closingWall to nearest edge, and passes sanitizeStageBlueprint round-trip', () => {
    let bp = createStarterStageBlueprint('horizontal');
    const createdRefs: StageSelectionRef[] = [];

    for (let i = 0; i < ALL_12_KINDS.length; i++) {
      const kind = ALL_12_KINDS[i] as StageObjectKind;
      const x = 15 + (i % 4) * 14;
      const y = 6 + Math.floor(i / 4) * 6;
      const res = addStageObject(bp, kind, x, y, 0.5);
      expect(res.selected).not.toBeNull();
      if (res.selected) {
        createdRefs.push(res.selected);
      }
      bp = res.blueprint;
    }

    expect(createdRefs.length).toBe(12);

    // Every created non-spawnZone object has a strictly unique integer ID
    const nonSpawnIds = createdRefs.filter((r) => r.kind !== 'spawnZone').map((r) => r.id);
    expect(new Set(nonSpawnIds).size).toBe(nonSpawnIds.length);

    // Verify closingWall snaps cleanly to all 4 arena edges facing inward
    const empty = clearStageObjects(createStarterStageBlueprint('horizontal'));
    const leftWall = addStageObject(empty, 'closingWall', 2, 12, 0).blueprint.closingWalls[0];
    expect(leftWall?.axisX).toBe(1);
    expect(leftWall?.axisY).toBe(0);

    const rightWall = addStageObject(empty, 'closingWall', 78, 12, 0).blueprint.closingWalls[0];
    expect(rightWall?.axisX).toBe(-1);
    expect(rightWall?.axisY).toBe(0);

    const topWall = addStageObject(empty, 'closingWall', 40, 1, 0).blueprint.closingWalls[0];
    expect(topWall?.axisX).toBe(0);
    expect(topWall?.axisY).toBe(1);

    const botWall = addStageObject(empty, 'closingWall', 40, 23, 0).blueprint.closingWalls[0];
    expect(botWall?.axisX).toBe(0);
    expect(botWall?.axisY).toBe(-1);

    // Full blueprint survives strict sanitizeStageBlueprint without losing objects
    const sanitized = sanitizeStageBlueprint(bp);
    expect(sanitized).not.toBeNull();
    expect(listStageObjects(sanitized ?? bp).length).toBe(listStageObjects(bp).length);
  });

  it('supports move, resize, rotate (canonicalizing conveyors), duplicate, delete (min-1 spawnZone guard), clear & arena resize', () => {
    let bp = createStarterStageBlueprint('horizontal');

    // Add a Conveyor Belt and rotate it past 180 deg -> must stay canonical dirX >= 0 with negated speed
    const addedBelt = addStageObject(bp, 'conveyorBelt', 30, 12, 0);
    bp = addedBelt.blueprint;
    const beltRef = addedBelt.selected;
    expect(beltRef).not.toBeNull();
    if (!beltRef) throw new Error('expected belt selection');

    bp = moveStageObject(bp, beltRef, 33.3, 14.7, 1.0);
    const movedG = getStageObjectGeometry(bp, beltRef);
    expect(movedG?.x).toBe(33);
    expect(movedG?.y).toBe(15);

    bp = resizeStageObject(bp, beltRef, 16.4, 1.6, 0.5);
    const resizedG = getStageObjectGeometry(bp, beltRef);
    expect(resizedG?.width).toBe(16.5);
    expect(resizedG?.height).toBe(1.5);

    bp = rotateStageObject(bp, beltRef, Math.PI, 15);
    const beltObj = bp.conveyorBelts.find((b) => b.id === beltRef.id);
    expect(beltObj?.dirX).toBe(1);
    expect(beltObj?.speed).toBe(-7);

    // Duplicate & delete
    const dup = duplicateStageObject(bp, beltRef, 2.0);
    expect(dup.blueprint.conveyorBelts.length).toBe(bp.conveyorBelts.length + 1);
    expect(dup.selected?.id).not.toBe(beltRef.id);
    bp = dup.blueprint;

    if (dup.selected) {
      const del = deleteStageObject(bp, dup.selected);
      expect(del.blueprint.conveyorBelts.length).toBe(bp.conveyorBelts.length - 1);
      expect(del.selected).toBeNull();
      bp = del.blueprint;
    }

    // Deleting the sole Spawn Zone is blocked (min-1 spawnZone invariant)
    const soleSpawn: StageSelectionRef = { kind: 'spawnZone', id: 1 };
    const triedDel = deleteStageObject(bp, soleSpawn);
    expect(triedDel.blueprint.spawnZones.length).toBe(1);

    // Adding a 2nd Spawn Zone allows deleting one cleanly
    const twoSpawns = addStageObject(bp, 'spawnZone', 50, 10, 0).blueprint;
    expect(twoSpawns.spawnZones.length).toBe(2);
    const afterDelSecond = deleteStageObject(twoSpawns, { kind: 'spawnZone', id: 2 }).blueprint;
    expect(afterDelSecond.spawnZones.length).toBe(1);

    // Clear removes all obstacles/gates while keeping 1 spawnZone
    const cleared = clearStageObjects(bp);
    expect(cleared.spawnZones.length).toBe(1);
    expect(cleared.finishGates.length).toBe(0);
    expect(cleared.staticObstacles.length).toBe(0);
    expect(cleared.pistons.length).toBe(0);
    expect(cleared.conveyorBelts.length).toBe(0);

    // Resize arena bounds clamps dimensions and interior objects cleanly
    const shrunk = resizeArenaBounds(bp, 24, 16, 'vertical');
    expect(shrunk.width).toBe(24);
    expect(shrunk.height).toBe(16);
    expect(shrunk.orientation).toBe('vertical');
  });

  it('snaps values accurately and hit-tests rotated boxes, circles, and overlapping objects', () => {
    expect(snapValue(12.37, 0)).toBe(12.37);
    expect(snapValue(12.37, 0.5)).toBe(12.5);
    expect(snapValue(12.37, 1.0)).toBe(12);

    let bp = clearStageObjects(createStarterStageBlueprint('horizontal'));
    // Place a rotated 45-deg ramp centered at (30, 12)
    const rampRes = addStageObject(bp, 'ramp', 30, 12, 0);
    bp = rampRes.blueprint;
    const rampRef = rampRes.selected;
    if (!rampRef) throw new Error('expected ramp ref');
    bp = updateStageObject(bp, rampRef, { width: 10, height: 1.0, angle: Math.PI / 4 });

    // Point along 45-deg diagonal (+2.5, +2.5 from center) must hit; perpendicular point (-2.5, +2.5) must miss
    const hitOnDiag = hitTestStageObjects(bp, 32.5, 14.5, 0.3);
    expect(hitOnDiag).toEqual(rampRef);
    const missPerp = hitTestStageObjects(bp, 27.5, 14.5, 0.3);
    expect(missPerp).toBeNull();

    // Place a small Bumper inside a larger Wind Jet -> hit test selects the smaller Bumper on overlap
    const windRes = addStageObject(bp, 'windZone', 55, 12, 0);
    bp = windRes.blueprint;
    const bumperRes = addStageObject(bp, 'bumper', 55, 12, 0);
    bp = bumperRes.blueprint;
    expect(hitTestStageObjects(bp, 55, 12, 0.2)).toEqual(bumperRes.selected);
    expect(hitTestStageObjects(bp, 59, 12, 0.2)).toEqual(windRes.selected);
  });

  it('forces always-visible hazard preview states in buildEditorPreviewView (Guardrail #2) with zero WASM', () => {
    let bp = createStarterStageBlueprint('horizontal');
    bp = addStageObject(bp, 'sawblade', 30, 10, 0).blueprint;
    bp = addStageObject(bp, 'windZone', 45, 10, 0).blueprint;
    bp = addStageObject(bp, 'closingWall', 2, 12, 0).blueprint;

    const preview = buildEditorPreviewView(bp);
    expect(preview.sawblades.length).toBe(1);
    expect(preview.sawblades[0]?.state).toBe('active');
    expect(preview.windZones.length).toBe(1);
    expect(preview.windZones[0]?.deployed).toBe(true);
    expect(preview.windZones[0]?.intensity).toBe(0.85);
    expect(preview.closingWalls.length).toBe(1);
    expect(preview.closingWalls[0]?.state).toBe('warning');
    // Outer 4 enclosure walls included for visual fidelity
    expect(preview.arena.statics.length).toBe(bp.staticObstacles.length + 4);
  });

  it('enforces atomic gesture history (1 Undo per drag/slider, Shift+Drag clone undo, 50-entry cap) in stageEditorStore', () => {
    const starter = createStarterStageBlueprint('horizontal');
    useStageEditorStore.setState({
      studioMode: 'editor',
      draftBlueprint: starter,
      selectedRef: null,
      undoStack: [],
      redoStack: [],
      isCanvasDragging: false,
      gestureBaseline: null,
    });

    const store = useStageEditorStore.getState();

    // Multi-step transient drag/slider gesture collapses into exactly 1 Undo entry
    store.beginGesture(false);
    for (let w = 82; w <= 96; w += 2) {
      const cur = useStageEditorStore.getState().draftBlueprint;
      useStageEditorStore.getState().updateDraftTransient(resizeArenaBounds(cur, w, cur.height));
    }
    useStageEditorStore.getState().commitGesture();

    expect(useStageEditorStore.getState().draftBlueprint.width).toBe(96);
    expect(useStageEditorStore.getState().undoStack.length).toBe(1);
    expect(useStageEditorStore.getState().redoStack.length).toBe(0);

    // Undo restores exact pre-gesture width (80); Redo restores 96
    useStageEditorStore.getState().undo();
    expect(useStageEditorStore.getState().draftBlueprint.width).toBe(80);
    expect(useStageEditorStore.getState().redoStack.length).toBe(1);

    useStageEditorStore.getState().redo();
    expect(useStageEditorStore.getState().draftBlueprint.width).toBe(96);

    // Atomic Shift+Drag clone simulation: beginGesture -> duplicate -> move -> commit -> 1 Undo removes clone
    const curBp = useStageEditorStore.getState().draftBlueprint;
    const origCount = curBp.pistons.length;
    const pistonRef: StageSelectionRef = { kind: 'piston', id: curBp.pistons[0]?.id ?? 3 };
    useStageEditorStore.getState().beginGesture(true);
    const dup = duplicateStageObject(curBp, pistonRef, 0);
    const cloneRef = dup.selected ?? pistonRef;
    useStageEditorStore.getState().updateDraftTransient(dup.blueprint, cloneRef);
    const movedClone = moveStageObject(dup.blueprint, cloneRef, 55, 6, 1.0);
    useStageEditorStore.getState().updateDraftTransient(movedClone, cloneRef);
    useStageEditorStore.getState().commitGesture();

    expect(useStageEditorStore.getState().draftBlueprint.pistons.length).toBe(origCount + 1);
    useStageEditorStore.getState().undo();
    expect(useStageEditorStore.getState().draftBlueprint.pistons.length).toBe(origCount);

    // Cancel gesture restores baseline with zero Undo entries added
    const undoBeforeCancel = useStageEditorStore.getState().undoStack.length;
    useStageEditorStore.getState().beginGesture(true);
    const tmp = resizeArenaBounds(useStageEditorStore.getState().draftBlueprint, 120, 40);
    useStageEditorStore.getState().updateDraftTransient(tmp);
    useStageEditorStore.getState().cancelGesture();
    expect(useStageEditorStore.getState().draftBlueprint.width).toBe(96);
    expect(useStageEditorStore.getState().undoStack.length).toBe(undoBeforeCancel);

    // Undo stack cap strictly bounded to EDITOR_HISTORY_CAP (50)
    for (let i = 0; i < EDITOR_HISTORY_CAP + 12; i++) {
      const b = useStageEditorStore.getState().draftBlueprint;
      useStageEditorStore.getState().applyEdit(resizeArenaBounds(b, 40 + (i % 40) * 2, b.height));
    }
    expect(useStageEditorStore.getState().undoStack.length).toBeLessThanOrEqual(EDITOR_HISTORY_CAP);
  });

  it('snaps crusher piston anvilPos to the first solid surface below the head, with floor fallback', () => {
    const base = createStarterStageBlueprint('horizontal');
    const platform = {
      id: 900,
      kind: 'wall' as const,
      points: [
        { x: 6, y: 15.4 },
        { x: 14, y: 15.4 },
        { x: 14, y: 16.6 },
        { x: 6, y: 16.6 },
      ],
    };

    // Crusher placed above the platform: anvil sits on the platform's top face, never the floor
    const withPlatform = { ...base, pistons: [], staticObstacles: [platform], conveyorBelts: [] };
    const added = addStageObject(withPlatform, 'piston', 10, 4, 0);
    expect(added.selected).not.toBeNull();
    const piston = added.blueprint.pistons[0];
    expect(piston).toBeDefined();
    if (!piston) return;
    expect(piston.anvilPos).toBe(15.4); // platform top face (previously always the floor: 24)
    expect(piston.travel).toBe(10); // clamped so the ram stops exactly at the anvil (15.4 - 4 - 1.4)
    expect(piston.anvilY).toBe(piston.anvilPos);

    // Moving the crusher off the platform restores the arena-floor anvil via the update path
    const moved = updateStageObject(added.blueprint, added.selected as StageSelectionRef, { x: 30 });
    expect(moved.pistons[0]?.anvilPos).toBe(24);

    // Without any solid below the head, the anvil falls back to the arena boundary (floor)
    const bare = { ...base, pistons: [], conveyorBelts: [] };
    const addedBare = addStageObject(bare, 'piston', 30, 4, 0);
    expect(addedBare.blueprint.pistons[0]?.anvilPos).toBe(24);
    expect(addedBare.blueprint.pistons[0]?.travel).toBe(16); // unclamped when the anvil is the floor
  });
});
