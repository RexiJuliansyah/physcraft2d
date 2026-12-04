import { useState } from 'react';
import type { DragEvent as ReactDragEvent, ReactNode } from 'react';
import {
  ArrowRightLeft,
  ChevronDown,
  ChevronRight,
  CircleDot,
  Cog,
  Disc3,
  DoorClosed,
  Flame,
  Flag,
  Hammer,
  LayoutGrid,
  MoveDiagonal,
  Orbit,
  Palette,
  ScanLine,
  Skull,
  SlidersHorizontal,
  Square,
  Target,
  Wind,
  Zap,
} from 'lucide-react';
import { studioController } from '../controller/StudioController';
import {
  resizeArenaBounds,
  updateStageGlobalRules,
  type StageObjectKind,
} from '../editor/stageEditorOps';
import { addStageObjectWithMirror } from '../editor/stageEditorBatchOps';
import { PIXELS_PER_METER, STAGE_LIMITS } from '../engine/constants';
import type {
  StageGlobalRulesSpec,
  StageGravityFlipRuleSpec,
  StageInfectionRuleSpec,
  StageSizeGrowthRuleSpec,
} from '../obstacles/StageBlueprint';
import { useStageEditorStore } from '../store/stageEditorStore';
import { useStudioStore } from '../store/studioStore';
import { SliderControl, ToggleRow } from './controls';

export const STAGE_DRAG_MIME = 'application/x-physcraft-stage-kind';

interface PaletteItemDef {
  readonly kind: StageObjectKind;
  readonly label: string;
  readonly accent: string;
  readonly icon: ReactNode;
}

interface PaletteGroupDef {
  readonly key: 'structures' | 'hazards' | 'zones';
  readonly label: string;
  readonly items: readonly PaletteItemDef[];
}

const PALETTE_GROUPS: readonly PaletteGroupDef[] = [
  {
    key: 'structures',
    label: 'Structures',
    items: [
      { kind: 'wall', label: 'Wall', accent: 'text-blue-400', icon: <Square className="h-3.5 w-3.5" /> },
      { kind: 'ramp', label: 'Ramp', accent: 'text-cyan-400', icon: <MoveDiagonal className="h-3.5 w-3.5" /> },
      { kind: 'bumper', label: 'Bumper', accent: 'text-indigo-400', icon: <CircleDot className="h-3.5 w-3.5" /> },
      { kind: 'spinner', label: 'Spinner', accent: 'text-orange-400', icon: <Cog className="h-3.5 w-3.5" /> },
      { kind: 'piston', label: 'Crush Piston', accent: 'text-amber-400', icon: <Hammer className="h-3.5 w-3.5" /> },
      { kind: 'conveyorBelt', label: 'Conveyor Belt', accent: 'text-cyan-300', icon: <ArrowRightLeft className="h-3.5 w-3.5" /> },
      { kind: 'boostPad', label: 'Boost Pad', accent: 'text-emerald-400', icon: <Zap className="h-3.5 w-3.5" /> },
    ],
  },
  {
    key: 'hazards',
    label: 'Hazards',
    items: [
      { kind: 'sawblade', label: 'Sawblade', accent: 'text-orange-500', icon: <Disc3 className="h-3.5 w-3.5" /> },
      { kind: 'windZone', label: 'Wind Jet', accent: 'text-sky-400', icon: <Wind className="h-3.5 w-3.5" /> },
      { kind: 'closingWall', label: 'Closing Wall', accent: 'text-rose-400', icon: <DoorClosed className="h-3.5 w-3.5" /> },
      { kind: 'lavaZone', label: 'Lava Zone', accent: 'text-orange-400', icon: <Flame className="h-3.5 w-3.5" /> },
      { kind: 'blackHole', label: 'Black Hole', accent: 'text-violet-400', icon: <Orbit className="h-3.5 w-3.5" /> },
      { kind: 'laserBeam', label: 'Laser Sweeper', accent: 'text-red-400', icon: <ScanLine className="h-3.5 w-3.5" /> },
      { kind: 'suddenDeathGate', label: 'Sudden Death Gate', accent: 'text-rose-300', icon: <Skull className="h-3.5 w-3.5" /> },
    ],
  },
  {
    key: 'zones',
    label: 'Zones',
    items: [
      { kind: 'spawnZone', label: 'Spawn Zone', accent: 'text-cyan-300', icon: <Target className="h-3.5 w-3.5" /> },
      { kind: 'finishGate', label: 'Finish Gate', accent: 'text-emerald-400', icon: <Flag className="h-3.5 w-3.5" /> },
    ],
  },
];

const PALETTE_ITEM_COUNT = PALETTE_GROUPS.reduce((sum, group) => sum + group.items.length, 0);

type MutableGlobalRules = {
  infection?: StageInfectionRuleSpec;
  sizeGrowth?: StageSizeGrowthRuleSpec;
  gravityFlip?: StageGravityFlipRuleSpec;
};

export function StagePalettePanel() {
  const open = useStudioStore((s) => s.leftPanelOpen);
  const visualTheme = useStudioStore((s) => s.fx.visualTheme);
  const setVisualTheme = useStudioStore((s) => s.setVisualTheme);

  const draft = useStageEditorStore((s) => s.draftBlueprint);
  const selectedRef = useStageEditorStore((s) => s.selectedRef);
  const mirrorEnabled = useStageEditorStore((s) => s.mirrorEnabled);
  const mirrorAxis = useStageEditorStore((s) => s.mirrorAxis);
  const snapStepM = useStageEditorStore((s) => s.snapStepM);
  const editorPanX = useStageEditorStore((s) => s.editorPanX);
  const editorPanY = useStageEditorStore((s) => s.editorPanY);
  const applyEdit = useStageEditorStore((s) => s.applyEdit);
  const beginGesture = useStageEditorStore((s) => s.beginGesture);
  const updateDraftTransient = useStageEditorStore((s) => s.updateDraftTransient);
  const commitGesture = useStageEditorStore((s) => s.commitGesture);

  const [arenaSetupOpen, setArenaSetupOpen] = useState(true);
  const [globalRulesOpen, setGlobalRulesOpen] = useState(true);

  if (!open) return null;

  const stageRules = draft.stageRules;
  const enabledRuleCount = [
    stageRules?.infection?.enabled,
    stageRules?.sizeGrowth?.enabled,
    stageRules?.gravityFlip?.enabled,
  ].filter(Boolean).length;

  const commitStageRules = (next: StageGlobalRulesSpec | undefined) => {
    applyEdit(updateStageGlobalRules(draft, next), selectedRef);
  };
  const transientStageRules = (next: StageGlobalRulesSpec | undefined) => {
    updateDraftTransient(updateStageGlobalRules(draft, next), selectedRef);
  };

  const toggleGlobalRule = (
    key: 'infection' | 'sizeGrowth' | 'gravityFlip',
    enabled: boolean,
  ) => {
    const next: MutableGlobalRules = { ...(stageRules ?? {}) };
    if (enabled) {
      if (key === 'infection') next.infection = { ...next.infection, enabled: true };
      else if (key === 'sizeGrowth') next.sizeGrowth = { ...next.sizeGrowth, enabled: true };
      else next.gravityFlip = { ...next.gravityFlip, enabled: true };
    } else if (key === 'infection') {
      delete next.infection;
    } else if (key === 'sizeGrowth') {
      delete next.sizeGrowth;
    } else {
      delete next.gravityFlip;
    }
    commitStageRules(Object.keys(next).length > 0 ? next : undefined);
  };

  const withInfection = (patch: Partial<StageInfectionRuleSpec>): StageGlobalRulesSpec => ({
    ...(stageRules ?? {}),
    infection: {
      ...stageRules?.infection,
      enabled: stageRules?.infection?.enabled ?? true,
      ...patch,
    },
  });
  const withSizeGrowth = (patch: Partial<StageSizeGrowthRuleSpec>): StageGlobalRulesSpec => ({
    ...(stageRules ?? {}),
    sizeGrowth: {
      ...stageRules?.sizeGrowth,
      enabled: stageRules?.sizeGrowth?.enabled ?? true,
      ...patch,
    },
  });
  const withGravityFlip = (patch: Partial<StageGravityFlipRuleSpec>): StageGlobalRulesSpec => ({
    ...(stageRules ?? {}),
    gravityFlip: {
      ...stageRules?.gravityFlip,
      enabled: stageRules?.gravityFlip?.enabled ?? true,
      ...patch,
    },
  });

  const handleQuickPlace = (kind: StageObjectKind) => {
    const centerX = editorPanX / PIXELS_PER_METER;
    const centerY = editorPanY / PIXELS_PER_METER;
    const res = addStageObjectWithMirror(
      draft,
      kind,
      centerX,
      centerY,
      snapStepM,
      mirrorEnabled,
      mirrorAxis,
    );
    applyEdit(res.blueprint, res.selection.length > 0 ? res.selection : res.selected);
  };

  const handleDragStart = (e: ReactDragEvent<HTMLButtonElement>, kind: StageObjectKind) => {
    e.dataTransfer.setData(STAGE_DRAG_MIME, kind);
    e.dataTransfer.setData('text/plain', kind);
    e.dataTransfer.effectAllowed = 'copy';
  };

  return (
    <aside
      data-testid="stage-palette-panel"
      className="flex w-[280px] min-w-[260px] shrink-0 flex-col border-r border-border-subtle bg-bg-panel"
    >
      <div className="flex h-8 shrink-0 items-center justify-between border-b border-border-subtle px-3">
        <span className="font-display text-[11px] font-semibold tracking-wider text-text-secondary uppercase">
          Stage Builder Palette
        </span>
      </div>

      <div
        data-testid="stage-palette-scroll"
        className="panel-scroll flex-1 space-y-2 overflow-y-auto p-2"
      >
        {/* Card 1: Collapsible Compact Arena Setup */}
        <section className="rounded-lg border border-border-subtle bg-bg-card p-2.5">
          <button
            type="button"
            aria-expanded={arenaSetupOpen}
            onClick={() => {
              setArenaSetupOpen((prev) => !prev);
            }}
            className="flex w-full items-center justify-between gap-2 text-left"
          >
            <div className="flex items-center gap-1.5 text-slate-200">
              <span className="text-accent-cyan">
                <SlidersHorizontal className="h-3.5 w-3.5" />
              </span>
              <h2 className="font-display text-[11px] font-semibold tracking-wider uppercase">
                Arena Setup
              </h2>
            </div>
            <span className="flex items-center gap-1 font-mono text-[10px] text-text-muted tabular-nums">
              {!arenaSetupOpen ? (
                <span>
                  {Math.round(draft.width)}×{Math.round(draft.height)}m
                </span>
              ) : null}
              {arenaSetupOpen ? (
                <ChevronDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5" />
              )}
            </span>
          </button>

          {arenaSetupOpen ? (
            <div className="mt-2 space-y-1.5">
              <div
                role="group"
                aria-label="Stage orientation"
                className="grid grid-cols-2 overflow-hidden rounded-md border border-border-subtle bg-bg-header"
              >
                {(['horizontal', 'vertical'] as const).map((ori) => {
                  const active = draft.orientation === ori;
                  return (
                    <button
                      key={ori}
                      type="button"
                      aria-pressed={active}
                      onClick={() => {
                        if (active) return;
                        const nextW =
                          ori === 'horizontal'
                            ? Math.max(48, draft.width)
                            : Math.min(44, draft.width);
                        const nextH =
                          ori === 'vertical'
                            ? Math.max(48, draft.height)
                            : Math.min(36, draft.height);
                        const resized = resizeArenaBounds(draft, nextW, nextH, ori);
                        applyEdit(resized, null);
                        studioController.fitEditorCamera(resized);
                      }}
                      className={`py-1 font-mono text-[11px] font-medium transition-colors ${
                        active
                          ? 'bg-accent-cyan/20 text-cyan-200'
                          : 'text-text-secondary hover:bg-bg-elevated hover:text-text-primary'
                      }`}
                    >
                      {ori === 'horizontal' ? 'Horizontal' : 'Vertical'}
                    </button>
                  );
                })}
              </div>

              <SliderControl
                label="Width"
                value={Math.round(draft.width)}
                min={STAGE_LIMITS.width.min}
                max={STAGE_LIMITS.width.max}
                step={2}
                displayValue={`${Math.round(draft.width)}m`}
                onGestureStart={() => {
                  beginGesture(false);
                }}
                onChange={(val) => {
                  updateDraftTransient(resizeArenaBounds(draft, val, draft.height));
                }}
                onGestureEnd={commitGesture}
              />

              <SliderControl
                label="Height"
                value={Math.min(120, Math.round(draft.height))}
                min={STAGE_LIMITS.height.min}
                max={120}
                step={2}
                displayValue={`${Math.round(draft.height)}m`}
                onGestureStart={() => {
                  beginGesture(false);
                }}
                onChange={(val) => {
                  updateDraftTransient(resizeArenaBounds(draft, draft.width, val));
                }}
                onGestureEnd={commitGesture}
              />

              {/* Compact Visual Style Quick Toggle */}
              <div className="space-y-1 pt-0.5">
                <div className="flex items-center gap-1 text-[11px] text-slate-300">
                  <Palette className="h-3 w-3 text-accent-cyan" />
                  <span>Preview Style</span>
                </div>
                <div
                  role="group"
                  aria-label="Editor preview style"
                  className="grid grid-cols-2 overflow-hidden rounded-md border border-border-subtle bg-bg-header"
                >
                  <button
                    type="button"
                    aria-pressed={visualTheme === 'industrial25d'}
                    onClick={() => {
                      setVisualTheme('industrial25d');
                    }}
                    className={`py-1 font-mono text-[11px] font-medium transition-colors ${
                      visualTheme === 'industrial25d'
                        ? 'bg-accent-cyan/20 text-cyan-200'
                        : 'text-text-secondary hover:bg-bg-elevated hover:text-text-primary'
                    }`}
                  >
                    2.5D Sci-Fi
                  </button>
                  <button
                    type="button"
                    aria-pressed={visualTheme === 'blueprintFlat'}
                    onClick={() => {
                      setVisualTheme('blueprintFlat');
                    }}
                    className={`py-1 font-mono text-[11px] font-medium transition-colors ${
                      visualTheme === 'blueprintFlat'
                        ? 'bg-accent-cyan/20 text-cyan-200'
                        : 'text-text-secondary hover:bg-bg-elevated hover:text-text-primary'
                    }`}
                  >
                    2D Blueprint
                  </button>
                </div>
              </div>
            </div>
          ) : null}
        </section>

        {/* Card 2: Grouped Drag & Click Obstacle Palette */}
        <section className="rounded-lg border border-border-subtle bg-bg-card p-2.5">
          <header className="mb-1.5 flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-slate-200">
              <span className="text-accent-cyan">
                <LayoutGrid className="h-3.5 w-3.5" />
              </span>
              <h2 className="font-display text-[11px] font-semibold tracking-wider uppercase">
                Obstacle Palette
              </h2>
            </div>
            <span className="rounded bg-bg-elevated px-1.5 py-0.5 font-mono text-[10px] font-medium text-text-muted">
              {PALETTE_ITEM_COUNT}
            </span>
          </header>

          <p className="mb-2 text-[10px] leading-snug text-text-muted">
            Drag onto canvas or click to drop at center.
          </p>

          <div className="space-y-2.5">
            {PALETTE_GROUPS.map((group) => (
              <div key={group.key} className="space-y-1">
                <div className="flex items-center justify-between px-0.5">
                  <span className="font-mono text-[9px] font-semibold tracking-wider text-text-muted uppercase">
                    {group.label}
                  </span>
                  <span className="font-mono text-[9px] text-text-muted/70 tabular-nums">
                    {group.items.length}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  {group.items.map((item) => (
                    <button
                      key={item.kind}
                      type="button"
                      draggable
                      data-testid={`palette-item-${item.kind}`}
                      onDragStart={(e) => {
                        handleDragStart(e, item.kind);
                      }}
                      onClick={() => {
                        handleQuickPlace(item.kind);
                      }}
                      title={`Drag or click to add ${item.label}`}
                      className="group flex items-center gap-1.5 rounded-md border border-border-subtle bg-bg-elevated/75 px-2 py-1.5 text-left transition-all hover:border-border-active hover:bg-bg-elevated active:scale-[0.98]"
                    >
                      <span className={`${item.accent} shrink-0 transition-transform group-hover:scale-110`}>
                        {item.icon}
                      </span>
                      <span className="truncate font-mono text-[10px] font-medium text-slate-200 group-hover:text-cyan-200">
                        {item.label}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* Card 3: Global-Only Rules persisted on StageBlueprint */}
        <section
          data-testid="stage-global-rules"
          className="rounded-lg border border-border-subtle bg-bg-card p-2.5"
        >
          <button
            type="button"
            aria-expanded={globalRulesOpen}
            onClick={() => {
              setGlobalRulesOpen((prev) => !prev);
            }}
            className="flex w-full items-center justify-between gap-2 text-left"
          >
            <div className="flex items-center gap-1.5 text-slate-200">
              <span className="text-accent-cyan">
                <Zap className="h-3.5 w-3.5" />
              </span>
              <h2 className="font-display text-[11px] font-semibold tracking-wider uppercase">
                Global Rules
              </h2>
            </div>
            <span className="flex items-center gap-1 font-mono text-[10px] text-text-muted tabular-nums">
              {enabledRuleCount > 0 ? <span>{enabledRuleCount} on</span> : null}
              {globalRulesOpen ? (
                <ChevronDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5" />
              )}
            </span>
          </button>

          {globalRulesOpen ? (
            <div className="mt-2 space-y-2">
              <p className="text-[10px] leading-snug text-text-muted">
                Applied automatically on ▶ Test Run and JSON import.
              </p>

              {/* Infection */}
              <div className="rounded-md border border-border-subtle bg-bg-header/60 p-2">
                <ToggleRow
                  label="Infection on Touch"
                  checked={stageRules?.infection?.enabled === true}
                  onChange={(checked) => {
                    toggleGlobalRule('infection', checked);
                  }}
                />
                {stageRules?.infection?.enabled ? (
                  <div className="mt-2 space-y-1.5">
                    <SliderControl
                      label="Initial Infected"
                      value={stageRules.infection.initialInfected ?? 1}
                      min={1}
                      max={10}
                      step={1}
                      displayValue={`${stageRules.infection.initialInfected ?? 1}`}
                      onGestureStart={() => {
                        beginGesture(false);
                      }}
                      onChange={(v) => {
                        transientStageRules(withInfection({ initialInfected: v }));
                      }}
                      onGestureEnd={commitGesture}
                    />
                    <SliderControl
                      label="Speed Boost"
                      value={stageRules.infection.speedBoost ?? 1.15}
                      min={1.0}
                      max={1.5}
                      step={0.05}
                      displayValue={`${(stageRules.infection.speedBoost ?? 1.15).toFixed(2)}x`}
                      onGestureStart={() => {
                        beginGesture(false);
                      }}
                      onChange={(v) => {
                        transientStageRules(withInfection({ speedBoost: v }));
                      }}
                      onGestureEnd={commitGesture}
                    />
                  </div>
                ) : null}
              </div>

              {/* Size Growth */}
              <div className="rounded-md border border-border-subtle bg-bg-header/60 p-2">
                <ToggleRow
                  label="Size Growth on Bounce"
                  checked={stageRules?.sizeGrowth?.enabled === true}
                  onChange={(checked) => {
                    toggleGlobalRule('sizeGrowth', checked);
                  }}
                />
                {stageRules?.sizeGrowth?.enabled ? (
                  <div className="mt-2 space-y-1.5">
                    <SliderControl
                      label="Growth / Bounce"
                      value={stageRules.sizeGrowth.growthPerBounce ?? 0.5}
                      min={0.2}
                      max={2.0}
                      step={0.1}
                      displayValue={`${(stageRules.sizeGrowth.growthPerBounce ?? 0.5).toFixed(1)}px`}
                      onGestureStart={() => {
                        beginGesture(false);
                      }}
                      onChange={(v) => {
                        transientStageRules(withSizeGrowth({ growthPerBounce: v }));
                      }}
                      onGestureEnd={commitGesture}
                    />
                    <SliderControl
                      label="Max Radius"
                      value={stageRules.sizeGrowth.maxRadius ?? 32}
                      min={18}
                      max={48}
                      step={2}
                      displayValue={`${stageRules.sizeGrowth.maxRadius ?? 32}px`}
                      onGestureStart={() => {
                        beginGesture(false);
                      }}
                      onChange={(v) => {
                        transientStageRules(withSizeGrowth({ maxRadius: v }));
                      }}
                      onGestureEnd={commitGesture}
                    />
                    <SliderControl
                      label="Cooldown"
                      value={stageRules.sizeGrowth.cooldownMs ?? 150}
                      min={50}
                      max={500}
                      step={25}
                      displayValue={`${stageRules.sizeGrowth.cooldownMs ?? 150}ms`}
                      onGestureStart={() => {
                        beginGesture(false);
                      }}
                      onChange={(v) => {
                        transientStageRules(withSizeGrowth({ cooldownMs: v }));
                      }}
                      onGestureEnd={commitGesture}
                    />
                  </div>
                ) : null}
              </div>

              {/* Gravity Flip */}
              <div className="rounded-md border border-border-subtle bg-bg-header/60 p-2">
                <ToggleRow
                  label="Gravity Flip"
                  checked={stageRules?.gravityFlip?.enabled === true}
                  onChange={(checked) => {
                    toggleGlobalRule('gravityFlip', checked);
                  }}
                />
                {stageRules?.gravityFlip?.enabled ? (
                  <div className="mt-2 space-y-1.5">
                    <SliderControl
                      label="Onset"
                      value={stageRules.gravityFlip.onsetTime ?? 12}
                      min={0}
                      max={120}
                      step={1}
                      displayValue={`${stageRules.gravityFlip.onsetTime ?? 12}s`}
                      onGestureStart={() => {
                        beginGesture(false);
                      }}
                      onChange={(v) => {
                        transientStageRules(withGravityFlip({ onsetTime: v }));
                      }}
                      onGestureEnd={commitGesture}
                    />
                    <SliderControl
                      label="Interval"
                      value={stageRules.gravityFlip.intervalSec ?? 14}
                      min={6}
                      max={45}
                      step={1}
                      displayValue={`${stageRules.gravityFlip.intervalSec ?? 14}s`}
                      onGestureStart={() => {
                        beginGesture(false);
                      }}
                      onChange={(v) => {
                        const intervalSec = v;
                        const curDuration = stageRules.gravityFlip?.flipDurationSec ?? 4.5;
                        const maxDuration = Math.max(2, Math.min(12, intervalSec - 2.5));
                        transientStageRules(
                          withGravityFlip({
                            intervalSec,
                            flipDurationSec: Math.min(curDuration, maxDuration),
                          }),
                        );
                      }}
                      onGestureEnd={commitGesture}
                    />
                    <SliderControl
                      label="Flip Duration"
                      value={
                        Math.min(
                          stageRules.gravityFlip.flipDurationSec ?? 4.5,
                          Math.max(2, (stageRules.gravityFlip.intervalSec ?? 14) - 2.5),
                        ) || 2
                      }
                      min={2}
                      max={Math.max(2, Math.min(12, (stageRules.gravityFlip.intervalSec ?? 14) - 2.5))}
                      step={0.5}
                      displayValue={`${Math.min(
                        stageRules.gravityFlip.flipDurationSec ?? 4.5,
                        Math.max(2, (stageRules.gravityFlip.intervalSec ?? 14) - 2.5),
                      ).toFixed(1)}s`}
                      onGestureStart={() => {
                        beginGesture(false);
                      }}
                      onChange={(v) => {
                        transientStageRules(withGravityFlip({ flipDurationSec: v }));
                      }}
                      onGestureEnd={commitGesture}
                    />
                    <SliderControl
                      label="Warning"
                      value={stageRules.gravityFlip.warningSec ?? 2}
                      min={1.0}
                      max={3.0}
                      step={0.5}
                      displayValue={`${(stageRules.gravityFlip.warningSec ?? 2).toFixed(1)}s`}
                      onGestureStart={() => {
                        beginGesture(false);
                      }}
                      onChange={(v) => {
                        transientStageRules(withGravityFlip({ warningSec: v }));
                      }}
                      onGestureEnd={commitGesture}
                    />
                    <SliderControl
                      label="Strength"
                      value={stageRules.gravityFlip.flipStrength ?? 1}
                      min={0.6}
                      max={1.6}
                      step={0.1}
                      displayValue={`${(stageRules.gravityFlip.flipStrength ?? 1).toFixed(1)}x`}
                      onGestureStart={() => {
                        beginGesture(false);
                      }}
                      onChange={(v) => {
                        transientStageRules(withGravityFlip({ flipStrength: v }));
                      }}
                      onGestureEnd={commitGesture}
                    />
                  </div>
                ) : null}
              </div>
            </div>
          ) : null}
        </section>
      </div>
    </aside>
  );
}
