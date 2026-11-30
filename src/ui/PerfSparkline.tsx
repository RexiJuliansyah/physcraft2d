import { useStudioStore } from '../store/studioStore';

const SVG_W = 236;
const SVG_H = 54;
const BUDGET_MS = 16.67;

export function PerfSparkline() {
  const samples = useStudioStore((s) => s.perfSamples);
  const physicsStepMs = useStudioStore((s) => s.telemetry.physicsStepMs);
  const memoryMb = useStudioStore((s) => s.telemetry.memoryMb);

  const maxVal = Math.max(BUDGET_MS, ...samples, 1);
  const n = samples.length;
  const budgetY = SVG_H - (BUDGET_MS / maxVal) * (SVG_H - 8) - 4;

  const points = samples
    .map((v, i) => {
      const x = n > 1 ? (i / (n - 1)) * SVG_W : 0;
      const y = SVG_H - (v / maxVal) * (SVG_H - 8) - 4;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');

  const areaPoints = `0,${SVG_H} ${points} ${SVG_W},${SVG_H}`;

  return (
    <div className="flex h-full w-[260px] shrink-0 flex-col justify-between border-l border-border-subtle pl-3">
      <div className="flex items-center justify-between text-[10px]">
        <span className="font-display font-semibold tracking-wider text-text-secondary uppercase">
          Physics Engine Load
        </span>
        <span className="min-w-[46px] text-right font-mono font-medium text-cyan-300 tabular-nums">
          {physicsStepMs.toFixed(1)}ms
        </span>
      </div>

      <svg
        viewBox={`0 0 ${SVG_W} ${SVG_H}`}
        className="h-[54px] w-full overflow-hidden rounded border border-border-subtle bg-bg-header/80"
        role="img"
        aria-label="Physics step time sparkline"
      >
        <defs>
          <linearGradient id="sparkFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#22D3EE" stopOpacity="0.32" />
            <stop offset="100%" stopColor="#22D3EE" stopOpacity="0.02" />
          </linearGradient>
        </defs>
        {/* 16.67ms (60 FPS budget) reference line */}
        <line
          x1="0"
          y1={budgetY}
          x2={SVG_W}
          y2={budgetY}
          stroke="rgba(245, 158, 11, 0.35)"
          strokeDasharray="3 3"
          strokeWidth="1"
        />
        <polygon points={areaPoints} fill="url(#sparkFill)" />
        <polyline
          points={points}
          fill="none"
          stroke="#22D3EE"
          strokeWidth="1.5"
          strokeLinejoin="round"
        />
      </svg>

      <div className="flex items-center justify-between font-mono text-[10px] text-text-secondary tabular-nums">
        <span>Physics: {physicsStepMs.toFixed(1)}ms</span>
        <span className="text-text-muted">•</span>
        <span>Mem: {memoryMb !== null ? `${memoryMb}MB` : 'N/A'}</span>
        <span className="text-text-muted">•</span>
        <span className="text-accent-cyan">WebGL2</span>
      </div>
    </div>
  );
}
