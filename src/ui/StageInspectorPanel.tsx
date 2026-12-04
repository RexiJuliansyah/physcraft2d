import { Clock3, Copy, FlipHorizontal2, FlipVertical2, Layers, Sliders, Trash2 } from 'lucide-react';
import {
  alignStageObjects,
  commonScheduleValue,
  deleteStageObjects,
  distributeStageObjects,
  duplicateStageObjects,
  mirrorSelectedStageObjects,
  syncMirroredCounterpart,
  updateStageObjectsSchedule,
  type AlignMode,
  type DistributeAxis,
} from '../editor/stageEditorBatchOps';
import {
  STAGE_OBJECT_LABELS,
  deleteStageObject,
  duplicateStageObject,
  getStageObjectGeometry,
  getStageObjectSchedule,
  listStageObjects,
  updateStageObject,
  type StageObjectPatch,
  type StageSelectionRef,
} from '../editor/stageEditorOps';
import { CONVEYOR_SPEED_MAX, CONVEYOR_SPEED_MIN } from '../engine/constants';
import { useStageEditorStore } from '../store/stageEditorStore';
import { useStudioStore } from '../store/studioStore';
import { SectionCard, SliderControl, ToggleRow } from './controls';

const QUICK_ANGLES_DEG = [0, 90, 180, 270] as const;

function degToRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

function radToDeg(rad: number): number {
  const raw = Math.round((rad * 180) / Math.PI);
  if (raw > 180) return raw - 360;
  if (raw <= -180) return raw + 360;
  return raw;
}

function CompactNumInput(props: {
  readonly label: string;
  readonly value: number;
  readonly step?: number;
  readonly min?: number;
  readonly max?: number;
  readonly onCommit: (val: number) => void;
}) {
  return (
    <label className="flex flex-col gap-0.5">
      <span className="font-mono text-[10px] text-text-muted uppercase">{props.label}</span>
      <input
        type="number"
        aria-label={props.label}
        step={props.step ?? 0.5}
        min={props.min}
        max={props.max}
        value={Number.isFinite(props.value) ? Number(props.value.toFixed(2)) : 0}
        onChange={(e) => {
          const parsed = Number(e.target.value);
          if (Number.isFinite(parsed)) props.onCommit(parsed);
        }}
        className="w-full rounded border border-border-subtle bg-bg-elevated px-2 py-1 font-mono text-[11px] text-cyan-300 tabular-nums focus:border-border-active focus:outline-none"
      />
    </label>
  );
}

/** Numeric schedule input that tolerates a mixed value across a multi-selection. */
function BatchNumInput(props: {
  readonly label: string;
  readonly value: number | null;
  readonly mixed: boolean;
  readonly placeholder?: string;
  readonly step?: number;
  readonly min?: number;
  readonly max?: number;
  readonly onCommit: (val: number) => void;
}) {
  return (
    <label className="flex flex-col gap-0.5">
      <span className="font-mono text-[10px] text-text-muted uppercase">{props.label}</span>
      <input
        type="number"
        aria-label={props.label}
        step={props.step ?? 0.5}
        min={props.min}
        max={props.max}
        value={props.mixed || props.value === null ? '' : Number(props.value.toFixed(2))}
        placeholder={props.mixed ? (props.placeholder ?? 'mixed') : undefined}
        onChange={(e) => {
          if (e.target.value === '') return;
          const parsed = Number(e.target.value);
          if (Number.isFinite(parsed)) props.onCommit(parsed);
        }}
        className="w-full rounded border border-border-subtle bg-bg-elevated px-2 py-1 font-mono text-[11px] text-amber-200 tabular-nums placeholder:text-amber-500/50 focus:border-border-active focus:outline-none"
      />
    </label>
  );
}

export function StageInspectorPanel() {
  const open = useStudioStore((s) => s.rightPanelOpen);
  const draft = useStageEditorStore((s) => s.draftBlueprint);
  const selectedRef = useStageEditorStore((s) => s.selectedRef);
  const selectedRefs = useStageEditorStore((s) => s.selectedRefs);
  const mirrorEnabled = useStageEditorStore((s) => s.mirrorEnabled);
  const mirrorAxis = useStageEditorStore((s) => s.mirrorAxis);
  const setSelectedRef = useStageEditorStore((s) => s.setSelectedRef);
  const applyEdit = useStageEditorStore((s) => s.applyEdit);
  const beginGesture = useStageEditorStore((s) => s.beginGesture);
  const updateDraftTransient = useStageEditorStore((s) => s.updateDraftTransient);
  const commitGesture = useStageEditorStore((s) => s.commitGesture);

  if (!open) return null;

  const objects = listStageObjects(draft);
  const geom = selectedRef ? getStageObjectGeometry(draft, selectedRef) : null;
  const hideSizeInputs = selectedRef?.kind === 'laserBeam';
  const isMulti = selectedRefs.length > 1;

  const isGeometryPatch = (patch: StageObjectPatch): boolean =>
    patch.x !== undefined ||
    patch.y !== undefined ||
    patch.width !== undefined ||
    patch.height !== undefined ||
    patch.radius !== undefined ||
    patch.angle !== undefined;

  const applyPatchDiscrete = (patch: StageObjectPatch) => {
    if (!selectedRef) return;
    const next = updateStageObject(draft, selectedRef, patch);
    applyEdit(
      mirrorEnabled && isGeometryPatch(patch)
        ? syncMirroredCounterpart(draft, next, selectedRef, mirrorAxis)
        : next,
      selectedRef,
    );
  };

  const applyPatchTransient = (patch: StageObjectPatch) => {
    if (!selectedRef) return;
    const next = updateStageObject(draft, selectedRef, patch);
    updateDraftTransient(
      mirrorEnabled && isGeometryPatch(patch)
        ? syncMirroredCounterpart(draft, next, selectedRef, mirrorAxis)
        : next,
      selectedRef,
    );
  };

  const applyMirrorSelection = () => {
    if (selectedRefs.length === 0) return;
    const res = mirrorSelectedStageObjects(draft, selectedRefs, mirrorAxis);
    applyEdit(res.blueprint, res.selection);
  };

  const applyAlign = (mode: AlignMode) => {
    if (selectedRefs.length < 2) return;
    applyEdit(alignStageObjects(draft, selectedRefs, mode), selectedRefs);
  };

  const applyDistribute = (axis: DistributeAxis) => {
    if (selectedRefs.length < 3) return;
    applyEdit(distributeStageObjects(draft, selectedRefs, axis), selectedRefs);
  };

  const applyBatchSchedule = (patch: {
    appearAtSec?: number;
    disappearAtSec?: number | null;
    telegraphSec?: number;
  }) => {
    if (selectedRefs.length === 0) return;
    applyEdit(updateStageObjectsSchedule(draft, selectedRefs, patch), selectedRefs);
  };

  const batchAppear = commonScheduleValue(draft, selectedRefs, 'appearAtSec', 0);
  const batchDisappear = commonScheduleValue(draft, selectedRefs, 'disappearAtSec', null);
  const batchTelegraph = commonScheduleValue(draft, selectedRefs, 'telegraphSec', 1);


  const renderContextualParams = () => {
    if (!selectedRef || !geom) return null;

    switch (selectedRef.kind) {
      case 'piston': {
        const ps = draft.pistons.find((o) => o.id === selectedRef.id);
        if (!ps) return null;
        const crushOn = ps.crushEnabled ?? ps.crushesOrbs;
        return (
          <div className="space-y-2 border-t border-border-subtle pt-2">
            <SliderControl
              label="Travel"
              value={ps.travel}
              min={0.5}
              max={Math.min(40, Math.max(draft.width, draft.height))}
              step={0.5}
              displayValue={`${ps.travel.toFixed(1)}m`}
              onGestureStart={() => {
                beginGesture(false);
              }}
              onChange={(v) => {
                applyPatchTransient({ travel: v });
              }}
              onGestureEnd={commitGesture}
            />
            <SliderControl
              label="Speed"
              value={ps.speedRadPerSec}
              min={0.4}
              max={4.0}
              step={0.1}
              displayValue={`${ps.speedRadPerSec.toFixed(1)} rad/s`}
              onGestureStart={() => {
                beginGesture(false);
              }}
              onChange={(v) => {
                applyPatchTransient({ speedRadPerSec: v });
              }}
              onGestureEnd={commitGesture}
            />
            <SliderControl
              label="Phase"
              value={ps.phaseOffset}
              min={0}
              max={6.28}
              step={0.1}
              displayValue={`${ps.phaseOffset.toFixed(1)} rad`}
              onGestureStart={() => {
                beginGesture(false);
              }}
              onChange={(v) => {
                applyPatchTransient({ phaseOffset: v });
              }}
              onGestureEnd={commitGesture}
            />
            <ToggleRow
              label="Crush Enabled"
              checked={crushOn}
              onChange={(checked) => {
                applyPatchDiscrete({ crushEnabled: checked });
              }}
            />
          </div>
        );
      }

      case 'conveyorBelt': {
        const cb = draft.conveyorBelts.find((o) => o.id === selectedRef.id);
        if (!cb) return null;
        return (
          <div className="space-y-2 border-t border-border-subtle pt-2">
            <SliderControl
              label="Belt Speed"
              value={cb.speed}
              min={CONVEYOR_SPEED_MIN}
              max={CONVEYOR_SPEED_MAX}
              step={0.5}
              displayValue={`${cb.speed >= 0 ? '+' : ''}${cb.speed.toFixed(1)} m/s`}
              onGestureStart={() => {
                beginGesture(false);
              }}
              onChange={(v) => {
                applyPatchTransient({ speed: v });
              }}
              onGestureEnd={commitGesture}
            />
          </div>
        );
      }

      case 'spinner': {
        const sp = draft.spinners.find((o) => o.id === selectedRef.id);
        if (!sp) return null;
        return (
          <div className="space-y-2 border-t border-border-subtle pt-2">
            <SliderControl
              label="Spin Speed"
              value={sp.omega}
              min={-10}
              max={10}
              step={0.2}
              displayValue={`${sp.omega >= 0 ? '+' : ''}${sp.omega.toFixed(1)} rad/s`}
              onGestureStart={() => {
                beginGesture(false);
              }}
              onChange={(v) => {
                applyPatchTransient({ omega: v });
              }}
              onGestureEnd={commitGesture}
            />
            <SliderControl
              label="Blades"
              value={sp.blades}
              min={2}
              max={6}
              step={1}
              displayValue={`${sp.blades}`}
              onGestureStart={() => {
                beginGesture(false);
              }}
              onChange={(v) => {
                applyPatchTransient({ blades: v });
              }}
              onGestureEnd={commitGesture}
            />
          </div>
        );
      }

      case 'boostPad': {
        const pad = draft.boostPads.find((o) => o.id === selectedRef.id);
        if (!pad) return null;
        return (
          <div className="space-y-2 border-t border-border-subtle pt-2">
            <SliderControl
              label="Impulse"
              value={pad.boostSpeed}
              min={10}
              max={26}
              step={0.5}
              displayValue={`${pad.boostSpeed.toFixed(1)} m/s`}
              onGestureStart={() => {
                beginGesture(false);
              }}
              onChange={(v) => {
                applyPatchTransient({ boostSpeed: v });
              }}
              onGestureEnd={commitGesture}
            />
          </div>
        );
      }

      case 'sawblade': {
        const sb = draft.sawblades.find((o) => o.id === selectedRef.id);
        if (!sb) return null;
        return (
          <div className="space-y-2 border-t border-border-subtle pt-2">
            <SliderControl
              label="Radius"
              value={sb.radius}
              min={0.4}
              max={3.0}
              step={0.1}
              displayValue={`${sb.radius.toFixed(1)}m`}
              onGestureStart={() => {
                beginGesture(false);
              }}
              onChange={(v) => {
                applyPatchTransient({ radius: v });
              }}
              onGestureEnd={commitGesture}
            />
            <SliderControl
              label="Rail Travel"
              value={sb.travel}
              min={0}
              max={Math.min(40, Math.max(draft.width, draft.height))}
              step={0.5}
              displayValue={`${sb.travel.toFixed(1)}m`}
              onGestureStart={() => {
                beginGesture(false);
              }}
              onChange={(v) => {
                applyPatchTransient({ travel: v });
              }}
              onGestureEnd={commitGesture}
            />
            <SliderControl
              label="Patrol Speed"
              value={sb.patrolSpeed}
              min={0}
              max={5.0}
              step={0.1}
              displayValue={`${sb.patrolSpeed.toFixed(1)} rad/s`}
              onGestureStart={() => {
                beginGesture(false);
              }}
              onChange={(v) => {
                applyPatchTransient({ patrolSpeed: v });
              }}
              onGestureEnd={commitGesture}
            />
            <SliderControl
              label="Phase"
              value={sb.phaseOffset}
              min={0}
              max={6.28}
              step={0.1}
              displayValue={`${sb.phaseOffset.toFixed(1)} rad`}
              onGestureStart={() => {
                beginGesture(false);
              }}
              onChange={(v) => {
                applyPatchTransient({ phaseOffset: v });
              }}
              onGestureEnd={commitGesture}
            />
          </div>
        );
      }

      case 'windZone': {
        const wz = draft.windZones.find((o) => o.id === selectedRef.id);
        if (!wz) return null;
        return (
          <div className="space-y-2 border-t border-border-subtle pt-2">
            <SliderControl
              label="Strength"
              value={wz.accel}
              min={6}
              max={38}
              step={1}
              displayValue={`${wz.accel.toFixed(0)} m/s²`}
              onGestureStart={() => {
                beginGesture(false);
              }}
              onChange={(v) => {
                applyPatchTransient({ accel: v });
              }}
              onGestureEnd={commitGesture}
            />
            <SliderControl
              label="Pulse Sec"
              value={wz.pulseIntervalSec}
              min={0}
              max={12}
              step={0.5}
              displayValue={wz.pulseIntervalSec <= 0 ? 'Steady' : `${wz.pulseIntervalSec.toFixed(1)}s`}
              onGestureStart={() => {
                beginGesture(false);
              }}
              onChange={(v) => {
                applyPatchTransient({ pulseIntervalSec: v });
              }}
              onGestureEnd={commitGesture}
            />
          </div>
        );
      }

      case 'closingWall': {
        const cw = draft.closingWalls.find((o) => o.id === selectedRef.id);
        if (!cw) return null;
        return (
          <div className="space-y-2 border-t border-border-subtle pt-2">
            <SliderControl
              label="Max Travel"
              value={cw.maxTravel}
              min={1}
              max={Math.max(draft.width, draft.height)}
              step={0.5}
              displayValue={`${cw.maxTravel.toFixed(1)}m`}
              onGestureStart={() => {
                beginGesture(false);
              }}
              onChange={(v) => {
                applyPatchTransient({ maxTravel: v });
              }}
              onGestureEnd={commitGesture}
            />
            <SliderControl
              label="Close Speed"
              value={cw.closeSpeed}
              min={0.2}
              max={6.0}
              step={0.1}
              displayValue={`${cw.closeSpeed.toFixed(1)} m/s`}
              onGestureStart={() => {
                beginGesture(false);
              }}
              onChange={(v) => {
                applyPatchTransient({ closeSpeed: v });
              }}
              onGestureEnd={commitGesture}
            />
            <SliderControl
              label="Onset"
              value={cw.onsetTime ?? 0}
              min={0}
              max={60}
              step={1}
              displayValue={`${Math.round(cw.onsetTime ?? 0)}s`}
              onGestureStart={() => {
                beginGesture(false);
              }}
              onChange={(v) => {
                applyPatchTransient({ onsetTime: v });
              }}
              onGestureEnd={commitGesture}
            />
            <ToggleRow
              label="Spiked (Lethal)"
              checked={cw.lethalOnTouch}
              onChange={(checked) => {
                applyPatchDiscrete({ lethalOnTouch: checked });
              }}
            />
          </div>
        );
      }

      case 'lavaZone': {
        const lz = (draft.lavaZones ?? []).find((o) => o.id === selectedRef.id);
        if (!lz) return null;
        const isRising = lz.mode === 'rising';
        const maxDim = Math.max(4, Math.max(draft.width, draft.height));
        return (
          <div className="space-y-2 border-t border-border-subtle pt-2">
            <div className="space-y-1">
              <span className="font-mono text-[10px] text-text-muted uppercase">Mode</span>
              <div
                role="group"
                aria-label="Lava zone mode"
                className="grid grid-cols-2 overflow-hidden rounded-md border border-border-subtle bg-bg-header"
              >
                {(['static', 'rising'] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    aria-pressed={lz.mode === mode}
                    onClick={() => {
                      applyPatchDiscrete({ lavaMode: mode });
                    }}
                    className={`py-1 font-mono text-[11px] font-medium capitalize transition-colors ${
                      lz.mode === mode
                        ? 'bg-orange-500/20 text-orange-200'
                        : 'text-text-secondary hover:bg-bg-elevated hover:text-text-primary'
                    }`}
                  >
                    {mode}
                  </button>
                ))}
              </div>
            </div>

            {isRising ? (
              <>
                <div className="space-y-1">
                  <span className="font-mono text-[10px] text-text-muted uppercase">Direction</span>
                  <div
                    role="group"
                    aria-label="Lava rise direction"
                    className="grid grid-cols-2 overflow-hidden rounded-md border border-border-subtle bg-bg-header"
                  >
                    {(['up', 'right'] as const).map((dir) => (
                      <button
                        key={dir}
                        type="button"
                        aria-pressed={(lz.direction ?? 'up') === dir}
                        onClick={() => {
                          applyPatchDiscrete({ lavaDirection: dir });
                        }}
                        className={`py-1 font-mono text-[11px] font-medium capitalize transition-colors ${
                          (lz.direction ?? 'up') === dir
                            ? 'bg-orange-500/20 text-orange-200'
                            : 'text-text-secondary hover:bg-bg-elevated hover:text-text-primary'
                        }`}
                      >
                        {dir}
                      </button>
                    ))}
                  </div>
                </div>
                <SliderControl
                  label="Rise Speed"
                  value={lz.riseSpeed ?? 1.8}
                  min={0.2}
                  max={15}
                  step={0.1}
                  displayValue={`${(lz.riseSpeed ?? 1.8).toFixed(1)} m/s`}
                  onGestureStart={() => {
                    beginGesture(false);
                  }}
                  onChange={(v) => {
                    applyPatchTransient({ riseSpeed: v });
                  }}
                  onGestureEnd={commitGesture}
                />
                <SliderControl
                  label="Max Rise"
                  value={lz.maxRise ?? 12}
                  min={0.5}
                  max={maxDim}
                  step={0.5}
                  displayValue={`${(lz.maxRise ?? 12).toFixed(1)}m`}
                  onGestureStart={() => {
                    beginGesture(false);
                  }}
                  onChange={(v) => {
                    applyPatchTransient({ maxRise: v });
                  }}
                  onGestureEnd={commitGesture}
                />
                <SliderControl
                  label="Onset"
                  value={lz.onsetTime ?? 0}
                  min={0}
                  max={180}
                  step={1}
                  displayValue={`${Math.round(lz.onsetTime ?? 0)}s`}
                  onGestureStart={() => {
                    beginGesture(false);
                  }}
                  onChange={(v) => {
                    applyPatchTransient({ onsetTime: v });
                  }}
                  onGestureEnd={commitGesture}
                />
              </>
            ) : (
              <p className="text-[10px] leading-snug text-text-muted">
                Static magma pool is lethal immediately from t=0.
              </p>
            )}
          </div>
        );
      }

      case 'blackHole': {
        const bh = (draft.blackHoles ?? []).find((o) => o.id === selectedRef.id);
        if (!bh) return null;
        const maxCore = Math.max(0.4, Math.round((bh.pullRadius - 0.4) * 100) / 100);
        return (
          <div className="space-y-2 border-t border-border-subtle pt-2">
            <SliderControl
              label="Core Radius"
              value={bh.killRadius}
              min={0.3}
              max={maxCore}
              step={0.1}
              displayValue={`${bh.killRadius.toFixed(1)}m`}
              onGestureStart={() => {
                beginGesture(false);
              }}
              onChange={(v) => {
                applyPatchTransient({ killRadius: v });
              }}
              onGestureEnd={commitGesture}
            />
            <SliderControl
              label="Pull Strength"
              value={bh.strength}
              min={0.4}
              max={5.0}
              step={0.1}
              displayValue={`${bh.strength.toFixed(1)}x`}
              onGestureStart={() => {
                beginGesture(false);
              }}
              onChange={(v) => {
                applyPatchTransient({ strength: v });
              }}
              onGestureEnd={commitGesture}
            />
            <SliderControl
              label="Onset"
              value={bh.onsetTime ?? 0}
              min={0}
              max={180}
              step={1}
              displayValue={`${Math.round(bh.onsetTime ?? 0)}s`}
              onGestureStart={() => {
                beginGesture(false);
              }}
              onChange={(v) => {
                applyPatchTransient({ onsetTime: v });
              }}
              onGestureEnd={commitGesture}
            />
          </div>
        );
      }

      case 'laserBeam': {
        const lb = (draft.laserBeams ?? []).find((o) => o.id === selectedRef.id);
        if (!lb) return null;
        const maxLen = Math.max(2, Math.ceil(Math.hypot(draft.width, draft.height)));
        const pulse = lb.pulseIntervalSec ?? 0;
        const duty = lb.dutyCycle ?? 1;
        return (
          <div className="space-y-2 border-t border-border-subtle pt-2">
            <SliderControl
              label="Beam Length"
              value={lb.length}
              min={2}
              max={maxLen}
              step={0.5}
              displayValue={`${lb.length.toFixed(1)}m`}
              onGestureStart={() => {
                beginGesture(false);
              }}
              onChange={(v) => {
                applyPatchTransient({ length: v });
              }}
              onGestureEnd={commitGesture}
            />
            <SliderControl
              label="Sweep Angle"
              value={Math.round((((lb.sweepAngle ?? 0) * 180) / Math.PI) * 10) / 10}
              min={0}
              max={180}
              step={1}
              displayValue={`${Math.round(((lb.sweepAngle ?? 0) * 180) / Math.PI)}°`}
              onGestureStart={() => {
                beginGesture(false);
              }}
              onChange={(v) => {
                applyPatchTransient({ sweepAngle: degToRad(v) });
              }}
              onGestureEnd={commitGesture}
            />
            <SliderControl
              label="Sweep Speed"
              value={lb.sweepSpeed ?? 0}
              min={0}
              max={8}
              step={0.1}
              displayValue={`${(lb.sweepSpeed ?? 0).toFixed(1)} rad/s`}
              onGestureStart={() => {
                beginGesture(false);
              }}
              onChange={(v) => {
                applyPatchTransient({ sweepSpeed: v });
              }}
              onGestureEnd={commitGesture}
            />
            <SliderControl
              label="Pulse Interval"
              value={pulse}
              min={0}
              max={20}
              step={0.5}
              displayValue={pulse <= 0 ? 'Steady' : `${pulse.toFixed(1)}s`}
              onGestureStart={() => {
                beginGesture(false);
              }}
              onChange={(v) => {
                applyPatchTransient({
                  pulseIntervalSec: v,
                  ...(v > 0 ? { dutyCycle: duty < 0.2 ? 0.65 : duty } : {}),
                });
              }}
              onGestureEnd={commitGesture}
            />
            {pulse > 0 ? (
              <SliderControl
                label="Duty Cycle"
                value={Math.max(0.2, duty)}
                min={0.2}
                max={1}
                step={0.05}
                displayValue={`${Math.round(Math.max(0.2, duty) * 100)}%`}
                onGestureStart={() => {
                  beginGesture(false);
                }}
                onChange={(v) => {
                  applyPatchTransient({ dutyCycle: v });
                }}
                onGestureEnd={commitGesture}
              />
            ) : null}
            <SliderControl
              label="Onset"
              value={lb.onsetTime ?? 0}
              min={0}
              max={180}
              step={1}
              displayValue={`${Math.round(lb.onsetTime ?? 0)}s`}
              onGestureStart={() => {
                beginGesture(false);
              }}
              onChange={(v) => {
                applyPatchTransient({ onsetTime: v });
              }}
              onGestureEnd={commitGesture}
            />
          </div>
        );
      }

      case 'suddenDeathGate': {
        const gate = (draft.suddenDeathGates ?? []).find((o) => o.id === selectedRef.id);
        if (!gate) return null;
        return (
          <div className="space-y-2 border-t border-border-subtle pt-2">
            <SliderControl
              label="Onset"
              value={gate.onsetTime}
              min={0}
              max={180}
              step={1}
              displayValue={`${Math.round(gate.onsetTime)}s`}
              onGestureStart={() => {
                beginGesture(false);
              }}
              onChange={(v) => {
                applyPatchTransient({ onsetTime: v });
              }}
              onGestureEnd={commitGesture}
            />
            <SliderControl
              label="Close Duration"
              value={gate.closeDuration}
              min={1}
              max={60}
              step={1}
              displayValue={`${Math.round(gate.closeDuration)}s`}
              onGestureStart={() => {
                beginGesture(false);
              }}
              onChange={(v) => {
                applyPatchTransient({ closeDuration: v });
              }}
              onGestureEnd={commitGesture}
            />
          </div>
        );
      }

      default:
        return null;
    }
  };

  const canDeleteSelected =
    selectedRef !== null &&
    !(selectedRef.kind === 'spawnZone' && draft.spawnZones.length <= 1);

  const selectedKindCounts: { kind: StageSelectionRef['kind']; count: number }[] = [];
  if (isMulti) {
    const counts = new Map<StageSelectionRef['kind'], number>();
    for (const ref of selectedRefs) counts.set(ref.kind, (counts.get(ref.kind) ?? 0) + 1);
    for (const [kind, count] of counts) selectedKindCounts.push({ kind, count });
  }

  const alignBtnClass =
    'h-6 rounded-md border border-border-subtle bg-bg-elevated px-1.5 font-mono text-[10px] font-medium text-slate-200 transition-colors hover:border-border-active hover:text-cyan-200 disabled:cursor-not-allowed disabled:opacity-35';

  const MirrorIcon = mirrorAxis === 'x' ? FlipHorizontal2 : FlipVertical2;
  const mirrorAxisLabel = mirrorAxis === 'x' ? 'X' : 'Y';

  return (
    <aside
      data-testid="stage-inspector-panel"
      className="flex w-[300px] min-w-[280px] shrink-0 flex-col border-l border-border-subtle bg-bg-panel"
    >
      <div className="flex h-8 shrink-0 items-center justify-between border-b border-border-subtle px-3">
        <span className="font-display text-[11px] font-semibold tracking-wider text-text-secondary uppercase">
          Object Inspector
        </span>
      </div>

      <div className="panel-scroll flex-1 space-y-2.5 overflow-y-auto p-2.5">
        {/* Card 0: Multi-Selection Batch Inspector */}
        {isMulti ? (
          <SectionCard
            title={`Selection: ${selectedRefs.length} Objects`}
            icon={<Layers className="h-3.5 w-3.5" />}
            badge={`${selectedRefs.length}`}
          >
            <div className="flex flex-wrap gap-1">
              {selectedKindCounts.map(({ kind, count }) => (
                <span
                  key={kind}
                  className="rounded border border-accent-cyan/30 bg-accent-cyan/10 px-1.5 py-0.5 font-mono text-[9px] text-cyan-200"
                >
                  {STAGE_OBJECT_LABELS[kind]} ×{count}
                </span>
              ))}
            </div>

            {/* Mirror selection to the other side of the active arena axis */}
            <div className="space-y-1 border-t border-border-subtle pt-2" data-testid="mirror-section">
              <span className="font-mono text-[10px] font-semibold uppercase tracking-wider text-slate-300">
                Symmetry
              </span>
              <button
                type="button"
                data-testid="inspector-mirror-btn"
                title={`Mirror all ${selectedRefs.length} selected objects across the arena ${mirrorAxisLabel} axis`}
                className="flex h-7 w-full items-center justify-center gap-1.5 rounded-md border border-pink-400/45 bg-pink-500/15 text-xs font-medium text-pink-200 transition-colors hover:bg-pink-500/25"
                onClick={applyMirrorSelection}
              >
                <MirrorIcon className="h-3.5 w-3.5" />
                <span>Mirror {mirrorAxisLabel}</span>
              </button>
              <p className="font-mono text-[9px] text-text-muted">
                Copies selection to the mirrored side of the arena center line.
              </p>
            </div>

            {/* Align (2+ selected) */}
            <div className="space-y-1 border-t border-border-subtle pt-2" data-testid="align-section">
              <span className="font-mono text-[10px] font-semibold uppercase tracking-wider text-slate-300">
                Align
              </span>
              <div className="grid grid-cols-3 gap-1">
                <button type="button" data-testid="align-left-btn" className={alignBtnClass} onClick={() => applyAlign('left')}>
                  Left
                </button>
                <button type="button" data-testid="align-centerx-btn" className={alignBtnClass} onClick={() => applyAlign('centerX')}>
                  Center X
                </button>
                <button type="button" data-testid="align-right-btn" className={alignBtnClass} onClick={() => applyAlign('right')}>
                  Right
                </button>
                <button type="button" data-testid="align-top-btn" className={alignBtnClass} onClick={() => applyAlign('top')}>
                  Top
                </button>
                <button type="button" data-testid="align-middley-btn" className={alignBtnClass} onClick={() => applyAlign('middleY')}>
                  Middle Y
                </button>
                <button type="button" data-testid="align-bottom-btn" className={alignBtnClass} onClick={() => applyAlign('bottom')}>
                  Bottom
                </button>
              </div>
            </div>

            {/* Distribute (3+ selected) */}
            <div className="space-y-1 border-t border-border-subtle pt-2" data-testid="distribute-section">
              <span className="font-mono text-[10px] font-semibold uppercase tracking-wider text-slate-300">
                Distribute
              </span>
              <div className="grid grid-cols-2 gap-1">
                <button
                  type="button"
                  data-testid="distribute-horizontal-btn"
                  disabled={selectedRefs.length < 3}
                  title={selectedRefs.length < 3 ? 'Select 3+ objects' : 'Equal gaps horizontally'}
                  className={alignBtnClass}
                  onClick={() => applyDistribute('horizontal')}
                >
                  Equal H
                </button>
                <button
                  type="button"
                  data-testid="distribute-vertical-btn"
                  disabled={selectedRefs.length < 3}
                  title={selectedRefs.length < 3 ? 'Select 3+ objects' : 'Equal gaps vertically'}
                  className={alignBtnClass}
                  onClick={() => applyDistribute('vertical')}
                >
                  Equal V
                </button>
              </div>
            </div>

            {/* Batch Schedule / Timing */}
            <div
              className="space-y-2 border-t border-border-subtle pt-2"
              data-testid="batch-schedule-section"
            >
              <div className="flex items-center gap-1.5">
                <Clock3 className="h-3 w-3 text-amber-300" />
                <span className="font-mono text-[10px] font-semibold uppercase tracking-wider text-slate-300">
                  Batch Schedule
                </span>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <BatchNumInput
                  label="Appear (s)"
                  value={typeof batchAppear === 'number' ? batchAppear : null}
                  mixed={batchAppear === 'mixed'}
                  min={0}
                  max={180}
                  step={0.5}
                  onCommit={(v) => applyBatchSchedule({ appearAtSec: v > 0 ? v : 0 })}
                />
                <BatchNumInput
                  label="End (s)"
                  value={typeof batchDisappear === 'number' ? batchDisappear : null}
                  mixed={batchDisappear === 'mixed'}
                  min={0}
                  max={180}
                  step={0.5}
                  onCommit={(v) => applyBatchSchedule({ disappearAtSec: v > 0 ? v : null })}
                />
                <BatchNumInput
                  label="Telegraph"
                  value={typeof batchTelegraph === 'number' ? batchTelegraph : null}
                  mixed={batchTelegraph === 'mixed'}
                  min={0}
                  max={5}
                  step={0.1}
                  onCommit={(v) =>
                    applyBatchSchedule({ telegraphSec: Math.max(0, Math.min(5, v)) })
                  }
                />
              </div>
              <p className="font-mono text-[9px] text-text-muted">
                Mixed values show “mixed”. Applies to all {selectedRefs.length} selected objects.
              </p>
            </div>

            {/* Batch Duplicate / Delete */}
            <div className="grid grid-cols-2 gap-2 border-t border-border-subtle pt-2">
              <button
                type="button"
                data-testid="batch-duplicate-btn"
                onClick={() => {
                  const res = duplicateStageObjects(draft, selectedRefs, 2.0);
                  applyEdit(res.blueprint, res.selection);
                }}
                className="flex h-7 items-center justify-center gap-1.5 rounded-md border border-border-subtle bg-bg-elevated text-xs font-medium text-slate-200 transition-colors hover:border-border-active hover:text-cyan-200"
              >
                <Copy className="h-3.5 w-3.5 text-accent-cyan" />
                <span>Duplicate All</span>
              </button>
              <button
                type="button"
                data-testid="batch-delete-btn"
                onClick={() => {
                  applyEdit(deleteStageObjects(draft, selectedRefs), null);
                }}
                className="flex h-7 items-center justify-center gap-1.5 rounded-md border border-accent-crimson/45 bg-accent-crimson/15 text-xs font-medium text-rose-200 transition-colors hover:bg-accent-crimson/30"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Delete All</span>
              </button>
            </div>
          </SectionCard>
        ) : null}

        {/* Card 1: Selected Object Inspector */}
        {!isMulti && selectedRef && geom ? (
          <SectionCard
            title={`Selected: ${STAGE_OBJECT_LABELS[selectedRef.kind]} #${selectedRef.id}`}
            icon={<Sliders className="h-3.5 w-3.5" />}
          >
            {/* Transform Coordinates */}
            <div className="grid grid-cols-2 gap-2">
              <CompactNumInput
                label="X (m)"
                value={geom.x}
                min={0}
                max={draft.width}
                onCommit={(v) => {
                  applyPatchDiscrete({ x: v });
                }}
              />
              <CompactNumInput
                label="Y (m)"
                value={geom.y}
                min={0}
                max={draft.height}
                onCommit={(v) => {
                  applyPatchDiscrete({ y: v });
                }}
              />
              {geom.isCircular && geom.radius !== null ? (
                <div className="col-span-2">
                  <CompactNumInput
                    label="Radius (m)"
                    value={geom.radius}
                    min={0.4}
                    max={12}
                    step={0.1}
                    onCommit={(v) => {
                      applyPatchDiscrete({ radius: v });
                    }}
                  />
                </div>
              ) : (
                <>
                  {!hideSizeInputs ? (
                    <>
                      <CompactNumInput
                        label="W (m)"
                        value={geom.width}
                        min={0.5}
                        max={draft.width}
                        onCommit={(v) => {
                          applyPatchDiscrete({ width: v });
                        }}
                      />
                      <CompactNumInput
                        label="H (m)"
                        value={geom.height}
                        min={0.4}
                        max={draft.height}
                        onCommit={(v) => {
                          applyPatchDiscrete({ height: v });
                        }}
                      />
                    </>
                  ) : null}
                </>
              )}
            </div>

            {/* Angle / Axis Controls */}
            {geom.rotatable ? (
              <div className="space-y-1.5 border-t border-border-subtle pt-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-300">Angle / Axis</span>
                  <div className="flex items-center gap-1">
                    {QUICK_ANGLES_DEG.map((deg) => (
                      <button
                        key={deg}
                        type="button"
                        onClick={() => {
                          applyPatchDiscrete({ angle: degToRad(deg) });
                        }}
                        className="rounded border border-border-subtle bg-bg-elevated px-1.5 py-0.5 font-mono text-[10px] text-slate-200 transition-colors hover:border-border-active hover:text-cyan-300"
                      >
                        {deg}°
                      </button>
                    ))}
                  </div>
                </div>
                <SliderControl
                  label="Angle"
                  value={radToDeg(geom.angle)}
                  min={-180}
                  max={180}
                  step={5}
                  displayValue={`${radToDeg(geom.angle)}°`}
                  onGestureStart={() => {
                    beginGesture(false);
                  }}
                  onChange={(deg) => {
                    applyPatchTransient({ angle: degToRad(deg) });
                  }}
                  onGestureEnd={commitGesture}
                />
              </div>
            ) : null}

            {/* Kind-Specific Parameters */}
            {renderContextualParams()}

            {/* Schedule / Timing (all kinds) */}
            {(() => {
              const sched = getStageObjectSchedule(draft, selectedRef);
              const appear = sched?.appearAtSec ?? 0;
              const disappear = sched?.disappearAtSec ?? null;
              const telegraph = sched?.telegraphSec ?? 1;
              const emptyWindow =
                disappear !== null && disappear <= appear && appear > 0;
              return (
                <div
                  className="space-y-2 border-t border-border-subtle pt-2"
                  data-testid="schedule-section"
                >
                  <div className="flex items-center gap-1.5">
                    <Clock3 className="h-3 w-3 text-amber-300" />
                    <span className="font-mono text-[10px] font-semibold uppercase tracking-wider text-slate-300">
                      Schedule / Timing
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    <CompactNumInput
                      label="Appear (s)"
                      value={appear}
                      min={0}
                      max={180}
                      step={0.5}
                      onCommit={(v) => {
                        applyPatchDiscrete({ appearAtSec: v > 0 ? v : 0 });
                      }}
                    />
                    <CompactNumInput
                      label="End (s)"
                      value={disappear ?? 0}
                      min={0}
                      max={180}
                      step={0.5}
                      onCommit={(v) => {
                        applyPatchDiscrete({ disappearAtSec: v > 0 ? v : null });
                      }}
                    />
                    <CompactNumInput
                      label="Telegraph"
                      value={telegraph}
                      min={0}
                      max={5}
                      step={0.1}
                      onCommit={(v) => {
                        applyPatchDiscrete({
                          telegraphSec: Math.max(0, Math.min(5, v)),
                        });
                      }}
                    />
                  </div>
                  <p className="font-mono text-[9px] text-text-muted">
                    Appear 0 = from start · End 0 = never · Telegraph = ghost warning
                  </p>
                  {emptyWindow ? (
                    <p className="font-mono text-[9px] text-rose-300">
                      End ≤ Appear: object stays hidden (empty active window).
                    </p>
                  ) : null}
                </div>
              );
            })()}

            {/* Mirror / Duplicate / Delete Actions */}
            <div className="grid grid-cols-2 gap-2 border-t border-border-subtle pt-2">
              <button
                type="button"
                data-testid="inspector-mirror-btn"
                title={`Mirror selected object across the arena ${mirrorAxisLabel} axis`}
                onClick={applyMirrorSelection}
                className="col-span-2 flex h-7 items-center justify-center gap-1.5 rounded-md border border-pink-400/45 bg-pink-500/15 text-xs font-medium text-pink-200 transition-colors hover:bg-pink-500/25"
              >
                <MirrorIcon className="h-3.5 w-3.5" />
                <span>Mirror {mirrorAxisLabel}</span>
              </button>
              <button
                type="button"
                data-testid="inspector-duplicate-btn"
                onClick={() => {
                  const res = duplicateStageObject(draft, selectedRef, 2.0);
                  applyEdit(res.blueprint, res.selected);
                }}
                className="flex h-7 items-center justify-center gap-1.5 rounded-md border border-border-subtle bg-bg-elevated text-xs font-medium text-slate-200 transition-colors hover:border-border-active hover:text-cyan-200"
              >
                <Copy className="h-3.5 w-3.5 text-accent-cyan" />
                <span>Duplicate</span>
              </button>
              <button
                type="button"
                data-testid="inspector-delete-btn"
                disabled={!canDeleteSelected}
                title={
                  canDeleteSelected
                    ? 'Delete selected object (Del)'
                    : 'At least 1 Spawn Zone is required'
                }
                onClick={() => {
                  if (!canDeleteSelected) return;
                  const res = deleteStageObject(draft, selectedRef);
                  applyEdit(res.blueprint, res.selected);
                }}
                className="flex h-7 items-center justify-center gap-1.5 rounded-md border border-accent-crimson/45 bg-accent-crimson/15 text-xs font-medium text-rose-200 transition-colors hover:bg-accent-crimson/30 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Delete</span>
              </button>
            </div>
          </SectionCard>
        ) : !isMulti ? (
          <SectionCard title="Arena Summary" icon={<Sliders className="h-3.5 w-3.5" />}>
            <div className="space-y-1.5 text-xs text-text-secondary">
              <div className="flex items-center justify-between font-mono text-[11px]">
                <span className="text-text-muted">Blueprint</span>
                <span className="truncate font-medium text-cyan-300">{draft.name}</span>
              </div>
              <div className="flex items-center justify-between font-mono text-[11px] tabular-nums">
                <span className="text-text-muted">Bounds</span>
                <span className="text-slate-200">
                  {Number(draft.width.toFixed(1))}m × {Number(draft.height.toFixed(1))}m ({draft.orientation})
                </span>
              </div>
              <div className="flex items-center justify-between font-mono text-[11px] tabular-nums">
                <span className="text-text-muted">Spawns / Gates</span>
                <span className="text-slate-200">
                  {draft.spawnZones.length} / {draft.finishGates.length}
                </span>
              </div>
              <p className="border-t border-border-subtle pt-2 text-[11px] leading-relaxed text-text-muted">
                Click any object on the canvas or in the list below to edit it. Hold{' '}
                <strong className="text-slate-300">Alt+Drag</strong> to clone,{' '}
                <strong className="text-slate-300">Shift+Click</strong> to multi-select, or drag
                empty canvas for a marquee.
              </p>
            </div>
          </SectionCard>
        ) : null}

        {/* Card 2: Stage Objects List */}
        <SectionCard
          title="Stage Objects"
          icon={<Layers className="h-3.5 w-3.5" />}
          badge={String(objects.length)}
        >
          <div
            data-testid="stage-objects-list"
            className="panel-scroll max-h-[300px] space-y-1 overflow-y-auto pr-0.5"
          >
            {objects.map((obj) => {
              const ref: StageSelectionRef = { kind: obj.kind, id: obj.id };
              const isSelected = selectedRefs.some(
                (r) => r.kind === obj.kind && r.id === obj.id,
              );
              const isPrimary =
                selectedRef !== null &&
                selectedRef.kind === obj.kind &&
                selectedRef.id === obj.id;
              const isLastSpawn = obj.kind === 'spawnZone' && draft.spawnZones.length <= 1;
              return (
                <div
                  key={`${obj.kind}-${obj.id}`}
                  className={`flex items-center justify-between gap-1.5 rounded-md border px-2 py-1.5 transition-colors ${
                    isPrimary
                      ? 'border-accent-cyan/70 bg-accent-cyan/20 text-cyan-100'
                      : isSelected
                        ? 'border-accent-cyan/45 bg-accent-cyan/10 text-cyan-200'
                        : 'border-border-subtle bg-bg-header/70 text-slate-200 hover:border-slate-500/40 hover:bg-bg-elevated'
                  }`}
                >
                  <button
                    type="button"
                    onClick={(e) => {
                      if (e.shiftKey) {
                        useStageEditorStore.getState().toggleSelectedRef(ref);
                      } else {
                        setSelectedRef(ref);
                      }
                    }}
                    className="flex min-w-0 flex-1 items-center justify-between gap-2 text-left"
                  >
                    <span className="truncate font-mono text-[11px] font-medium">{obj.label}</span>
                    <span className="shrink-0 font-mono text-[10px] text-text-muted tabular-nums">
                      {obj.x.toFixed(0)}, {obj.y.toFixed(0)}
                    </span>
                  </button>
                  <button
                    type="button"
                    disabled={isLastSpawn}
                    aria-label={`Delete ${obj.label}`}
                    onClick={() => {
                      if (isLastSpawn) return;
                      const res = deleteStageObject(draft, ref);
                      const remaining = selectedRefs.filter(
                        (r) => !(r.kind === ref.kind && r.id === ref.id),
                      );
                      applyEdit(res.blueprint, remaining.length > 0 ? remaining : res.selected);
                    }}
                    className="rounded p-0.5 text-text-muted transition-colors hover:bg-accent-crimson/20 hover:text-rose-300 disabled:cursor-not-allowed disabled:opacity-30"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              );
            })}
          </div>
        </SectionCard>
      </div>
    </aside>
  );
}
