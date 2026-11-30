import {
  Crosshair,
  FastForward,
  Pause,
  Play,
  Plus,
  RotateCcw,
  StepForward,
  Trash2,
  X,
} from 'lucide-react';
import { studioController } from '../controller/StudioController';
import { CAMERA_LIMITS, clamp } from '../engine/constants';
import { useStudioStore } from '../store/studioStore';
import { PerfSparkline } from './PerfSparkline';
import type {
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

function formatMarkerTime(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function formatPreciseTime(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec - m * 60;
  return `${String(m).padStart(2, '0')}:${s.toFixed(1).padStart(4, '0')}`;
}

function markerAccent(category: TimelineEvent['category']): string {
  switch (category) {
    case 'spawn':
      return 'bg-accent-cyan text-cyan-300';
    case 'hazard':
      return 'bg-accent-lava text-orange-300';
    case 'gate':
      return 'bg-accent-crimson text-rose-300';
    case 'showdown':
      return 'bg-accent-violet text-purple-300';
  }
}

export function TimelineBar() {
  const runState = useStudioStore((s) => s.telemetry.runState);
  const simTime = useStudioStore((s) => s.telemetry.simTime);
  const timelineEvents = useStudioStore((s) => s.telemetry.timelineEvents);
  const speed = useStudioStore((s) => s.speed);
  const isDirty = useStudioStore((s) => s.isDirty);
  const autoRestart = useStudioStore((s) => s.autoRestartOnWinner);
  const setAutoRestart = useStudioStore((s) => s.setAutoRestartOnWinner);

  const cameraKeyframes = useStudioStore((s) => s.cameraKeyframes);
  const isDrawingZoomBox = useStudioStore((s) => s.isDrawingZoomBox);
  const selectedKeyframeId = useStudioStore((s) => s.selectedKeyframeId);
  const setSelectedKeyframeId = useStudioStore((s) => s.setSelectedKeyframeId);
  const updateCameraKeyframe = useStudioStore((s) => s.updateCameraKeyframe);
  const deleteCameraKeyframe = useStudioStore((s) => s.deleteCameraKeyframe);
  const clearCameraKeyframes = useStudioStore((s) => s.clearCameraKeyframes);
  const defaultCameraMode = useStudioStore((s) => s.camera.mode);

  // Guardrail #4: dynamically expand track max range to cover long-form camera keyframes (e.g. 90s–180s+)
  const maxTime = Math.max(
    140,
    ...timelineEvents.map((e) => e.timeSec),
    ...cameraKeyframes.map((k) => k.timeSec),
  );
  const progressPct = Math.min(100, (simTime / maxTime) * 100);
  const hasNextEvent =
    runState !== 'winner' && timelineEvents.some((e) => !e.triggered && e.timeSec > simTime + 1e-4);

  const selectedKf =
    selectedKeyframeId !== null
      ? (cameraKeyframes.find((k) => k.id === selectedKeyframeId) ?? null)
      : null;

  return (
    <footer className="relative flex h-[116px] shrink-0 items-center gap-3 border-t border-border-subtle bg-bg-panel px-3 py-2">
      {/* Compact Upward-Floating Camera Keyframe Editor Popover (never affects outer scrollHeight) */}
      {selectedKf ? (
        <div
          data-testid="keyframe-editor-popover"
          className="absolute bottom-full left-3 z-30 mb-2 w-[480px] max-w-[calc(100vw-24px)] rounded-lg border border-border-active bg-bg-card/96 p-2.5 shadow-2xl backdrop-blur-md"
        >
          <div className="mb-2 flex items-center justify-between gap-2 border-b border-border-subtle pb-1.5">
            <div className="flex items-center gap-2">
              <span
                className={`inline-block h-2.5 w-2.5 rotate-45 border ${
                  selectedKf.type === 'manual'
                    ? 'border-emerald-200 bg-emerald-400'
                    : 'border-amber-200 bg-accent-amber'
                }`}
              />
              <span className="font-display text-[11px] font-semibold tracking-wider text-slate-200 uppercase">
                Camera Keyframe
              </span>
              <span className="rounded bg-bg-elevated px-1.5 py-0.5 font-mono text-[10px] text-cyan-300 tabular-nums">
                {formatPreciseTime(selectedKf.timeSec)} • {selectedKf.zoomMultiplier.toFixed(2)}x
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

      {/* Left: Event Timeline + Camera Keyframes + Transport & Speed */}
      <div className="flex h-full min-w-0 flex-1 flex-col justify-between">
        {/* Top half: Event Timeline Header + Track with Milestones & Camera Keyframe Diamonds */}
        <div className="space-y-1">
          <div className="flex items-center justify-between gap-2">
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

                {cameraKeyframes.length > 0 ? (
                  <button
                    type="button"
                    data-testid="clear-keyframes-btn"
                    onClick={clearCameraKeyframes}
                    title={`Clear all ${cameraKeyframes.length} camera keyframe(s)`}
                    className="flex h-5 items-center gap-1 rounded border border-border-subtle bg-bg-header px-1.5 font-mono text-[10px] text-text-secondary transition-colors hover:border-accent-crimson/50 hover:text-rose-300"
                  >
                    <span className="tabular-nums">◆ {cameraKeyframes.length}</span>
                    <span>Clear Keys</span>
                  </button>
                ) : null}
              </div>
            </div>

            <span className="font-mono text-[10px] text-text-secondary tabular-nums">
              {formatMarkerTime(simTime)} / {formatMarkerTime(maxTime)}
            </span>
          </div>

          <div className="relative h-7 rounded border border-border-subtle bg-bg-header/90 px-2">
            {/* Base progress track */}
            <div className="absolute inset-x-2 top-1/2 h-1 -translate-y-1/2 rounded-full bg-bg-elevated">
              <div
                className="h-full rounded-full bg-accent-cyan/75 transition-[width] duration-100"
                style={{ width: `${progressPct}%` }}
              />
            </div>

            {/* Scheduled milestone ticks */}
            <div className="relative flex h-full items-center justify-between gap-1">
              {timelineEvents.map((ev) => {
                const isFuture = !ev.triggered && ev.timeSec > simTime + 1e-4 && runState !== 'winner';
                const accent = markerAccent(ev.category);
                return (
                  <button
                    key={ev.id}
                    type="button"
                    disabled={!isFuture}
                    onClick={() => {
                      if (isFuture) studioController.fastForwardTo(ev.timeSec);
                    }}
                    title={
                      isFuture
                        ? `Fast-forward deterministically to ${formatMarkerTime(ev.timeSec)} ${ev.label}`
                        : `${formatMarkerTime(ev.timeSec)} ${ev.label} (${ev.triggered ? 'Triggered' : 'Active'})`
                    }
                    className={`flex items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[10px] transition-colors ${
                      ev.triggered
                        ? 'bg-bg-card/90 text-slate-200'
                        : isFuture
                          ? 'cursor-pointer bg-bg-header/95 text-text-secondary hover:bg-bg-elevated hover:text-text-primary'
                          : 'bg-bg-header/95 text-text-muted'
                    }`}
                  >
                    <span
                      className={`inline-block h-2 w-0.5 rounded-full ${accent.split(' ')[0] ?? 'bg-accent-cyan'} ${
                        ev.triggered ? 'opacity-100' : 'opacity-45'
                      }`}
                    />
                    <span className="tabular-nums">{formatMarkerTime(ev.timeSec)}</span>
                    <span className="hidden lg:inline">{ev.label}</span>
                  </button>
                );
              })}
            </div>

            {/* Camera Keyframe Diamond Markers (◆) along the bottom track edge */}
            {cameraKeyframes.map((kf) => {
              const pct = clamp((kf.timeSec / maxTime) * 100, 1.5, 98.5);
              const isSelected = kf.id === selectedKeyframeId;
              const isManual = kf.type === 'manual';
              return (
                <button
                  key={kf.id}
                  type="button"
                  data-testid="camera-keyframe-marker"
                  data-kf-id={kf.id}
                  data-kf-type={kf.type}
                  style={{ left: `${pct}%` }}
                  onClick={() => {
                    setSelectedKeyframeId(isSelected ? null : kf.id);
                  }}
                  aria-label={`Camera keyframe at ${formatPreciseTime(kf.timeSec)} (${isManual ? 'Pinned Area' : 'Auto'}, ${kf.zoomMultiplier.toFixed(2)}x)`}
                  title={`Camera Keyframe @ ${formatPreciseTime(kf.timeSec)} • ${isManual ? 'Pinned Area' : 'Auto-Director'} • ${kf.zoomMultiplier.toFixed(2)}x (${kf.transition})`}
                  className="group absolute bottom-0 z-10 -translate-x-1/2 translate-y-1/2 p-1 focus:outline-none"
                >
                  <span
                    className={`block h-2.5 w-2.5 rotate-45 border shadow transition-transform ${
                      isManual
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
