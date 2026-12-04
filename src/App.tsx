import { useEffect } from 'react';
import { studioController } from './controller/StudioController';
import {
  allStageRefs,
  deleteStageObjects,
  duplicateStageObjects,
} from './editor/stageEditorBatchOps';
import {
  getStageObjectGeometry,
  rotateStageObject,
} from './editor/stageEditorOps';
import { useStageEditorStore } from './store/stageEditorStore';
import { useStudioStore } from './store/studioStore';
import { TopBar } from './ui/TopBar';
import { LeftRulesPanel } from './ui/LeftRulesPanel';
import { StagePalettePanel } from './ui/StagePalettePanel';
import { ViewportShell } from './ui/ViewportShell';
import { RightProductionPanel } from './ui/RightProductionPanel';
import { StageInspectorPanel } from './ui/StageInspectorPanel';
import { TimelineBar } from './ui/TimelineBar';
import { ExportModal } from './ui/ExportModal';
import { SeedHunterModal } from './ui/SeedHunterModal';
import { StageBlueprintModal } from './ui/StageBlueprintModal';

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

export function App() {
  const studioMode = useStageEditorStore((s) => s.studioMode);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // Guardrail #5: while the clickable mm:ss jump input is focused, keep all Studio hotkeys
      // (including Escape, Space, R, .) strictly isolated to the jump input itself.
      if (e.target instanceof HTMLElement && e.target.dataset['jumpInput'] === 'true') {
        return;
      }

      const {
        exportModalOpen,
        isExporting,
        seedHunterModalOpen,
        isHuntingSeeds,
        isDrawingZoomBox,
        selectedKeyframeId,
        isExploreCameraActive,
      } = useStudioStore.getState();
      const editor = useStageEditorStore.getState();

      // Intercept browser zoom shortcuts (Ctrl/Cmd + '+', '-', '0') in BOTH SIMULATE and STAGE EDITOR modes
      const mod = e.ctrlKey || e.metaKey;
      if (
        mod &&
        !editor.jsonModalOpen &&
        !exportModalOpen &&
        !isExporting &&
        !seedHunterModalOpen &&
        !isHuntingSeeds
      ) {
        if (
          e.key === '+' ||
          e.key === '=' ||
          e.code === 'Equal' ||
          e.code === 'NumpadAdd'
        ) {
          e.preventDefault();
          if (editor.studioMode === 'editor') studioController.zoomEditorCamera(1.2);
          else studioController.zoomSimulateCamera(1.2);
          return;
        }
        if (
          e.key === '-' ||
          e.key === '_' ||
          e.code === 'Minus' ||
          e.code === 'NumpadSubtract'
        ) {
          e.preventDefault();
          if (editor.studioMode === 'editor') studioController.zoomEditorCamera(1 / 1.2);
          else studioController.zoomSimulateCamera(1 / 1.2);
          return;
        }
        if (e.key === '0' || e.code === 'Digit0' || e.code === 'Numpad0') {
          e.preventDefault();
          if (editor.studioMode === 'editor') studioController.fitEditorCamera();
          else studioController.resetSimulateExploreCamera();
          return;
        }
      }

      // ---- Stage Editor Mode Shortcuts (Input-Guarded, Guardrail #5) ----
      if (editor.studioMode === 'editor') {
        if (editor.jsonModalOpen) {
          if (e.key === 'Escape') {
            e.preventDefault();
            editor.setJsonModalOpen(false);
          }
          return;
        }
        if (exportModalOpen || isExporting || seedHunterModalOpen || isHuntingSeeds) return;
        if (isEditableTarget(e.target)) return;

        if (mod && (e.key === 'z' || e.key === 'Z')) {
          e.preventDefault();
          if (e.shiftKey) editor.redo();
          else editor.undo();
          return;
        }
        if (mod && (e.key === 'y' || e.key === 'Y')) {
          e.preventDefault();
          editor.redo();
          return;
        }
        if (mod && (e.key === 'd' || e.key === 'D')) {
          e.preventDefault();
          const refs =
            editor.selectedRefs.length > 0
              ? editor.selectedRefs
              : editor.selectedRef
                ? [editor.selectedRef]
                : [];
          if (refs.length > 0) {
            const res = duplicateStageObjects(editor.draftBlueprint, refs, 2.0);
            editor.applyEdit(res.blueprint, res.selection);
          }
          return;
        }
        if (mod && (e.key === 'a' || e.key === 'A')) {
          e.preventDefault();
          const refs = allStageRefs(editor.draftBlueprint);
          editor.setSelection(refs, refs[0] ?? null);
          return;
        }
        if (mod || e.altKey) return;

        // Space in editor mode is reserved for hold-to-pan (never toggles simulation playback)
        if (e.code === 'Space') {
          e.preventDefault();
          return;
        }

        if (e.key === 'Escape') {
          e.preventDefault();
          if (editor.isCanvasDragging) editor.cancelGesture();
          else if (editor.testDropActive) editor.setTestDropActive(false);
          else editor.setSelectedRef(null);
        } else if (e.key === 'Delete' || e.key === 'Backspace') {
          const refs =
            editor.selectedRefs.length > 0
              ? editor.selectedRefs
              : editor.selectedRef
                ? [editor.selectedRef]
                : [];
          if (refs.length > 0) {
            e.preventDefault();
            editor.applyEdit(deleteStageObjects(editor.draftBlueprint, refs), null);
          }
        } else if (e.key === 'g' || e.key === 'G') {
          e.preventDefault();
          editor.cycleSnapStep();
        } else if (e.key === 'r' || e.key === 'R') {
          if (editor.selectedRef) {
            e.preventDefault();
            const g = getStageObjectGeometry(editor.draftBlueprint, editor.selectedRef);
            if (g?.rotatable) {
              const stepRad =
                editor.selectedRef.kind === 'closingWall' ? Math.PI * 0.5 : Math.PI * 0.25;
              const next = rotateStageObject(editor.draftBlueprint, editor.selectedRef, g.angle + stepRad);
              editor.applyEdit(next, editor.selectedRef);
            }
          }
        } else if (e.key === 'f' || e.key === 'F') {
          e.preventDefault();
          studioController.fitEditorCamera();
        }
        return;
      }

      // ---- SIMULATE Mode Shortcuts (100% unchanged + Esc resumes Auto-Director if exploring) ----
      // Escape cancels Draw Zoom Box, closes keyframe editor popover, or exits Free Explore camera
      if (e.key === 'Escape') {
        if (isDrawingZoomBox) {
          e.preventDefault();
          studioController.cancelDrawZoomBox();
          return;
        }
        if (selectedKeyframeId !== null && !exportModalOpen && !seedHunterModalOpen) {
          e.preventDefault();
          useStudioStore.getState().setSelectedKeyframeId(null);
          return;
        }
        if (isExploreCameraActive && !exportModalOpen && !seedHunterModalOpen) {
          e.preventDefault();
          studioController.resetSimulateExploreCamera();
          return;
        }
      }

      // Guardrail #5: never trigger global Studio hotkeys (Space, R, .) while typing in popover/panel inputs
      if (e.ctrlKey || e.metaKey || e.altKey || isEditableTarget(e.target)) return;
      if (exportModalOpen || isExporting || seedHunterModalOpen || isHuntingSeeds) return;
      if (isDrawingZoomBox) return;

      if (e.code === 'Space') {
        e.preventDefault();
        studioController.togglePlayPause();
      } else if (e.key === '.') {
        e.preventDefault();
        studioController.stepOneTick();
      } else if (e.key === 'R' && e.shiftKey) {
        e.preventDefault();
        studioController.randomizeSeed();
      } else if (e.key === 'r' || e.key === 'R') {
        e.preventDefault();
        studioController.reset();
      } else if (e.key === 'm' || e.key === 'M') {
        e.preventDefault();
        studioController.toggleAudioEnabled();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-bg-void text-text-primary select-none">
      <TopBar />
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {studioMode === 'editor' ? <StagePalettePanel /> : <LeftRulesPanel />}
        <ViewportShell />
        {studioMode === 'editor' ? <StageInspectorPanel /> : <RightProductionPanel />}
      </div>
      <TimelineBar />
      <ExportModal />
      <SeedHunterModal />
      <StageBlueprintModal />
    </div>
  );
}
