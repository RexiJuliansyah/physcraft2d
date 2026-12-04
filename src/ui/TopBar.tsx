import { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Circle,
  Code2,
  Cpu,
  Crosshair,
  Dices,
  Download,
  FilePlus2,
  Grid,
  Magnet,
  FlipHorizontal2,
  FlipVertical2,
  PanelLeft,
  PanelRight,
  Play,
  Redo2,
  RotateCcw,
  Sparkles,
  Timer,
  Undo2,
  Upload,
  Volume2,
  VolumeX,
  Wrench,
} from 'lucide-react';
import { hashSeed } from '../engine/PRNG';
import { studioController } from '../controller/StudioController';
import { listStageObjects, resizeArenaBounds } from '../editor/stageEditorOps';
import type { ObstaclePresetId } from '../engine/types';
import { EXPORT_PROFILES, isWebCodecsAvailable } from '../export/ExportProfiles';
import { OBSTACLE_PRESETS } from '../obstacles/ObstaclePresets';
import { PREVIEW_TIME_MIN_MAX_SEC, useStageEditorStore } from '../store/stageEditorStore';
import { useStudioStore } from '../store/studioStore';

function formatSimTime(sec: number): string {
  const totalCs = Math.floor(sec * 100);
  const cs = totalCs % 100;
  const totalSec = Math.floor(totalCs / 100);
  const s = totalSec % 60;
  const m = Math.floor(totalSec / 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

function parseSeedInput(raw: string): number | null {
  const cleaned = raw.trim().replace(/^#/, '').replace(/-RNG$/i, '');
  if (!cleaned) return null;
  if (/^\d+$/.test(cleaned)) {
    const n = Number(cleaned);
    if (Number.isFinite(n)) return n >>> 0;
  }
  return hashSeed(cleaned);
}

function SeedPill() {
  const seed = useStudioStore((s) => s.telemetry.seed);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [editing]);

  const startEdit = () => {
    setDraft(String(seed));
    setEditing(true);
  };

  const commit = () => {
    const parsed = parseSeedInput(draft);
    setEditing(false);
    if (parsed !== null) {
      studioController.applySeed(parsed);
    }
  };

  return (
    <div className="flex h-6 items-center overflow-hidden rounded-md border border-border-subtle bg-bg-card">
      {editing ? (
        <input
          ref={inputRef}
          type="text"
          aria-label="Edit simulation seed"
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
          }}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commit();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              setEditing(false);
            }
          }}
          className="h-full w-28 bg-bg-elevated px-2 font-mono text-[11px] font-medium text-cyan-300 tabular-nums focus:outline-none"
        />
      ) : (
        <button
          type="button"
          onClick={startEdit}
          title="Click to edit seed and reset deterministically to tick 0"
          className="flex h-full items-center gap-1 px-2 font-mono text-[11px] font-medium text-text-secondary transition-colors hover:bg-bg-elevated hover:text-text-primary tabular-nums"
        >
          <span className="text-text-muted">Seed:</span>
          <span className="text-cyan-300">#{seed}-RNG</span>
        </button>
      )}
      <button
        type="button"
        onClick={() => {
          studioController.randomizeSeed();
        }}
        title="Randomize Seed & Reset (Shift+R)"
        aria-label="Randomize seed"
        className="flex h-full items-center border-l border-border-subtle px-1.5 text-text-secondary transition-colors hover:bg-bg-elevated hover:text-accent-cyan"
      >
        <Dices className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

export function TopBar() {
  const runState = useStudioStore((s) => s.telemetry.runState);
  const fps = useStudioStore((s) => s.telemetry.fps);
  const aliveCount = useStudioStore((s) => s.telemetry.aliveCount);
  const totalCount = useStudioStore((s) => s.telemetry.totalCount);
  const simTime = useStudioStore((s) => s.telemetry.simTime);
  const aspectRatio = useStudioStore((s) => s.aspectRatio);
  const exportProfileId = useStudioStore((s) => s.exportProfileId);
  const isExporting = useStudioStore((s) => s.isExporting);
  const isHuntingSeeds = useStudioStore((s) => s.isHuntingSeeds);
  const exportProgress = useStudioStore((s) => s.exportProgress);
  const autoSaveLocal = useStudioStore((s) => s.autoSaveLocal);
  const statusToast = useStudioStore((s) => s.statusToast);
  const leftPanelOpen = useStudioStore((s) => s.leftPanelOpen);
  const rightPanelOpen = useStudioStore((s) => s.rightPanelOpen);
  const audioEnabled = useStudioStore((s) => s.audioEnabled);
  const toggleLeftPanel = useStudioStore((s) => s.toggleLeftPanel);
  const toggleRightPanel = useStudioStore((s) => s.toggleRightPanel);
  const setAspectRatio = useStudioStore((s) => s.setAspectRatio);
  const setAutoSaveLocal = useStudioStore((s) => s.setAutoSaveLocal);
  const hasCustomStage = useStudioStore((s) => Boolean(s.simConfig.customStage));

  const studioMode = useStageEditorStore((s) => s.studioMode);
  const draftBlueprint = useStageEditorStore((s) => s.draftBlueprint);
  const snapStepM = useStageEditorStore((s) => s.snapStepM);
  const gridEnabled = useStageEditorStore((s) => s.gridEnabled);
  const mirrorEnabled = useStageEditorStore((s) => s.mirrorEnabled);
  const mirrorAxis = useStageEditorStore((s) => s.mirrorAxis);
  const testDropActive = useStageEditorStore((s) => s.testDropActive);
  const previewTimeSec = useStageEditorStore((s) => s.previewTimeSec);
  const undoCount = useStageEditorStore((s) => s.undoStack.length);
  const redoCount = useStageEditorStore((s) => s.redoStack.length);
  const cycleSnapStep = useStageEditorStore((s) => s.cycleSnapStep);
  const setGridEnabled = useStageEditorStore((s) => s.setGridEnabled);
  const setMirrorEnabled = useStageEditorStore((s) => s.setMirrorEnabled);
  const setMirrorAxis = useStageEditorStore((s) => s.setMirrorAxis);
  const setTestDropActive = useStageEditorStore((s) => s.setTestDropActive);
  const setPreviewTimeSec = useStageEditorStore((s) => s.setPreviewTimeSec);
  const setJsonModalOpen = useStageEditorStore((s) => s.setJsonModalOpen);
  const applyEdit = useStageEditorStore((s) => s.applyEdit);
  const undo = useStageEditorStore((s) => s.undo);
  const redo = useStageEditorStore((s) => s.redo);

  const isEditor = studioMode === 'editor';
  const stageObjectCount = isEditor ? listStageObjects(draftBlueprint).length : 0;

  const webCodecsReady = isWebCodecsAvailable();
  const activeProfile = EXPORT_PROFILES[exportProfileId];

  const [openMenu, setOpenMenu] = useState<'file' | 'scene' | 'settings' | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = () => {
      setOpenMenu(null);
    };
    window.addEventListener('pointerdown', onPointerDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
    };
  }, [openMenu]);

  const runPillStyle =
    runState === 'exporting'
      ? 'border-accent-crimson/50 bg-accent-crimson/15 text-accent-crimson animate-pulse'
      : runState === 'running'
        ? 'border-accent-lime/35 bg-accent-lime/10 text-accent-lime'
        : runState === 'winner'
          ? 'border-accent-cyan/45 bg-accent-cyan/15 text-cyan-300'
          : 'border-accent-amber/35 bg-accent-amber/10 text-accent-amber';

  const runLabel =
    runState === 'exporting'
      ? 'EXPORTING MP4'
      : runState === 'running'
        ? 'SIMULATION RUNNING'
        : runState === 'winner'
          ? 'WINNER FOUND'
          : 'PAUSED';

  return (
    <header className="shrink-0 bg-bg-header">
      {/* Hidden JSON file picker for Import Config */}
      <input
        ref={fileInputRef}
        type="file"
        accept="application/json,.json"
        aria-label="Import config JSON file"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (!file) return;
          void file.text().then((text) => {
            studioController.importConfigJson(text);
          });
        }}
      />

      {/* Row 1: Studio Header (42px) */}
      <div className="flex h-[42px] items-center justify-between gap-2 border-b border-border-subtle px-3">
        <div className="flex min-w-0 items-center gap-3">
          {/* Brand */}
          <div className="flex shrink-0 items-center gap-2 whitespace-nowrap">
            <span className="flex h-5 w-5 items-center justify-center rounded-full bg-accent-cyan/20 ring-1 ring-accent-cyan/60">
              <Sparkles className="h-3 w-3 text-accent-cyan" />
            </span>
            <span className="font-display text-sm font-bold tracking-wider text-text-primary">
              PHYSCRAFT STUDIO
            </span>
            <span className="rounded border border-border-subtle bg-bg-card px-1.5 py-0.5 font-mono text-[10px] text-text-muted">
              v1.0
            </span>
          </div>

          {/* Menu Links */}
          <nav className="relative flex shrink-0 items-center gap-1 text-xs whitespace-nowrap text-text-secondary">
            {/* File Menu (Unlocked in M3) */}
            <div
              className="relative"
              onPointerDown={(e) => {
                e.stopPropagation();
              }}
            >
              <button
                type="button"
                onClick={() => {
                  setOpenMenu(openMenu === 'file' ? null : 'file');
                }}
                className={`rounded px-2 py-1 transition-colors hover:bg-bg-elevated hover:text-text-primary ${
                  openMenu === 'file' ? 'bg-bg-elevated text-text-primary' : ''
                }`}
              >
                File
              </button>
              {openMenu === 'file' ? (
                <div className="absolute top-full left-0 z-50 mt-1 w-52 rounded-md border border-border-subtle bg-bg-panel py-1 shadow-xl">
                  <button
                    type="button"
                    onClick={() => {
                      setOpenMenu(null);
                      studioController.newExperiment();
                    }}
                    className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-slate-200 hover:bg-bg-elevated"
                  >
                    <FilePlus2 className="h-3.5 w-3.5 text-accent-cyan" />
                    <span>New Experiment</span>
                  </button>
                  <div className="my-1 border-t border-border-subtle" />
                  <button
                    type="button"
                    onClick={() => {
                      setOpenMenu(null);
                      studioController.exportConfigJson();
                    }}
                    className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-slate-200 hover:bg-bg-elevated"
                  >
                    <Download className="h-3.5 w-3.5 text-accent-cyan" />
                    <span>Export Config (JSON)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setOpenMenu(null);
                      fileInputRef.current?.click();
                    }}
                    className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-slate-200 hover:bg-bg-elevated"
                  >
                    <Upload className="h-3.5 w-3.5 text-accent-cyan" />
                    <span>Import Config (JSON)</span>
                  </button>
                </div>
              ) : null}
            </div>

            {/* Scene Menu */}
            <div
              className="relative"
              onPointerDown={(e) => {
                e.stopPropagation();
              }}
            >
              <button
                type="button"
                onClick={() => {
                  setOpenMenu(openMenu === 'scene' ? null : 'scene');
                }}
                className={`rounded px-2 py-1 transition-colors hover:bg-bg-elevated hover:text-text-primary ${
                  openMenu === 'scene' ? 'bg-bg-elevated text-text-primary' : ''
                }`}
              >
                Scene
              </button>
              {openMenu === 'scene' ? (
                <div className="absolute top-full left-0 z-50 mt-1 w-48 rounded-md border border-border-subtle bg-bg-panel py-1 shadow-xl">
                  <button
                    type="button"
                    onClick={() => {
                      setOpenMenu(null);
                      studioController.reset();
                    }}
                    className="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-slate-200 hover:bg-bg-elevated"
                  >
                    <span className="flex items-center gap-1.5">
                      <RotateCcw className="h-3.5 w-3.5 text-accent-cyan" />
                      Reset Simulation
                    </span>
                    <kbd className="font-mono text-[10px] text-text-muted">R</kbd>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setOpenMenu(null);
                      studioController.randomizeSeed();
                    }}
                    className="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-slate-200 hover:bg-bg-elevated"
                  >
                    <span className="flex items-center gap-1.5">
                      <Dices className="h-3.5 w-3.5 text-accent-cyan" />
                      Randomize Seed
                    </span>
                    <kbd className="font-mono text-[10px] text-text-muted">Shift+R</kbd>
                  </button>
                  <div className="my-1 border-t border-border-subtle" />
                  <button
                    type="button"
                    disabled={isExporting}
                    onClick={() => {
                      setOpenMenu(null);
                      studioController.openSeedHunterModal();
                    }}
                    className="flex w-full items-center justify-between px-3 py-1.5 text-left text-xs text-slate-200 hover:bg-bg-elevated disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    <span className="flex items-center gap-1.5">
                      <Crosshair className="h-3.5 w-3.5 text-accent-cyan" />
                      Batch Seed Hunter…
                    </span>
                    <span className="font-mono text-[10px] text-cyan-300">Workers</span>
                  </button>
                </div>
              ) : null}
            </div>

            <button
              type="button"
              disabled
              title="Collision wireframe debug overlay arrives in Milestone 4"
              className="cursor-not-allowed rounded px-2 py-1 text-text-muted"
            >
              Physics
            </button>

            <button
              type="button"
              onClick={() => {
                studioController.openExportModal();
              }}
              className="rounded px-2 py-1 transition-colors hover:bg-bg-elevated hover:text-text-primary"
            >
              YouTube Export
            </button>

            {/* Settings Menu */}
            <div
              className="relative"
              onPointerDown={(e) => {
                e.stopPropagation();
              }}
            >
              <button
                type="button"
                onClick={() => {
                  setOpenMenu(openMenu === 'settings' ? null : 'settings');
                }}
                className={`rounded px-2 py-1 transition-colors hover:bg-bg-elevated hover:text-text-primary ${
                  openMenu === 'settings' ? 'bg-bg-elevated text-text-primary' : ''
                }`}
              >
                Settings
              </button>
              {openMenu === 'settings' ? (
                <div className="absolute top-full left-0 z-50 mt-1 w-56 rounded-md border border-border-subtle bg-bg-panel py-1 shadow-xl">
                  <div className="px-3 py-1 font-display text-[10px] tracking-wider text-text-muted uppercase">
                    Viewport Aspect
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setAspectRatio('16:9');
                      setOpenMenu(null);
                    }}
                    className={`flex w-full items-center justify-between px-3 py-1.5 text-left text-xs hover:bg-bg-elevated ${
                      aspectRatio === '16:9' ? 'text-accent-cyan' : 'text-slate-200'
                    }`}
                  >
                    <span>16:9 Long-Form</span>
                    <span className="font-mono text-[10px]">1080p</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAspectRatio('9:16');
                      setOpenMenu(null);
                    }}
                    className={`flex w-full items-center justify-between px-3 py-1.5 text-left text-xs hover:bg-bg-elevated ${
                      aspectRatio === '9:16' ? 'text-accent-cyan' : 'text-slate-200'
                    }`}
                  >
                    <span>9:16 Shorts</span>
                    <span className="font-mono text-[10px]">1080×1920</span>
                  </button>
                  <div className="my-1 border-t border-border-subtle" />
                  <label className="flex cursor-pointer items-center justify-between px-3 py-1.5 text-xs text-slate-200 hover:bg-bg-elevated">
                    <span>Auto-Save to localStorage</span>
                    <input
                      type="checkbox"
                      checked={autoSaveLocal}
                      onChange={(e) => {
                        setAutoSaveLocal(e.target.checked);
                      }}
                      className="h-3.5 w-3.5 accent-cyan-400"
                    />
                  </label>
                </div>
              ) : null}
            </div>
          </nav>

          {/* Transient Config Import/Export Toast */}
          {statusToast ? (
            <span
              data-testid="status-toast"
              title={statusToast.text}
              className={`max-w-[210px] truncate rounded-md border px-2 py-0.5 font-mono text-[11px] whitespace-nowrap ${
                statusToast.kind === 'ok'
                  ? 'border-accent-cyan/40 bg-accent-cyan/10 text-cyan-300'
                  : 'border-accent-crimson/45 bg-accent-crimson/15 text-accent-crimson'
              }`}
            >
              {statusToast.text}
            </span>
          ) : null}
        </div>

        {/* Center: Sleek Segmented Mode Toggle [ SIMULATE | STAGE EDITOR ] */}
        <div
          role="group"
          aria-label="Studio workspace mode"
          className="flex shrink-0 items-center overflow-hidden rounded-md border border-border-subtle bg-bg-card p-0.5 whitespace-nowrap"
        >
          <button
            type="button"
            data-testid="mode-simulate-btn"
            aria-pressed={!isEditor}
            disabled={isExporting || isHuntingSeeds}
            onClick={() => {
              studioController.setStudioMode('simulate');
            }}
            className={`flex h-6 items-center gap-1.5 rounded px-2.5 font-display text-[11px] font-semibold tracking-wider whitespace-nowrap uppercase transition-colors disabled:opacity-45 ${
              !isEditor
                ? 'bg-accent-cyan/20 text-cyan-200 ring-1 ring-accent-cyan/50'
                : 'text-text-secondary hover:text-text-primary'
            }`}
          >
            <Play className="h-3 w-3" />
            <span>SIMULATE</span>
          </button>
          <button
            type="button"
            data-testid="mode-editor-btn"
            aria-pressed={isEditor}
            disabled={isExporting || isHuntingSeeds}
            onClick={() => {
              studioController.setStudioMode('editor');
            }}
            className={`flex h-6 items-center gap-1.5 rounded px-2.5 font-display text-[11px] font-semibold tracking-wider whitespace-nowrap uppercase transition-colors disabled:opacity-45 ${
              isEditor
                ? 'bg-accent-cyan/20 text-cyan-200 ring-1 ring-accent-cyan/50'
                : 'text-text-secondary hover:text-text-primary'
            }`}
          >
            <Wrench className="h-3 w-3" />
            <span>STAGE EDITOR</span>
          </button>
        </div>

        {/* Right: Test Run (Editor) + Audio Monitor Toggle + Panel Collapse + REC CTA */}
        <div className="flex shrink-0 items-center gap-2 whitespace-nowrap">
          {isEditor ? (
            <button
              type="button"
              data-testid="topbar-test-run-btn"
              onClick={() => {
                studioController.testRunEditorStage();
              }}
              className="flex h-7 items-center gap-1.5 rounded-md border border-emerald-400/65 bg-emerald-500/20 px-2.5 font-display text-[11px] font-bold tracking-wider whitespace-nowrap text-emerald-200 uppercase transition-colors hover:bg-emerald-500/35 hover:text-white"
            >
              <Play className="h-3 w-3 fill-current" />
              <span>TEST RUN</span>
            </button>
          ) : null}

          <button
            type="button"
            data-testid="audio-toggle-btn"
            onClick={() => {
              studioController.toggleAudioEnabled();
            }}
            title={
              audioEnabled
                ? 'Studio Audio ON (M) — Exports Video + Audio'
                : 'Studio Audio Muted (M) — Exports Video-Only MP4'
            }
            aria-label={audioEnabled ? 'Mute studio audio' : 'Unmute studio audio'}
            aria-pressed={!audioEnabled}
            className={`flex h-7 items-center gap-1 rounded-md border px-2 font-mono text-[11px] font-medium transition-colors ${
              audioEnabled
                ? 'border-accent-cyan/40 bg-bg-card text-accent-cyan hover:bg-bg-elevated'
                : 'border-accent-amber/45 bg-accent-amber/15 text-accent-amber hover:bg-accent-amber/25'
            }`}
          >
            {audioEnabled ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5" />}
            <span>{audioEnabled ? 'SFX' : 'MUTED'}</span>
          </button>

          <div className="flex items-center rounded-md border border-border-subtle bg-bg-card p-0.5">
            <button
              type="button"
              onClick={toggleLeftPanel}
              title={leftPanelOpen ? 'Collapse Left Panel' : 'Expand Left Panel'}
              aria-label="Toggle left panel"
              aria-pressed={leftPanelOpen}
              className={`rounded p-1 transition-colors ${
                leftPanelOpen
                  ? 'bg-bg-elevated text-accent-cyan'
                  : 'text-text-secondary hover:text-text-primary'
              }`}
            >
              <PanelLeft className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={toggleRightPanel}
              title={rightPanelOpen ? 'Collapse Right Panel' : 'Expand Right Panel'}
              aria-label="Toggle right panel"
              aria-pressed={rightPanelOpen}
              className={`rounded p-1 transition-colors ${
                rightPanelOpen
                  ? 'bg-bg-elevated text-accent-cyan'
                  : 'text-text-secondary hover:text-text-primary'
              }`}
            >
              <PanelRight className="h-3.5 w-3.5" />
            </button>
          </div>

          <button
            type="button"
            disabled={!webCodecsReady || isHuntingSeeds}
            onClick={() => {
              studioController.openExportModal();
            }}
            title={
              webCodecsReady
                ? 'Open deterministic offline WebCodecs MP4 export'
                : 'WebCodecs VideoEncoder requires Chromium, Google Chrome, or Microsoft Edge'
            }
            className={`flex h-7 items-center gap-1.5 rounded-md border px-3 font-mono text-xs font-semibold transition-colors tabular-nums ${
              !webCodecsReady
                ? 'cursor-not-allowed border-accent-crimson/35 bg-accent-crimson/10 text-accent-crimson/55'
                : isExporting
                  ? 'animate-pulse border-accent-crimson bg-accent-crimson text-white'
                  : 'border-accent-crimson/65 bg-accent-crimson/20 text-rose-200 hover:bg-accent-crimson hover:text-white'
            }`}
          >
            <Circle className="h-2.5 w-2.5 fill-current" />
            <span>
              {isExporting
                ? `REC ${exportProgress?.progressPct ?? 0}% - Encoding...`
                : `REC - ${activeProfile.shortLabel}`}
            </span>
          </button>
        </div>
      </div>

      {/* Row 2: Live Telemetry Strip / Contextual Editor Sub-Bar (34px exact height) */}
      {isEditor ? (
        <div
          data-testid="editor-subbar"
          className="flex h-[34px] items-center justify-between gap-2 border-b border-border-subtle px-3"
        >
          <div className="flex items-center gap-1.5 overflow-x-auto">
            {/* EDIT MODE Pill */}
            <div className="flex h-6 items-center gap-1.5 rounded-md border border-accent-cyan/50 bg-accent-cyan/15 px-2 font-mono text-[11px] font-semibold text-cyan-200">
              <span className="h-1.5 w-1.5 rounded-full bg-accent-cyan" />
              <span>EDIT MODE</span>
            </div>

            {/* Orientation Quick Toggle */}
            <div
              role="group"
              aria-label="Arena orientation"
              className="flex h-6 items-center overflow-hidden rounded-md border border-border-subtle bg-bg-card"
            >
              {(['horizontal', 'vertical'] as const).map((ori) => {
                const active = draftBlueprint.orientation === ori;
                return (
                  <button
                    key={ori}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      if (active) return;
                      const nextW = ori === 'horizontal' ? Math.max(48, draftBlueprint.width) : Math.min(44, draftBlueprint.width);
                      const nextH = ori === 'vertical' ? Math.max(48, draftBlueprint.height) : Math.min(36, draftBlueprint.height);
                      const resized = resizeArenaBounds(draftBlueprint, nextW, nextH, ori);
                      applyEdit(resized, null);
                      studioController.fitEditorCamera(resized);
                    }}
                    className={`h-full px-2 font-mono text-[11px] font-medium transition-colors ${
                      active
                        ? 'bg-accent-cyan/20 text-cyan-300'
                        : 'text-text-secondary hover:bg-bg-elevated hover:text-text-primary'
                    }`}
                  >
                    {ori === 'horizontal' ? 'Horizontal' : 'Vertical'}
                  </button>
                );
              })}
            </div>

            {/* Snap Cycle Button */}
            <button
              type="button"
              data-testid="editor-snap-btn"
              onClick={cycleSnapStep}
              title="Cycle Grid Snap (G): Off / 0.5m / 1.0m"
              className={`flex h-6 items-center gap-1 rounded-md border px-2 font-mono text-[11px] font-medium transition-colors tabular-nums ${
                snapStepM > 0
                  ? 'border-accent-cyan/45 bg-accent-cyan/15 text-cyan-200 hover:bg-accent-cyan/25'
                  : 'border-border-subtle bg-bg-card text-text-secondary hover:bg-bg-elevated hover:text-text-primary'
              }`}
            >
              <Magnet className="h-3 w-3 text-accent-cyan" />
              <span>Snap: {snapStepM === 0 ? 'Off' : `${snapStepM.toFixed(1)}m`}</span>
            </button>

            {/* Grid Toggle */}
            <button
              type="button"
              data-testid="editor-grid-btn"
              aria-pressed={gridEnabled}
              onClick={() => {
                setGridEnabled(!gridEnabled);
              }}
              className={`flex h-6 items-center gap-1 rounded-md border px-2 font-mono text-[11px] font-medium transition-colors ${
                gridEnabled
                  ? 'border-accent-cyan/45 bg-accent-cyan/15 text-cyan-200 hover:bg-accent-cyan/25'
                  : 'border-border-subtle bg-bg-card text-text-secondary hover:bg-bg-elevated hover:text-text-primary'
              }`}
            >
              <Grid className="h-3 w-3 text-accent-cyan" />
              <span>Grid {gridEnabled ? 'ON' : 'OFF'}</span>
            </button>

            {/* Mirror Symmetry Editing Toggle + active axis (X = vertical centerline, Y = horizontal) */}
            <div
              className={`flex h-6 items-center overflow-hidden rounded-md border font-mono text-[11px] font-medium transition-colors ${
                mirrorEnabled
                  ? 'border-pink-400/55 bg-pink-500/15 text-pink-200'
                  : 'border-border-subtle bg-bg-card text-text-secondary'
              }`}
            >
              <button
                type="button"
                data-testid="editor-mirror-btn"
                aria-pressed={mirrorEnabled}
                onClick={() => {
                  setMirrorEnabled(!mirrorEnabled);
                }}
                title="Mirror new placements and keep mirrored pairs symmetric during move / rotate / resize"
                className={`flex h-full items-center gap-1 px-2 transition-colors ${
                  mirrorEnabled ? 'hover:bg-pink-500/25' : 'hover:bg-bg-elevated hover:text-text-primary'
                }`}
              >
                {mirrorAxis === 'x' ? (
                  <FlipHorizontal2 className="h-3 w-3" />
                ) : (
                  <FlipVertical2 className="h-3 w-3" />
                )}
                <span>Mirror</span>
              </button>
              <div className="flex h-full items-stretch border-l border-border-subtle">
                {(['x', 'y'] as const).map((axis) => {
                  const active = mirrorAxis === axis;
                  return (
                    <button
                      key={axis}
                      type="button"
                      data-testid={`editor-mirror-axis-${axis}`}
                      aria-pressed={active}
                      title={axis === 'x' ? 'Reflect across vertical centerline (flip X)' : 'Reflect across horizontal centerline (flip Y)'}
                      onClick={() => setMirrorAxis(axis)}
                      className={`w-5 text-center uppercase transition-colors ${
                        active
                          ? 'bg-pink-500/35 text-pink-50'
                          : 'text-text-muted hover:bg-bg-elevated hover:text-text-primary'
                      }`}
                    >
                      {axis}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Isolated Quick Test Drop Toggle */}
            <button
              type="button"
              data-testid="editor-testdrop-btn"
              aria-pressed={testDropActive}
              onClick={() => {
                setTestDropActive(!testDropActive);
              }}
              title="Quick Test Drop — click canvas to drop isolated physics marbles"
              className={`flex h-6 items-center gap-1 rounded-md border px-2 font-mono text-[11px] font-medium transition-colors ${
                testDropActive
                  ? 'border-emerald-400/60 bg-emerald-500/20 text-emerald-200 hover:bg-emerald-500/30'
                  : 'border-border-subtle bg-bg-card text-text-secondary hover:bg-bg-elevated hover:text-text-primary'
              }`}
            >
              <Crosshair className="h-3 w-3" />
              <span>Test Drop</span>
            </button>

            {/* Schedule Preview Time Scrubber */}
            <div
              data-testid="editor-preview-time"
              className={`flex h-6 items-center gap-1.5 rounded-md border px-2 font-mono text-[11px] transition-colors ${
                previewTimeSec !== null
                  ? 'border-amber-400/55 bg-amber-500/15 text-amber-200'
                  : 'border-border-subtle bg-bg-card text-text-secondary'
              }`}
              title="Scrub object schedules without running physics"
            >
              <Timer className="h-3 w-3" />
              <input
                type="range"
                data-testid="editor-preview-time-slider"
                aria-label="Schedule preview time seconds"
                min={0}
                max={PREVIEW_TIME_MIN_MAX_SEC}
                step={0.5}
                value={previewTimeSec ?? 0}
                onChange={(e) => {
                  setPreviewTimeSec(Number(e.target.value));
                }}
                className="h-1 w-20 cursor-pointer accent-amber-400"
              />
              <span className="w-11 text-right tabular-nums">
                {previewTimeSec === null ? 'LIVE' : `${previewTimeSec.toFixed(1)}s`}
              </span>
              {previewTimeSec !== null ? (
                <button
                  type="button"
                  data-testid="editor-preview-time-reset"
                  onClick={() => {
                    setPreviewTimeSec(null);
                  }}
                  title="Disable preview time (show all objects active)"
                  aria-label="Disable schedule preview time"
                  className="rounded px-0.5 text-[11px] leading-none text-amber-300 hover:text-white"
                >
                  ×
                </button>
              ) : null}
            </div>

            {/* Clone Preset Dropdown */}
            <select
              aria-label="Clone Preset into Stage Editor"
              data-testid="editor-clone-preset-select"
              value=""
              onChange={(e) => {
                const val = e.target.value as ObstaclePresetId | '';
                if (!val) return;
                void studioController.clonePresetToEditor(val);
              }}
              className="h-6 rounded-md border border-border-subtle bg-bg-card px-2 font-mono text-[11px] text-slate-200 focus:border-border-active focus:outline-none"
            >
              <option value="">Clone Preset…</option>
              {OBSTACLE_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>

            {/* JSON Import / Export Modal Trigger */}
            <button
              type="button"
              data-testid="editor-json-btn"
              onClick={() => {
                setJsonModalOpen(true);
              }}
              className="flex h-6 items-center gap-1 rounded-md border border-border-subtle bg-bg-card px-2 font-mono text-[11px] font-medium text-slate-200 transition-colors hover:border-border-active hover:bg-bg-elevated hover:text-cyan-300"
            >
              <Code2 className="h-3 w-3 text-accent-cyan" />
              <span>JSON</span>
            </button>

            {/* Undo / Redo */}
            <div className="flex h-6 items-center overflow-hidden rounded-md border border-border-subtle bg-bg-card">
              <button
                type="button"
                data-testid="editor-undo-btn"
                disabled={undoCount === 0}
                onClick={undo}
                title="Undo (Ctrl+Z)"
                className="flex h-full items-center gap-1 border-r border-border-subtle px-2 font-mono text-[11px] text-slate-200 transition-colors hover:bg-bg-elevated hover:text-cyan-300 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Undo2 className="h-3 w-3" />
                <span>Undo</span>
              </button>
              <button
                type="button"
                data-testid="editor-redo-btn"
                disabled={redoCount === 0}
                onClick={redo}
                title="Redo (Ctrl+Y)"
                className="flex h-full items-center gap-1 px-2 font-mono text-[11px] text-slate-200 transition-colors hover:bg-bg-elevated hover:text-cyan-300 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Redo2 className="h-3 w-3" />
                <span>Redo</span>
              </button>
            </div>
          </div>

          {/* Right: Object Count & Physics Engine Badge */}
          <div className="hidden h-6 shrink-0 items-center gap-2 rounded-md border border-border-subtle bg-bg-card px-2 font-mono text-[11px] text-text-secondary sm:flex tabular-nums">
            <span>
              Objects: <strong className="text-cyan-300">{stageObjectCount}</strong>
            </span>
            <span className="text-text-muted">•</span>
            <span className="flex items-center gap-1">
              <Cpu className="h-3 w-3 text-accent-cyan" />
              <span>Physics: Rapier2D (WASM)</span>
            </span>
          </div>
        </div>
      ) : (
        <div className="flex h-[34px] items-center justify-between gap-2 border-b border-border-subtle px-3">
          <div className="flex items-center gap-2 overflow-x-auto">
            {/* Run State Pill */}
            <div
              className={`flex h-6 items-center gap-1.5 rounded-md border px-2 font-mono text-[11px] font-semibold ${runPillStyle}`}
            >
              <span className="h-1.5 w-1.5 rounded-full bg-current" />
              <span>{runLabel}</span>
            </div>

            {/* FPS Readout */}
            <div className="flex h-6 min-w-[78px] items-center justify-center gap-1 rounded-md border border-border-subtle bg-bg-card px-2 font-mono text-[11px] font-medium text-text-primary tabular-nums">
              <Activity className="h-3 w-3 text-accent-cyan" />
              <span>{fps.toFixed(1)} FPS</span>
            </div>

            {/* Entity Counter */}
            <div className="flex h-6 min-w-[138px] items-center justify-center rounded-md border border-border-subtle bg-bg-card px-2 font-mono text-[11px] font-medium text-text-primary tabular-nums">
              <span className="text-accent-cyan">{aliveCount}</span>
              <span className="mx-1 text-text-muted">/</span>
              <span>{totalCount}</span>
              <span className="ml-1 text-text-secondary">Entities</span>
            </div>

            {/* Seed Control Pill + Batch Seed Hunter trigger */}
            <SeedPill />
            {hasCustomStage ? (
              <span className="flex h-6 items-center rounded-md border border-accent-cyan/45 bg-accent-cyan/15 px-2 font-mono text-[10px] font-semibold text-cyan-200 uppercase">
                Custom Stage
              </span>
            ) : null}
            <button
              type="button"
              disabled={isExporting}
              onClick={() => {
                studioController.openSeedHunterModal();
              }}
              title="Open Batch Seed Hunter — scan candidate seeds in parallel Web Workers"
              className={`flex h-6 items-center gap-1 rounded-md border px-2 font-mono text-[11px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
                isHuntingSeeds
                  ? 'animate-pulse border-accent-cyan/70 bg-accent-cyan/20 text-cyan-200'
                  : 'border-border-subtle bg-bg-card text-text-secondary hover:border-accent-cyan/50 hover:bg-bg-elevated hover:text-cyan-300'
              }`}
            >
              <Crosshair className="h-3 w-3 text-accent-cyan" />
              <span>Hunt</span>
            </button>

            {/* Simulation Clock */}
            <div className="flex h-6 min-w-[116px] items-center justify-center gap-1 rounded-md border border-border-subtle bg-bg-card px-2 font-mono text-[11px] font-medium text-text-primary tabular-nums">
              <span className="text-text-muted">Time:</span>
              <span>{formatSimTime(simTime)}</span>
            </div>
          </div>

          {/* Engine Badge */}
          <div className="hidden h-6 shrink-0 items-center gap-1.5 rounded-md border border-border-subtle bg-bg-card px-2 font-mono text-[11px] text-text-secondary sm:flex">
            <Cpu className="h-3 w-3 text-accent-cyan" />
            <span>Physics: Rapier2D (WASM)</span>
          </div>
        </div>
      )}
    </header>
  );
}
