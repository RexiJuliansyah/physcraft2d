import { useRef } from 'react';
import {
  BadgeCheck,
  Camera,
  Clapperboard,
  Image as ImageIcon,
  Sparkles,
  Trash2,
  Upload,
  Volume2,
} from 'lucide-react';
import { studioController } from '../controller/StudioController';
import {
  BG_IMAGE_LIMITS,
  BRANDING_LIMITS,
  CAMERA_LIMITS,
  DEFAULT_BRANDING_CONFIG,
} from '../engine/constants';
import { EXPORT_PROFILE_LIST, isExportAudioMuted } from '../export/ExportProfiles';
import { useStudioStore } from '../store/studioStore';
import { SectionCard, SliderControl, ToggleRow } from './controls';
import type {
  BgImageMode,
  CameraMode,
  ExportProfileId,
  FollowWeightKey,
  WatermarkPosition,
} from '../engine/types';

const FOLLOW_WEIGHTS: readonly { readonly key: FollowWeightKey; readonly label: string }[] = [
  { key: 'low', label: 'Low' },
  { key: 'medium', label: 'Med' },
  { key: 'high', label: 'High' },
  { key: 'locked', label: 'Lock' },
];

const WATERMARK_POSITIONS: readonly { readonly key: WatermarkPosition; readonly label: string }[] = [
  { key: 'top-left', label: 'Top-L' },
  { key: 'bottom-left', label: 'Bot-L' },
  { key: 'bottom-center', label: 'Bot-C' },
];

export function RightProductionPanel() {
  const open = useStudioStore((s) => s.rightPanelOpen);
  const aspectRatio = useStudioStore((s) => s.aspectRatio);
  const setAspectRatio = useStudioStore((s) => s.setAspectRatio);
  const exportProfileId = useStudioStore((s) => s.exportProfileId);
  const setExportProfileId = useStudioStore((s) => s.setExportProfileId);
  const exportProgress = useStudioStore((s) => s.exportProgress);
  const camera = useStudioStore((s) => s.camera);
  const setCameraMode = useStudioStore((s) => s.setCameraMode);
  const setBaseZoom = useStudioStore((s) => s.setBaseZoom);
  const setSmoothZoom = useStudioStore((s) => s.setSmoothZoom);
  const setFollowWeight = useStudioStore((s) => s.setFollowWeight);
  const setAutoSlowMo = useStudioStore((s) => s.setAutoSlowMo);
  const fx = useStudioStore((s) => s.fx);
  const setVisualTheme = useStudioStore((s) => s.setVisualTheme);
  const setFxToggle = useStudioStore((s) => s.setFxToggle);
  const bgImage = useStudioStore((s) => s.bgImage);
  const bgImageName = useStudioStore((s) => s.bgImageName);
  const setBgImage = useStudioStore((s) => s.setBgImage);
  const branding = useStudioStore((s) => s.branding);
  const setBranding = useStudioStore((s) => s.setBranding);
  const commitBranding = useStudioStore((s) => s.commitBranding);
  const audio = useStudioStore((s) => s.audio);
  const setAudioParam = useStudioStore((s) => s.setAudioParam);
  const audioEnabled = useStudioStore((s) => s.audioEnabled);
  const cleanExport = useStudioStore((s) => s.cleanExport);
  const bgFileInputRef = useRef<HTMLInputElement>(null);

  if (!open) return null;

  const exportAudioMuted = isExportAudioMuted(audioEnabled, audio);

  return (
    <aside className="flex w-[300px] min-w-[280px] shrink-0 flex-col border-l border-border-subtle bg-bg-panel">
      <div className="flex h-8 shrink-0 items-center justify-between border-b border-border-subtle px-3">
        <span className="font-display text-[11px] font-semibold tracking-wider text-text-secondary uppercase">
          YouTube Production Suite
        </span>
      </div>

      <div className="panel-scroll flex-1 space-y-2.5 overflow-y-auto p-2.5">
        {/* 4.1 Auto-Director Camera */}
        <SectionCard title="Auto-Director Camera" icon={<Camera className="h-3.5 w-3.5" />}>
          <div className="space-y-1">
            <label htmlFor="camera-mode-select" className="block text-xs text-slate-300">
              Mode
            </label>
            <select
              id="camera-mode-select"
              value={camera.mode}
              onChange={(e) => {
                setCameraMode(e.target.value as CameraMode);
              }}
              className="w-full rounded-md border border-border-subtle bg-bg-elevated px-2.5 py-1.5 text-xs text-text-primary focus:border-border-active focus:outline-none"
            >
              <option value="smartDirector">Smart Auto-Director</option>
              <option value="leadCluster">Focus Lead Cluster</option>
              <option value="followLeader">Follow #1 Leader</option>
              <option value="fullArena">Full Arena</option>
            </select>
          </div>

          <SliderControl
            label="Base Zoom"
            value={camera.baseZoom}
            min={CAMERA_LIMITS.baseZoom.min}
            max={CAMERA_LIMITS.baseZoom.max}
            step={CAMERA_LIMITS.baseZoom.step}
            displayValue={`${camera.baseZoom.toFixed(2)}x`}
            onChange={setBaseZoom}
            live
          />

          <SliderControl
            label="Smooth Zoom"
            value={camera.smoothZoom}
            min={0.1}
            max={1.0}
            step={0.05}
            displayValue={camera.smoothZoom.toFixed(2)}
            onChange={setSmoothZoom}
            live
          />

          {/* Polish Fix #4: flush full-width segmented control aligned cleanly to right edge */}
          <div className="space-y-1">
            <span className="block text-xs text-slate-300">Follow Weight</span>
            <div
              role="group"
              aria-label="Camera follow weight"
              className="flex w-full overflow-hidden rounded-md border border-border-subtle bg-bg-header"
            >
              {FOLLOW_WEIGHTS.map((fw) => {
                const active = camera.followWeight === fw.key;
                return (
                  <button
                    key={fw.key}
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      setFollowWeight(fw.key);
                    }}
                    className={`flex-1 border-r border-border-subtle py-1.5 font-mono text-[11px] font-medium transition-colors last:border-r-0 ${
                      active
                        ? 'bg-accent-cyan/20 text-cyan-300'
                        : 'text-text-secondary hover:bg-bg-elevated hover:text-text-primary'
                    }`}
                  >
                    {fw.label}
                  </button>
                );
              })}
            </div>
          </div>

          <ToggleRow
            label="Auto Slow-Mo on Hazard"
            checked={camera.autoSlowMo}
            onChange={setAutoSlowMo}
            title="0.25x visual interpolation during 1x preview on final 3 or Hazard Max (physics stays 1/60s)"
          />
        </SectionCard>

        {/* 4.2 Recording & Aspect */}
        <SectionCard title="Recording &amp; Aspect" icon={<Clapperboard className="h-3.5 w-3.5" />}>
          <div className="space-y-1.5">
            <span className="block text-xs text-slate-300">Canvas Aspect Ratio</span>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setAspectRatio('16:9');
                }}
                className={`rounded-md border px-2 py-1.5 font-mono text-[11px] font-medium transition-colors ${
                  aspectRatio === '16:9'
                    ? 'border-accent-cyan/50 bg-accent-cyan/15 text-cyan-300'
                    : 'border-border-subtle bg-bg-elevated text-text-secondary hover:text-text-primary'
                }`}
              >
                16:9 Long-Form
              </button>
              <button
                type="button"
                onClick={() => {
                  setAspectRatio('9:16');
                }}
                className={`rounded-md border px-2 py-1.5 font-mono text-[11px] font-medium transition-colors ${
                  aspectRatio === '9:16'
                    ? 'border-accent-cyan/50 bg-accent-cyan/15 text-cyan-300'
                    : 'border-border-subtle bg-bg-elevated text-text-secondary hover:text-text-primary'
                }`}
              >
                9:16 Shorts
              </button>
            </div>
          </div>

          <div className="space-y-1">
            <label htmlFor="export-profile-select" className="block text-xs text-slate-300">
              Target Profile
            </label>
            <select
              id="export-profile-select"
              value={exportProfileId}
              onChange={(e) => {
                setExportProfileId(e.target.value as ExportProfileId);
              }}
              className="w-full rounded-md border border-border-subtle bg-bg-elevated px-2.5 py-1.5 text-xs text-text-primary focus:border-border-active focus:outline-none"
            >
              {EXPORT_PROFILE_LIST.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1 rounded-md border border-border-subtle bg-bg-header/70 p-2 font-mono text-[11px]">
            <div className="flex items-center justify-between">
              <span className="text-text-muted">Render Pipeline</span>
              <span className="text-cyan-300">WebCodecs MP4</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-text-muted">Fixed Timestep</span>
              <span className="text-accent-lime">1/60s [Locked]</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-text-muted">Audio Track</span>
              <span
                data-testid="panel-audio-track-status"
                className={exportAudioMuted ? 'text-accent-amber' : 'text-accent-lime'}
              >
                {exportAudioMuted ? 'Video-Only (Muted)' : '48kHz AAC'}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-text-muted">Export HUD</span>
              <span className={cleanExport ? 'text-cyan-300' : 'text-slate-300'}>
                {cleanExport ? 'Clean Footage' : 'In-Canvas HUD'}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-text-muted">Frame Buffer</span>
              <span
                className={
                  exportProgress?.bufferStatus === 'busy'
                    ? 'text-accent-amber'
                    : exportProgress?.bufferStatus === 'flushing'
                      ? 'text-cyan-300'
                      : 'text-accent-lime'
                }
              >
                {exportProgress?.bufferStatus === 'busy'
                  ? 'Busy'
                  : exportProgress?.bufferStatus === 'flushing'
                    ? 'Flushing'
                    : 'Stable'}
              </span>
            </div>
          </div>
        </SectionCard>

        {/* 4.3 Visual FX & HUD Toggles */}
        <SectionCard title="Visual FX &amp; HUD" icon={<Sparkles className="h-3.5 w-3.5" />}>
          <div className="space-y-1 pb-0.5">
            <span className="block text-[11px] text-text-secondary">Visual Style</span>
            <div
              role="group"
              aria-label="Visual style theme"
              className="flex w-full overflow-hidden rounded-md border border-border-subtle bg-bg-header"
            >
              <button
                type="button"
                aria-pressed={fx.visualTheme === 'industrial25d'}
                onClick={() => {
                  setVisualTheme('industrial25d');
                }}
                className={`flex-1 border-r border-border-subtle py-1 font-mono text-[11px] font-medium transition-colors ${
                  fx.visualTheme === 'industrial25d'
                    ? 'bg-accent-cyan/20 text-cyan-300'
                    : 'text-text-secondary hover:bg-bg-elevated hover:text-text-primary'
                }`}
              >
                2.5D Sci-Fi
              </button>
              <button
                type="button"
                aria-pressed={fx.visualTheme === 'blueprintFlat'}
                onClick={() => {
                  setVisualTheme('blueprintFlat');
                }}
                className={`flex-1 py-1 font-mono text-[11px] font-medium transition-colors ${
                  fx.visualTheme === 'blueprintFlat'
                    ? 'bg-accent-cyan/20 text-cyan-300'
                    : 'text-text-secondary hover:bg-bg-elevated hover:text-text-primary'
                }`}
              >
                2D Blueprint
              </button>
            </div>
          </div>

          <ToggleRow
            label="Show Ranks &amp; Names"
            checked={fx.showRanksAndNames}
            onChange={(v) => {
              setFxToggle('showRanksAndNames', v);
            }}
            title="Live toggle: In-Canvas Tracking Reticle on #1 leader"
          />
          <ToggleRow
            label="Neon Motion Trails"
            checked={fx.neonMotionTrails}
            onChange={(v) => {
              setFxToggle('neonMotionTrails', v);
            }}
            title="Live toggle: pooled additive velocity ribbons behind fast creatures"
          />
          <ToggleRow
            label="Eye Expressions"
            checked={fx.eyeExpressions}
            onChange={(v) => {
              setFxToggle('eyeExpressions', v);
            }}
            title="Live toggle: directional velocity-tracking pupils with hazard panic widening"
          />
          <ToggleRow
            label="Screen Shake on Impact"
            checked={fx.screenShake}
            onChange={(v) => {
              setFxToggle('screenShake', v);
            }}
            title="Live toggle: damped trauma camera offset applied only to worldContainer"
          />
          <ToggleRow
            label="Kill Feed Overlay"
            checked={fx.killFeedOverlay}
            onChange={(v) => {
              setFxToggle('killFeedOverlay', v);
            }}
            title="Live toggle: In-Canvas Kill Feed toasts and ELIMINATED pill"
          />

          {/* Custom Background Image (PNG / JPG / WebP — persisted in IndexedDB) */}
          <div className="space-y-2 border-t border-border-subtle/80 pt-2">
            <input
              ref={bgFileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              aria-label="Upload custom background image"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                // Guardrail #4: always reset input value so re-uploading same file triggers onChange
                e.target.value = '';
                if (!file) return;
                void studioController.uploadBackgroundImage(file);
              }}
            />

            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-xs text-slate-300">
                <ImageIcon className="h-3.5 w-3.5 text-accent-cyan" />
                <span>Background Image</span>
              </span>
              <button
                type="button"
                onClick={() => {
                  bgFileInputRef.current?.click();
                }}
                className="flex items-center gap-1 rounded border border-border-subtle bg-bg-elevated px-2 py-0.5 font-mono text-[10px] font-medium text-cyan-300 transition-colors hover:border-accent-cyan/60 hover:bg-accent-cyan/15"
              >
                <Upload className="h-3 w-3" />
                <span>{bgImageName ? 'Replace' : 'Upload PNG/JPG'}</span>
              </button>
            </div>

            {bgImageName ? (
              <div className="space-y-2 rounded-md border border-border-subtle bg-bg-header/60 p-2">
                <div className="flex items-center justify-between gap-1.5">
                  <span
                    data-testid="bg-image-filename"
                    title={bgImageName}
                    className="min-w-0 flex-1 truncate font-mono text-[10px] text-cyan-300"
                  >
                    {bgImageName}
                  </span>
                  <button
                    type="button"
                    aria-label="Clear background image"
                    title="Clear custom background image"
                    onClick={() => {
                      void studioController.clearBackgroundImage();
                    }}
                    className="flex shrink-0 items-center gap-1 rounded border border-border-subtle bg-bg-elevated px-1.5 py-0.5 font-mono text-[10px] text-text-secondary transition-colors hover:border-accent-crimson/55 hover:text-accent-crimson"
                  >
                    <Trash2 className="h-2.5 w-2.5" />
                    <span>Clear</span>
                  </button>
                </div>

                <ToggleRow
                  label="Show Custom Image"
                  checked={bgImage.enabled}
                  onChange={(v) => {
                    setBgImage({ enabled: v });
                  }}
                  title="Live toggle between uploaded artwork and procedural shaft"
                />

                {bgImage.enabled ? (
                  <>
                    <div className="space-y-1">
                      <span className="block text-[11px] text-text-secondary">Projection Mode</span>
                      <div
                        role="group"
                        aria-label="Background projection mode"
                        className="flex w-full overflow-hidden rounded-md border border-border-subtle bg-bg-header"
                      >
                        {(['tile', 'cover'] as readonly BgImageMode[]).map((modeKey) => {
                          const active = bgImage.mode === modeKey;
                          return (
                            <button
                              key={modeKey}
                              type="button"
                              aria-pressed={active}
                              onClick={() => {
                                setBgImage({ mode: modeKey });
                              }}
                              className={`flex-1 border-r border-border-subtle py-1 font-mono text-[11px] font-medium transition-colors last:border-r-0 ${
                                active
                                  ? 'bg-accent-cyan/20 text-cyan-300'
                                  : 'text-text-secondary hover:bg-bg-elevated hover:text-text-primary'
                              }`}
                            >
                              {modeKey === 'tile' ? 'Tile' : 'Cover'}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <SliderControl
                      label="Dim Scrim"
                      value={bgImage.dim}
                      min={BG_IMAGE_LIMITS.dim.min}
                      max={BG_IMAGE_LIMITS.dim.max}
                      step={BG_IMAGE_LIMITS.dim.step}
                      displayValue={`${Math.round(bgImage.dim * 100)}%`}
                      onChange={(v) => {
                        setBgImage({ dim: v });
                      }}
                      live
                    />

                    <SliderControl
                      label="Parallax"
                      value={bgImage.parallax}
                      min={BG_IMAGE_LIMITS.parallax.min}
                      max={BG_IMAGE_LIMITS.parallax.max}
                      step={BG_IMAGE_LIMITS.parallax.step}
                      displayValue={`${Math.round(bgImage.parallax * 100)}%`}
                      onChange={(v) => {
                        setBgImage({ parallax: v });
                      }}
                      live
                    />
                  </>
                ) : null}
              </div>
            ) : null}
          </div>
        </SectionCard>

        {/* 4.3b Channel Branding (In-Canvas Watermark & Winner End-Card) */}
        <SectionCard
          title="Channel Branding"
          icon={<BadgeCheck className="h-3.5 w-3.5" />}
          badge="In-Canvas"
        >
          <ToggleRow
            label="In-Canvas Watermark"
            checked={branding.watermarkEnabled}
            onChange={(v) => {
              setBranding({ watermarkEnabled: v });
            }}
            title="Live toggle: renders channel handle inside PixiJS hudContainer within 16:9 / 9:16 safe margins"
          />

          {branding.watermarkEnabled ? (
            <div className="space-y-2 rounded-md border border-border-subtle bg-bg-header/60 p-2">
              <div className="space-y-1">
                <div className="flex items-center justify-between text-[11px]">
                  <label htmlFor="branding-watermark-text" className="text-text-secondary">
                    Handle Text
                  </label>
                  <span className="font-mono text-[10px] text-text-muted tabular-nums">
                    {branding.watermarkText.length}/{BRANDING_LIMITS.maxWatermarkTextLen}
                  </span>
                </div>
                <input
                  id="branding-watermark-text"
                  type="text"
                  maxLength={BRANDING_LIMITS.maxWatermarkTextLen}
                  value={branding.watermarkText}
                  placeholder={DEFAULT_BRANDING_CONFIG.watermarkText}
                  onChange={(e) => {
                    setBranding({ watermarkText: e.target.value });
                  }}
                  onBlur={commitBranding}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') e.currentTarget.blur();
                  }}
                  className="w-full select-text rounded border border-border-subtle bg-bg-elevated px-2 py-1 font-mono text-[11px] text-cyan-300 placeholder:text-text-muted focus:border-border-active focus:outline-none"
                />
              </div>

              <div className="space-y-1">
                <span className="block text-[11px] text-text-secondary">Safe Placement</span>
                <div
                  role="group"
                  aria-label="Watermark safe placement"
                  className="flex w-full overflow-hidden rounded-md border border-border-subtle bg-bg-header"
                >
                  {WATERMARK_POSITIONS.map((pos) => {
                    const active = branding.watermarkPosition === pos.key;
                    return (
                      <button
                        key={pos.key}
                        type="button"
                        aria-pressed={active}
                        onClick={() => {
                          setBranding({ watermarkPosition: pos.key });
                        }}
                        className={`flex-1 border-r border-border-subtle py-1 font-mono text-[11px] font-medium transition-colors last:border-r-0 ${
                          active
                            ? 'bg-accent-cyan/20 text-cyan-300'
                            : 'text-text-secondary hover:bg-bg-elevated hover:text-text-primary'
                        }`}
                      >
                        {pos.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <SliderControl
                label="Opacity"
                value={branding.watermarkOpacity}
                min={BRANDING_LIMITS.watermarkOpacity.min}
                max={BRANDING_LIMITS.watermarkOpacity.max}
                step={BRANDING_LIMITS.watermarkOpacity.step}
                displayValue={`${Math.round(branding.watermarkOpacity * 100)}%`}
                onChange={(v) => {
                  setBranding({ watermarkOpacity: v });
                }}
                live
              />
            </div>
          ) : null}

          <ToggleRow
            label="Custom Winner End-Card"
            checked={branding.endCardEnabled}
            onChange={(v) => {
              setBranding({ endCardEnabled: v });
            }}
            title="Live toggle: adds deterministic branded @handle + CTA footer to the Winner Showcase Overlay"
          />

          {branding.endCardEnabled ? (
            <div className="space-y-1 rounded-md border border-border-subtle bg-bg-header/60 p-2">
              <div className="flex items-center justify-between text-[11px]">
                <label htmlFor="branding-endcard-cta" className="text-text-secondary">
                  End-Card CTA
                </label>
                <span className="font-mono text-[10px] text-text-muted tabular-nums">
                  {branding.endCardCta.length}/{BRANDING_LIMITS.maxEndCardCtaLen}
                </span>
              </div>
              <input
                id="branding-endcard-cta"
                type="text"
                maxLength={BRANDING_LIMITS.maxEndCardCtaLen}
                value={branding.endCardCta}
                placeholder={DEFAULT_BRANDING_CONFIG.endCardCta}
                onChange={(e) => {
                  setBranding({ endCardCta: e.target.value });
                }}
                onBlur={commitBranding}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur();
                }}
                className="w-full select-text rounded border border-border-subtle bg-bg-elevated px-2 py-1 font-mono text-[11px] text-slate-200 placeholder:text-text-muted focus:border-border-active focus:outline-none"
              />
            </div>
          ) : null}
        </SectionCard>

        {/* 4.4 Procedural Audio (Unlocked in M3) */}
        <SectionCard
          title="Procedural Audio"
          icon={<Volume2 className="h-3.5 w-3.5" />}
          badge="Web Audio"
        >
          <SliderControl
            label="Collision Pop-Synth"
            value={audio.collisionPop}
            min={0}
            max={100}
            step={5}
            displayValue={`${audio.collisionPop}%`}
            onChange={(v) => {
              setAudioParam('collisionPop', v);
            }}
            live
          />
          <SliderControl
            label="Low Rumble Bass"
            value={audio.lowRumble}
            min={0}
            max={100}
            step={5}
            displayValue={`${audio.lowRumble}%`}
            onChange={(v) => {
              setAudioParam('lowRumble', v);
            }}
            live
          />
          <SliderControl
            label="SFX Volume"
            value={audio.masterVolume}
            min={0}
            max={100}
            step={5}
            displayValue={audio.masterVolume === 0 ? 'Mute' : `${audio.masterVolume}%`}
            onChange={(v) => {
              setAudioParam('masterVolume', v);
            }}
            live
          />
        </SectionCard>
      </div>
    </aside>
  );
}
