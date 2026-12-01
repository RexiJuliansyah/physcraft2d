import { useEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { Crosshair, Eye, RotateCcw, X } from 'lucide-react';
import { studioController } from '../controller/StudioController';
import { clamp } from '../engine/constants';
import { useStageEditorStore } from '../store/stageEditorStore';
import { useStudioStore } from '../store/studioStore';
import { StageEditorOverlay } from './StageEditorOverlay';

interface DragBoxState {
  readonly anchorX: number;
  readonly anchorY: number;
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly previewZoom: number | null;
}

const MIN_DRAG_PX = 14;

export function ViewportShell() {
  const studioMode = useStageEditorStore((s) => s.studioMode);
  const aspectRatio = useStudioStore((s) => s.aspectRatio);
  const isDrawingZoomBox = useStudioStore((s) => s.isDrawingZoomBox);
  const editingKeyframeId = useStudioStore((s) => s.editingKeyframeId);
  const isExporting = useStudioStore((s) => s.isExporting);
  const isExploreCameraActive = useStudioStore((s) => s.isExploreCameraActive);
  const exploreZoomPct = useStudioStore((s) => s.exploreZoomPct);
  const stageRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const canvasHostRef = useRef<HTMLDivElement>(null);
  const simPanRef = useRef<{ pointerId: number; lastX: number; lastY: number } | null>(null);
  const [isSimPanning, setIsSimPanning] = useState(false);
  const [boxSize, setBoxSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [dragBox, setDragBox] = useState<DragBoxState | null>(null);

  useEffect(() => {
    const host = canvasHostRef.current;
    if (!host) return;
    void studioController.mount(host);
    return () => {
      studioController.unmount();
    };
  }, []);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;

    const ratio = aspectRatio === '16:9' ? 16 / 9 : 9 / 16;

    const recompute = () => {
      const style = window.getComputedStyle(stage);
      const padX = Number.parseFloat(style.paddingLeft) + Number.parseFloat(style.paddingRight);
      const padY = Number.parseFloat(style.paddingTop) + Number.parseFloat(style.paddingBottom);
      const availW = Math.max(0, stage.clientWidth - padX);
      const availH = Math.max(0, stage.clientHeight - padY);
      if (availW === 0 || availH === 0) return;

      let w: number;
      let h: number;
      if (availW / availH > ratio) {
        h = Math.floor(availH);
        w = Math.floor(h * ratio);
      } else {
        w = Math.floor(availW);
        h = Math.floor(w / ratio);
      }
      setBoxSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };

    recompute();
    const ro = new ResizeObserver(recompute);
    ro.observe(stage);
    return () => {
      ro.disconnect();
    };
  }, [aspectRatio]);

  // Shared non-passive native wheel listener for BOTH SIMULATE and STAGE EDITOR modes
  // Blocks browser pinch/Ctrl+Scroll page zoom and routes Figma-style 2-finger pan, pinch-zoom & mouse wheel
  useEffect(() => {
    const frame = frameRef.current;
    const stage = stageRef.current;
    if (!frame || !stage) return;

    const onFrameWheel = (e: WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.deltaX === 0 && e.deltaY === 0) return;

      const studio = useStudioStore.getState();
      if (studio.isExporting) return;

      const isEditor = useStageEditorStore.getState().studioMode === 'editor';
      const canvas = studioController.getCanvasElement();
      const rect = (canvas ?? frame).getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const cssX = e.clientX - rect.left;
      const cssY = e.clientY - rect.top;

      const rawDeltaY =
        e.deltaMode === 1
          ? e.deltaY * 16
          : e.deltaMode === 2
            ? e.deltaY * rect.height
            : e.deltaY;

      // 1. Trackpad Pinch-to-Zoom / Ctrl + Scroll (e.ctrlKey === true)
      if (e.ctrlKey) {
        if (rawDeltaY === 0) return;
        const clampedExp = Math.max(-0.35, Math.min(0.35, -rawDeltaY * 0.01));
        const factor = Math.exp(clampedExp);
        if (isEditor) studioController.zoomEditorCamera(factor, cssX, cssY);
        else studioController.zoomSimulateCamera(factor, cssX, cssY);
        return;
      }

      // 2. Trackpad 2-Finger Pan (horizontal delta OR fine pixel-mode vertical delta < 50)
      const isTrackpadPan =
        Math.abs(e.deltaX) > 0 || (e.deltaMode === 0 && Math.abs(e.deltaY) < 50);
      if (isTrackpadPan) {
        if (isEditor) studioController.panEditorCamera(-e.deltaX, -e.deltaY);
        else studioController.panSimulateCamera(-e.deltaX, -e.deltaY);
        return;
      }

      // 3. Standard Stepped Mouse Wheel -> Zoom toward cursor
      const clampedExp = Math.max(-0.35, Math.min(0.35, -rawDeltaY * 0.0014));
      const factor = Math.exp(clampedExp);
      if (isEditor) studioController.zoomEditorCamera(factor, cssX, cssY);
      else studioController.zoomSimulateCamera(factor, cssX, cssY);
    };

    const onStageWheel = (e: WheelEvent) => {
      if (e.ctrlKey) {
        e.preventDefault();
      }
    };

    frame.addEventListener('wheel', onFrameWheel, { passive: false });
    stage.addEventListener('wheel', onStageWheel, { passive: false });
    return () => {
      frame.removeEventListener('wheel', onFrameWheel);
      stage.removeEventListener('wheel', onStageWheel);
    };
  }, []);

  const activeDragBox = isDrawingZoomBox ? dragBox : null;

  const computeAspectLockedBox = (
    anchorX: number,
    anchorY: number,
    cursorX: number,
    cursorY: number,
    frameW: number,
    frameH: number,
  ): DragBoxState => {
    const cx = clamp(cursorX, 0, frameW);
    const cy = clamp(cursorY, 0, frameH);
    const dirX = cx >= anchorX ? 1 : -1;
    const dirY = cy >= anchorY ? 1 : -1;
    const rawW = Math.abs(cx - anchorX);
    const rawH = Math.abs(cy - anchorY);
    const ratio = frameW / Math.max(1, frameH);

    // Match active viewport aspect ratio cleanly while keeping opposite corner inside canvas frame
    const desiredW = Math.max(rawW, rawH * ratio);
    const maxW = dirX > 0 ? frameW - anchorX : anchorX;
    const maxH = dirY > 0 ? frameH - anchorY : anchorY;
    const width = Math.max(0, Math.min(desiredW, maxW, maxH * ratio));
    const height = width / ratio;
    const left = dirX > 0 ? anchorX : anchorX - width;
    const top = dirY > 0 ? anchorY : anchorY - height;

    let previewZoom: number | null = null;
    if (width >= MIN_DRAG_PX && height >= MIN_DRAG_PX) {
      const { width: canvasW, height: canvasH } = studioController.getCanvasResolution();
      const sx0 = (left / frameW) * canvasW;
      const sy0 = (top / frameH) * canvasH;
      const sx1 = ((left + width) / frameW) * canvasW;
      const sy1 = ((top + height) / frameH) * canvasH;
      previewZoom = studioController.previewZoomBoxMultiplier(sx0, sy0, sx1, sy1);
    }

    return { anchorX, anchorY, left, top, width, height, previewZoom };
  };

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!isDrawingZoomBox || e.button !== 0) return;
    const frame = frameRef.current;
    if (!frame) return;
    const rect = frame.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const ax = clamp(e.clientX - rect.left, 0, rect.width);
    const ay = clamp(e.clientY - rect.top, 0, rect.height);
    setDragBox({
      anchorX: ax,
      anchorY: ay,
      left: ax,
      top: ay,
      width: 0,
      height: 0,
      previewZoom: null,
    });
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!isDrawingZoomBox || !dragBox) return;
    const frame = frameRef.current;
    if (!frame) return;
    const rect = frame.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    setDragBox(
      computeAspectLockedBox(
        dragBox.anchorX,
        dragBox.anchorY,
        e.clientX - rect.left,
        e.clientY - rect.top,
        rect.width,
        rect.height,
      ),
    );
  };

  const handlePointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!isDrawingZoomBox || !dragBox) return;
    const frame = frameRef.current;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (!frame) {
      setDragBox(null);
      return;
    }
    const rect = frame.getBoundingClientRect();
    const finalBox = computeAspectLockedBox(
      dragBox.anchorX,
      dragBox.anchorY,
      e.clientX - rect.left,
      e.clientY - rect.top,
      rect.width,
      rect.height,
    );
    setDragBox(null);

    if (finalBox.width >= MIN_DRAG_PX && finalBox.height >= MIN_DRAG_PX && rect.width > 0 && rect.height > 0) {
      const { width: canvasW, height: canvasH } = studioController.getCanvasResolution();
      const sx0 = (finalBox.left / rect.width) * canvasW;
      const sy0 = (finalBox.top / rect.height) * canvasH;
      const sx1 = ((finalBox.left + finalBox.width) / rect.width) * canvasW;
      const sy1 = ((finalBox.top + finalBox.height) / rect.height) * canvasH;
      studioController.commitZoomBoxSelection(sx0, sy0, sx1, sy1);
    }
  };

  // SIMULATE mode drag-to-pan (Left-Click or Middle-Mouse when not in Draw Zoom Box)
  const handleSimPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (studioMode !== 'simulate' || isDrawingZoomBox || isExporting) return;
    if (e.button !== 0 && e.button !== 1) return;
    if ((e.target as HTMLElement).closest('button')) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    simPanRef.current = { pointerId: e.pointerId, lastX: e.clientX, lastY: e.clientY };
    setIsSimPanning(true);
  };

  const handleSimPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const pan = simPanRef.current;
    if (!pan || pan.pointerId !== e.pointerId) return;
    const dx = e.clientX - pan.lastX;
    const dy = e.clientY - pan.lastY;
    pan.lastX = e.clientX;
    pan.lastY = e.clientY;
    studioController.panSimulateCamera(dx, dy);
  };

  const handleSimPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const pan = simPanRef.current;
    if (!pan || pan.pointerId !== e.pointerId) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    simPanRef.current = null;
    setIsSimPanning(false);
  };

  return (
    <main
      ref={stageRef}
      className="relative flex min-h-0 min-w-0 flex-1 items-center justify-center overflow-hidden bg-bg-void p-3"
    >
      <div
        ref={frameRef}
        data-testid="viewport-canvas-frame"
        onPointerDown={handleSimPointerDown}
        onPointerMove={handleSimPointerMove}
        onPointerUp={handleSimPointerUp}
        onPointerCancel={handleSimPointerUp}
        style={
          boxSize.w > 0 && boxSize.h > 0
            ? { width: `${boxSize.w}px`, height: `${boxSize.h}px` }
            : { width: '100%', height: '100%' }
        }
        className={`relative touch-none overflow-hidden rounded-sm border bg-bg-arena shadow-[0_0_40px_rgba(0,0,0,0.7)] ${
          isDrawingZoomBox
            ? 'border-accent-cyan/75 ring-1 ring-accent-cyan/40'
            : studioMode === 'simulate' && !isExporting
              ? isSimPanning
                ? 'cursor-grabbing border-accent-cyan/45'
                : 'cursor-grab border-slate-400/20'
              : 'border-slate-400/20'
        }`}
      >
        <div ref={canvasHostRef} className="h-full w-full" />

        {/* SIMULATE Free Explore Camera Pill (React DOM — NEVER captured into MP4) */}
        {studioMode === 'simulate' && isExploreCameraActive && !isDrawingZoomBox && !isExporting ? (
          <div className="pointer-events-none absolute inset-x-0 top-2.5 z-20 flex justify-center px-2">
            <div
              data-testid="explore-camera-pill"
              className="pointer-events-auto flex items-center gap-2 rounded-full border border-accent-cyan/55 bg-bg-header/92 px-3 py-1 text-[11px] font-medium text-cyan-200 shadow-lg backdrop-blur-sm"
            >
              <Eye className="h-3.5 w-3.5 text-accent-cyan" />
              <span className="font-mono tabular-nums">FREE CAMERA • {exploreZoomPct}%</span>
              <button
                type="button"
                data-testid="resume-auto-camera-btn"
                onPointerDown={(e) => {
                  e.stopPropagation();
                }}
                onClick={() => {
                  studioController.resetSimulateExploreCamera();
                }}
                className="flex items-center gap-1 rounded-full border border-accent-cyan/50 bg-accent-cyan/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-cyan-200 transition-colors hover:bg-accent-cyan/30 hover:text-white"
              >
                <RotateCcw className="h-2.5 w-2.5" />
                <span>Resume Auto-Director</span>
              </button>
            </div>
          </div>
        ) : null}

        {/* Stage Editor Interactive SVG Overlay (Guardrail #1: anchored strictly to <canvas> frameRef) */}
        {studioMode === 'editor' ? <StageEditorOverlay /> : null}

        {/* Interactive Draw Zoom Box Framing Overlay (React DOM — NEVER captured into MP4) */}
        {studioMode === 'simulate' && isDrawingZoomBox ? (
          <div
            data-testid="zoom-box-overlay"
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={() => {
              setDragBox(null);
            }}
            className="absolute inset-0 z-20 cursor-crosshair select-none"
          >
            {/* Top-center mode prompt */}
            <div className="pointer-events-none absolute inset-x-0 top-2.5 flex justify-center px-2">
              <div className="pointer-events-auto flex items-center gap-2 rounded-full border border-accent-cyan/60 bg-bg-header/92 px-3 py-1 text-[11px] font-medium text-cyan-200 shadow-lg backdrop-blur-sm">
                <Crosshair className="h-3.5 w-3.5 text-accent-cyan" />
                <span>
                  {editingKeyframeId ? 'Redraw' : 'Drag'} {aspectRatio} Zoom Box
                </span>
                <span className="hidden text-text-muted sm:inline">• Esc to cancel</span>
                <button
                  type="button"
                  onPointerDown={(e) => {
                    e.stopPropagation();
                  }}
                  onClick={() => {
                    setDragBox(null);
                    studioController.cancelDrawZoomBox();
                  }}
                  aria-label="Cancel Draw Zoom Box"
                  className="ml-0.5 rounded-full p-0.5 text-text-secondary transition-colors hover:bg-bg-elevated hover:text-text-primary"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            </div>

            {/* Aspect-locked neon framing box */}
            {activeDragBox && activeDragBox.width >= 4 && activeDragBox.height >= 4 ? (
              <div
                data-testid="zoom-box-preview"
                style={{
                  left: `${activeDragBox.left}px`,
                  top: `${activeDragBox.top}px`,
                  width: `${activeDragBox.width}px`,
                  height: `${activeDragBox.height}px`,
                }}
                className="pointer-events-none absolute border-2 border-accent-cyan bg-accent-cyan/10 shadow-[0_0_0_9999px_rgba(9,13,20,0.48)]"
              >
                {/* Corner reticle ticks */}
                <span className="absolute -top-0.5 -left-0.5 h-2.5 w-2.5 border-t-2 border-l-2 border-cyan-200" />
                <span className="absolute -top-0.5 -right-0.5 h-2.5 w-2.5 border-t-2 border-r-2 border-cyan-200" />
                <span className="absolute -bottom-0.5 -left-0.5 h-2.5 w-2.5 border-b-2 border-l-2 border-cyan-200" />
                <span className="absolute -right-0.5 -bottom-0.5 h-2.5 w-2.5 border-r-2 border-b-2 border-cyan-200" />

                {/* Live Zoom Multiplier badge */}
                {activeDragBox.previewZoom !== null ? (
                  <div
                    data-testid="zoom-box-live-badge"
                    className="absolute top-1.5 left-1.5 rounded border border-accent-cyan/60 bg-bg-header/92 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-cyan-200 tabular-nums shadow"
                  >
                    Zoom: {activeDragBox.previewZoom.toFixed(2)}x
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </main>
  );
}
