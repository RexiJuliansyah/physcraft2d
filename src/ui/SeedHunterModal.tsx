import { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Crosshair,
  Dices,
  Download,
  Loader2,
  Play,
  Trash2,
  Trophy,
  X,
} from 'lucide-react';
import { studioController } from '../controller/StudioController';
import { MAX_TOP_RESULTS } from '../hunter/BatchSeedHunter';
import {
  HUNT_PRESETS,
  computeSimConfigFingerprint,
  hasEliminationRuleEnabled,
  type HuntDurationPreset,
  type SeedHuntResult,
  type SeedTag,
} from '../hunter/DramaScorer';
import { useStudioStore } from '../store/studioStore';

const BATCH_SIZES = [20, 50, 100] as const;
const CAP_OPTIONS = [90, 120, 150, 180, 240] as const;

function formatTimeSec(sec: number): string {
  const s = Math.max(0, sec);
  const m = Math.floor(s / 60);
  const rem = s - m * 60;
  return `${String(m).padStart(2, '0')}:${rem.toFixed(1).padStart(4, '0')}`;
}

function formatClockWhole(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

function scoreBadgeStyle(score: number, timedOut: boolean): string {
  if (timedOut) return 'border-border-subtle bg-bg-elevated text-text-muted';
  if (score >= 80) return 'border-accent-lime/55 bg-accent-lime/15 text-accent-lime';
  if (score >= 60) return 'border-accent-cyan/55 bg-accent-cyan/15 text-cyan-300';
  return 'border-accent-amber/45 bg-accent-amber/12 text-accent-amber';
}

function tagStyle(tag: SeedTag): string {
  switch (tag) {
    case 'PHOTO FINISH':
      return 'border-accent-crimson/50 bg-accent-crimson/15 text-rose-300';
    case 'SHORTS FIT':
    case 'LONG-FORM FIT':
    case 'TARGET FIT':
      return 'border-accent-lime/45 bg-accent-lime/12 text-accent-lime';
    case 'UNDERDOG WIN':
    case 'CLOSE CALL':
      return 'border-accent-amber/45 bg-accent-amber/12 text-amber-300';
    case 'LEAD CHAOS':
      return 'border-accent-cyan/45 bg-accent-cyan/12 text-cyan-300';
    case 'TIMEOUT':
      return 'border-border-subtle bg-bg-elevated text-text-muted';
  }
}

function formatBreakdownTooltip(r: SeedHuntResult): string {
  const b = r.breakdown;
  return [
    `Drama Score: ${r.dramaScore}/100`,
    `Duration Fit: ${b.durationFit}/30`,
    `Photo Finish: ${b.photoFinish}/25`,
    `Lead Swaps: ${b.leadSwaps}/20 (${r.leadChanges} swaps)`,
    `Comeback: ${b.comeback}/15 (worst ${r.comebackRankPct}%${r.minLavaDistM !== null ? `, min lava ${r.minLavaDistM}m` : ''})`,
    `Pacing Spread: ${b.pacingSpread}/10`,
  ].join('\n');
}

export function SeedHunterModal() {
  const open = useStudioStore((s) => s.seedHunterModalOpen);
  const isHunting = useStudioStore((s) => s.isHuntingSeeds);
  const progress = useStudioStore((s) => s.seedHuntProgress);
  const simConfig = useStudioStore((s) => s.simConfig);
  const aspectRatio = useStudioStore((s) => s.aspectRatio);

  const initialPreset: HuntDurationPreset = aspectRatio === '9:16' ? 'shorts' : 'longForm';
  const [batchSize, setBatchSize] = useState<number>(20);
  const [preset, setPreset] = useState<HuntDurationPreset>(initialPreset);
  const [minTargetSec, setMinTargetSec] = useState<number>(HUNT_PRESETS[initialPreset].minTargetSec);
  const [maxTargetSec, setMaxTargetSec] = useState<number>(HUNT_PRESETS[initialPreset].maxTargetSec);
  const [maxSimCapSec, setMaxSimCapSec] = useState<number>(HUNT_PRESETS[initialPreset].defaultCapSec);
  const [baseSeed, setBaseSeed] = useState<number>(simConfig.seed);

  if (!open) return null;

  const currentFingerprint = computeSimConfigFingerprint(simConfig);
  const hasEliminationRule = hasEliminationRuleEnabled(simConfig);
  const isStale =
    !isHunting &&
    progress !== null &&
    progress.topResults.length > 0 &&
    progress.configFingerprint !== '' &&
    progress.configFingerprint !== currentFingerprint;

  const processed = progress ? progress.completed + progress.failedCount : 0;
  const pct =
    progress && progress.total > 0 ? Math.min(100, Math.round((processed / progress.total) * 100)) : 0;

  const selectPreset = (next: HuntDurationPreset) => {
    setPreset(next);
    const spec = HUNT_PRESETS[next];
    setMinTargetSec(spec.minTargetSec);
    setMaxTargetSec(spec.maxTargetSec);
    setMaxSimCapSec(Math.max(spec.defaultCapSec, spec.maxTargetSec));
  };

  const handleMinTargetChange = (val: number) => {
    const clampedMin = Math.max(10, Math.min(480, Math.round(val)));
    setMinTargetSec(clampedMin);
    if (maxTargetSec < clampedMin + 5) {
      const nextMax = clampedMin + 5;
      setMaxTargetSec(nextMax);
      if (maxSimCapSec < nextMax) setMaxSimCapSec(nextMax);
    }
  };

  const handleMaxTargetChange = (val: number) => {
    const clampedMax = Math.max(minTargetSec + 5, Math.min(540, Math.round(val)));
    setMaxTargetSec(clampedMax);
    // Guardrail #4: auto-bump maxSimCapSec so cap always stays >= maxTargetSec
    if (maxSimCapSec < clampedMax) {
      setMaxSimCapSec(clampedMax);
    }
  };

  const handleStart = () => {
    if (isHunting) return;
    const effectiveCap = Math.max(maxSimCapSec, maxTargetSec);
    if (effectiveCap !== maxSimCapSec) setMaxSimCapSec(effectiveCap);
    void studioController.startSeedHunt({
      baseSeed: baseSeed >>> 0,
      batchSize,
      scoring: {
        preset,
        minTargetSec,
        maxTargetSec,
        maxSimCapSec: effectiveCap,
      },
    });
  };

  const effectiveCapOptions = CAP_OPTIONS.includes(maxSimCapSec as (typeof CAP_OPTIONS)[number])
    ? CAP_OPTIONS
    : ([...CAP_OPTIONS, maxSimCapSec].sort((a, b) => a - b) as readonly number[]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Batch Seed Hunter"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-[2px]"
    >
      <div className="flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-border-subtle bg-bg-panel shadow-2xl">
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-border-subtle bg-bg-header px-4 py-3">
          <div className="flex items-center gap-2">
            <Crosshair className="h-4 w-4 text-accent-cyan" />
            <h2 className="font-display text-xs font-bold tracking-wider text-text-primary uppercase">
              Batch Seed Hunter (Multi-Worker Headless Scan)
            </h2>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <span className="whitespace-nowrap rounded border border-border-subtle bg-bg-card px-2 py-0.5 font-mono text-[11px] text-text-secondary tabular-nums">
              {simConfig.count} orbs • {simConfig.presetId}
            </span>
            <button
              type="button"
              disabled={isHunting}
              onClick={() => {
                studioController.closeSeedHunterModal();
              }}
              aria-label="Close seed hunter modal"
              className="rounded p-1 text-text-secondary transition-colors hover:bg-bg-elevated hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-40"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="panel-scroll flex-1 space-y-3 overflow-y-auto p-4">
          {/* Guardrail #3: Non-blocking warning if no elimination rule is active */}
          {!hasEliminationRule ? (
            <div
              data-testid="hunter-no-elim-warning"
              className="flex items-start gap-2 rounded-lg border border-accent-amber/40 bg-accent-amber/10 px-3 py-2 text-xs text-amber-200"
            >
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent-amber" />
              <span>
                No elimination rule (<strong>Rising Lava</strong> or{' '}
                <strong>Sudden Death Gate</strong>) is active — seeds will run to the safety cap
                without crowning a winner.
              </span>
            </div>
          ) : null}

          {/* Guardrail #4: Stale-config warning when SimConfig changed after a hunt */}
          {isStale ? (
            <div
              data-testid="hunter-stale-warning"
              className="flex items-center justify-between gap-2 rounded-lg border border-accent-amber/45 bg-accent-amber/10 px-3 py-2 text-xs text-amber-200"
            >
              <div className="flex items-center gap-2">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-accent-amber" />
                <span>
                  Physics or rules changed since this hunt — results below may not match live
                  replay 1:1.
                </span>
              </div>
              <button
                type="button"
                onClick={() => {
                  studioController.clearSeedHuntResults();
                }}
                className="flex shrink-0 items-center gap-1 rounded border border-accent-amber/50 bg-bg-header px-2 py-0.5 font-mono text-[11px] text-amber-200 hover:bg-bg-elevated"
              >
                <Trash2 className="h-3 w-3" />
                Clear
              </button>
            </div>
          ) : null}

          {/* Configuration Controls */}
          <div className="grid grid-cols-1 gap-2.5 rounded-lg border border-border-subtle bg-bg-card p-3 sm:grid-cols-12">
            {/* Batch Size */}
            <div className="space-y-1 sm:col-span-3">
              <span className="block text-[11px] font-medium text-text-secondary">Batch Size</span>
              <div
                role="group"
                aria-label="Seed hunt batch size"
                className="flex w-full overflow-hidden rounded-md border border-border-subtle bg-bg-header"
              >
                {BATCH_SIZES.map((sz) => {
                  const active = batchSize === sz;
                  return (
                    <button
                      key={sz}
                      type="button"
                      disabled={isHunting}
                      aria-pressed={active}
                      onClick={() => {
                        setBatchSize(sz);
                      }}
                      className={`flex-1 border-r border-border-subtle py-1.5 font-mono text-[11px] font-medium tabular-nums transition-colors last:border-r-0 disabled:opacity-50 ${
                        active
                          ? 'bg-accent-cyan/20 text-cyan-300'
                          : 'text-text-secondary hover:bg-bg-elevated hover:text-text-primary'
                      }`}
                    >
                      {sz}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Target Duration Window */}
            <div className="space-y-1 sm:col-span-4">
              <label
                htmlFor="hunter-target-preset"
                className="block text-[11px] font-medium text-text-secondary"
              >
                Target Duration Window
              </label>
              <select
                id="hunter-target-preset"
                disabled={isHunting}
                value={preset}
                onChange={(e) => {
                  selectPreset(e.target.value as HuntDurationPreset);
                }}
                className="w-full rounded-md border border-border-subtle bg-bg-elevated px-2 py-1.5 text-xs text-text-primary focus:border-border-active focus:outline-none disabled:opacity-50"
              >
                <option value="shorts">{HUNT_PRESETS.shorts.label}</option>
                <option value="longForm">{HUNT_PRESETS.longForm.label}</option>
                <option value="custom">Custom Window</option>
              </select>
            </div>

            {/* Max Sim Cap */}
            <div className="space-y-1 sm:col-span-2">
              <label
                htmlFor="hunter-max-cap"
                className="block text-[11px] font-medium text-text-secondary"
              >
                Max Cap
              </label>
              <select
                id="hunter-max-cap"
                disabled={isHunting}
                value={maxSimCapSec}
                onChange={(e) => {
                  setMaxSimCapSec(Math.max(maxTargetSec, Number(e.target.value)));
                }}
                className="w-full rounded-md border border-border-subtle bg-bg-elevated px-2 py-1.5 font-mono text-xs text-text-primary tabular-nums focus:border-border-active focus:outline-none disabled:opacity-50"
              >
                {effectiveCapOptions.map((sec) => (
                  <option key={sec} value={sec} disabled={sec < maxTargetSec}>
                    {sec}s
                  </option>
                ))}
              </select>
            </div>

            {/* Base Seed */}
            <div className="space-y-1 sm:col-span-3">
              <label
                htmlFor="hunter-base-seed"
                className="block text-[11px] font-medium text-text-secondary"
              >
                Base Seed
              </label>
              <div className="flex overflow-hidden rounded-md border border-border-subtle bg-bg-elevated">
                <input
                  id="hunter-base-seed"
                  type="number"
                  disabled={isHunting}
                  min={1}
                  max={999999999}
                  value={baseSeed}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v) && v >= 0) setBaseSeed(v >>> 0);
                  }}
                  className="min-w-0 flex-1 select-text bg-transparent px-2 py-1 font-mono text-xs text-cyan-300 tabular-nums focus:outline-none disabled:opacity-50"
                />
                <button
                  type="button"
                  disabled={isHunting}
                  title="Pick random starting seed"
                  aria-label="Randomize base seed"
                  onClick={() => {
                    setBaseSeed(Math.floor(Math.random() * 900_000) + 10_000);
                  }}
                  className="border-l border-border-subtle px-2 text-text-secondary hover:bg-bg-card hover:text-accent-cyan disabled:opacity-40"
                >
                  <Dices className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            {/* Custom Min / Max inline row */}
            {preset === 'custom' ? (
              <div className="flex flex-wrap items-center gap-3 border-t border-border-subtle pt-2 text-xs sm:col-span-12">
                <span className="text-[11px] text-text-secondary">Custom Window (sec):</span>
                <label className="flex items-center gap-1.5 font-mono text-[11px] text-text-secondary">
                  Min
                  <input
                    type="number"
                    aria-label="Custom min duration seconds"
                    disabled={isHunting}
                    min={10}
                    max={480}
                    value={minTargetSec}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (Number.isFinite(v)) handleMinTargetChange(v);
                    }}
                    className="w-16 select-text rounded border border-border-subtle bg-bg-elevated px-1.5 py-0.5 text-right text-cyan-300 tabular-nums focus:border-border-active focus:outline-none"
                  />
                </label>
                <label className="flex items-center gap-1.5 font-mono text-[11px] text-text-secondary">
                  Max
                  <input
                    type="number"
                    aria-label="Custom max duration seconds"
                    disabled={isHunting}
                    min={minTargetSec + 5}
                    max={540}
                    value={maxTargetSec}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (Number.isFinite(v)) handleMaxTargetChange(v);
                    }}
                    className="w-16 select-text rounded border border-border-subtle bg-bg-elevated px-1.5 py-0.5 text-right text-cyan-300 tabular-nums focus:border-border-active focus:outline-none"
                  />
                </label>
                <span className="ml-auto font-mono text-[10px] text-text-muted">
                  Concurrency: Auto (1–4 Web Workers)
                </span>
              </div>
            ) : (
              <div className="flex items-center justify-between gap-3 border-t border-border-subtle pt-2 font-mono text-[10px] text-text-muted sm:col-span-12">
                <span>
                  Sweet spot: {minTargetSec}s–{maxTargetSec}s • Scoring: Duration (30) + Photo Finish
                  (25) + Swaps (20) + Comeback (15) + Pacing (10)
                </span>
                <span className="shrink-0 whitespace-nowrap">Workers: Auto (1–4)</span>
              </div>
            )}
          </div>

          {/* Progress Strip */}
          {progress ? (
            <div className="space-y-2 rounded-lg border border-border-subtle bg-bg-card p-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  {isHunting ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-accent-cyan" />
                  ) : progress.phase === 'done' ? (
                    <CheckCircle2 className="h-3.5 w-3.5 text-accent-lime" />
                  ) : (
                    <AlertTriangle className="h-3.5 w-3.5 text-accent-amber" />
                  )}
                  <span
                    data-testid="hunter-phase-label"
                    className="font-display text-xs font-semibold tracking-wider text-text-primary uppercase"
                  >
                    {progress.phase === 'hunting'
                      ? `Scanning Seeds (${progress.workerCount} Workers)`
                      : progress.phase === 'done'
                        ? 'Seed Hunt Complete'
                        : progress.phase === 'cancelled'
                          ? 'Hunt Cancelled'
                          : 'Hunt Failed'}
                  </span>
                </div>

                <div className="flex items-center gap-3 font-mono text-[11px] text-text-secondary tabular-nums">
                  <span>
                    <strong className="text-slate-100">{progress.completed}</strong> /{' '}
                    {progress.total}
                  </span>
                  <span>
                    Best: <strong className="text-accent-lime">{progress.bestScore}</strong>
                  </span>
                  <span>Elapsed: {formatClockWhole(progress.elapsedSec)}</span>
                  <span>
                    ETA: {progress.etaSec !== null ? formatClockWhole(progress.etaSec) : '--:--'}
                  </span>
                </div>
              </div>

              <div className="h-1.5 w-full overflow-hidden rounded-full bg-bg-elevated">
                <div
                  className={`h-full rounded-full transition-[width] duration-150 ${
                    progress.phase === 'done'
                      ? 'bg-accent-lime'
                      : progress.phase === 'error'
                        ? 'bg-accent-crimson'
                        : 'bg-accent-cyan'
                  }`}
                  style={{ width: `${pct}%` }}
                />
              </div>

              {progress.error ? (
                <div className="rounded border border-accent-crimson/45 bg-accent-crimson/15 px-2.5 py-1.5 text-[11px] text-rose-200">
                  {progress.error}
                  {progress.failedCount > 0 ? ` (${progress.failedCount} failed)` : ''}
                </div>
              ) : null}
            </div>
          ) : null}

          {/* Streaming Top-10 Ranked Leaderboard */}
          <div className="overflow-hidden rounded-lg border border-border-subtle bg-bg-card">
            <div className="flex items-center justify-between border-b border-border-subtle bg-bg-header/70 px-3 py-2">
              <div className="flex items-center gap-1.5">
                <Trophy className="h-3.5 w-3.5 text-accent-amber" />
                <span className="font-display text-[11px] font-semibold tracking-wider text-text-secondary uppercase">
                  Top {MAX_TOP_RESULTS} Ranked Seeds
                </span>
              </div>
              <span className="font-mono text-[10px] text-text-muted">
                Hover score for breakdown • Deterministic 1:1 replay
              </span>
            </div>

            {progress && progress.topResults.length > 0 ? (
              <div className="panel-scroll max-h-[300px] divide-y divide-border-subtle/70 overflow-y-auto">
                {progress.topResults.map((row, idx) => (
                  <div
                    key={row.seed}
                    data-testid={`hunter-row-${idx + 1}`}
                    className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs transition-colors hover:bg-bg-elevated/55"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span className="w-5 shrink-0 font-mono text-[11px] font-semibold text-text-muted tabular-nums">
                        #{idx + 1}
                      </span>

                      <span
                        title={formatBreakdownTooltip(row)}
                        className={`flex h-6 w-10 shrink-0 cursor-help items-center justify-center rounded border font-mono text-xs font-bold tabular-nums ${scoreBadgeStyle(row.dramaScore, row.timedOut)}`}
                      >
                        {row.dramaScore}
                      </span>

                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono text-xs font-semibold text-cyan-300 tabular-nums">
                            #{row.seed}-RNG
                          </span>
                          {row.winnerName ? (
                            <span className="flex items-center gap-1 text-[11px] text-slate-200">
                              <span
                                className="inline-block h-2 w-2 rounded-full"
                                style={{
                                  backgroundColor:
                                    row.winnerColor !== null
                                      ? `#${row.winnerColor.toString(16).padStart(6, '0')}`
                                      : '#22d3ee',
                                }}
                              />
                              {row.winnerName}
                            </span>
                          ) : (
                            <span className="text-[11px] text-text-muted">No Winner (Cap)</span>
                          )}
                        </div>

                        <div className="mt-0.5 flex flex-wrap items-center gap-2 font-mono text-[10px] text-text-secondary tabular-nums">
                          <span>Time {formatTimeSec(row.durationSec)}</span>
                          <span>•</span>
                          <span>Gap {row.timedOut ? '--' : `+${row.finishGapSec.toFixed(1)}s`}</span>
                          <span>•</span>
                          <span>Swaps {row.leadChanges}</span>
                          {row.tags.slice(0, 3).map((tag) => (
                            <span
                              key={tag}
                              className={`rounded border px-1 py-px text-[9px] font-semibold ${tagStyle(tag)}`}
                            >
                              {tag}
                            </span>
                          ))}
                        </div>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          studioController.loadHuntedSeed(row.seed);
                        }}
                        className="flex items-center gap-1 rounded border border-accent-cyan/45 bg-accent-cyan/12 px-2 py-1 font-mono text-[11px] font-medium text-cyan-300 transition-colors hover:bg-accent-cyan/25"
                      >
                        <Play className="h-3 w-3" />
                        Load
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          studioController.loadHuntedSeedAndExport(row.seed);
                        }}
                        title="Load seed and open YouTube MP4 Export modal"
                        className="flex items-center gap-1 rounded border border-accent-crimson/50 bg-accent-crimson/15 px-2 py-1 font-mono text-[11px] font-medium text-rose-200 transition-colors hover:bg-accent-crimson hover:text-white"
                      >
                        <Download className="h-3 w-3" />
                        Export
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="px-4 py-8 text-center text-xs text-text-muted">
                {isHunting
                  ? 'Running parallel headless Rapier2D simulations… Top seeds will stream in live.'
                  : 'Click Start Hunt to scan candidate seeds and rank the highest-drama battles.'}
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border-subtle bg-bg-header px-4 py-3">
          <span className="font-mono text-[10px] text-text-muted">
            Live preview &amp; audio pause automatically during hunt for max worker throughput.
          </span>
          <div className="flex items-center gap-2">
            {isHunting ? (
              <button
                type="button"
                onClick={() => {
                  studioController.cancelSeedHunt();
                }}
                className="rounded-md border border-accent-crimson/60 bg-accent-crimson/15 px-3.5 py-1.5 text-xs font-semibold text-accent-crimson transition-colors hover:bg-accent-crimson/25"
              >
                Cancel Hunt
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => {
                    studioController.closeSeedHunterModal();
                  }}
                  className="rounded-md border border-border-subtle bg-bg-elevated px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-border-active hover:text-text-primary"
                >
                  Close
                </button>
                <button
                  type="button"
                  onClick={handleStart}
                  className="flex items-center gap-1.5 rounded-md border border-accent-cyan/70 bg-accent-cyan/20 px-3.5 py-1.5 text-xs font-semibold text-cyan-200 transition-colors hover:bg-accent-cyan/30"
                >
                  <Crosshair className="h-3.5 w-3.5" />
                  <span>{progress ? 'Hunt Again' : 'Start Hunt'}</span>
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
