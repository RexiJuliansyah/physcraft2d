import { create } from 'zustand';
import { clamp } from '../engine/constants';
import {
  createStarterStageBlueprint,
  type EditorSnapStep,
  type StageSelectionRef,
} from '../editor/stageEditorOps';
import {
  cloneStageBlueprint,
  deserializeStageBlueprint,
  serializeStageBlueprint,
  type StageBlueprint,
} from '../obstacles/StageBlueprint';
import type { MirrorAxis } from '../editor/stageEditorBatchOps';

export type StudioMode = 'simulate' | 'editor';

export const STAGE_EDITOR_DRAFT_STORAGE_KEY = 'physcraft.stageEditor.draft.v1';
export const EDITOR_HISTORY_CAP = 50;
export const EDITOR_ZOOM_MIN = 0.25;
export const EDITOR_ZOOM_MAX = 3.0;

/** A single primary ref, a multi-selection list (first item = primary), or null to clear. */
export type EditorSelectionInput = StageSelectionRef | readonly StageSelectionRef[] | null;

/** Upper bound of the Edit-Mode Preview Time slider (seconds). */
export const PREVIEW_TIME_MIN_MAX_SEC = 120;

function resolveSelection(input: EditorSelectionInput): {
  selectedRef: StageSelectionRef | null;
  selectedRefs: StageSelectionRef[];
} {
  if (input === null) return { selectedRef: null, selectedRefs: [] };
  if (Array.isArray(input)) {
    const list = dedupeRefs(input as readonly StageSelectionRef[]);
    return { selectedRef: list[0] ?? null, selectedRefs: list };
  }
  const ref = input as StageSelectionRef;
  return { selectedRef: ref, selectedRefs: [ref] };
}

function dedupeRefs(list: readonly StageSelectionRef[]): StageSelectionRef[] {
  const seen = new Set<string>();
  const out: StageSelectionRef[] = [];
  for (const r of list) {
    const k = `${r.kind}:${r.id}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(r);
  }
  return out;
}

export interface EditorCursorPos {
  readonly x: number;
  readonly y: number;
}

function loadPersistedDraftBlueprint(): StageBlueprint {
  if (typeof window === 'undefined') {
    return createStarterStageBlueprint('horizontal');
  }
  try {
    const raw = window.localStorage.getItem(STAGE_EDITOR_DRAFT_STORAGE_KEY);
    if (raw) {
      const parsed = deserializeStageBlueprint(raw);
      if (parsed.ok) return parsed.blueprint;
    }
  } catch {
    // Ignore storage access errors (private browsing / restricted storage)
  }
  return createStarterStageBlueprint('horizontal');
}

function savePersistedDraftBlueprint(bp: StageBlueprint): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STAGE_EDITOR_DRAFT_STORAGE_KEY, serializeStageBlueprint(bp));
  } catch {
    // Ignore quota or private-mode errors
  }
}

function blueprintsEqual(a: StageBlueprint, b: StageBlueprint): boolean {
  if (a === b) return true;
  return JSON.stringify(a) === JSON.stringify(b);
}

export interface StageEditorState {
  studioMode: StudioMode;
  draftBlueprint: StageBlueprint;
  /** Primary selection (drives the single-object Inspector & transform gizmo). */
  selectedRef: StageSelectionRef | null;
  /** Full multi-selection (always contains selectedRef when non-null). */
  selectedRefs: StageSelectionRef[];
  /** Live mirror / symmetry mode about the arena center axis. */
  mirrorEnabled: boolean;
  /** Active reflection axis: `x` = vertical centerline, `y` = horizontal centerline. */
  mirrorAxis: MirrorAxis;
  /** Quick Test-Drop mode: canvas clicks spawn isolated sandbox marbles instead of selecting. */
  testDropActive: boolean;
  /** Edit-Mode schedule preview time in seconds (null = show every object fully active). */
  previewTimeSec: number | null;
  snapStepM: EditorSnapStep;
  gridEnabled: boolean;
  /** Canvas-pixels per world-pixel zoom in Editor mode (clamped 0.25–3.0). */
  editorZoom: number;
  /** World-pixel X center in Editor mode. */
  editorPanX: number;
  /** World-pixel Y center in Editor mode. */
  editorPanY: number;
  undoStack: StageBlueprint[];
  redoStack: StageBlueprint[];
  jsonModalOpen: boolean;
  /** True while dragging on the SVG overlay (defers PixiJS scene rebuild to pointerup). */
  isCanvasDragging: boolean;
  /** Snapshot captured on `beginGesture()` for atomic single-entry Undo commits. */
  gestureBaseline: StageBlueprint | null;
  /** Live pointer world coordinates in meters while hovering the Stage Editor canvas (zero PixiJS churn). */
  cursorWorldPos: EditorCursorPos | null;

  // ---- Actions ----
  setStudioMode: (mode: StudioMode) => void;
  setSelectedRef: (ref: StageSelectionRef | null) => void;
  /** Replaces the multi-selection; primary defaults to the first ref. */
  setSelection: (refs: readonly StageSelectionRef[], primary?: StageSelectionRef | null) => void;
  /** Shift+Click toggle of a single ref within the multi-selection. */
  toggleSelectedRef: (ref: StageSelectionRef) => void;
  setMirrorEnabled: (on: boolean) => void;
  setMirrorAxis: (axis: MirrorAxis) => void;
  setTestDropActive: (on: boolean) => void;
  setPreviewTimeSec: (t: number | null) => void;
  setSnapStepM: (step: EditorSnapStep) => void;
  cycleSnapStep: () => void;
  setGridEnabled: (enabled: boolean) => void;
  setEditorCamera: (panX: number, panY: number, zoom: number) => void;
  setJsonModalOpen: (open: boolean) => void;
  setCursorWorldPos: (pos: EditorCursorPos | null) => void;

  /** Starts an atomic gesture (slider drag or canvas pointer drag); captures baseline once. */
  beginGesture: (isCanvasDrag?: boolean) => void;
  /** Live transient draft update during drag/slider move (zero undo stack flooding). */
  updateDraftTransient: (next: StageBlueprint, nextSelected?: EditorSelectionInput) => void;
  /** Commits gesture as at most 1 Undo entry (if draft changed) and clears redoStack. */
  commitGesture: () => void;
  /** Cancels an active gesture, restoring the baseline draft cleanly. */
  cancelGesture: () => void;
  /** Discrete single-action edit (pushes 1 Undo snapshot immediately & clears redoStack). */
  applyEdit: (next: StageBlueprint, nextSelected?: EditorSelectionInput) => void;
  undo: () => void;
  redo: () => void;
}

const initialDraft = loadPersistedDraftBlueprint();

export const useStageEditorStore = create<StageEditorState>((set) => ({
  studioMode: 'simulate',
  draftBlueprint: initialDraft,
  selectedRef: null,
  selectedRefs: [],
  mirrorEnabled: false,
  mirrorAxis: 'x',
  testDropActive: false,
  previewTimeSec: null,
  snapStepM: 1.0,
  gridEnabled: true,
  editorZoom: 0.55,
  editorPanX: initialDraft.width * 20,
  editorPanY: initialDraft.height * 20,
  undoStack: [],
  redoStack: [],
  jsonModalOpen: false,
  isCanvasDragging: false,
  gestureBaseline: null,
  cursorWorldPos: null,

  setStudioMode: (studioMode) => {
    set((s) => ({
      studioMode,
      isCanvasDragging: false,
      gestureBaseline: null,
      cursorWorldPos: studioMode === 'editor' ? s.cursorWorldPos : null,
      jsonModalOpen: studioMode === 'editor' ? s.jsonModalOpen : false,
      testDropActive: studioMode === 'editor' ? s.testDropActive : false,
    }));
  },

  setSelectedRef: (selectedRef) => {
    set(resolveSelection(selectedRef));
  },

  setSelection: (refs, primary) => {
    const res = resolveSelection(refs);
    const p =
      primary !== undefined && primary !== null &&
      res.selectedRefs.some((r) => r.kind === primary.kind && r.id === primary.id)
        ? primary
        : res.selectedRef;
    set({ selectedRefs: res.selectedRefs, selectedRef: p });
  },

  toggleSelectedRef: (ref) => {
    set((s) => {
      const has = s.selectedRefs.some((r) => r.kind === ref.kind && r.id === ref.id);
      if (has) {
        const list = s.selectedRefs.filter((r) => !(r.kind === ref.kind && r.id === ref.id));
        const primaryRemoved =
          s.selectedRef !== null && s.selectedRef.kind === ref.kind && s.selectedRef.id === ref.id;
        return {
          selectedRefs: list,
          selectedRef: primaryRemoved ? (list[list.length - 1] ?? null) : s.selectedRef,
        };
      }
      return { selectedRefs: [...s.selectedRefs, ref], selectedRef: ref };
    });
  },

  setMirrorEnabled: (mirrorEnabled) => {
    set({ mirrorEnabled });
  },

  setMirrorAxis: (mirrorAxis) => {
    set({ mirrorAxis });
  },

  setTestDropActive: (testDropActive) => {
    set({ testDropActive });
  },

  setPreviewTimeSec: (t) => {
    set({
      previewTimeSec:
        t === null || !Number.isFinite(t) ? null : Math.max(0, Math.round(t * 10) / 10),
    });
  },

  setSnapStepM: (snapStepM) => {
    set({ snapStepM });
  },

  cycleSnapStep: () => {
    set((s) => {
      const next: EditorSnapStep = s.snapStepM === 0 ? 0.5 : s.snapStepM === 0.5 ? 1.0 : 0;
      return { snapStepM: next };
    });
  },

  setGridEnabled: (gridEnabled) => {
    set({ gridEnabled });
  },

  setEditorCamera: (panX, panY, zoom) => {
    set({
      editorPanX: Number.isFinite(panX) ? panX : 0,
      editorPanY: Number.isFinite(panY) ? panY : 0,
      editorZoom: clamp(Number.isFinite(zoom) ? zoom : 0.6, EDITOR_ZOOM_MIN, EDITOR_ZOOM_MAX),
    });
  },

  setJsonModalOpen: (jsonModalOpen) => {
    set({ jsonModalOpen });
  },

  setCursorWorldPos: (pos) => {
    set((s) => {
      if (pos === null) {
        return s.cursorWorldPos === null ? s : { cursorWorldPos: null };
      }
      if (s.cursorWorldPos && s.cursorWorldPos.x === pos.x && s.cursorWorldPos.y === pos.y) {
        return s;
      }
      return { cursorWorldPos: pos };
    });
  },

  beginGesture: (isCanvasDrag = false) => {
    set((s) => ({
      // Preserve existing baseline if nested beginGesture is called before commit
      gestureBaseline: s.gestureBaseline ?? cloneStageBlueprint(s.draftBlueprint),
      isCanvasDragging: isCanvasDrag ? true : s.isCanvasDragging,
    }));
  },

  updateDraftTransient: (next, nextSelected) => {
    set((s) => ({
      draftBlueprint: next,
      ...(nextSelected !== undefined
        ? resolveSelection(nextSelected)
        : { selectedRef: s.selectedRef, selectedRefs: s.selectedRefs }),
    }));
  },

  commitGesture: () => {
    set((s) => {
      const baseline = s.gestureBaseline;
      if (!baseline) {
        return { isCanvasDragging: false };
      }
      if (blueprintsEqual(baseline, s.draftBlueprint)) {
        return { isCanvasDragging: false, gestureBaseline: null };
      }
      const nextUndo = [...s.undoStack, baseline];
      if (nextUndo.length > EDITOR_HISTORY_CAP) {
        nextUndo.splice(0, nextUndo.length - EDITOR_HISTORY_CAP);
      }
      return {
        undoStack: nextUndo,
        redoStack: [],
        isCanvasDragging: false,
        gestureBaseline: null,
      };
    });
  },

  cancelGesture: () => {
    set((s) => {
      if (!s.gestureBaseline) return { isCanvasDragging: false };
      return {
        draftBlueprint: s.gestureBaseline,
        isCanvasDragging: false,
        gestureBaseline: null,
      };
    });
  },

  applyEdit: (next, nextSelected) => {
    set((s) => {
      const changed = !blueprintsEqual(s.draftBlueprint, next);
      if (!changed) {
        return nextSelected !== undefined ? resolveSelection(nextSelected) : {};
      }
      const nextUndo = [...s.undoStack, cloneStageBlueprint(s.draftBlueprint)];
      if (nextUndo.length > EDITOR_HISTORY_CAP) {
        nextUndo.splice(0, nextUndo.length - EDITOR_HISTORY_CAP);
      }
      return {
        draftBlueprint: next,
        ...(nextSelected !== undefined
          ? resolveSelection(nextSelected)
          : { selectedRef: s.selectedRef, selectedRefs: s.selectedRefs }),
        undoStack: nextUndo,
        redoStack: [],
        gestureBaseline: null,
        isCanvasDragging: false,
      };
    });
  },

  undo: () => {
    set((s) => {
      if (s.undoStack.length === 0) return s;
      const previous = s.undoStack[s.undoStack.length - 1] as StageBlueprint;
      const nextUndo = s.undoStack.slice(0, -1);
      const nextRedo = [...s.redoStack, cloneStageBlueprint(s.draftBlueprint)];
      if (nextRedo.length > EDITOR_HISTORY_CAP) {
        nextRedo.splice(0, nextRedo.length - EDITOR_HISTORY_CAP);
      }
      return {
        draftBlueprint: previous,
        selectedRef: null,
        selectedRefs: [],
        undoStack: nextUndo,
        redoStack: nextRedo,
        gestureBaseline: null,
        isCanvasDragging: false,
      };
    });
  },

  redo: () => {
    set((s) => {
      if (s.redoStack.length === 0) return s;
      const restored = s.redoStack[s.redoStack.length - 1] as StageBlueprint;
      const nextRedo = s.redoStack.slice(0, -1);
      const nextUndo = [...s.undoStack, cloneStageBlueprint(s.draftBlueprint)];
      if (nextUndo.length > EDITOR_HISTORY_CAP) {
        nextUndo.splice(0, nextUndo.length - EDITOR_HISTORY_CAP);
      }
      return {
        draftBlueprint: restored,
        selectedRef: null,
        selectedRefs: [],
        undoStack: nextUndo,
        redoStack: nextRedo,
        gestureBaseline: null,
        isCanvasDragging: false,
      };
    });
  },
}));

// Auto-persist draftBlueprint to localStorage (debounced 400ms + flush on beforeunload)
if (typeof window !== 'undefined') {
  let persistTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingDraft: StageBlueprint | null = null;

  useStageEditorStore.subscribe((curr, prev) => {
    if (curr.draftBlueprint === prev.draftBlueprint) return;
    pendingDraft = curr.draftBlueprint;
    if (persistTimer !== null) clearTimeout(persistTimer);
    persistTimer = setTimeout(() => {
      persistTimer = null;
      if (pendingDraft) {
        savePersistedDraftBlueprint(pendingDraft);
        pendingDraft = null;
      }
    }, 400);
  });

  window.addEventListener('beforeunload', () => {
    if (persistTimer !== null) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }
    if (pendingDraft) {
      savePersistedDraftBlueprint(pendingDraft);
      pendingDraft = null;
    }
  });
}
