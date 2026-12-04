import { useEffect, useRef, useState } from 'react';
import type {
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
} from 'react';
import {
  Crosshair,
  FastForward,
  Loader2,
  Maximize2,
  Minus,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Sparkles,
  StepForward,
  Trash2,
  X,
} from 'lucide-react';
import { studioController } from '../controller/StudioController';
import {
  clearStageObjects,
  createStarterStageBlueprint,
} from '../editor/stageEditorOps';
import { CAMERA_LIMITS, clamp } from '../engine/constants';
import { useStageEditorStore } from '../store/stageEditorStore';
import { useStudioStore } from '../store/studioStore';
import { PerfSparkline } from './PerfSparkline';
import type {
  CameraKeyframe,
  CameraKeyframeTransition,
  CameraMode,
  SpeedMultiplier,
  TimelineEvent,
} from '../engine/types';

const SPEEDS: readonly SpeedMultiplier[] = [1, 2, 4, 8, 'MAX'];

const TRANSITIONS: readonly { readonly key: CameraKeyframeTransition; readonly label: string }[] = [
  { key: 'smooth', label: 'Smooth' },
  { key: 'linear', label: 'Linear' },
  { key: 'cut', label: 'Cut' },
];

const KF_DRAG_THRESHOLD_PX = 4;

function formatMarkerTime(sec: number): string {
  const safe = Math.max(0, sec);
  const m = Math.floor(safe / 60);
  const s = Math.floor(safe % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function formatPreciseTime(sec: number): string {
  const safe = Math.max(0, sec);
  const m = Math.floor(safe / 60);
  const s = safe - m * 60;
  return `${String(m).padStart(2, '0')}:${s.toFixed(1).padStart(4, '0')}`;
}

function parseTimestampInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.includes(':')) {
    const parts = trimmed.split(':');
    if (parts.length !== 2) return null;
    const mins = Number(parts[0]);
    const secs = Number(parts[1]);
    if (!Number.isFinite(mins) || !Number.isFinite(secs) || mins < 0 || secs < 0) return null;
    return mins * 60 + secs;
  }
  const secs = Number(trimmed);
  if (!Number.isFinite(secs) || secs < 0) return null;
  return secs;
}

function tickAccentClass(category: TimelineEvent['category']): string {
  switch (category) {
    case 'spawn':
      return 'bg-accent-cyan';
    case 'hazard':
      return 'bg-accent-lava';
    case 'gate':
      return 'bg-accent-crimson';
    case 'showdown':
      return 'bg-accent-violet';
  }
}

interface HoverTrackInfo {
  readonly pct: number;
  readonly timeSec: number;
}

interface KeyframeDragState {
  readonly id: string;
  readonly startClientX: number;
  moved: boolean;
}

export function TimelineBar() {
  const studioMode = useStageEditorStore((s) => s.studioMode);
  const draftBlueprint = useStageEditorStore((s) => s.draftBlueprint);
  const editorZoom = useStageEditorStore((s) => s.editorZoom);
  const cursorWorldPos = useStageEditorStore((s) => s.cursorWorldPos);
  const applyEdit = useStageEditorStore((s) => s.applyEdit);

  const runState = useStudioStore((s) => s.telemetry.runState);
  const simTime = useStudioStore((s) => s.telemetry.simTime);
  const timelineEvents = useStudioStore((s) => s.telemetry.timelineEvents);
  const speed = useStudioStore((s) => s.speed);
  const isDirty = useStudioStore((s) => s.isDirty);
  const autoRestart = useStudioStore((s) => s.autoRestartOnWinner);
  const setAutoRestart = useStudioStore((s) => s.setAutoRestartOnWinner);

  const timelineBufferedSec = useStudioStore((s) => s.timelineBufferedSec);
  const timelineActualDurationSec = useStudioStore((s) => s.timelineActualDurationSec);
  const isScrubbing = useStudioStore((s) => s.isScrubbing);
  const scrubTimeSec = useStudioStore((s) => s.scrubTimeSec);
  const isSeeking = useStudioStore((s) => s.isSeeking);

  const cameraKeyframes = useStudioStore((s) => s.cameraKeyframes);
  const isDrawingZoomBox = useStudioStore((s) => s.isDrawingZoomBox);
  const isSuggestingZoomBoxes = useStudioStore((s) => s.isSuggestingZoomBoxes);
  const isExporting = useStudioStore((s) => s.isExporting);
  const isHuntingSeeds = useStudioStore((s) => s.isHuntingSeeds);
  const selectedKeyframeId = useStudioStore((s) => s.selectedKeyframeId);
  const setSelectedKeyframeId = useStudioStore((s) => s.setSelectedKeyframeId);
  const updateCameraKeyframe = useStudioStore((s) => s.updateCameraKeyframe);
  const deleteCameraKeyframe = useStudioStore((s) => s.deleteCameraKeyframe);
  const clearCameraKeyframes = useStudioStore((s) => s.clearCameraKeyframes);
  const defaultCameraMode = useStudioStore((s) => s.camera.mode);

  const trackInnerRef = useRef<HTMLDivElement>(null);
  const keyframeRailRef = useRef<HTMLDivElement>(null);
  const jumpInputRef = useRef<HTMLInputElement>(null);
  const scrubbingPointerIdRef = useRef<number | null>(null);
  const latestScrubTimeRef = useRef<number>(0);
  const kfDragRef = useRef<KeyframeDragState | null>(null);

  const [hoverInfo, setHoverInfo] = useState<HoverTrackInfo | null>(null);
  const [hoveredEventId, setHoveredEventId] = useState<string | null>(null);
  const [isEditingTime, setIsEditingTime] = useState(false);
  const [timeDraft, setTimeDraft] = useState('');

  useEffect(() => {
    if (isEditingTime && jumpInputRef.current) {
      jumpInputRef.current.focus();
      jumpInputRef.current.select();
    }
  }, [isEditingTime]);

  const displayTime = scrubTimeSec ?? simTime;

  // Lock total duration to seed's actual winner duration once pre-bake finishes, while still
  // expanding if the user placed a camera keyframe or seeked beyond it.
  const maxTime =
    timelineActualDurationSec !== null
      ? Math.max(
          1,
          timelineActualDurationSec,
          displayTime,
          ...cameraKeyframes.map((k) => k.timeSec + (k.holdSec ?? 0)),
        )
      : Math.max(
          140,
          timelineBufferedSec,
          displayTime,
          ...timelineEvents.map((e) => e.timeSec),
          ...cameraKeyframes.map((k) => k.timeSec + (k.holdSec ?? 0)),
        );

  const suggestedBoxCount = cameraKeyframes.filter((k) => k.source === 'autoSuggest').length;

  const progressPct = clamp((displayTime / maxTime) * 100, 0, 100);
  const bufferedPct = clamp((timelineBufferedSec / maxTime) * 100, 0, 100);

  const hasNextEvent =
    runState !== 'winner' &&
    timelineEvents.some((e) => !e.triggered && e.timeSec > displayTime + 1e-4);

  const visibleEvents = timelineEvents.filter((ev) => ev.timeSec <= maxTime + 1e-4);
  const hoveredEvent =
    hoveredEventId !== null ? (visibleEvents.find((e) => e.id === hoveredEventId) ?? null) : null;

  const selectedKf =
    selectedKeyframeId !== null
      ? (cameraKeyframes.find((k) => k.id === selectedKeyframeId) ?? null)
      : null;

  const clientXToTime = (el: HTMLElement | null, clientX: number): { pct: number; timeSec: number } => {
    if (!el) return { pct: 0, timeSec: 0 };
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return { pct: 0, timeSec: 0 };
    const ratio = clamp((clientX - rect.left) / rect.width, 0, 1);
    const timeSec = Math.round(ratio * maxTime * 100) / 100;
    return { pct: ratio * 100, timeSec };
  };

  // ---- Video-Player Track Pointer Handlers ----
  const handleTrackPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    // Ignore pointer downs originating on event tick buttons (they have their own direct click handler)
    if ((e.target as HTMLElement).closest('[data-event-tick="true"]')) return;
    const { timeSec } = clientXToTime(trackInnerRef.current, e.clientX);
    e.currentTarget.setPointerCapture(e.pointerId);
    scrubbingPointerIdRef.current = e.pointerId;
    latestScrubTimeRef.current = timeSec;
    setHoveredEventId(null);
    studioController.beginScrub();
    studioController.scrubToTime(timeSec);
  };

  const handleTrackPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const info = clientXToTime(trackInnerRef.current, e.clientX);
    setHoverInfo(info);
    if (scrubbingPointerIdRef.current === e.pointerId) {
      latestScrubTimeRef.current = info.timeSec;
      studioController.scrubToTime(info.timeSec);
    }
  };

  const handleTrackPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (scrubbingPointerIdRef.current !== e.pointerId) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    scrubbingPointerIdRef.current = null;
    const { timeSec } = clientXToTime(trackInnerRef.current, e.clientX);
    latestScrubTimeRef.current = timeSec;
    studioController.commitScrub(timeSec);
  };

  const handleTrackPointerCancel = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (scrubbingPointerIdRef.current !== e.pointerId) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    scrubbingPointerIdRef.current = null;
    studioController.commitScrub(latestScrubTimeRef.current);
  };

  const handleTrackKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 5 : 1;
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      studioController.seekToTime(clamp(displayTime + step, 0, maxTime));
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      studioController.seekToTime(clamp(displayTime - step, 0, maxTime));
    } else if (e.key === 'Home') {
      e.preventDefault();
      studioController.seekToTime(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      studioController.seekToTime(maxTime);
    }
  };

  // ---- Camera Keyframe Diamond Drag-to-Retime Handlers ----
  const handleKeyframePointerDown = (
    e: ReactPointerEvent<HTMLButtonElement>,
    kf: CameraKeyframe,
  ) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    kfDragRef.current = {
      id: kf.id,
      startClientX: e.clientX,
      moved: false,
    };
  };

  const handleKeyframePointerMove = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const drag = kfDragRef.current;
    if (!drag) return;
    if (!drag.moved && Math.abs(e.clientX - drag.startClientX) >= KF_DRAG_THRESHOLD_PX) {
      drag.moved = true;
    }
    if (drag.moved) {
      const { timeSec } = clientXToTime(keyframeRailRef.current, e.clientX);
      const rounded = Math.round(timeSec * 10) / 10;
      updateCameraKeyframe(drag.id, { timeSec: clamp(rounded, 0, maxTime) });
    }
  };

  const handleKeyframePointerUp = (
    e: ReactPointerEvent<HTMLButtonElement>,
    kf: CameraKeyframe,
  ) => {
    const drag = kfDragRef.current;
    if (!drag || drag.id !== kf.id) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    kfDragRef.current = null;
    if (!drag.moved) {
      setSelectedKeyframeId(selectedKeyframeId === kf.id ? null : kf.id);
    }
  };

  // ---- Clickable mm:ss Jump Input Handlers ----
  const openTimeEditor = () => {
    setTimeDraft(formatMarkerTime(displayTime));
    setIsEditingTime(true);
  };

  const commitTimeEditor = () => {
    const parsed = parseTimestampInput(timeDraft);
    setIsEditingTime(false);
    if (parsed !== null) {
      studioController.seekToTime(clamp(parsed, 0, maxTime));
    }
  };

  const handleTimeInputKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      commitTimeEditor();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setIsEditingTime(false);
    }
  };

  // Tooltip shown above the slider track: hovered event tick OR drag/hover timestamp
  const activeTooltip = hoveredEvent
    ? {
        pct: clamp((hoveredEvent.timeSec / maxTime) * 100, 4, 96),
        text: `${formatMarkerTime(hoveredEvent.timeSec)} • ${hoveredEvent.label}`,
        isEvent: true,
      }
    : isScrubbing
      ? {
          pct: clamp(progressPct, 4, 96),
          text: formatPreciseTime(displayTime),
          isEvent: false,
        }
      : hoverInfo
        ? {
            pct: clamp(hoverInfo.pct, 4, 96),
            text: formatPreciseTime(hoverInfo.timeSec),
            isEvent: false,
          }
        : null;

  if (studioMode === 'editor') {
    const zoomPct = Math.round(editorZoom * 100);
    return (
      <footer
        data-testid="editor-bottom-bar"
        className="relative flex h-[116px] shrink-0 items-center gap-3 border-t border-border-subtle bg-bg-panel px-3 py-2"
      >
        {/* Left: Stage Editor Actions & Shortcut Hints */}
        <div className="flex min-w-0 flex-1 flex-col justify-between gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border-subtle bg-bg-header/75 px-3 py-2">
            <span className="font-display text-[10px] font-semibold tracking-wider text-accent-cyan uppercase">
              Stage Editor Shortcuts
            </span>
            <span className="font-mono text-[11px] text-text-secondary">
              Drag: Move · Alt+Drag: Clone · Shift+Click: Multi · Space+Drag: Pan · Wheel:
              Zoom · G: Snap · R: Rotate ·
              Del: Delete · Ctrl+Z/Y · F: Fit
            </span>
          </div>

          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <button
                type="button"
                data-testid="editor-reset-btn"
                onClick={() => {
                  const starter = createStarterStageBlueprint(draftBlueprint.orientation);
                  applyEdit(starter, null);
                  studioController.fitEditorCamera(starter);
                }}
                className="flex h-8 items-center gap-1.5 rounded-md border border-border-subtle bg-bg-elevated px-3 text-xs font-medium text-text-primary transition-colors hover:border-border-active"
              >
                <RotateCcw className="h-3.5 w-3.5 text-text-secondary" />
                <span>Reset</span>
              </button>

              <button
                type="button"
                data-testid="editor-bottom-test-run-btn"
                onClick={() => {
                  studioController.testRunEditorStage();
                }}
                className="flex h-8 items-center gap-1.5 rounded-md border border-emerald-400/65 bg-emerald-500/20 px-4 text-xs font-semibold text-emerald-200 transition-colors hover:bg-emerald-500/35 hover:text-white"
              >
                <Play className="h-3.5 w-3.5 fill-current" />
                <span>Test Run</span>
              </button>

              <button
                type="button"
                data-testid="editor-clear-btn"
                onClick={() => {
                  applyEdit(clearStageObjects(draftBlueprint), null);
                }}
                className="flex h-8 items-center gap-1.5 rounded-md border border-accent-crimson/40 bg-accent-crimson/10 px-3 text-xs font-medium text-rose-200 transition-colors hover:bg-accent-crimson/25"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Clear</span>
              </button>
            </div>

            <div className="flex items-center gap-3 font-mono text-[11px] text-text-muted tabular-nums">
              <span data-testid="editor-cursor-readout">
                Cursor:{' '}
                <span className="text-cyan-300/90">
                  {cursorWorldPos
                    ? `${cursorWorldPos.x.toFixed(1)}m, ${cursorWorldPos.y.toFixed(1)}m`
                    : '--, --'}
                </span>
              </span>
              <span className="text-border-active">•</span>
              <span>
                Arena: {Number(draftBlueprint.width.toFixed(1))}m ×{' '}
                {Number(draftBlueprint.height.toFixed(1))}m ({draftBlueprint.orientation})
              </span>
            </div>
          </div>
        </div>

        {/* Right: Zoom Controls + WebGL2 Badge (exact 260px width matching PerfSparkline) */}
        <div className="flex h-full w-[260px] shrink-0 flex-col justify-between rounded-lg border border-border-subtle bg-bg-card p-2.5">
          <div className="flex items-center justify-between">
            <span className="font-display text-[10px] font-semibold tracking-wider text-text-secondary uppercase">
              Editor Viewport
            </span>
            <span className="font-mono text-[11px] font-semibold text-cyan-300 tabular-nums">
              {zoomPct}%
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              aria-label="Zoom out"
              onClick={() => {
                studioController.zoomEditorCamera(0.84);
              }}
              className="flex h-7 w-8 items-center justify-center rounded-md border border-border-subtle bg-bg-elevated text-slate-200 transition-colors hover:border-border-active hover:text-cyan-300"
            >
              <Minus className="h-3.5 w-3.5" />
            </button>
            <div className="flex h-7 flex-1 items-center justify-center rounded-md border border-border-subtle bg-bg-header font-mono text-[11px] text-slate-200 tabular-nums">
              Zoom {zoomPct}%
            </div>
            <button
              type="button"
              aria-label="Zoom in"
              onClick={() => {
                studioController.zoomEditorCamera(1.19);
              }}
              className="flex h-7 w-8 items-center justify-center rounded-md border border-border-subtle bg-bg-elevated text-slate-200 transition-colors hover:border-border-active hover:text-cyan-300"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              data-testid="editor-fit-btn"
              onClick={() => {
                studioController.fitEditorCamera();
              }}
              title="Fit Arena to Viewport (F)"
              className="flex h-7 items-center gap-1 rounded-md border border-accent-cyan/45 bg-accent-cyan/15 px-2.5 font-mono text-[11px] font-semibold text-cyan-200 transition-colors hover:bg-accent-cyan/25"
            >
              <Maximize2 className="h-3 w-3" />
              <span>Fit</span>
            </button>
          </div>

          <div className="flex items-center justify-between font-mono text-[10px] text-text-muted">
            <span>Zero-WASM Preview</span>
            <span className="text-accent-cyan">WebGL2</span>
          </div>
        </div>
      </footer>
    );
  }

  return (
    <footer className="relative flex h-[116px] shrink-0 items-center gap-3 border-t border-border-subtle bg-bg-panel px-3 py-2">
      {/* Compact Upward-Floating Camera Keyframe Editor Popover (never affects outer scrollHeight) */}
      {selectedKf ? (
        <div
          data-testid="keyframe-editor-popover"
          className="absolute bottom-full left-3 z-30 mb-2 w-[480px] max-w-[calc(100vw-24px)] rounded-lg border border-border-active bg-bg-card/96 p-2.5 shadow-2xl backdrop-blur-md"
        >
          <div className="mb-2 flex items-center justify-between gap-2 border-b border-border-subtle pb-1.5">
            <div className="flex min-w-0 items-center gap-2">
              <span
                className={`inline-block h-2.5 w-2.5 shrink-0 rotate-45 border ${
                  selectedKf.source === 'autoSuggest'
                    ? 'border-violet-200 bg-violet-400'
                    : selectedKf.type === 'manual'
                      ? 'border-emerald-200 bg-emerald-400'
                      : 'border-amber-200 bg-accent-amber'
                }`}
              />
              <span className="truncate font-display text-[11px] font-semibold tracking-wider text-slate-200 uppercase">
                {selectedKf.label ?? 'Camera Keyframe'}
              </span>
              {selectedKf.source === 'autoSuggest' ? (
                <span className="shrink-0 rounded border border-violet-400/45 bg-violet-500/20 px-1.5 py-px font-mono text-[9px] font-semibold text-violet-200 uppercase">
                  Suggested
                </span>
              ) : null}
              <span className="shrink-0 rounded bg-bg-elevated px-1.5 py-0.5 font-mono text-[10px] text-cyan-300 tabular-nums">
                {formatPreciseTime(selectedKf.timeSec)} • {selectedKf.zoomMultiplier.toFixed(2)}x
                {selectedKf.holdSec ? ` • ${selectedKf.holdSec.toFixed(1)}s` : ''}
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                setSelectedKeyframeId(null);
              }}
              aria-label="Close keyframe editor"
              className="rounded p-0.5 text-text-muted transition-colors hover:bg-bg-elevated hover:text-text-primary"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="grid grid-cols-2 gap-x-3 gap-y-2 text-xs">
            {/* Time (s) */}
            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <label htmlFor="kf-time-input" className="text-[11px] text-slate-300">
                  Time (s)
                </label>
                <span className="font-mono text-[10px] text-text-muted tabular-nums">
                  {formatPreciseTime(selectedKf.timeSec)}
                </span>
              </div>
              <input
                id="kf-time-input"
                type="number"
                min={0}
                max={900}
                step={0.1}
                value={selectedKf.timeSec}
                onChange={(e) => {
                  const parsed = Number(e.target.value);
                  if (Number.isFinite(parsed) && parsed >= 0) {
                    updateCameraKeyframe(selectedKf.id, { timeSec: parsed });
                  }
                }}
                className="w-full rounded border border-border-subtle bg-bg-elevated px-2 py-1 font-mono text-[11px] text-cyan-300 tabular-nums focus:border-border-active focus:outline-none"
              />
            </div>

            {/* Type: Pinned Area vs Auto-Director */}
            <div className="space-y-1">
              <span className="block text-[11px] text-slate-300">Mode</span>
              <div className="flex overflow-hidden rounded border border-border-subtle bg-bg-header">
                <button
                  type="button"
                  aria-pressed={selectedKf.type === 'manual'}
                  onClick={() => {
                    studioController.setKeyframeType(selectedKf.id, 'manual');
                  }}
                  className={`flex-1 border-r border-border-subtle py-1 font-mono text-[10px] font-semibold transition-colors ${
                    selectedKf.type === 'manual'
                      ? 'bg-emerald-500/20 text-emerald-300'
                      : 'text-text-secondary hover:bg-bg-elevated hover:text-text-primary'
                  }`}
                >
                  Pinned Area
                </button>
                <button
                  type="button"
                  aria-pressed={selectedKf.type === 'auto'}
                  onClick={() => {
                    studioController.setKeyframeType(selectedKf.id, 'auto');
                  }}
                  className={`flex-1 py-1 font-mono text-[10px] font-semibold transition-colors ${
                    selectedKf.type === 'auto'
                      ? 'bg-accent-amber/20 text-amber-300'
                      : 'text-text-secondary hover:bg-bg-elevated hover:text-text-primary'
                  }`}
                >
                  Auto
                </button>
              </div>
            </div>

            {/* Zoom Multiplier Slider */}
            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <label htmlFor="kf-zoom-slider" className="text-[11px] text-slate-300">
                  Zoom
                </label>
                <span className="font-mono text-[11px] text-cyan-300 tabular-nums">
                  {selectedKf.zoomMultiplier.toFixed(2)}x
                </span>
              </div>
              <input
                id="kf-zoom-slider"
                type="range"
                min={CAMERA_LIMITS.keyframeZoom.min}
                max={CAMERA_LIMITS.keyframeZoom.max}
                step={CAMERA_LIMITS.keyframeZoom.step}
                value={selectedKf.zoomMultiplier}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  if (Number.isFinite(val)) {
                    updateCameraKeyframe(selectedKf.id, { zoomMultiplier: val });
                  }
                }}
                className="studio-slider w-full"
              />
            </div>

            {/* Transition: Smooth / Linear / Cut */}
            <div className="space-y-1">
              <span className="block text-[11px] text-slate-300">Transition In</span>
              <div className="flex overflow-hidden rounded border border-border-subtle bg-bg-header">
                {TRANSITIONS.map((tr) => {
                  const active = selectedKf.transition === tr.key;
                  return (
                    <button
                      key={tr.key}
                      type="button"
                      aria-pressed={active}
                      onClick={() => {
                        updateCameraKeyframe(selectedKf.id, { transition: tr.key });
                      }}
                      className={`flex-1 border-r border-border-subtle py-1 font-mono text-[10px] font-semibold transition-colors last:border-r-0 ${
                        active
                          ? 'bg-accent-cyan/20 text-cyan-300'
                          : 'text-text-secondary hover:bg-bg-elevated hover:text-text-primary'
                      }`}
                    >
                      {tr.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Hold Duration (only shown for Manual Zoom Box keyframes) */}
            {selectedKf.type === 'manual' ? (
              <div className="col-span-2 flex items-center justify-between gap-2">
                <label htmlFor="kf-hold-input" className="text-[11px] text-slate-300">
                  Hold Duration (s) <span className="text-[10px] text-text-muted">(0 = point key)</span>
                </label>
                <div className="flex items-center gap-1.5">
                  <input
                    id="kf-hold-input"
                    data-testid="kf-hold-input"
                    type="number"
                    min={CAMERA_LIMITS.keyframeHoldSec.min}
                    max={CAMERA_LIMITS.keyframeHoldSec.max}
                    step={CAMERA_LIMITS.keyframeHoldSec.step}
                    value={selectedKf.holdSec ?? 0}
                    onChange={(e) => {
                      const parsed = Number(e.target.value);
                      if (Number.isFinite(parsed) && parsed >= 0) {
                        updateCameraKeyframe(selectedKf.id, { holdSec: parsed });
                      }
                    }}
                    className="w-20 rounded border border-border-subtle bg-bg-elevated px-2 py-1 text-right font-mono text-[11px] text-cyan-300 tabular-nums focus:border-border-active focus:outline-none"
                  />
                  <span className="font-mono text-[10px] text-text-muted">sec</span>
                </div>
              </div>
            ) : null}

            {/* Auto-Director Mode Selector (only shown for Auto keyframes) */}
            {selectedKf.type === 'auto' ? (
              <div className="col-span-2 flex items-center justify-between gap-2">
                <label htmlFor="kf-automode-select" className="text-[11px] text-slate-300">
                  Auto-Director Target
                </label>
                <select
                  id="kf-automode-select"
                  value={selectedKf.autoMode ?? defaultCameraMode}
                  onChange={(e) => {
                    updateCameraKeyframe(selectedKf.id, {
                      autoMode: e.target.value as CameraMode,
                    });
                  }}
                  className="rounded border border-border-subtle bg-bg-elevated px-2 py-1 text-[11px] text-text-primary focus:border-border-active focus:outline-none"
                >
                  <option value="smartDirector">Smart Auto-Director</option>
                  <option value="leadCluster">Focus Lead Cluster</option>
                  <option value="followLeader">Follow #1 Leader</option>
                  <option value="fullArena">Full Arena</option>
                </select>
              </div>
            ) : null}
          </div>

          {/* Action Row: Redraw Box, Jump to Time, Delete */}
          <div className="mt-2.5 flex items-center justify-between gap-1.5 border-t border-border-subtle pt-2">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  studioController.enterDrawZoomBox(selectedKf.id);
                }}
                className="flex items-center gap-1 rounded border border-accent-cyan/45 bg-accent-cyan/15 px-2 py-1 text-[11px] font-medium text-cyan-300 transition-colors hover:bg-accent-cyan/25"
              >
                <Crosshair className="h-3 w-3" />
                <span>Redraw Box</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  studioController.jumpToKeyframeTime(selectedKf.timeSec);
                }}
                className="flex items-center gap-1 rounded border border-border-subtle bg-bg-elevated px-2 py-1 text-[11px] font-medium text-slate-200 transition-colors hover:border-border-active hover:text-text-primary"
              >
                <FastForward className="h-3 w-3" />
                <span>Jump to Time</span>
              </button>
            </div>

            <button
              type="button"
              onClick={() => {
                deleteCameraKeyframe(selectedKf.id);
              }}
              className="flex items-center gap-1 rounded border border-accent-crimson/40 bg-accent-crimson/10 px-2 py-1 text-[11px] font-medium text-rose-300 transition-colors hover:bg-accent-crimson/20"
            >
              <Trash2 className="h-3 w-3" />
              <span>Delete</span>
            </button>
          </div>
        </div>
      ) : null}

      {/* Left: Video-Player Slider + Camera Keyframe Rail + Transport & Speed */}
      <div className="flex h-full min-w-0 flex-1 flex-col justify-between">
        {/* Top half: Toolbar + Decluttered Linear Video-Player Slider + Slim Keyframe Sub-Rail */}
        <div className="space-y-0.5">
          {/* Header Row */}
          <div className="flex h-5 items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="font-display text-[11px] font-semibold tracking-wider text-text-secondary uppercase">
                Event Timeline
              </span>

              {/* Camera Keyframe & Draw Zoom Box Compact Toolbar */}
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  data-testid="draw-zoom-box-btn"
                  aria-pressed={isDrawingZoomBox}
                  onClick={() => {
                    if (isDrawingZoomBox) {
                      studioController.cancelDrawZoomBox();
                    } else {
                      studioController.enterDrawZoomBox(null);
                    }
                  }}
                  title="Drag directly on the canvas to frame a pinned Camera Keyframe at the current time"
                  className={`flex h-5 items-center gap-1 rounded border px-1.5 font-mono text-[10px] font-semibold transition-colors ${
                    isDrawingZoomBox
                      ? 'border-accent-cyan bg-accent-cyan/25 text-cyan-200'
                      : 'border-border-subtle bg-bg-elevated text-slate-200 hover:border-border-active hover:text-cyan-300'
                  }`}
                >
                  <Crosshair className="h-3 w-3" />
                  <span>Draw Zoom Box</span>
                </button>

                <button
                  type="button"
                  data-testid="add-keyframe-btn"
                  onClick={() => {
                    studioController.addKeyframeAtCurrentPose();
                  }}
                  title="Add a Camera Keyframe at the current time and camera pose"
                  className="flex h-5 items-center gap-0.5 rounded border border-border-subtle bg-bg-elevated px-1.5 font-mono text-[10px] font-medium text-slate-200 transition-colors hover:border-border-active hover:text-emerald-300"
                >
                  <Plus className="h-3 w-3" />
                  <span>Keyframe</span>
                </button>

                <button
                  type="button"
                  data-testid="auto-suggest-zoom-btn"
                  disabled={isSuggestingZoomBoxes || isExporting || isHuntingSeeds}
                  onClick={() => {
                    void studioController.autoSuggestZoomBoxes();
                  }}
                  title="Headlessly scan this seed and auto-place 3–6 high-drama Draw Zoom Boxes"
                  className={`flex h-5 items-center gap-1 rounded border px-1.5 font-mono text-[10px] font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                    isSuggestingZoomBoxes
                      ? 'border-violet-400/70 bg-violet-500/25 text-violet-200'
                      : suggestedBoxCount > 0
                        ? 'border-violet-400/50 bg-violet-500/15 text-violet-200 hover:bg-violet-500/25'
                        : 'border-border-subtle bg-bg-elevated text-slate-200 hover:border-violet-400/60 hover:text-violet-200'
                  }`}
                >
                  {isSuggestingZoomBoxes ? (
                    <>
                      <Loader2 className="h-3 w-3 animate-spin" />
                      <span>Scanning…</span>
                    </>
                  ) : (
                    <>
                      <Sparkles className="h-3 w-3 text-violet-300" />
                      <span>Auto-Suggest</span>
                      {suggestedBoxCount > 0 ? (
                        <span
                          data-testid="suggested-box-count-badge"
                          className="rounded bg-violet-400/25 px-1 py-px text-[9px] text-violet-100 tabular-nums"
                        >
                          {suggestedBoxCount} {suggestedBoxCount === 1 ? 'box' : 'boxes'}
                        </span>
                      ) : null}
                    </>
                  )}
                </button>

                {cameraKeyframes.length > 0 ? (
                  <button
                    type="button"
                    data-testid="clear-keyframes-btn"
                    onClick={clearCameraKeyframes}
                    title={`Clear all ${cameraKeyframes.length} Zoom Box / Camera Keyframe(s)`}
                    className="flex h-5 items-center gap-1 rounded border border-border-subtle bg-bg-header px-1.5 font-mono text-[10px] text-text-secondary transition-colors hover:border-accent-crimson/50 hover:text-rose-300"
                  >
                    <span className="tabular-nums">◆ {cameraKeyframes.length}</span>
                    <span>Clear Zoom Boxes</span>
                  </button>
                ) : null}
              </div>
            </div>

            {/* Right: Sync indicator + Clickable mm:ss / Duration Readout */}
            <div className="flex items-center gap-2">
              {isSeeking ? (
                <span
                  data-testid="timeline-seeking-badge"
                  className="flex items-center gap-1 rounded bg-accent-cyan/15 px-1.5 py-px font-mono text-[10px] text-cyan-300"
                >
                  <Loader2 className="h-2.5 w-2.5 animate-spin" />
                  <span>Syncing</span>
                </span>
              ) : null}

              {isEditingTime ? (
                <div className="flex items-center gap-1">
                  <input
                    ref={jumpInputRef}
                    data-testid="timeline-time-input"
                    data-jump-input="true"
                    type="text"
                    value={timeDraft}
                    onChange={(e) => {
                      setTimeDraft(e.target.value);
                    }}
                    onKeyDown={handleTimeInputKeyDown}
                    onBlur={() => {
                      setIsEditingTime(false);
                    }}
                    placeholder="mm:ss"
                    aria-label="Jump to timestamp (mm:ss)"
                    className="h-5 w-14 rounded border border-accent-cyan/60 bg-bg-elevated px-1.5 font-mono text-[10px] text-cyan-200 tabular-nums focus:outline-none"
                  />
                  <span className="font-mono text-[10px] text-text-muted tabular-nums">
                    / {formatMarkerTime(maxTime)}
                  </span>
                </div>
              ) : (
                <button
                  type="button"
                  data-testid="timeline-time-readout"
                  onClick={openTimeEditor}
                  title="Click to type a target timestamp (mm:ss) and press Enter to jump"
                  className="rounded px-1.5 py-0.5 font-mono text-[10px] text-text-secondary tabular-nums transition-colors hover:bg-bg-elevated hover:text-cyan-300"
                >
                  <span className="text-slate-100">{formatMarkerTime(displayTime)}</span>
                  <span className="text-text-muted"> / {formatMarkerTime(maxTime)}</span>
                </button>
              )}
            </div>
          </div>

          {/* Linear Video-Player Time Slider Track (zero inline event text clutter) */}
          <div
            data-testid="timeline-scrubber-track"
            role="slider"
            tabIndex={0}
            aria-label="Simulation timeline scrubber"
            aria-valuemin={0}
            aria-valuemax={Math.round(maxTime * 100) / 100}
            aria-valuenow={Math.round(displayTime * 100) / 100}
            aria-valuetext={`${formatPreciseTime(displayTime)} of ${formatMarkerTime(maxTime)}`}
            onPointerDown={handleTrackPointerDown}
            onPointerMove={handleTrackPointerMove}
            onPointerUp={handleTrackPointerUp}
            onPointerCancel={handleTrackPointerCancel}
            onPointerLeave={() => {
              setHoverInfo(null);
              setHoveredEventId(null);
            }}
            onKeyDown={handleTrackKeyDown}
            className="group/track relative flex h-6 cursor-pointer items-center rounded border border-border-subtle bg-bg-header/90 px-2.5 select-none focus:border-border-active focus:outline-none"
          >
            {/* Floating Timestamp / Event Tick Tooltip */}
            {activeTooltip ? (
              <div
                data-testid="timeline-hover-tooltip"
                style={{ left: `${activeTooltip.pct}%` }}
                className={`pointer-events-none absolute bottom-full z-20 mb-1.5 -translate-x-1/2 rounded border px-1.5 py-0.5 font-mono text-[10px] whitespace-nowrap shadow-lg tabular-nums ${
                  activeTooltip.isEvent
                    ? 'border-accent-cyan/50 bg-bg-card/95 text-cyan-200'
                    : 'border-border-subtle bg-bg-card/95 text-slate-100'
                }`}
              >
                {activeTooltip.text}
              </div>
            ) : null}

            {/* Inner Linear Coordinate Rail */}
            <div ref={trackInnerRef} className="relative h-full w-full">
              {/* Layer 1: Dark base track */}
              <div className="absolute inset-x-0 top-1/2 h-1.5 -translate-y-1/2 overflow-hidden rounded-full bg-slate-800/95">
                {/* Layer 2: Pre-bake buffered range bar */}
                <div
                  data-testid="timeline-buffered-bar"
                  className="absolute inset-y-0 left-0 rounded-full bg-slate-500/45 transition-[width] duration-150"
                  style={{ width: `${bufferedPct}%` }}
                />
                {/* Layer 3: Cyan elapsed progress fill */}
                <div
                  data-testid="timeline-progress-bar"
                  className="absolute inset-y-0 left-0 rounded-full bg-accent-cyan"
                  style={{ width: `${progressPct}%` }}
                />
              </div>

              {/* Minimal Color-Coded Vertical Event Ticks along Top Edge (no inline text) */}
              {visibleEvents.map((ev) => {
                const pct = clamp((ev.timeSec / maxTime) * 100, 0, 100);
                const passed = ev.timeSec <= displayTime + 1e-4;
                const isHovered = hoveredEventId === ev.id;
                return (
                  <button
                    key={ev.id}
                    type="button"
                    data-testid="timeline-event-tick"
                    data-event-tick="true"
                    data-event-id={ev.id}
                    style={{ left: `${pct}%` }}
                    onMouseEnter={() => {
                      setHoveredEventId(ev.id);
                    }}
                    onMouseLeave={() => {
                      setHoveredEventId((prev) => (prev === ev.id ? null : prev));
                    }}
                    onClick={(e) => {
                      e.stopPropagation();
                      studioController.seekToTime(ev.timeSec);
                    }}
                    aria-label={`${formatMarkerTime(ev.timeSec)} ${ev.label}`}
                    className="absolute top-0 z-10 flex h-3.5 w-3 -translate-x-1/2 items-start justify-center pt-0.5 focus:outline-none"
                  >
                    <span
                      className={`block w-[3px] rounded-full transition-all ${tickAccentClass(ev.category)} ${
                        isHovered
                          ? 'h-3 scale-x-125 opacity-100'
                          : passed
                            ? 'h-2 opacity-95'
                            : 'h-2 opacity-55 hover:opacity-100'
                      }`}
                    />
                  </button>
                );
              })}

              {/* Layer 4: Crisp Draggable Playhead Thumb */}
              <div
                data-testid="timeline-playhead"
                style={{ left: `${progressPct}%` }}
                className={`pointer-events-none absolute top-1/2 z-10 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border border-white/80 bg-accent-cyan shadow-[0_0_8px_rgba(34,211,238,0.85)] transition-transform ${
                  isScrubbing
                    ? 'scale-125 ring-2 ring-cyan-300/60'
                    : 'group-hover/track:scale-115'
                }`}
              />
            </div>
          </div>

          {/* Dedicated Slim Camera Keyframe Sub-Rail (aligned 1:1 with slider linear scale) */}
          <div
            data-testid="camera-keyframe-rail"
            className="relative flex h-4 items-center px-2.5"
          >
            <div ref={keyframeRailRef} className="relative h-full w-full">
              <div className="absolute inset-x-0 top-1/2 h-px -translate-y-1/2 bg-border-subtle/70" />
              {cameraKeyframes.length === 0 ? (
                <span className="pointer-events-none absolute top-1/2 left-0 -translate-y-1/2 font-mono text-[9px] text-text-muted/70">
                  Camera Keyframes Rail
                </span>
              ) : null}

              {/* Zoom Box Hold Segment Bars (clickable to jump & inspect) */}
              {cameraKeyframes.map((kf) => {
                if (kf.type !== 'manual' || !kf.holdSec || kf.holdSec <= 0) return null;
                const startPct = clamp((kf.timeSec / maxTime) * 100, 0, 100);
                const endPct = clamp(((kf.timeSec + kf.holdSec) / maxTime) * 100, startPct, 100);
                const widthPct = Math.max(0.9, endPct - startPct);
                const isSelected = kf.id === selectedKeyframeId;
                const isSuggested = kf.source === 'autoSuggest';
                return (
                  <button
                    key={`seg-${kf.id}`}
                    type="button"
                    data-testid="camera-zoom-segment"
                    data-kf-id={kf.id}
                    data-kf-source={kf.source ?? 'manual'}
                    style={{ left: `${startPct}%`, width: `${widthPct}%` }}
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedKeyframeId(kf.id);
                      studioController.jumpToKeyframeTime(kf.timeSec);
                    }}
                    title={`${kf.label ?? 'Zoom Box'} @ ${formatPreciseTime(kf.timeSec)} (${kf.holdSec.toFixed(1)}s hold, ${kf.zoomMultiplier.toFixed(2)}x) — click to jump & inspect`}
                    aria-label={`${kf.label ?? 'Zoom Box'} from ${formatPreciseTime(kf.timeSec)} for ${kf.holdSec.toFixed(1)} seconds`}
                    className={`absolute top-1/2 z-[5] h-2 -translate-y-1/2 rounded-full border transition-all focus:outline-none ${
                      isSuggested
                        ? isSelected
                          ? 'border-violet-200 bg-violet-400/75 shadow-[0_0_8px_rgba(167,139,250,0.85)]'
                          : 'border-violet-300/60 bg-violet-500/45 hover:bg-violet-400/70'
                        : isSelected
                          ? 'border-emerald-200 bg-emerald-400/75 shadow-[0_0_8px_rgba(52,211,153,0.8)]'
                          : 'border-emerald-300/60 bg-emerald-500/40 hover:bg-emerald-400/65'
                    }`}
                  />
                );
              })}

              {cameraKeyframes.map((kf) => {
                const pct = clamp((kf.timeSec / maxTime) * 100, 0, 100);
                const isSelected = kf.id === selectedKeyframeId;
                const isManual = kf.type === 'manual';
                const isSuggested = kf.source === 'autoSuggest';
                return (
                  <button
                    key={kf.id}
                    type="button"
                    data-testid="camera-keyframe-marker"
                    data-kf-id={kf.id}
                    data-kf-type={kf.type}
                    data-kf-source={kf.source ?? 'manual'}
                    style={{ left: `${pct}%` }}
                    onPointerDown={(e) => {
                      handleKeyframePointerDown(e, kf);
                    }}
                    onPointerMove={handleKeyframePointerMove}
                    onPointerUp={(e) => {
                      handleKeyframePointerUp(e, kf);
                    }}
                    aria-label={`Camera keyframe at ${formatPreciseTime(kf.timeSec)} (${isManual ? 'Pinned Area' : 'Auto'}, ${kf.zoomMultiplier.toFixed(2)}x)`}
                    title={`${kf.label ? `${kf.label} • ` : ''}Camera Keyframe @ ${formatPreciseTime(kf.timeSec)} • ${isManual ? 'Pinned Area' : 'Auto-Director'} • ${kf.zoomMultiplier.toFixed(2)}x${kf.holdSec ? ` • ${kf.holdSec.toFixed(1)}s hold` : ''} (${kf.transition}) — click to edit or drag to retime`}
                    className="group absolute top-1/2 z-10 -translate-x-1/2 -translate-y-1/2 cursor-grab p-1 active:cursor-grabbing focus:outline-none"
                  >
                    <span
                      className={`block h-2.5 w-2.5 rotate-45 border shadow transition-transform ${
                        isSuggested
                          ? 'border-violet-200 bg-violet-400'
                          : isManual
                            ? 'border-emerald-200 bg-emerald-400'
                            : 'border-amber-200 bg-accent-amber'
                      } ${
                        isSelected
                          ? 'scale-125 ring-2 ring-white'
                          : 'group-hover:scale-125 group-hover:ring-1 group-hover:ring-cyan-200'
                      }`}
                    />
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Bottom half: Transport + Auto-Restart + Speed Multiplier */}
        <div className="flex items-center justify-between gap-2">
          {/* Transport Buttons */}
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                studioController.reset();
              }}
              title={
                isDirty
                  ? 'Reset required to apply structural changes (R)'
                  : 'Reset Simulation to 00:00 (R)'
              }
              className={`relative flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors ${
                isDirty
                  ? 'border-accent-amber/60 bg-accent-amber/15 text-accent-amber hover:bg-accent-amber/25'
                  : 'border-border-subtle bg-bg-elevated text-slate-200 hover:border-border-active hover:text-text-primary'
              }`}
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Reset</span>
              {isDirty ? (
                <>
                  <span className="rounded bg-accent-amber/20 px-1 py-px font-mono text-[10px] font-semibold">
                    Reset Required
                  </span>
                  <span
                    data-testid="dirty-indicator"
                    className="absolute -top-1 -right-1 h-2.5 w-2.5 animate-pulse rounded-full bg-accent-amber ring-2 ring-bg-panel"
                  />
                </>
              ) : null}
            </button>

            <button
              type="button"
              onClick={() => {
                studioController.togglePlayPause();
              }}
              title="Play / Pause (Space)"
              className="flex h-8 min-w-[82px] items-center justify-center gap-1.5 rounded-md border border-accent-cyan/45 bg-accent-cyan/15 px-3 text-xs font-semibold text-cyan-300 transition-colors hover:bg-accent-cyan/25"
            >
              {runState === 'running' ? (
                <>
                  <Pause className="h-3.5 w-3.5" />
                  <span>Pause</span>
                </>
              ) : (
                <>
                  <Play className="h-3.5 w-3.5" />
                  <span>{runState === 'winner' ? 'Replay' : 'Play'}</span>
                </>
              )}
            </button>

            <button
              type="button"
              disabled={runState === 'winner'}
              onClick={() => {
                studioController.stepOneTick();
              }}
              title="Step +1 Fixed Tick (1/60s) [.]"
              className="flex h-8 items-center gap-1 rounded-md border border-border-subtle bg-bg-elevated px-2.5 text-xs font-medium text-slate-200 transition-colors hover:border-border-active hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-50"
            >
              <StepForward className="h-3.5 w-3.5" />
              <span>+1 Tick</span>
            </button>

            <button
              type="button"
              disabled={!hasNextEvent}
              onClick={() => {
                studioController.jumpToNextEvent();
              }}
              title="Jump to Next Scheduled Event (deterministic fast-forward)"
              className="flex h-8 items-center gap-1 rounded-md border border-border-subtle bg-bg-elevated px-2.5 text-xs font-medium text-slate-200 transition-colors hover:border-border-active hover:text-accent-cyan disabled:cursor-not-allowed disabled:bg-bg-card disabled:text-text-muted"
            >
              <FastForward className="h-3.5 w-3.5" />
              <span>Next Event</span>
            </button>
          </div>

          {/* Auto-Restart + Speed Multiplier */}
          <div className="flex items-center gap-3">
            <label
              className="hidden cursor-pointer items-center gap-1.5 text-[11px] text-text-secondary hover:text-text-primary xl:flex"
              title="Automatically randomize seed and restart 2s after a winner is crowned (preview only)"
            >
              <input
                type="checkbox"
                checked={autoRestart}
                onChange={(e) => {
                  setAutoRestart(e.target.checked);
                }}
                className="h-3.5 w-3.5 accent-cyan-400"
              />
              <span>Auto-Restart on Winner</span>
            </label>

            <div className="flex items-center gap-1.5">
              <span className="font-display text-[10px] font-semibold tracking-wider text-text-muted uppercase">
                Speed
              </span>
              <div
                role="group"
                aria-label="Simulation speed multiplier"
                className="flex items-center overflow-hidden rounded-md border border-border-subtle bg-bg-header"
              >
                {SPEEDS.map((s) => {
                  const active = speed === s;
                  const isMax = s === 'MAX';
                  const label = isMax ? 'MAX' : `${s}x`;
                  const activeClass = isMax
                    ? 'bg-accent-amber/20 text-accent-amber border-accent-amber/50'
                    : 'bg-accent-cyan/20 text-cyan-300 border-accent-cyan/50';
                  return (
                    <button
                      key={label}
                      type="button"
                      aria-pressed={active}
                      onClick={() => {
                        studioController.setSpeed(s);
                      }}
                      className={`h-7 min-w-[36px] border-r border-border-subtle px-2 font-mono text-[11px] font-semibold transition-colors last:border-r-0 ${
                        active
                          ? activeClass
                          : 'text-text-secondary hover:bg-bg-elevated hover:text-text-primary'
                      }`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Right: Rolling 60-sample Perf Sparkline */}
      <PerfSparkline />
    </footer>
  );
}
