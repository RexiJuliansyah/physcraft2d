import { useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Circle,
  Clapperboard,
  Download,
  FileJson2,
  Film,
  Loader2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { studioController } from '../controller/StudioController';
import {
  EXPORT_FPS,
  EXPORT_PROFILE_LIST,
  isExportAudioMuted,
  isWebCodecsAvailable,
} from '../export/ExportProfiles';
import type { ExportDurationMode, ExportPhase, FrameBufferStatus } from '../export/WebCodecsExporter';
import { useStudioStore } from '../store/studioStore';
import { ToggleRow } from './controls';

function formatSeconds(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

function phaseLabel(phase: ExportPhase): string {
  switch (phase) {
    case 'probing':
      return 'Probing Codecs';
    case 'rendering':
      return 'Simulating & Rendering';
    case 'audio':
      return 'Synthesizing Audio';
    case 'muxing':
      return 'Muxing MP4';
    case 'done':
      return 'Export Complete';
    case 'cancelled':
      return 'Export Cancelled';
    case 'error':
      return 'Export Failed';
  }
}

function bufferPillStyle(status: FrameBufferStatus): string {
  switch (status) {
    case 'stable':
      return 'border-accent-lime/40 bg-accent-lime/10 text-accent-lime';
    case 'busy':
      return 'border-accent-amber/40 bg-accent-amber/10 text-accent-amber';
    case 'flushing':
      return 'border-accent-cyan/40 bg-accent-cyan/10 text-cyan-300';
  }
}

export function ExportModal() {
  const open = useStudioStore((s) => s.exportModalOpen);
  const isExporting = useStudioStore((s) => s.isExporting);
  const progress = useStudioStore((s) => s.exportProgress);
  const seed = useStudioStore((s) => s.simConfig.seed);
  const count = useStudioStore((s) => s.simConfig.count);
  const exportProfileId = useStudioStore((s) => s.exportProfileId);
  const setExportProfileId = useStudioStore((s) => s.setExportProfileId);
  const audioEnabled = useStudioStore((s) => s.audioEnabled);
  const audio = useStudioStore((s) => s.audio);
  const cleanExport = useStudioStore((s) => s.cleanExport);
  const setCleanExport = useStudioStore((s) => s.setCleanExport);
  const exportMetadataJson = useStudioStore((s) => s.exportMetadataJson);
  const setExportMetadataJson = useStudioStore((s) => s.setExportMetadataJson);

  const [durationMode, setDurationMode] = useState<ExportDurationMode>('winner');
  const [fixedDurationSec, setFixedDurationSec] = useState<number>(10);
  const [outroSec, setOutroSec] = useState<number>(3.0);
  const [maxDurationSec, setMaxDurationSec] = useState<number>(180);

  if (!open) return null;

  const webCodecsReady = isWebCodecsAvailable();
  const audioMuted = isExportAudioMuted(audioEnabled, audio);
  const isTerminal =
    progress !== null &&
    (progress.phase === 'done' || progress.phase === 'cancelled' || progress.phase === 'error');
  const showSetup = !isExporting && !isTerminal;

  const handleStart = () => {
    if (!webCodecsReady || isExporting) return;
    void studioController.startExport({
      profileId: exportProfileId,
      durationMode,
      fixedDurationSec: Math.max(2, Math.min(600, fixedDurationSec)),
      maxDurationSec: Math.max(30, Math.min(900, maxDurationSec)),
      outroFrames: Math.round(outroSec * EXPORT_FPS),
      cleanExport,
      exportMetadata: exportMetadataJson,
    });
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="YouTube Production Export"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-[2px]"
    >
      <div className="w-full max-w-lg overflow-hidden rounded-xl border border-border-subtle bg-bg-panel shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-border-subtle bg-bg-header px-4 py-3">
          <div className="flex items-center gap-2">
            <Clapperboard className="h-4 w-4 text-accent-crimson" />
            <h2 className="font-display text-xs font-bold tracking-wider text-text-primary uppercase">
              YouTube Production Export (WebCodecs MP4)
            </h2>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <span className="whitespace-nowrap rounded border border-border-subtle bg-bg-card px-2 py-0.5 font-mono text-[11px] text-cyan-300 tabular-nums">
              Seed #{seed}-RNG
            </span>
            <button
              type="button"
              disabled={isExporting}
              onClick={() => {
                studioController.closeExportModal();
              }}
              aria-label="Close export modal"
              className="rounded p-1 text-text-secondary transition-colors hover:bg-bg-elevated hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-40"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="space-y-4 p-4">
          {!webCodecsReady ? (
            <div className="flex items-start gap-2.5 rounded-lg border border-accent-amber/40 bg-accent-amber/10 p-3 text-xs text-amber-200">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-accent-amber" />
              <div className="space-y-1">
                <p className="font-semibold text-accent-amber">WebCodecs VideoEncoder Unavailable</p>
                <p className="text-slate-300">
                  Offline deterministic MP4 export requires Chromium, Google Chrome, or Microsoft
                  Edge with hardware/software WebCodecs support enabled.
                </p>
              </div>
            </div>
          ) : null}

          {showSetup ? (
            <>
              {/* Profile Selector */}
              <div className="space-y-1.5">
                <span className="block font-display text-[11px] font-semibold tracking-wider text-text-secondary uppercase">
                  Target Output Profile (Locked 60.00 FPS)
                </span>
                <div className="grid grid-cols-3 gap-2">
                  {EXPORT_PROFILE_LIST.map((p) => {
                    const selected = exportProfileId === p.id;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => {
                          setExportProfileId(p.id);
                        }}
                        className={`rounded-lg border p-2.5 text-left transition-colors ${
                          selected
                            ? 'border-accent-cyan/60 bg-accent-cyan/15'
                            : 'border-border-subtle bg-bg-card hover:border-slate-500/50 hover:bg-bg-elevated'
                        }`}
                      >
                        <div className="font-mono text-xs font-semibold text-text-primary">
                          {p.shortLabel}
                        </div>
                        <div className="mt-0.5 font-mono text-[10px] text-text-secondary tabular-nums">
                          {p.width}×{p.height} ({p.aspectRatio})
                        </div>
                        <div className="mt-1 font-mono text-[10px] text-cyan-300/85 tabular-nums">
                          {Math.round(p.bitrate / 1_000_000)} Mbps H.264
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Duration Mode */}
              <div className="space-y-2 rounded-lg border border-border-subtle bg-bg-card p-3">
                <span className="block font-display text-[11px] font-semibold tracking-wider text-text-secondary uppercase">
                  Export Duration Mode
                </span>

                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setDurationMode('winner');
                    }}
                    className={`rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                      durationMode === 'winner'
                        ? 'border-accent-cyan/50 bg-accent-cyan/15 text-cyan-300'
                        : 'border-border-subtle bg-bg-elevated text-text-secondary hover:text-text-primary'
                    }`}
                  >
                    Until Winner + Outro
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setDurationMode('fixed');
                    }}
                    className={`rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                      durationMode === 'fixed'
                        ? 'border-accent-cyan/50 bg-accent-cyan/15 text-cyan-300'
                        : 'border-border-subtle bg-bg-elevated text-text-secondary hover:text-text-primary'
                    }`}
                  >
                    Fixed Duration
                  </button>
                </div>

                {durationMode === 'winner' ? (
                  <div className="grid grid-cols-2 gap-3 pt-1 text-xs">
                    <div className="space-y-1">
                      <label htmlFor="export-outro-sec" className="block text-text-secondary">
                        Winner Outro Hold
                      </label>
                      <select
                        id="export-outro-sec"
                        value={outroSec}
                        onChange={(e) => {
                          setOutroSec(Number(e.target.value));
                        }}
                        className="w-full rounded border border-border-subtle bg-bg-elevated px-2 py-1 font-mono text-xs text-text-primary tabular-nums focus:border-border-active focus:outline-none"
                      >
                        <option value={2.5}>2.5s (150 frames)</option>
                        <option value={3.0}>3.0s (180 frames)</option>
                        <option value={4.0}>4.0s (240 frames)</option>
                      </select>
                    </div>
                    <div className="space-y-1">
                      <label htmlFor="export-max-sec" className="block text-text-secondary">
                        Safety Ceiling
                      </label>
                      <select
                        id="export-max-sec"
                        value={maxDurationSec}
                        onChange={(e) => {
                          setMaxDurationSec(Number(e.target.value));
                        }}
                        className="w-full rounded border border-border-subtle bg-bg-elevated px-2 py-1 font-mono text-xs text-text-primary tabular-nums focus:border-border-active focus:outline-none"
                      >
                        <option value={180}>3 min (180s)</option>
                        <option value={300}>5 min (300s)</option>
                        <option value={600}>10 min (600s)</option>
                      </select>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center justify-between gap-2 pt-1 text-xs">
                    <div className="flex items-center gap-1">
                      {[5, 10, 30, 60].map((sec) => (
                        <button
                          key={sec}
                          type="button"
                          onClick={() => {
                            setFixedDurationSec(sec);
                          }}
                          className={`rounded border px-2 py-1 font-mono text-[11px] tabular-nums ${
                            fixedDurationSec === sec
                              ? 'border-accent-cyan/50 bg-accent-cyan/15 text-cyan-300'
                              : 'border-border-subtle bg-bg-elevated text-text-secondary hover:text-text-primary'
                          }`}
                        >
                          {sec}s
                        </button>
                      ))}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <input
                        type="number"
                        aria-label="Fixed export duration seconds"
                        min={2}
                        max={600}
                        step={1}
                        value={fixedDurationSec}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          if (Number.isFinite(v)) setFixedDurationSec(v);
                        }}
                        className="w-16 rounded border border-border-subtle bg-bg-elevated px-2 py-1 text-right font-mono text-xs text-cyan-300 tabular-nums focus:border-border-active focus:outline-none"
                      />
                      <span className="font-mono text-[11px] text-text-muted">sec</span>
                    </div>
                  </div>
                )}
              </div>

              {/* Post-Production / Remotion Pipeline Options */}
              <div className="space-y-2.5 rounded-lg border border-border-subtle bg-bg-card p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-display text-[11px] font-semibold tracking-wider text-text-secondary uppercase">
                    Post-Production &amp; Audio
                  </span>
                  <span
                    data-testid="export-audio-mode-badge"
                    title={
                      audioMuted
                        ? 'Studio audio is muted — audio capture, synthesis, and AAC muxing will be skipped'
                        : 'Studio audio is active — exporting synchronized 48 kHz AAC stereo audio'
                    }
                    className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 font-mono text-[10px] font-semibold ${
                      audioMuted
                        ? 'border-accent-amber/45 bg-accent-amber/15 text-accent-amber'
                        : 'border-accent-lime/40 bg-accent-lime/10 text-accent-lime'
                    }`}
                  >
                    {audioMuted ? (
                      <VolumeX className="h-3 w-3" />
                    ) : (
                      <Volume2 className="h-3 w-3" />
                    )}
                    <span>{audioMuted ? 'Video-Only (Muted)' : 'Video + Audio'}</span>
                  </span>
                </div>

                <div className="space-y-2">
                  <div className="space-y-0.5">
                    <ToggleRow
                      label="Clean Export (Pure Footage — No HUD)"
                      checked={cleanExport}
                      onChange={setCleanExport}
                      title="Hide leaderboard, eliminated counter, reticle, hazard banners, watermark, and winner card in exported MP4 frames"
                    />
                    <p className="text-[10px] text-text-muted">
                      Hides all burned-in HUD, banners, watermark &amp; winner card for Remotion overlays.
                    </p>
                  </div>

                  <div className="space-y-0.5 border-t border-border-subtle/70 pt-2">
                    <ToggleRow
                      label="Export metadata (.meta.json)"
                      checked={exportMetadataJson}
                      onChange={setExportMetadataJson}
                      title="Auto-download companion <basename>.meta.json with winner, podium, highlights & 0.25s HUD timeline"
                    />
                    <p className="text-[10px] text-text-muted">
                      Auto-downloads companion <span className="font-mono text-slate-300">.meta.json</span> with podium, highlights &amp; 0.25s HUD timeline.
                    </p>
                  </div>
                </div>
              </div>

              {/* Determinism Summary */}
              <div className="rounded-lg border border-border-subtle bg-bg-header/70 px-3 py-2 text-[11px] text-text-secondary">
                Renders <span className="font-mono text-slate-200">{count}</span> creatures from
                tick <span className="font-mono text-slate-200">0</span> at locked{' '}
                <span className="font-mono text-accent-lime">1/60s</span> —{' '}
                <span className={`font-mono ${audioMuted ? 'text-accent-amber' : 'text-slate-200'}`}>
                  {audioMuted ? 'Video-Only (Muted)' : '48 kHz AAC'}
                </span>
                ,{' '}
                <span className="font-mono text-cyan-300">
                  {cleanExport ? 'Pure Footage (No HUD)' : 'In-Canvas HUD'}
                </span>
                {exportMetadataJson ? (
                  <>
                    {' '}
                    + <span className="font-mono text-slate-200">.meta.json</span>
                  </>
                ) : null}
                . Live preview resumes cleanly afterward.
              </div>
            </>
          ) : null}

          {/* Active or Completed Export Progress */}
          {progress ? (
            <div className="space-y-3 rounded-lg border border-border-subtle bg-bg-card p-3.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  {isExporting ? (
                    <Loader2 className="h-4 w-4 animate-spin text-accent-cyan" />
                  ) : progress.phase === 'done' ? (
                    <CheckCircle2 className="h-4 w-4 text-accent-lime" />
                  ) : (
                    <AlertTriangle className="h-4 w-4 text-accent-amber" />
                  )}
                  <span
                    data-testid="export-phase-label"
                    className="font-display text-xs font-semibold tracking-wider text-text-primary uppercase"
                  >
                    {phaseLabel(progress.phase)}
                  </span>
                </div>

                <span
                  className={`rounded border px-2 py-0.5 font-mono text-[10px] font-semibold uppercase ${bufferPillStyle(progress.bufferStatus)}`}
                >
                  Buffer: {progress.bufferStatus}
                </span>
              </div>

              {/* Progress Bar */}
              <div className="space-y-1">
                <div className="h-2 w-full overflow-hidden rounded-full bg-bg-elevated">
                  <div
                    className={`h-full rounded-full transition-[width] duration-150 ${
                      progress.phase === 'done'
                        ? 'bg-accent-lime'
                        : progress.phase === 'error'
                          ? 'bg-accent-crimson'
                          : 'bg-accent-cyan'
                    }`}
                    style={{ width: `${progress.progressPct}%` }}
                  />
                </div>
                <div className="flex items-center justify-between font-mono text-[11px] text-text-secondary tabular-nums">
                  <span>
                    Frames: <strong className="text-slate-100">{progress.renderedFrames}</strong> /{' '}
                    {progress.estimatedTotalFrames}
                  </span>
                  <span className="text-cyan-300">{progress.progressPct}%</span>
                </div>
              </div>

              {/* Metrics Grid */}
              <div className="grid grid-cols-3 gap-2 rounded-md border border-border-subtle bg-bg-header/70 p-2 font-mono text-[11px] tabular-nums">
                <div>
                  <div className="text-[10px] text-text-muted">ELAPSED</div>
                  <div className="text-slate-200">{formatSeconds(progress.elapsedSec)}</div>
                </div>
                <div>
                  <div className="text-[10px] text-text-muted">EST. REMAINING</div>
                  <div className="text-slate-200">
                    {progress.etaSec !== null ? formatSeconds(progress.etaSec) : '--:--'}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-text-muted">ENCODED SIZE</div>
                  <div className="text-cyan-300">{progress.encodedMb.toFixed(2)} MB</div>
                </div>
              </div>

              {progress.warning ? (
                <div className="rounded border border-accent-amber/40 bg-accent-amber/10 px-2.5 py-1.5 text-[11px] text-amber-200">
                  {progress.warning}
                </div>
              ) : null}

              {progress.error ? (
                <div className="rounded border border-accent-crimson/45 bg-accent-crimson/15 px-2.5 py-1.5 text-[11px] text-rose-200">
                  {progress.error}
                </div>
              ) : null}

              {progress.resultSummary ? (
                <div
                  data-testid="export-complete-summary"
                  className="space-y-1 rounded-md border border-accent-lime/35 bg-accent-lime/10 p-2.5 font-mono text-[11px] text-slate-200"
                >
                  <div className="flex items-center gap-1.5 font-semibold text-accent-lime">
                    <Film className="h-3.5 w-3.5" />
                    <span>{progress.resultSummary.filename}</span>
                  </div>
                  <div className="text-text-secondary tabular-nums">
                    {progress.resultSummary.width}×{progress.resultSummary.height} • 60.00 FPS •{' '}
                    {progress.resultSummary.durationSec.toFixed(2)}s •{' '}
                    {progress.resultSummary.sizeMb.toFixed(2)} MB •{' '}
                    {progress.resultSummary.hasAudio
                      ? 'H.264 + AAC'
                      : progress.resultSummary.audioMuted
                        ? 'H.264 (Video-Only • Muted)'
                        : 'H.264 (Video-Only)'}{' '}
                    • {progress.resultSummary.cleanExport ? 'Pure Footage' : 'In-Canvas HUD'}
                  </div>
                  {progress.resultSummary.metaFilename ? (
                    <div className="flex items-center justify-between gap-2 pt-0.5 text-[11px] text-slate-300">
                      <span className="flex min-w-0 items-center gap-1.5 truncate">
                        <FileJson2 className="h-3.5 w-3.5 shrink-0 text-accent-cyan" />
                        <span className="truncate">{progress.resultSummary.metaFilename}</span>
                      </span>
                      <button
                        type="button"
                        data-testid="download-meta-json-btn"
                        onClick={() => {
                          studioController.downloadLastExportMeta();
                        }}
                        className="flex shrink-0 items-center gap-1 rounded border border-accent-cyan/45 bg-accent-cyan/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-cyan-200 transition-colors hover:bg-accent-cyan/25"
                      >
                        <Download className="h-3 w-3" />
                        <span>.meta.json</span>
                      </button>
                    </div>
                  ) : null}
                  {progress.resultSummary.winnerName ? (
                    <div className="text-cyan-300">
                      Winner: {progress.resultSummary.winnerName}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 border-t border-border-subtle bg-bg-header px-4 py-3">
          {isExporting ? (
            <button
              type="button"
              onClick={() => {
                studioController.cancelExport();
              }}
              className="rounded-md border border-accent-crimson/60 bg-accent-crimson/15 px-3.5 py-1.5 text-xs font-semibold text-accent-crimson transition-colors hover:bg-accent-crimson/25"
            >
              Cancel Export
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={() => {
                  studioController.closeExportModal();
                }}
                className="rounded-md border border-border-subtle bg-bg-elevated px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-border-active hover:text-text-primary"
              >
                Close
              </button>
              <button
                type="button"
                disabled={!webCodecsReady}
                onClick={handleStart}
                className="flex items-center gap-1.5 rounded-md border border-accent-crimson/70 bg-accent-crimson px-3.5 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-rose-500 disabled:cursor-not-allowed disabled:opacity-45"
              >
                <Circle className="h-2.5 w-2.5 fill-current" />
                <span>{isTerminal ? 'Export Again' : 'Start Export'}</span>
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
