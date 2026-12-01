import type { CSSProperties, ReactNode } from 'react';

interface SectionCardProps {
  title: string;
  icon: ReactNode;
  badge?: string;
  muted?: boolean;
  children: ReactNode;
}

export function SectionCard({ title, icon, badge, muted = false, children }: SectionCardProps) {
  return (
    <section
      className={`rounded-lg border border-border-subtle bg-bg-card p-3 ${muted ? 'opacity-65' : ''}`}
    >
      <header className="mb-2.5 flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-slate-200">
          <span className="text-accent-cyan">{icon}</span>
          <h2 className="font-display text-[11px] font-semibold tracking-wider uppercase">{title}</h2>
        </div>
        {badge ? (
          <span className="rounded bg-bg-elevated px-1.5 py-0.5 font-mono text-[10px] font-medium text-text-muted">
            {badge}
          </span>
        ) : null}
      </header>
      <div className="space-y-2.5">{children}</div>
    </section>
  );
}

interface SliderControlProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  displayValue: string;
  onChange: (next: number) => void;
  /** Optional atomic gesture hooks (Guardrail #3: 1 Undo entry per slider drag). */
  onGestureStart?: () => void;
  onGestureEnd?: () => void;
  live?: boolean;
  dirty?: boolean;
  withNumberInput?: boolean;
}

export function SliderControl({
  label,
  value,
  min,
  max,
  step,
  displayValue,
  onChange,
  onGestureStart,
  onGestureEnd,
  live = false,
  dirty = false,
  withNumberInput = false,
}: SliderControlProps) {
  const pct = max > min ? ((value - min) / (max - min)) * 100 : 0;
  const sliderStyle = { '--pct': `${pct}%` } as CSSProperties;

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="flex items-center gap-1.5 text-slate-300">
          <span>{label}</span>
          {live ? (
            <span
              className="rounded bg-accent-lime/15 px-1 py-px font-mono text-[9px] font-semibold text-accent-lime uppercase"
              title="Updates simulation immediately without reset"
            >
              Live
            </span>
          ) : null}
          {dirty ? (
            <span
              className="inline-block h-1.5 w-1.5 rounded-full bg-accent-amber"
              title="Reset required to apply change"
            />
          ) : null}
        </span>

        {withNumberInput ? (
          <input
            type="number"
            aria-label={label}
            min={min}
            max={max}
            step={step}
            value={value}
            onChange={(e) => {
              const parsed = Number(e.target.value);
              if (Number.isFinite(parsed)) onChange(parsed);
            }}
            className="w-16 rounded border border-border-subtle bg-bg-elevated px-1.5 py-0.5 text-right font-mono text-xs text-cyan-300 tabular-nums focus:border-border-active focus:outline-none"
          />
        ) : (
          <span className="min-w-[56px] text-right font-mono text-xs text-cyan-300 tabular-nums">
            {displayValue}
          </span>
        )}
      </div>

      <input
        type="range"
        aria-label={`${label} slider`}
        min={min}
        max={max}
        step={step}
        value={value}
        style={sliderStyle}
        onPointerDown={() => {
          onGestureStart?.();
        }}
        onPointerUp={() => {
          onGestureEnd?.();
        }}
        onPointerCancel={() => {
          onGestureEnd?.();
        }}
        onBlur={() => {
          onGestureEnd?.();
        }}
        onChange={(e) => {
          onChange(Number(e.target.value));
        }}
        className="studio-slider"
      />
    </div>
  );
}

interface ToggleRowProps {
  label: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  milestoneTag?: string;
  disabled?: boolean;
  title?: string;
}

export function ToggleRow({
  label,
  checked,
  onChange,
  milestoneTag,
  disabled = false,
  title,
}: ToggleRowProps) {
  return (
    <label
      title={title}
      className={`flex items-center justify-between gap-2 text-xs ${
        disabled ? 'cursor-not-allowed opacity-55' : 'cursor-pointer'
      }`}
    >
      <span className="flex items-center gap-1.5 text-slate-300">
        <span>{label}</span>
        {milestoneTag ? (
          <span className="rounded bg-bg-elevated px-1 py-px font-mono text-[9px] text-text-muted">
            {milestoneTag}
          </span>
        ) : null}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        onClick={() => {
          if (!disabled) onChange(!checked);
        }}
        className={`relative inline-flex h-4.5 w-8 shrink-0 items-center rounded-full border transition-colors ${
          checked
            ? 'border-accent-cyan/60 bg-accent-cyan/25'
            : 'border-border-subtle bg-bg-elevated'
        }`}
      >
        <span
          className={`inline-block h-3 w-3 rounded-full transition-transform ${
            checked ? 'translate-x-4 bg-accent-cyan' : 'translate-x-0.5 bg-slate-400'
          }`}
        />
      </button>
    </label>
  );
}
