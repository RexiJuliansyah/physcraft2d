import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  DragEvent as ReactDragEvent,
  PointerEvent as ReactPointerEvent,
} from 'react';
import { studioController, type WorldToScreenTransform } from '../controller/StudioController';
import {
  addStageObject,
  duplicateStageObject,
  getStageObjectGeometry,
  hitTestStageObjects,
  moveStageObject,
  resizeStageObject,
  rotateStageObject,
  snapValue,
  type StageObjectKind,
  type StageSelectionRef,
} from '../editor/stageEditorOps';
import { PIXELS_PER_METER } from '../engine/constants';
import { useStageEditorStore } from '../store/stageEditorStore';
import { useStudioStore } from '../store/studioStore';
import { STAGE_DRAG_MIME } from './StagePalettePanel';

type ActiveDragMode =
  | {
      readonly type: 'pan';
      readonly startClientX: number;
      readonly startClientY: number;
      readonly startPanX: number;
      readonly startPanY: number;
    }
  | {
      readonly type: 'move';
      readonly ref: StageSelectionRef;
      readonly offsetWorldX: number;
      readonly offsetWorldY: number;
    }
  | {
      readonly type: 'resize';
      readonly ref: StageSelectionRef;
      readonly centerX: number;
      readonly centerY: number;
      readonly angle: number;
      readonly isCircular: boolean;
    }
  | {
      readonly type: 'rotate';
      readonly ref: StageSelectionRef;
      readonly centerX: number;
      readonly centerY: number;
    };

function isEditableEl(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

const VALID_PALETTE_KINDS = new Set<StageObjectKind>([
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
]);

export function StageEditorOverlay() {
  const aspectRatio = useStudioStore((s) => s.aspectRatio);
  const leftPanelOpen = useStudioStore((s) => s.leftPanelOpen);
  const rightPanelOpen = useStudioStore((s) => s.rightPanelOpen);

  const draft = useStageEditorStore((s) => s.draftBlueprint);
  const selectedRef = useStageEditorStore((s) => s.selectedRef);
  const snapStepM = useStageEditorStore((s) => s.snapStepM);
  const gridEnabled = useStageEditorStore((s) => s.gridEnabled);
  const editorZoom = useStageEditorStore((s) => s.editorZoom);
  const editorPanX = useStageEditorStore((s) => s.editorPanX);
  const editorPanY = useStageEditorStore((s) => s.editorPanY);
  const isCanvasDragging = useStageEditorStore((s) => s.isCanvasDragging);

  const setSelectedRef = useStageEditorStore((s) => s.setSelectedRef);
  const setEditorCamera = useStageEditorStore((s) => s.setEditorCamera);
  const setCursorWorldPos = useStageEditorStore((s) => s.setCursorWorldPos);
  const applyEdit = useStageEditorStore((s) => s.applyEdit);
  const beginGesture = useStageEditorStore((s) => s.beginGesture);
  const updateDraftTransient = useStageEditorStore((s) => s.updateDraftTransient);
  const commitGesture = useStageEditorStore((s) => s.commitGesture);
  const cancelGesture = useStageEditorStore((s) => s.cancelGesture);

  const overlayRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<ActiveDragMode | null>(null);
  const [spacePressed, setSpacePressed] = useState(false);
  const [hoveredRef, setHoveredRef] = useState<StageSelectionRef | null>(null);
  const [viewportMetrics, setViewportMetrics] = useState<{
    readonly width: number;
    readonly height: number;
    readonly canvasWidth: number;
    readonly canvasHeight: number;
  }>(() => {
    const initial = studioController.getWorldToScreenTransform();
    return initial && initial.width > 0 && initial.height > 0
      ? {
          width: initial.width,
          height: initial.height,
          canvasWidth: initial.canvasWidth,
          canvasHeight: initial.canvasHeight,
        }
      : {
          width: 800,
          height: 450,
          canvasWidth: 1920,
          canvasHeight: 1080,
        };
  });

  const syncMetrics = useCallback(() => {
    const next = studioController.getWorldToScreenTransform();
    if (!next || next.width <= 0 || next.height <= 0) return;
    setViewportMetrics((prev) =>
      prev.width === next.width &&
      prev.height === next.height &&
      prev.canvasWidth === next.canvasWidth &&
      prev.canvasHeight === next.canvasHeight
        ? prev
        : {
            width: next.width,
            height: next.height,
            canvasWidth: next.canvasWidth,
            canvasHeight: next.canvasHeight,
          },
    );
  }, []);

  // Guardrail #1: Re-sync CSS-pixel viewport metrics on ResizeObserver, aspect-ratio, and panel toggles
  useEffect(() => {
    const raf = requestAnimationFrame(syncMetrics);
    const el = overlayRef.current;
    if (!el) {
      return () => {
        cancelAnimationFrame(raf);
      };
    }
    const ro = new ResizeObserver(syncMetrics);
    ro.observe(el);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [syncMetrics, aspectRatio, leftPanelOpen, rightPanelOpen]);

  // Derive exact CSS-pixel world->screen transform synchronously with editorZoom/Pan (zero 1-frame lag)
  const cssRatioX = viewportMetrics.width / Math.max(1, viewportMetrics.canvasWidth);
  const cssRatioY = viewportMetrics.height / Math.max(1, viewportMetrics.canvasHeight);
  const tf: WorldToScreenTransform = {
    scale: PIXELS_PER_METER * editorZoom * cssRatioX,
    offsetX: (viewportMetrics.canvasWidth * 0.5 - editorPanX * editorZoom) * cssRatioX,
    offsetY: (viewportMetrics.canvasHeight * 0.5 - editorPanY * editorZoom) * cssRatioY,
    width: viewportMetrics.width,
    height: viewportMetrics.height,
    canvasWidth: viewportMetrics.canvasWidth,
    canvasHeight: viewportMetrics.canvasHeight,
  };

  // Guardrail #5: Space-to-pan guard resetting cleanly on keyup & window.blur
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !isEditableEl(e.target)) {
        e.preventDefault();
        setSpacePressed(true);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        setSpacePressed(false);
      }
    };
    const onBlur = () => {
      setSpacePressed(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, []);

  const clientToWorld = (clientX: number, clientY: number): { x: number; y: number; cssX: number; cssY: number } => {
    const canvas = studioController.getCanvasElement();
    const rect = (canvas ?? overlayRef.current)?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) {
      return { x: 0, y: 0, cssX: 0, cssY: 0 };
    }
    const liveTf = studioController.getWorldToScreenTransform() ?? tf;
    const cssX = clientX - rect.left;
    const cssY = clientY - rect.top;
    return {
      x: (cssX - liveTf.offsetX) / Math.max(1e-4, liveTf.scale),
      y: (cssY - liveTf.offsetY) / Math.max(1e-4, liveTf.scale),
      cssX,
      cssY,
    };
  };

  const worldToCss = (wx: number, wy: number): { x: number; y: number } => ({
    x: wx * tf.scale + tf.offsetX,
    y: wy * tf.scale + tf.offsetY,
  });

  // Scheduled-object timing badges: `⏱ 15s` or `15s–45s` chips for every object with a schedule
  type ScheduleBadge = { readonly key: string; readonly xM: number; readonly yM: number; readonly label: string };
  const fmtSchedule = (s: { appearAtSec?: number; disappearAtSec?: number | null }): string | null => {
    const a = s.appearAtSec ?? 0;
    const d = s.disappearAtSec ?? null;
    if (a <= 0 && d === null) return null;
    return d !== null ? `${a}s–${d}s` : `${a}s`;
  };
  const scheduleBadges: ScheduleBadge[] = [];
  const pushBadge = (
    key: string,
    xM: number,
    yM: number,
    s: { appearAtSec?: number; disappearAtSec?: number | null },
  ): void => {
    const label = fmtSchedule(s);
    if (label !== null) scheduleBadges.push({ key, xM, yM, label });
  };
  const polyCenterM = (pts: readonly { x: number; y: number }[]): { x: number; y: number } => {
    let sx = 0;
    let sy = 0;
    for (const p of pts) {
      sx += p.x;
      sy += p.y;
    }
    const n = Math.max(1, pts.length);
    return { x: sx / n, y: sy / n };
  };
  for (const st of draft.staticObstacles) {
    const c = polyCenterM(st.points);
    pushBadge(`st-${st.id}`, c.x, c.y, st);
  }
  for (const sp of draft.spinners) pushBadge(`sp-${sp.id}`, sp.centerX, sp.centerY, sp);
  for (const ps of draft.pistons) pushBadge(`pi-${ps.id}`, ps.originX, ps.originY, ps);
  for (const cb of draft.conveyorBelts) pushBadge(`cb-${cb.id}`, cb.x, cb.y, cb);
  for (const bp of draft.boostPads) pushBadge(`bp-${bp.id}`, bp.x, bp.y, bp);
  for (const sb of draft.sawblades) pushBadge(`sw-${sb.id}`, sb.originX, sb.originY, sb);
  for (const wz of draft.windZones) pushBadge(`wz-${wz.id}`, wz.x, wz.y, wz);
  for (const cw of draft.closingWalls) pushBadge(`cw-${cw.id}`, cw.originX, cw.originY, cw);
  for (const lz of draft.lavaZones ?? []) pushBadge(`lz-${lz.id}`, lz.x, lz.y, lz);
  for (const bh of draft.blackHoles ?? []) pushBadge(`bh-${bh.id}`, bh.centerX, bh.centerY, bh);
  for (const lb of draft.laserBeams ?? []) pushBadge(`lb-${lb.id}`, lb.originX, lb.originY, lb);
  for (const sdg of draft.suddenDeathGates ?? []) pushBadge(`sdg-${sdg.id}`, sdg.x, sdg.y, sdg);
  draft.spawnZones.forEach((z, idx) => {
    pushBadge(
      `sz-${idx}`,
      (z.minX + z.maxX) * 0.5,
      (z.minY + z.maxY) * 0.5,
      z as { appearAtSec?: number; disappearAtSec?: number | null },
    );
  });
  for (const fg of draft.finishGates) pushBadge(`fg-${fg.id}`, fg.x, fg.y, fg);

  const startHandleDrag = (
    e: ReactPointerEvent<SVGGElement | SVGCircleElement | SVGRectElement>,
    mode: ActiveDragMode,
  ) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    overlayRef.current?.setPointerCapture(e.pointerId);
    beginGesture(true);
    dragRef.current = mode;
  };

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    // Middle-mouse OR Space+Left-Click initiates smooth pan
    if (e.button === 1 || (e.button === 0 && spacePressed)) {
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      dragRef.current = {
        type: 'pan',
        startClientX: e.clientX,
        startClientY: e.clientY,
        startPanX: editorPanX,
        startPanY: editorPanY,
      };
      return;
    }

    if (e.button !== 0) return;

    const pt = clientToWorld(e.clientX, e.clientY);
    const tolM = Math.max(0.4, 10 / Math.max(1, tf.scale));
    const hit = hitTestStageObjects(draft, pt.x, pt.y, tolM);

    if (!hit) {
      setSelectedRef(null);
      return;
    }

    const hitGeom = getStageObjectGeometry(draft, hit);
    if (!hitGeom) return;

    e.currentTarget.setPointerCapture(e.pointerId);

    // Guardrail #5: Atomic Shift+Drag Clone (beginGesture -> duplicate -> drag clone -> 1 Undo step)
    if (e.shiftKey) {
      beginGesture(true);
      const dup = duplicateStageObject(draft, hit, 0);
      const cloneRef = dup.selected ?? hit;
      updateDraftTransient(dup.blueprint, cloneRef);
      dragRef.current = {
        type: 'move',
        ref: cloneRef,
        offsetWorldX: pt.x - hitGeom.x,
        offsetWorldY: pt.y - hitGeom.y,
      };
      return;
    }

    setSelectedRef(hit);
    beginGesture(true);
    dragRef.current = {
      type: 'move',
      ref: hit,
      offsetWorldX: pt.x - hitGeom.x,
      offsetWorldY: pt.y - hitGeom.y,
    };
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;

    if (drag?.type === 'pan') {
      const dxCss = e.clientX - drag.startClientX;
      const dyCss = e.clientY - drag.startClientY;
      const cssPerWorldPx = Math.max(1e-4, tf.scale / PIXELS_PER_METER);
      setEditorCamera(
        drag.startPanX - dxCss / cssPerWorldPx,
        drag.startPanY - dyCss / cssPerWorldPx,
        editorZoom,
      );
      return;
    }

    const pt = clientToWorld(e.clientX, e.clientY);
    const displayX = snapStepM > 0 ? snapValue(pt.x, snapStepM) : Math.round(pt.x * 10) / 10;
    const displayY = snapStepM > 0 ? snapValue(pt.y, snapStepM) : Math.round(pt.y * 10) / 10;
    setCursorWorldPos({ x: displayX, y: displayY });

    if (!drag) {
      const tolM = Math.max(0.4, 10 / Math.max(1, tf.scale));
      const hit = hitTestStageObjects(draft, pt.x, pt.y, tolM);
      setHoveredRef((prev) => {
        if (prev === null && hit === null) return prev;
        if (prev !== null && hit !== null && prev.kind === hit.kind && prev.id === hit.id) {
          return prev;
        }
        return hit;
      });
      return;
    }

    const currentDraft = useStageEditorStore.getState().draftBlueprint;

    if (drag.type === 'move') {
      const next = moveStageObject(
        currentDraft,
        drag.ref,
        pt.x - drag.offsetWorldX,
        pt.y - drag.offsetWorldY,
        snapStepM,
      );
      updateDraftTransient(next, drag.ref);
    } else if (drag.type === 'resize') {
      const dx = pt.x - drag.centerX;
      const dy = pt.y - drag.centerY;
      if (drag.isCircular) {
        const dist = Math.hypot(dx, dy);
        const next = resizeStageObject(currentDraft, drag.ref, dist * 2, dist * 2, snapStepM);
        updateDraftTransient(next, drag.ref);
      } else {
        const cosNeg = Math.cos(-drag.angle);
        const sinNeg = Math.sin(-drag.angle);
        const lx = Math.abs(dx * cosNeg - dy * sinNeg);
        const ly = Math.abs(dx * sinNeg + dy * cosNeg);
        const next = resizeStageObject(currentDraft, drag.ref, lx * 2, ly * 2, snapStepM);
        updateDraftTransient(next, drag.ref);
      }
    } else if (drag.type === 'rotate') {
      const angle = Math.atan2(pt.y - drag.centerY, pt.x - drag.centerX);
      const snapDeg = snapStepM > 0 ? 15 : 0;
      const next = rotateStageObject(currentDraft, drag.ref, angle, snapDeg);
      updateDraftTransient(next, drag.ref);
    }
  };

  const handlePointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    dragRef.current = null;
    if (drag.type !== 'pan') {
      commitGesture();
    }
  };

  const handlePointerCancel = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    dragRef.current = null;
    if (drag.type !== 'pan') {
      cancelGesture();
    }
  };

  const handlePointerLeave = () => {
    setHoveredRef(null);
    setCursorWorldPos(null);
  };

  const handleDragOver = (e: ReactDragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };

  const handleDrop = (e: ReactDragEvent<HTMLDivElement>) => {
    e.preventDefault();
    const rawKind = (e.dataTransfer.getData(STAGE_DRAG_MIME) ||
      e.dataTransfer.getData('text/plain')) as StageObjectKind;
    if (!VALID_PALETTE_KINDS.has(rawKind)) return;
    const pt = clientToWorld(e.clientX, e.clientY);
    const res = addStageObject(draft, rawKind, pt.x, pt.y, snapStepM);
    applyEdit(res.blueprint, res.selected);
  };

  // Compute grid lines inside arena bounds [0..W] x [0..H]
  const arenaTL = worldToCss(0, 0);
  const arenaBR = worldToCss(draft.width, draft.height);
  const arenaCssW = Math.max(0, arenaBR.x - arenaTL.x);
  const arenaCssH = Math.max(0, arenaBR.y - arenaTL.y);
  const minorStepM = tf.scale >= 14 ? 1 : tf.scale >= 6 ? 2 : 5;
  const majorStepM = 5;
  const labelStepM = tf.scale * 5 >= 36 ? 5 : tf.scale * 10 >= 36 ? 10 : 20;

  const gridLinesX: { readonly m: number; readonly px: number; readonly major: boolean }[] = [];
  const gridLinesY: { readonly m: number; readonly py: number; readonly major: boolean }[] = [];
  if (gridEnabled && tf.scale > 1) {
    for (let m = 0; m <= draft.width; m += minorStepM) {
      gridLinesX.push({ m, px: m * tf.scale + tf.offsetX, major: m % majorStepM === 0 });
    }
    for (let m = 0; m <= draft.height; m += minorStepM) {
      gridLinesY.push({ m, py: m * tf.scale + tf.offsetY, major: m % majorStepM === 0 });
    }
  }

  const selGeom = selectedRef ? getStageObjectGeometry(draft, selectedRef) : null;
  const selCenter = selGeom ? worldToCss(selGeom.x, selGeom.y) : null;
  const selW = selGeom ? Math.max(12, selGeom.width * tf.scale) : 0;
  const selH = selGeom ? Math.max(12, selGeom.height * tf.scale) : 0;
  const selDeg = selGeom ? (selGeom.angle * 180) / Math.PI : 0;
  const rotHandleDistPx = selGeom ? selW * 0.5 + 26 : 30;

  const isHoverSameAsSelected =
    hoveredRef !== null &&
    selectedRef !== null &&
    hoveredRef.kind === selectedRef.kind &&
    hoveredRef.id === selectedRef.id;
  const hoverGeom =
    hoveredRef && !isHoverSameAsSelected && !isCanvasDragging
      ? getStageObjectGeometry(draft, hoveredRef)
      : null;
  const hoverCenter = hoverGeom ? worldToCss(hoverGeom.x, hoverGeom.y) : null;
  const hoverW = hoverGeom ? Math.max(12, hoverGeom.width * tf.scale) : 0;
  const hoverH = hoverGeom ? Math.max(12, hoverGeom.height * tf.scale) : 0;
  const hoverDeg = hoverGeom ? (hoverGeom.angle * 180) / Math.PI : 0;

  return (
    <div
      ref={overlayRef}
      data-testid="stage-editor-overlay"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onPointerLeave={handlePointerLeave}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
      className={`absolute inset-0 z-20 touch-none overflow-hidden select-none ${
        spacePressed
          ? 'cursor-grab active:cursor-grabbing'
          : hoveredRef
            ? 'cursor-pointer'
            : 'cursor-default'
      }`}
    >
      <svg
        width={tf.width}
        height={tf.height}
        viewBox={`0 0 ${tf.width} ${tf.height}`}
        className="block h-full w-full"
      >
        <defs>
          <marker
            id="editor-arrow-cyan"
            markerWidth="8"
            markerHeight="8"
            refX="6"
            refY="4"
            orient="auto"
          >
            <path d="M0,1 L7,4 L0,7 Z" fill="#22d3ee" />
          </marker>
          <marker
            id="editor-arrow-amber"
            markerWidth="8"
            markerHeight="8"
            refX="6"
            refY="4"
            orient="auto"
          >
            <path d="M0,1 L7,4 L0,7 Z" fill="#f59e0b" />
          </marker>
          <marker
            id="editor-arrow-rose"
            markerWidth="8"
            markerHeight="8"
            refX="6"
            refY="4"
            orient="auto"
          >
            <path d="M0,1 L7,4 L0,7 Z" fill="#f43f5e" />
          </marker>
        </defs>

        {/* 1. Subtle 1m / 5m Arena Grid + Meter Ruler Ticks */}
        {gridEnabled ? (
          <g className="pointer-events-none">
            {gridLinesX.map((ln) => (
              <g key={`gx-${ln.m}`}>
                <line
                  x1={ln.px}
                  y1={arenaTL.y}
                  x2={ln.px}
                  y2={arenaBR.y}
                  stroke="#22d3ee"
                  strokeOpacity={ln.major ? 0.17 : 0.06}
                  strokeWidth={ln.major ? 1 : 0.75}
                />
                {ln.m % labelStepM === 0 && ln.px >= 12 && ln.px <= tf.width - 16 ? (
                  <text
                    x={ln.px + 2}
                    y={Math.max(11, arenaTL.y - 4)}
                    fill="#64748b"
                    fontSize="9"
                    fontFamily="JetBrains Mono, monospace"
                  >
                    {ln.m}m
                  </text>
                ) : null}
              </g>
            ))}
            {gridLinesY.map((ln) => (
              <g key={`gy-${ln.m}`}>
                <line
                  x1={arenaTL.x}
                  y1={ln.py}
                  x2={arenaBR.x}
                  y2={ln.py}
                  stroke="#22d3ee"
                  strokeOpacity={ln.major ? 0.17 : 0.06}
                  strokeWidth={ln.major ? 1 : 0.75}
                />
                {ln.m % labelStepM === 0 && ln.py >= 14 && ln.py <= tf.height - 6 ? (
                  <text
                    x={Math.max(4, arenaTL.x - 24)}
                    y={ln.py + 3}
                    fill="#64748b"
                    fontSize="9"
                    fontFamily="JetBrains Mono, monospace"
                  >
                    {ln.m}m
                  </text>
                ) : null}
              </g>
            ))}
          </g>
        ) : null}

        {/* Arena Outer Boundary Frame */}
        <rect
          x={arenaTL.x}
          y={arenaTL.y}
          width={arenaCssW}
          height={arenaCssH}
          fill="none"
          stroke="#22d3ee"
          strokeOpacity={0.35}
          strokeWidth={1.25}
          className="pointer-events-none"
        />

        {/* 2. Always-Visible Dashed Cyan Spawn Zone Badges */}
        {draft.spawnZones.map((z, idx) => {
          const tl = worldToCss(z.minX, z.minY);
          const br = worldToCss(z.maxX, z.maxY);
          const isSel =
            selectedRef !== null &&
            selectedRef.kind === 'spawnZone' &&
            selectedRef.id === idx + 1;
          return (
            <g key={`spawn-${idx}`} className="pointer-events-none">
              <rect
                x={tl.x}
                y={tl.y}
                width={Math.max(8, br.x - tl.x)}
                height={Math.max(8, br.y - tl.y)}
                rx={4}
                fill="#22d3ee"
                fillOpacity={isSel ? 0.16 : 0.08}
                stroke="#22d3ee"
                strokeOpacity={isSel ? 0.95 : 0.65}
                strokeWidth={isSel ? 2 : 1.5}
                strokeDasharray="6 4"
              />
              <rect
                x={tl.x + 4}
                y={tl.y + 4}
                width={56}
                height={15}
                rx={3}
                fill="#0b1120"
                fillOpacity={0.88}
                stroke="#22d3ee"
                strokeOpacity={0.5}
                strokeWidth={1}
              />
              <text
                x={tl.x + 9}
                y={tl.y + 14.5}
                fill="#67e8f9"
                fontSize="9"
                fontWeight="700"
                fontFamily="JetBrains Mono, monospace"
              >
                SPAWN {idx + 1}
              </text>
            </g>
          );
        })}

        {/* 2.5 Schedule / Timing badges for every scheduled object (edit-mode only) */}
        {scheduleBadges.map((b) => {
          const p = worldToCss(b.xM, b.yM);
          const chipW = Math.max(34, b.label.length * 7.2 + 16);
          return (
            <g key={b.key} className="pointer-events-none" data-testid={`schedule-badge-${b.key}`}>
              <rect
                x={p.x - chipW * 0.5}
                y={p.y - 22}
                width={chipW}
                height={15}
                rx={3}
                fill="#1a1206"
                fillOpacity={0.9}
                stroke="#f59e0b"
                strokeOpacity={0.65}
                strokeWidth={1}
              />
              <circle cx={p.x - chipW * 0.5 + 6.5} cy={p.y - 14.5} r={2.2} fill="#fbbf24" />
              <text
                x={p.x - chipW * 0.5 + 11}
                y={p.y - 11.5}
                fill="#fcd34d"
                fontSize="9"
                fontWeight="700"
                fontFamily="JetBrains Mono, monospace"
              >
                {b.label}
              </text>
            </g>
          );
        })}

        {/* 3. Subtle Cyan Hover Highlight (before click) */}
        {hoverGeom && hoverCenter ? (
          <g
            data-testid="stage-hover-outline"
            transform={`translate(${hoverCenter.x}, ${hoverCenter.y}) rotate(${hoverDeg})`}
            className="pointer-events-none"
          >
            {hoverGeom.isCircular ? (
              <circle
                cx={0}
                cy={0}
                r={hoverW * 0.5 + 2}
                fill="#22d3ee"
                fillOpacity={0.06}
                stroke="#22d3ee"
                strokeOpacity={0.55}
                strokeWidth={1.5}
                strokeDasharray="4 3"
              />
            ) : (
              <rect
                x={-hoverW * 0.5 - 2}
                y={-hoverH * 0.5 - 2}
                width={hoverW + 4}
                height={hoverH + 4}
                rx={3}
                fill="#22d3ee"
                fillOpacity={0.06}
                stroke="#22d3ee"
                strokeOpacity={0.55}
                strokeWidth={1.5}
                strokeDasharray="4 3"
              />
            )}
          </g>
        ) : null}

        {/* 4. Selected Object Vector Guide + Transform Gizmo */}
        {selGeom && selCenter && selectedRef ? (
          <g>
            {/* Directional Stroke / Patrol Rail / Airflow / Closing Wall Advance Vector */}
            {selGeom.guideVector ? (() => {
              const p0 = worldToCss(selGeom.guideVector.fromX, selGeom.guideVector.fromY);
              const p1 = worldToCss(selGeom.guideVector.toX, selGeom.guideVector.toY);
              const marker =
                selGeom.guideVector.color === '#f59e0b' || selGeom.guideVector.color === '#f97316'
                  ? 'url(#editor-arrow-amber)'
                  : selGeom.guideVector.color === '#f43f5e' || selGeom.guideVector.color === '#ef4444'
                    ? 'url(#editor-arrow-rose)'
                    : 'url(#editor-arrow-cyan)';
              return (
                <line
                  x1={p0.x}
                  y1={p0.y}
                  x2={p1.x}
                  y2={p1.y}
                  stroke={selGeom.guideVector.color}
                  strokeWidth={2}
                  strokeDasharray="5 3"
                  markerEnd={marker}
                  className="pointer-events-none"
                />
              );
            })() : null}

            {/* Rotated Selection Box + 4 Corner Resize Handles + Rotation Handle */}
            <g transform={`translate(${selCenter.x}, ${selCenter.y}) rotate(${selDeg})`}>
              {selGeom.isCircular ? (
                <circle
                  cx={0}
                  cy={0}
                  r={selW * 0.5}
                  fill="#22d3ee"
                  fillOpacity={isCanvasDragging ? 0.16 : 0.06}
                  stroke="#22d3ee"
                  strokeWidth={2}
                  strokeDasharray={isCanvasDragging ? '4 2' : undefined}
                  className="pointer-events-none"
                />
              ) : (
                <rect
                  x={-selW * 0.5}
                  y={-selH * 0.5}
                  width={selW}
                  height={selH}
                  rx={3}
                  fill="#22d3ee"
                  fillOpacity={isCanvasDragging ? 0.16 : 0.06}
                  stroke="#22d3ee"
                  strokeWidth={2}
                  strokeDasharray={isCanvasDragging ? '4 2' : undefined}
                  className="pointer-events-none"
                />
              )}

              {/* 4 Corner Resize Handles */}
              {(
                [
                  [-selW * 0.5, -selH * 0.5, 'nwse-resize'],
                  [selW * 0.5, -selH * 0.5, 'nesw-resize'],
                  [selW * 0.5, selH * 0.5, 'nwse-resize'],
                  [-selW * 0.5, selH * 0.5, 'nesw-resize'],
                ] as const
              ).map(([hx, hy, cursor], hIdx) => (
                <rect
                  key={`corner-${hIdx}`}
                  data-testid={`resize-handle-${hIdx}`}
                  x={hx - 5}
                  y={hy - 5}
                  width={10}
                  height={10}
                  rx={2}
                  fill="#0b1120"
                  stroke="#22d3ee"
                  strokeWidth={2}
                  style={{ cursor }}
                  onPointerDown={(e) => {
                    startHandleDrag(e, {
                      type: 'resize',
                      ref: selectedRef,
                      centerX: selGeom.x,
                      centerY: selGeom.y,
                      angle: selGeom.angle,
                      isCircular: selGeom.isCircular,
                    });
                  }}
                />
              ))}

              {/* Cyan Rotation / Axis Gizmo Arrow Handle */}
              {selGeom.rotatable ? (
                <g
                  data-testid="rotate-handle"
                  style={{ cursor: 'grab' }}
                  onPointerDown={(e) => {
                    startHandleDrag(e, {
                      type: 'rotate',
                      ref: selectedRef,
                      centerX: selGeom.x,
                      centerY: selGeom.y,
                    });
                  }}
                >
                  <line
                    x1={selW * 0.5}
                    y1={0}
                    x2={rotHandleDistPx}
                    y2={0}
                    stroke="#22d3ee"
                    strokeWidth={2}
                  />
                  <circle
                    cx={rotHandleDistPx}
                    cy={0}
                    r={6.5}
                    fill="#0b1120"
                    stroke="#22d3ee"
                    strokeWidth={2}
                  />
                  <circle cx={rotHandleDistPx} cy={0} r={2.2} fill="#67e8f9" />
                </g>
              ) : null}
            </g>
          </g>
        ) : null}
      </svg>
    </div>
  );
}
