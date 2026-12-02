import { useState } from 'react';
import {
  Boxes,
  ChevronDown,
  ChevronRight,
  Layers,
  Plus,
  SlidersHorizontal,
  Sparkles,
  X,
} from 'lucide-react';
import {
  CONFIG_LIMITS,
  GLOBAL_RULE_SET,
  RULE_CATALOG,
  decodeBlackHoleParams,
  decodeClosingWallAxis,
  decodeClosingWallMode,
  decodeClosingWallsParams,
  decodeGravityFlipParams,
  decodeLaserSweeperParams,
  decodeLavaDirectionSetting,
  decodeSawbladeOrientation,
  decodeSawbladesParams,
  decodeWindDirection,
  decodeWindZonesParams,
  encodeBlackHoleMode,
  encodeClosingWallAxis,
  encodeClosingWallMode,
  encodeGravityShiftDir,
  encodeLaserMountSetting,
  encodeLaserSweeperMode,
  encodeLavaDirectionSetting,
  encodeSawbladeOrientation,
  encodeWindDirection,
  type RuleMetadata,
} from '../engine/constants';
import { OBSTACLE_PRESETS } from '../obstacles/ObstaclePresets';
import { useStudioStore } from '../store/studioStore';
import { SectionCard, SliderControl, ToggleRow } from './controls';
import type {
  ClosingWallAxisSetting,
  GravityShiftDirection,
  LaserMountSetting,
  LavaDirectionSetting,
  ObstaclePresetId,
  RuleConfigEntry,
  RuleId,
  SawbladeOrientationSetting,
  WindDirectionSetting,
} from '../engine/types';

const LAVA_DIR_OPTIONS: readonly {
  readonly id: LavaDirectionSetting;
  readonly label: string;
  readonly title: string;
}[] = [
  { id: 'auto', label: 'Auto', title: 'Auto (Up on vertical stages, Right on horizontal stages)' },
  { id: 'bottom', label: 'Up', title: 'Bottom-up (rises upward from bottom floor)' },
  { id: 'left', label: 'Right', title: 'Left-to-right (sweeps rightward from left wall)' },
  { id: 'right', label: 'Left', title: 'Right-to-left (sweeps leftward from right wall)' },
  { id: 'top', label: 'Down', title: 'Top-down (descends downward from ceiling)' },
];

const LAVA_DIR_SUMMARY: Readonly<Record<LavaDirectionSetting, string>> = {
  auto: 'Auto',
  bottom: 'Up',
  left: 'Right',
  right: 'Left',
  top: 'Down',
};

const GRAVITY_SHIFT_OPTIONS: readonly {
  readonly id: GravityShiftDirection;
  readonly label: string;
}[] = [
  { id: 'up', label: 'Up' },
  { id: 'left', label: 'Left' },
  { id: 'right', label: 'Right' },
];

const LASER_WALL_OPTIONS: readonly {
  readonly id: LaserMountSetting;
  readonly label: string;
  readonly full: string;
}[] = [
  { id: 'auto', label: 'Auto', full: 'Auto' },
  { id: 'left', label: 'L', full: 'Left' },
  { id: 'right', label: 'R', full: 'Right' },
  { id: 'top', label: 'T', full: 'Top' },
  { id: 'bottom', label: 'B', full: 'Bottom' },
];

const SAWBLADE_RAIL_OPTIONS: readonly {
  readonly id: SawbladeOrientationSetting;
  readonly label: string;
  readonly full: string;
}[] = [
  { id: 'auto', label: 'Auto', full: 'Auto' },
  { id: 'horizontal', label: 'H', full: 'Horizontal' },
  { id: 'vertical', label: 'V', full: 'Vertical' },
];

const WIND_DIR_OPTIONS: readonly {
  readonly id: WindDirectionSetting;
  readonly label: string;
  readonly full: string;
}[] = [
  { id: 'auto', label: 'Auto', full: 'Auto' },
  { id: 'up', label: 'U', full: 'Up' },
  { id: 'left', label: 'L', full: 'Left' },
  { id: 'right', label: 'R', full: 'Right' },
  { id: 'down', label: 'D', full: 'Down' },
];

const CLOSING_WALL_AXIS_OPTIONS: readonly {
  readonly id: ClosingWallAxisSetting;
  readonly label: string;
  readonly full: string;
}[] = [
  { id: 'auto', label: 'Auto', full: 'Auto' },
  { id: 'horizontal', label: 'H', full: 'Horizontal' },
  { id: 'vertical', label: 'V', full: 'Vertical' },
  { id: 'both', label: 'Box', full: '4-Way Box' },
];

function formatRuleSummary(entry: RuleConfigEntry): string {
  switch (entry.id) {
    case 'rising-lava': {
      const dir = decodeLavaDirectionSetting(entry.params['direction']);
      return `+${(entry.params['baseSpeed'] ?? 2.8).toFixed(1)} m/s • @${Math.round(entry.params['onsetTime'] ?? 25)}s • ${LAVA_DIR_SUMMARY[dir]}`;
    }
    case 'infection':
      return `${Math.round(entry.params['initialInfected'] ?? 1)} init • ${(entry.params['speedBoost'] ?? 1.15).toFixed(2)}x speed`;
    case 'size-growth':
      return `+${(entry.params['growthPerBounce'] ?? 0.5).toFixed(1)}px • max ${Math.round(entry.params['maxRadius'] ?? 32)}px`;
    case 'sudden-death-gate':
      return `@${Math.round(entry.params['triggerTime'] ?? 55)}s • ${Math.round(entry.params['closeDuration'] ?? 15)}s close`;
    case 'blackHole': {
      const bh = decodeBlackHoleParams(entry.params);
      const modeLabel = bh.mode === 'eventHorizon' ? 'Horizon' : 'Slingshot';
      return `${modeLabel} • @${Math.round(bh.onsetTime)}s • R${Math.round(bh.pullRadius)} • ${bh.pullStrength.toFixed(1)}x${bh.drift ? ' • Drift' : ''}`;
    }
    case 'gravityFlip': {
      const gf = decodeGravityFlipParams(entry.params);
      const shiftLabel = gf.shiftDir === 'left' ? 'Left' : gf.shiftDir === 'right' ? 'Right' : 'Up';
      return `${shiftLabel} • @${Math.round(gf.onsetTime)}s • ${Math.round(gf.intervalSec)}s • ${gf.flipDurationSec.toFixed(1)}s`;
    }
    case 'laserSweeper': {
      const ls = decodeLaserSweeperParams(entry.params);
      const modeLabel = ls.mode === 'deflect' ? 'Deflect' : 'Eliminate';
      const emitLabel = ls.dualEmitter ? 'Dual' : 'Single';
      const wallOpt = LASER_WALL_OPTIONS.find((w) => w.id === ls.mountWall);
      const wallSuffix = ls.mountWall !== 'auto' && wallOpt ? ` • ${wallOpt.full}` : '';
      return `${modeLabel} • @${Math.round(ls.onsetTime)}s • ${emitLabel}${wallSuffix}`;
    }
    case 'sawblades': {
      const sb = decodeSawbladesParams(entry.params);
      const orient = decodeSawbladeOrientation(sb.orientation);
      const orientOpt = SAWBLADE_RAIL_OPTIONS.find((o) => o.id === orient);
      const speedLabel = sb.patrolSpeed <= 0.01 ? 'Static' : `${sb.patrolSpeed.toFixed(1)} rad/s`;
      return `${sb.count}× • @${Math.round(sb.onsetTime)}s • ${Math.round(sb.radiusPx)}px • ${speedLabel} • ${orientOpt?.label ?? 'Auto'}`;
    }
    case 'windZones': {
      const wz = decodeWindZonesParams(entry.params);
      const dir = decodeWindDirection(wz.direction);
      const dirOpt = WIND_DIR_OPTIONS.find((d) => d.id === dir);
      const pulseLabel = wz.pulseSec <= 0.01 ? 'Steady' : `Pulse ${wz.pulseSec.toFixed(1)}s`;
      return `${wz.count}× • @${Math.round(wz.onsetTime)}s • ${Math.round(wz.strength)} m/s² • ${pulseLabel} • ${dirOpt?.full ?? 'Auto'}`;
    }
    case 'closingWalls': {
      const cw = decodeClosingWallsParams(entry.params);
      const axis = decodeClosingWallAxis(cw.axis);
      const axisOpt = CLOSING_WALL_AXIS_OPTIONS.find((a) => a.id === axis);
      const modeLabel = decodeClosingWallMode(cw.mode) === 'spiked' ? 'Spiked' : 'Crush';
      return `${modeLabel} • @${Math.round(cw.onsetTime)}s • ${Math.round(cw.closeSpeedPx)} px/s • Gap ${Math.round(cw.minGapRatio * 100)}% • ${axisOpt?.label ?? 'Auto'}`;
    }
  }
}

interface RuleRowProps {
  entry: RuleConfigEntry;
  meta: RuleMetadata;
  expanded: boolean;
  onToggleExpand: () => void;
  onToggleEnabled: (enabled: boolean) => void;
  onUpdateParam: (key: string, value: number) => void;
  onRemove: () => void;
}

function RuleRow({
  entry,
  meta,
  expanded,
  onToggleExpand,
  onToggleEnabled,
  onUpdateParam,
  onRemove,
}: RuleRowProps) {
  return (
    <div
      style={{ borderLeftColor: meta.accentHex }}
      className="rounded-md border border-l-2 border-border-subtle bg-bg-header/75"
    >
      {/* Polish Fix #3: full rule title on row 1 (zero truncation), param summary on row 2 */}
      <div className="px-2 py-1.5">
        <div className="flex items-center justify-between gap-1.5">
          <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-xs">
            <input
              type="checkbox"
              checked={entry.enabled}
              onChange={(e) => {
                onToggleEnabled(e.target.checked);
              }}
              className="h-3.5 w-3.5 shrink-0 accent-cyan-400"
            />
            <span
              className={`font-medium leading-tight ${entry.enabled ? 'text-slate-100' : 'text-text-muted line-through'}`}
            >
              {meta.label}
            </span>
          </label>

          <div className="flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              onClick={onToggleExpand}
              aria-label={`Tune ${meta.label}`}
              title="Tune rule parameters"
              className="rounded p-0.5 text-text-secondary transition-colors hover:bg-bg-elevated hover:text-text-primary"
            >
              {expanded ? (
                <ChevronDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5" />
              )}
            </button>
            <button
              type="button"
              onClick={onRemove}
              aria-label={`Remove ${meta.label}`}
              title="Remove rule from stack"
              className="rounded p-0.5 text-text-muted transition-colors hover:bg-bg-elevated hover:text-accent-crimson"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <div className="mt-0.5 pl-5 font-mono text-[10px] text-cyan-300/80 tabular-nums">
          {formatRuleSummary(entry)}
        </div>
      </div>

      {expanded ? (
        <div className="space-y-2 border-t border-border-subtle px-2.5 py-2">
          {entry.id === 'rising-lava' ? (
            (() => {
              const dir = decodeLavaDirectionSetting(entry.params['direction']);
              const sliderParams = meta.params.filter((p) => p.key !== 'direction');
              return (
                <>
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="flex items-center gap-1.5 text-slate-300">
                        <span>Direction</span>
                        <span
                          className="rounded bg-accent-lime/15 px-1 py-px font-mono text-[9px] font-semibold text-accent-lime uppercase"
                          title="Updates simulation immediately without reset"
                        >
                          Live
                        </span>
                      </span>
                    </div>
                    <div
                      role="group"
                      aria-label="Rising Lava Direction"
                      className="grid grid-cols-5 gap-0.5 rounded-md border border-border-subtle bg-bg-elevated p-0.5"
                    >
                      {LAVA_DIR_OPTIONS.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          title={opt.title}
                          aria-label={`Lava Direction ${LAVA_DIR_SUMMARY[opt.id]}`}
                          aria-pressed={dir === opt.id}
                          onClick={() => {
                            onUpdateParam('direction', encodeLavaDirectionSetting(opt.id));
                          }}
                          className={`rounded px-1 py-1 text-[10px] font-medium transition-colors ${
                            dir === opt.id
                              ? 'bg-orange-500/25 text-orange-200 ring-1 ring-orange-400/60'
                              : 'text-text-secondary hover:text-slate-200'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {sliderParams.map((p) => {
                    const val = entry.params[p.key] ?? p.defaultValue;
                    const formatted =
                      p.step < 1
                        ? `${val.toFixed(p.step <= 0.05 ? 2 : 1)}${p.unit ? ` ${p.unit}` : ''}`
                        : `${Math.round(val)}${p.unit}`;
                    return (
                      <SliderControl
                        key={p.key}
                        label={p.label}
                        value={val}
                        min={p.min}
                        max={p.max}
                        step={p.step}
                        displayValue={formatted}
                        onChange={(next) => {
                          onUpdateParam(p.key, next);
                        }}
                        live={!p.structural}
                      />
                    );
                  })}
                </>
              );
            })()
          ) : entry.id === 'blackHole' ? (
            (() => {
              const bh = decodeBlackHoleParams(entry.params);
              const sliderParams = meta.params.filter(
                (p) =>
                  p.key !== 'mode' &&
                  p.key !== 'drift' &&
                  p.key !== 'anchorX' &&
                  p.key !== 'anchorY',
              );
              return (
                <>
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="flex items-center gap-1.5 text-slate-300">
                        <span>Mode</span>
                        <span
                          className="rounded bg-accent-lime/15 px-1 py-px font-mono text-[9px] font-semibold text-accent-lime uppercase"
                          title="Updates simulation immediately without reset"
                        >
                          Live
                        </span>
                      </span>
                    </div>
                    <div
                      role="group"
                      aria-label="Black Hole Mode"
                      className="grid grid-cols-2 gap-1 rounded-md border border-border-subtle bg-bg-elevated p-0.5"
                    >
                      <button
                        type="button"
                        aria-pressed={bh.mode === 'slingshot'}
                        onClick={() => {
                          onUpdateParam('mode', encodeBlackHoleMode('slingshot'));
                        }}
                        className={`rounded px-2 py-1 text-[11px] font-medium transition-colors ${
                          bh.mode === 'slingshot'
                            ? 'bg-violet-500/25 text-cyan-200 ring-1 ring-violet-400/60'
                            : 'text-text-secondary hover:text-slate-200'
                        }`}
                      >
                        Slingshot
                      </button>
                      <button
                        type="button"
                        aria-pressed={bh.mode === 'eventHorizon'}
                        onClick={() => {
                          onUpdateParam('mode', encodeBlackHoleMode('eventHorizon'));
                        }}
                        className={`rounded px-2 py-1 text-[11px] font-medium transition-colors ${
                          bh.mode === 'eventHorizon'
                            ? 'bg-rose-500/25 text-orange-200 ring-1 ring-rose-400/60'
                            : 'text-text-secondary hover:text-slate-200'
                        }`}
                      >
                        Event Horizon
                      </button>
                    </div>
                  </div>

                  {sliderParams.map((p) => {
                    const val = entry.params[p.key] ?? p.defaultValue;
                    const formatted =
                      p.step < 1
                        ? `${val.toFixed(p.step <= 0.05 ? 2 : 1)}${p.unit ? ` ${p.unit}` : ''}`
                        : `${Math.round(val)}${p.unit}`;
                    return (
                      <SliderControl
                        key={p.key}
                        label={p.label}
                        value={val}
                        min={p.min}
                        max={p.max}
                        step={p.step}
                        displayValue={formatted}
                        onChange={(next) => {
                          onUpdateParam(p.key, next);
                        }}
                        live={!p.structural}
                      />
                    );
                  })}

                  <ToggleRow
                    label="Drift Patrol"
                    checked={bh.drift}
                    onChange={(next) => {
                      onUpdateParam('drift', next ? 1 : 0);
                    }}
                    title="Deterministic sinusoidal patrol inside safe inner arena bounds"
                  />

                  {!bh.drift ? (
                    <>
                      <SliderControl
                        label="Anchor X"
                        value={bh.anchorX}
                        min={0.1}
                        max={0.9}
                        step={0.05}
                        displayValue={`${Math.round(bh.anchorX * 100)}%`}
                        onChange={(next) => {
                          onUpdateParam('anchorX', next);
                        }}
                        live
                      />
                      <SliderControl
                        label="Anchor Y"
                        value={bh.anchorY}
                        min={0.1}
                        max={0.9}
                        step={0.05}
                        displayValue={`${Math.round(bh.anchorY * 100)}%`}
                        onChange={(next) => {
                          onUpdateParam('anchorY', next);
                        }}
                        live
                      />
                    </>
                  ) : null}
                </>
              );
            })()
          ) : entry.id === 'gravityFlip' ? (
            (() => {
              const gf = decodeGravityFlipParams(entry.params);
              const maxDur = Math.min(12, Math.max(2, gf.intervalSec - 2.5));
              const visibleKeys = ['onsetTime', 'intervalSec', 'flipDurationSec', 'flipStrength'];
              return (
                <>
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="flex items-center gap-1.5 text-slate-300">
                        <span>Shift</span>
                        <span
                          className="rounded bg-accent-lime/15 px-1 py-px font-mono text-[9px] font-semibold text-accent-lime uppercase"
                          title="Updates simulation immediately without reset"
                        >
                          Live
                        </span>
                      </span>
                    </div>
                    <div
                      role="group"
                      aria-label="Gravity Shift Direction"
                      className="grid grid-cols-3 gap-1 rounded-md border border-border-subtle bg-bg-elevated p-0.5"
                    >
                      {GRAVITY_SHIFT_OPTIONS.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          aria-label={`Gravity Shift ${opt.label}`}
                          aria-pressed={gf.shiftDir === opt.id}
                          onClick={() => {
                            onUpdateParam('shiftDir', encodeGravityShiftDir(opt.id));
                          }}
                          className={`rounded px-2 py-1 text-[11px] font-medium transition-colors ${
                            gf.shiftDir === opt.id
                              ? 'bg-cyan-500/25 text-cyan-200 ring-1 ring-cyan-400/60'
                              : 'text-text-secondary hover:text-slate-200'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {meta.params
                    .filter((p) => visibleKeys.includes(p.key))
                    .map((p) => {
                      const val =
                        p.key === 'flipDurationSec'
                          ? gf.flipDurationSec
                          : (entry.params[p.key] ?? p.defaultValue);
                      const sliderMax = p.key === 'flipDurationSec' ? maxDur : p.max;
                      const suffix = p.unit === 'x' ? 'x' : p.unit ? ` ${p.unit}` : '';
                      const formatted =
                        p.step < 1
                          ? `${val.toFixed(p.step <= 0.05 ? 2 : 1)}${suffix}`
                          : `${Math.round(val)}${p.unit}`;
                      return (
                        <SliderControl
                          key={p.key}
                          label={p.label}
                          value={val}
                          min={p.min}
                          max={sliderMax}
                          step={p.step}
                          displayValue={formatted}
                          onChange={(next) => {
                            onUpdateParam(p.key, next);
                          }}
                          live={!p.structural}
                        />
                      );
                    })}
                </>
              );
            })()
          ) : entry.id === 'laserSweeper' ? (
            (() => {
              const ls = decodeLaserSweeperParams(entry.params);
              const maxSweep = Math.min(8, Math.max(1.5, ls.intervalSec - ls.chargeSec - 1.0));
              const sliderParams = meta.params.filter(
                (p) =>
                  p.key !== 'mode' &&
                  p.key !== 'dualEmitter' &&
                  p.key !== 'mountWall' &&
                  p.key !== 'anchorPos',
              );
              return (
                <>
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="flex items-center gap-1.5 text-slate-300">
                        <span>Mode</span>
                        <span
                          className="rounded bg-accent-lime/15 px-1 py-px font-mono text-[9px] font-semibold text-accent-lime uppercase"
                          title="Updates simulation immediately without reset"
                        >
                          Live
                        </span>
                      </span>
                    </div>
                    <div
                      role="group"
                      aria-label="Laser Sweeper Mode"
                      className="grid grid-cols-2 gap-1 rounded-md border border-border-subtle bg-bg-elevated p-0.5"
                    >
                      <button
                        type="button"
                        aria-pressed={ls.mode === 'eliminate'}
                        onClick={() => {
                          onUpdateParam('mode', encodeLaserSweeperMode('eliminate'));
                        }}
                        className={`rounded px-2 py-1 text-[11px] font-medium transition-colors ${
                          ls.mode === 'eliminate'
                            ? 'bg-red-500/25 text-red-200 ring-1 ring-red-400/60'
                            : 'text-text-secondary hover:text-slate-200'
                        }`}
                      >
                        Eliminate
                      </button>
                      <button
                        type="button"
                        aria-pressed={ls.mode === 'deflect'}
                        onClick={() => {
                          onUpdateParam('mode', encodeLaserSweeperMode('deflect'));
                        }}
                        className={`rounded px-2 py-1 text-[11px] font-medium transition-colors ${
                          ls.mode === 'deflect'
                            ? 'bg-amber-500/25 text-amber-200 ring-1 ring-amber-400/60'
                            : 'text-text-secondary hover:text-slate-200'
                        }`}
                      >
                        Deflect
                      </button>
                    </div>
                  </div>

                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="flex items-center gap-1.5 text-slate-300">
                        <span>Wall</span>
                        <span
                          className="rounded bg-accent-lime/15 px-1 py-px font-mono text-[9px] font-semibold text-accent-lime uppercase"
                          title="Updates simulation immediately without reset"
                        >
                          Live
                        </span>
                      </span>
                    </div>
                    <div
                      role="group"
                      aria-label="Laser Mount Wall"
                      className="grid grid-cols-5 gap-0.5 rounded-md border border-border-subtle bg-bg-elevated p-0.5"
                    >
                      {LASER_WALL_OPTIONS.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          aria-label={`Laser Wall ${opt.full}`}
                          aria-pressed={ls.mountWall === opt.id}
                          onClick={() => {
                            onUpdateParam('mountWall', encodeLaserMountSetting(opt.id));
                          }}
                          className={`rounded px-1 py-1 text-[10px] font-medium transition-colors ${
                            ls.mountWall === opt.id
                              ? 'bg-red-500/25 text-red-200 ring-1 ring-red-400/60'
                              : 'text-text-secondary hover:text-slate-200'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <SliderControl
                    label="Anchor"
                    value={ls.anchorPos}
                    min={0}
                    max={0.9}
                    step={0.05}
                    displayValue={ls.anchorPos < 0.05 ? 'Auto' : `${Math.round(ls.anchorPos * 100)}%`}
                    onChange={(next) => {
                      onUpdateParam('anchorPos', next < 0.05 ? 0 : Math.max(0.1, next));
                    }}
                    live
                  />

                  {sliderParams.map((p) => {
                    const val =
                      p.key === 'sweepDurationSec'
                        ? ls.sweepDurationSec
                        : (entry.params[p.key] ?? p.defaultValue);
                    const sliderMax = p.key === 'sweepDurationSec' ? maxSweep : p.max;
                    const formatted =
                      p.step < 1
                        ? `${val.toFixed(1)}${p.unit}`
                        : `${Math.round(val)}${p.unit}`;
                    return (
                      <SliderControl
                        key={p.key}
                        label={p.label}
                        value={val}
                        min={p.min}
                        max={sliderMax}
                        step={p.step}
                        displayValue={formatted}
                        onChange={(next) => {
                          onUpdateParam(p.key, next);
                        }}
                        live={!p.structural}
                      />
                    );
                  })}

                  <ToggleRow
                    label="Dual Emitter"
                    checked={ls.dualEmitter}
                    onChange={(next) => {
                      onUpdateParam('dualEmitter', next ? 1 : 0);
                    }}
                    title="Fires opposing counter-sweeping plasma beams from both sides"
                  />
                </>
              );
            })()
          ) : entry.id === 'sawblades' ? (
            (() => {
              const sb = decodeSawbladesParams(entry.params);
              const orient = decodeSawbladeOrientation(sb.orientation);
              const sliderParams = meta.params.filter((p) => p.key !== 'orientation');
              return (
                <>
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="flex items-center gap-1.5 text-slate-300">
                        <span>Rail</span>
                        <span
                          className="rounded bg-accent-lime/15 px-1 py-px font-mono text-[9px] font-semibold text-accent-lime uppercase"
                          title="Updates simulation immediately without reset"
                        >
                          Live
                        </span>
                      </span>
                    </div>
                    <div
                      role="group"
                      aria-label="Sawblade Rail Orientation"
                      className="grid grid-cols-3 gap-1 rounded-md border border-border-subtle bg-bg-elevated p-0.5"
                    >
                      {SAWBLADE_RAIL_OPTIONS.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          aria-label={`Sawblade Rail ${opt.full}`}
                          aria-pressed={orient === opt.id}
                          onClick={() => {
                            onUpdateParam('orientation', encodeSawbladeOrientation(opt.id));
                          }}
                          className={`rounded px-2 py-1 text-[11px] font-medium transition-colors ${
                            orient === opt.id
                              ? 'bg-orange-500/25 text-orange-200 ring-1 ring-orange-400/60'
                              : 'text-text-secondary hover:text-slate-200'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {sliderParams.map((p) => {
                    const val = entry.params[p.key] ?? p.defaultValue;
                    const formatted =
                      p.key === 'railSpan'
                        ? `${Math.round(val * 100)}%`
                        : p.key === 'patrolSpeed'
                          ? val <= 0.01
                            ? 'Static'
                            : `${val.toFixed(1)} rad/s`
                          : p.step < 1
                            ? `${val.toFixed(1)}${p.unit ? ` ${p.unit}` : ''}`
                            : `${Math.round(val)}${p.unit}`;
                    return (
                      <SliderControl
                        key={p.key}
                        label={p.label}
                        value={val}
                        min={p.min}
                        max={p.max}
                        step={p.step}
                        displayValue={formatted}
                        onChange={(next) => {
                          onUpdateParam(p.key, next);
                        }}
                        live={!p.structural}
                      />
                    );
                  })}
                </>
              );
            })()
          ) : entry.id === 'windZones' ? (
            (() => {
              const wz = decodeWindZonesParams(entry.params);
              const dir = decodeWindDirection(wz.direction);
              const sliderParams = meta.params.filter((p) => p.key !== 'direction');
              return (
                <>
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="flex items-center gap-1.5 text-slate-300">
                        <span>Dir</span>
                        <span
                          className="rounded bg-accent-lime/15 px-1 py-px font-mono text-[9px] font-semibold text-accent-lime uppercase"
                          title="Updates simulation immediately without reset"
                        >
                          Live
                        </span>
                      </span>
                    </div>
                    <div
                      role="group"
                      aria-label="Wind Jet Direction"
                      className="grid grid-cols-5 gap-0.5 rounded-md border border-border-subtle bg-bg-elevated p-0.5"
                    >
                      {WIND_DIR_OPTIONS.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          aria-label={`Wind Direction ${opt.full}`}
                          aria-pressed={dir === opt.id}
                          onClick={() => {
                            onUpdateParam('direction', encodeWindDirection(opt.id));
                          }}
                          className={`rounded px-1 py-1 text-[10px] font-medium transition-colors ${
                            dir === opt.id
                              ? 'bg-sky-500/25 text-sky-200 ring-1 ring-sky-400/60'
                              : 'text-text-secondary hover:text-slate-200'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {sliderParams.map((p) => {
                    const val = entry.params[p.key] ?? p.defaultValue;
                    const formatted =
                      p.key === 'jetSpan'
                        ? `${Math.round(val * 100)}%`
                        : p.key === 'pulseSec'
                          ? val <= 0.01
                            ? 'Steady'
                            : `${val.toFixed(1)}s`
                          : p.unit === 'm/s²'
                            ? `${Math.round(val)} ${p.unit}`
                            : p.step < 1
                              ? `${val.toFixed(1)}${p.unit ? ` ${p.unit}` : ''}`
                              : `${Math.round(val)}${p.unit}`;
                    return (
                      <SliderControl
                        key={p.key}
                        label={p.label}
                        value={val}
                        min={p.min}
                        max={p.max}
                        step={p.step}
                        displayValue={formatted}
                        onChange={(next) => {
                          onUpdateParam(p.key, next);
                        }}
                        live={!p.structural}
                      />
                    );
                  })}
                </>
              );
            })()
          ) : entry.id === 'closingWalls' ? (
            (() => {
              const cw = decodeClosingWallsParams(entry.params);
              const axis = decodeClosingWallAxis(cw.axis);
              const mode = decodeClosingWallMode(cw.mode);
              const sliderParams = meta.params.filter((p) => p.key !== 'axis' && p.key !== 'mode');
              return (
                <>
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="flex items-center gap-1.5 text-slate-300">
                        <span>Axis</span>
                        <span
                          className="rounded bg-accent-lime/15 px-1 py-px font-mono text-[9px] font-semibold text-accent-lime uppercase"
                          title="Updates simulation immediately without reset"
                        >
                          Live
                        </span>
                      </span>
                    </div>
                    <div
                      role="group"
                      aria-label="Closing Wall Axis"
                      className="grid grid-cols-4 gap-0.5 rounded-md border border-border-subtle bg-bg-elevated p-0.5"
                    >
                      {CLOSING_WALL_AXIS_OPTIONS.map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          aria-label={`Closing Wall Axis ${opt.full}`}
                          aria-pressed={axis === opt.id}
                          onClick={() => {
                            onUpdateParam('axis', encodeClosingWallAxis(opt.id));
                          }}
                          className={`rounded px-1 py-1 text-[10px] font-medium transition-colors ${
                            axis === opt.id
                              ? 'bg-rose-500/25 text-rose-200 ring-1 ring-rose-400/60'
                              : 'text-text-secondary hover:text-slate-200'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="flex items-center gap-1.5 text-slate-300">
                        <span>Mode</span>
                        <span
                          className="rounded bg-accent-lime/15 px-1 py-px font-mono text-[9px] font-semibold text-accent-lime uppercase"
                          title="Updates simulation immediately without reset"
                        >
                          Live
                        </span>
                      </span>
                    </div>
                    <div
                      role="group"
                      aria-label="Closing Wall Mode"
                      className="grid grid-cols-2 gap-1 rounded-md border border-border-subtle bg-bg-elevated p-0.5"
                    >
                      <button
                        type="button"
                        aria-pressed={mode === 'crush'}
                        onClick={() => {
                          onUpdateParam('mode', encodeClosingWallMode('crush'));
                        }}
                        className={`rounded px-2 py-1 text-[11px] font-medium transition-colors ${
                          mode === 'crush'
                            ? 'bg-amber-500/25 text-amber-200 ring-1 ring-amber-400/60'
                            : 'text-text-secondary hover:text-slate-200'
                        }`}
                      >
                        Crush
                      </button>
                      <button
                        type="button"
                        aria-pressed={mode === 'spiked'}
                        onClick={() => {
                          onUpdateParam('mode', encodeClosingWallMode('spiked'));
                        }}
                        className={`rounded px-2 py-1 text-[11px] font-medium transition-colors ${
                          mode === 'spiked'
                            ? 'bg-rose-500/25 text-rose-200 ring-1 ring-rose-400/60'
                            : 'text-text-secondary hover:text-slate-200'
                        }`}
                      >
                        Spiked
                      </button>
                    </div>
                  </div>

                  {sliderParams.map((p) => {
                    const val = entry.params[p.key] ?? p.defaultValue;
                    const formatted =
                      p.key === 'minGapRatio'
                        ? val <= 0.005
                          ? '0% (Flush)'
                          : `${Math.round(val * 100)}%`
                        : p.key === 'closeSpeedPx'
                          ? `${Math.round(val)} px/s`
                          : `${Math.round(val)}${p.unit}`;
                    return (
                      <SliderControl
                        key={p.key}
                        label={p.label}
                        value={val}
                        min={p.min}
                        max={p.max}
                        step={p.step}
                        displayValue={formatted}
                        onChange={(next) => {
                          onUpdateParam(p.key, next);
                        }}
                        live={!p.structural}
                      />
                    );
                  })}
                </>
              );
            })()
          ) : (
            meta.params.map((p) => {
              const val = entry.params[p.key] ?? p.defaultValue;
              const formatted =
                p.step < 1
                  ? `${val.toFixed(p.step <= 0.05 ? 2 : 1)}${p.unit ? ` ${p.unit}` : ''}`
                  : `${Math.round(val)}${p.unit}`;
              return (
                <SliderControl
                  key={p.key}
                  label={p.label}
                  value={val}
                  min={p.min}
                  max={p.max}
                  step={p.step}
                  displayValue={formatted}
                  onChange={(next) => {
                    onUpdateParam(p.key, next);
                  }}
                  live={!p.structural}
                />
              );
            })
          )}
        </div>
      ) : null}
    </div>
  );
}

export function LeftRulesPanel() {
  const open = useStudioStore((s) => s.leftPanelOpen);
  const simConfig = useStudioStore((s) => s.simConfig);
  const applied = useStudioStore((s) => s.appliedConfig);
  const setCount = useStudioStore((s) => s.setCount);
  const setBaseRadiusPx = useStudioStore((s) => s.setBaseRadiusPx);
  const setElasticity = useStudioStore((s) => s.setElasticity);
  const setGravity = useStudioStore((s) => s.setGravity);
  const setAppendage = useStudioStore((s) => s.setAppendage);
  const setPresetId = useStudioStore((s) => s.setPresetId);
  const setObstacleSpacingPx = useStudioStore((s) => s.setObstacleSpacingPx);
  const toggleRule = useStudioStore((s) => s.toggleRule);
  const updateRuleParam = useStudioStore((s) => s.updateRuleParam);
  const removeRule = useStudioStore((s) => s.removeRule);
  const addRule = useStudioStore((s) => s.addRule);

  const [expandedRule, setExpandedRule] = useState<RuleId | null>(null);

  if (!open) return null;

  const activeIds = new Set(simConfig.rules.map((r) => r.id));
  const missingRules = RULE_CATALOG.filter((r) => GLOBAL_RULE_SET.has(r.id) && !activeIds.has(r.id));
  const appendagesDirty =
    simConfig.appendages.legged !== applied.appendages.legged ||
    simConfig.appendages.miniWheel !== applied.appendages.miniWheel ||
    simConfig.appendages.wings !== applied.appendages.wings;

  return (
    <aside className="flex w-[280px] min-w-[260px] shrink-0 flex-col border-r border-border-subtle bg-bg-panel">
      <div className="flex h-8 shrink-0 items-center justify-between border-b border-border-subtle px-3">
        <span className="font-display text-[11px] font-semibold tracking-wider text-text-secondary uppercase">
          Creature &amp; Physics Rules
        </span>
      </div>

      <div className="panel-scroll flex-1 space-y-2.5 overflow-y-auto p-2.5">
        {/* 2.1 Entity Spawner */}
        <SectionCard title="Entity Spawner" icon={<Sparkles className="h-3.5 w-3.5" />}>
          <SliderControl
            label="Count"
            value={simConfig.count}
            min={CONFIG_LIMITS.count.min}
            max={CONFIG_LIMITS.count.max}
            step={CONFIG_LIMITS.count.step}
            displayValue={String(simConfig.count)}
            onChange={setCount}
            dirty={simConfig.count !== applied.count}
            withNumberInput
          />
          <SliderControl
            label="Base Radius"
            value={simConfig.baseRadiusPx}
            min={CONFIG_LIMITS.baseRadiusPx.min}
            max={CONFIG_LIMITS.baseRadiusPx.max}
            step={CONFIG_LIMITS.baseRadiusPx.step}
            displayValue={`${simConfig.baseRadiusPx}px`}
            onChange={setBaseRadiusPx}
            dirty={simConfig.baseRadiusPx !== applied.baseRadiusPx}
          />
          <SliderControl
            label="Elasticity"
            value={simConfig.elasticity}
            min={CONFIG_LIMITS.elasticity.min}
            max={CONFIG_LIMITS.elasticity.max}
            step={CONFIG_LIMITS.elasticity.step}
            displayValue={simConfig.elasticity.toFixed(2)}
            onChange={setElasticity}
            live
          />
          <SliderControl
            label="Gravity"
            value={simConfig.gravity}
            min={CONFIG_LIMITS.gravity.min}
            max={CONFIG_LIMITS.gravity.max}
            step={CONFIG_LIMITS.gravity.step}
            displayValue={`${simConfig.gravity.toFixed(1)} m/s²`}
            onChange={setGravity}
            live
          />
        </SectionCard>

        {/* 2.2 Procedural Appendages (Unlocked in M3) */}
        <SectionCard
          title="Procedural Appendages"
          icon={<SlidersHorizontal className="h-3.5 w-3.5" />}
          {...(appendagesDirty ? { badge: 'Reset' } : {})}
        >
          <ToggleRow
            label="Legged Marbles"
            checked={simConfig.appendages.legged}
            onChange={(v) => {
              setAppendage('legged', v);
            }}
            title="Attaches 2 motorized capsule legs via RevoluteJoint (applies on Reset)"
          />
          <ToggleRow
            label="Mini Wheel"
            checked={simConfig.appendages.miniWheel}
            onChange={(v) => {
              setAppendage('miniWheel', v);
            }}
            title="Attaches 1 motorized spinning wheel underneath the orb (applies on Reset)"
          />
          <ToggleRow
            label="Wings"
            checked={simConfig.appendages.wings}
            onChange={(v) => {
              setAppendage('wings', v);
            }}
            title="Deterministic periodic upward lift impulses with animated neon wings (applies on Reset)"
          />
        </SectionCard>

        {/* 2.3 Active Rule Stack */}
        <SectionCard title="Active Rule Stack" icon={<Layers className="h-3.5 w-3.5" />}>
          <div className="space-y-1.5">
            {simConfig.rules.length === 0 ? (
              <p className="rounded border border-dashed border-border-subtle px-2.5 py-2 text-center text-[11px] text-text-muted">
                No rules active. Add a rule below.
              </p>
            ) : (
              simConfig.rules.map((entry) => {
                const meta = RULE_CATALOG.find((m) => m.id === entry.id);
                if (!meta) return null;
                return (
                  <RuleRow
                    key={entry.id}
                    entry={entry}
                    meta={meta}
                    expanded={expandedRule === entry.id}
                    onToggleExpand={() => {
                      setExpandedRule(expandedRule === entry.id ? null : entry.id);
                    }}
                    onToggleEnabled={(enabled) => {
                      toggleRule(entry.id, enabled);
                    }}
                    onUpdateParam={(key, value) => {
                      updateRuleParam(entry.id, key, value);
                    }}
                    onRemove={() => {
                      if (expandedRule === entry.id) setExpandedRule(null);
                      removeRule(entry.id);
                    }}
                  />
                );
              })
            )}
          </div>

          {missingRules.length > 0 ? (
            <div className="flex items-center gap-1.5 pt-1">
              <Plus className="h-3.5 w-3.5 shrink-0 text-accent-cyan" />
              <select
                aria-label="Add Rule"
                value=""
                onChange={(e) => {
                  const id = e.target.value as RuleId | '';
                  if (id) addRule(id);
                }}
                className="w-full rounded-md border border-border-subtle bg-bg-elevated px-2 py-1 text-xs text-slate-200 focus:border-border-active focus:outline-none"
              >
                <option value="">+ Add Rule...</option>
                {missingRules.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.label}
                  </option>
                ))}
              </select>
            </div>
          ) : null}
        </SectionCard>

        {/* 2.4 Obstacle Generator */}
        <SectionCard title="Obstacle Generator" icon={<Boxes className="h-3.5 w-3.5" />}>
          <div className="space-y-1">
            <div className="flex items-center justify-between text-xs">
              <label htmlFor="preset-select" className="flex items-center gap-1.5 text-slate-300">
                <span>Preset</span>
                {simConfig.presetId !== applied.presetId ? (
                  <span
                    className="inline-block h-1.5 w-1.5 rounded-full bg-accent-amber"
                    title="Reset required to apply preset change"
                  />
                ) : null}
              </label>
            </div>
            <select
              id="preset-select"
              value={simConfig.presetId}
              onChange={(e) => {
                setPresetId(e.target.value as ObstaclePresetId);
              }}
              className="w-full rounded-md border border-border-subtle bg-bg-elevated px-2.5 py-1.5 text-xs text-text-primary focus:border-border-active focus:outline-none"
            >
              {OBSTACLE_PRESETS.map((p) => (
                <option key={p.id} value={p.id} disabled={!p.available}>
                  {p.label}
                </option>
              ))}
            </select>
          </div>

          <SliderControl
            label="Obstacle Spacing"
            value={simConfig.obstacleSpacingPx}
            min={CONFIG_LIMITS.obstacleSpacingPx.min}
            max={CONFIG_LIMITS.obstacleSpacingPx.max}
            step={CONFIG_LIMITS.obstacleSpacingPx.step}
            displayValue={`${simConfig.obstacleSpacingPx}px`}
            onChange={setObstacleSpacingPx}
            dirty={simConfig.obstacleSpacingPx !== applied.obstacleSpacingPx}
          />
        </SectionCard>
      </div>
    </aside>
  );
}
