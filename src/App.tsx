import { useEffect } from 'react';
import { studioController } from './controller/StudioController';
import { useStudioStore } from './store/studioStore';
import { TopBar } from './ui/TopBar';
import { LeftRulesPanel } from './ui/LeftRulesPanel';
import { ViewportShell } from './ui/ViewportShell';
import { RightProductionPanel } from './ui/RightProductionPanel';
import { TimelineBar } from './ui/TimelineBar';
import { ExportModal } from './ui/ExportModal';
import { SeedHunterModal } from './ui/SeedHunterModal';

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

export function App() {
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
      } = useStudioStore.getState();

      // Escape cancels Draw Zoom Box or closes keyframe editor popover cleanly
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
        <LeftRulesPanel />
        <ViewportShell />
        <RightProductionPanel />
      </div>
      <TimelineBar />
      <ExportModal />
      <SeedHunterModal />
    </div>
  );
}
