/**
 * Headless Hybrid "Auto-Suggest Zoom Boxes" Dry-Run Scanner & Virtual Bounding-Box Calculator.
 * Pure Layer 2 ES2022: zero PixiJS, React, Zustand, DOM, Math.random(), or Date.now().
 */
import {
  CAMERA_LIMITS,
  FIXED_DT,
  PIXELS_PER_METER,
  clamp,
  sanitizeCameraKeyframes,
  sanitizeConfig,
} from '../engine/constants';
import { SimulationEngine } from '../engine/SimulationEngine';
import type {
  Arena,
  AspectRatio,
  CameraKeyframe,
  EntityRecord,
  SimConfig,
} from '../engine/types';

export type ArenaBounds = Arena['bounds'];
import { buildProceduralTrack } from '../obstacles/ProceduralTrackGen';
import { RuleRegistry } from '../rules/RulePlugin';

const PPM = PIXELS_PER_METER;
const SIDE_MARGIN_PX = 36;
const TOP_MARGIN_PX = 40;
const BOTTOM_MARGIN_PX = 110;

const SAMPLE_INTERVAL_TICKS = 6; // 10 Hz deterministic sampling (matches DramaScorer)
const LEAD_CHANGE_MARGIN_M = 1.2;
const LEAD_CHANGE_DWELL_SAMPLES = 3; // 0.30s sustained lead before counting swap
const LEAD_CHANGE_WARMUP_SEC = 3.0;
const OUTLIER_MAX_DIST_M = 22.0;

/** 30% cluster padding (right inside the 25–35% cinematic target band). */
export const SUGGEST_BOX_PADDING_MUL = 1.3;
/** Minimum physical world-meter frame span so single-orb close-ups remain readable. */
export const SUGGEST_BOX_MIN_SPAN_M = 5.5;
/** Aspect-specific max zoom clamps to prevent pixelation or claustrophobic framing. */
export const SUGGEST_MAX_ZOOM_9_16 = 2.2;
export const SUGGEST_MAX_ZOOM_16_9 = 2.6;
/** Default minimum anti-jitter gap between consecutive Zoom Boxes (seconds). */
export const DEFAULT_MIN_GAP_SEC = 2.0;
export const DEFAULT_MIN_BOXES = 3;
export const DEFAULT_MAX_BOXES = 6;
export const DEFAULT_MAX_SCAN_SEC = 180;

export type ZoomBoxMomentKind =
  | 'winner'
  | 'final_showdown'
  | 'hazard_banner'
  | 'lead_change'
  | 'action_beat';

export interface ZoomBoxTargetPoint {
  readonly x: number; // meters
  readonly y: number; // meters
  readonly radius: number; // meters
}

export interface ZoomBoxCandidate {
  readonly kind: ZoomBoxMomentKind;
  readonly timeSec: number;
  readonly holdSec: number;
  readonly priority: number;
  readonly tieScore: number;
  readonly label: string;
  readonly targets: readonly ZoomBoxTargetPoint[];
}

export interface VirtualZoomBoxResult {
  /** World-meter bounding box top-left X (meters). */
  readonly x: number;
  /** World-meter bounding box top-left Y (meters). */
  readonly y: number;
  /** Aspect-locked padded width (meters). */
  readonly width: number;
  /** Aspect-locked padded height (meters). */
  readonly height: number;
  /** CameraKeyframe world-pixel center X (clamped inside arena). */
  readonly worldX: number;
  /** CameraKeyframe world-pixel center Y (optical-center compensated & clamped inside arena). */
  readonly worldY: number;
  /** Resulting zoomMultiplier relative to fitWidthZoom, clamped to aspect max (2.2x / 2.6x). */
  readonly zoomMultiplier: number;
}

export interface SuggestZoomBoxOptions {
  readonly minBoxes?: number;
  readonly maxBoxes?: number;
  readonly minGapSec?: number;
  readonly maxSimCapSec?: number;
  readonly existingManualKeyframes?: readonly CameraKeyframe[];
}

export interface SuggestZoomBoxesResult {
  readonly keyframes: readonly CameraKeyframe[];
  readonly scannedDurationSec: number;
  readonly candidateCount: number;
}

interface TargetSnapshot {
  readonly timeSec: number;
  readonly targets: readonly ZoomBoxTargetPoint[];
}

function getExportDimensions(aspectRatio: AspectRatio): { readonly width: number; readonly height: number } {
  return aspectRatio === '9:16'
    ? { width: 1080, height: 1920 }
    : { width: 1920, height: 1080 };
}

function getOpticalCenterY(canvasW: number, canvasH: number): number {
  return canvasH * (canvasH > canvasW ? 0.44 : 0.5);
}

function clampCameraX(bounds: ArenaBounds, x: number, zoom: number, canvasW: number): number {
  const arenaMinX = bounds.minX * PPM - SIDE_MARGIN_PX;
  const arenaMaxX = bounds.maxX * PPM + SIDE_MARGIN_PX;
  const halfVisible = canvasW / zoom / 2;
  const minCamX = arenaMinX + halfVisible;
  const maxCamX = arenaMaxX - halfVisible;
  if (minCamX >= maxCamX) return (arenaMinX + arenaMaxX) * 0.5;
  return clamp(x, minCamX, maxCamX);
}

function clampCameraY(
  bounds: ArenaBounds,
  y: number,
  zoom: number,
  canvasW: number,
  canvasH: number,
): number {
  const arenaMinY = bounds.minY * PPM - TOP_MARGIN_PX;
  const arenaMaxY = bounds.maxY * PPM + BOTTOM_MARGIN_PX;
  const opticalCenterY = getOpticalCenterY(canvasW, canvasH);
  const topHalfVisible = opticalCenterY / zoom;
  const bottomHalfVisible = (canvasH - opticalCenterY) / zoom;
  const minCamY = arenaMinY + topHalfVisible;
  const maxCamY = arenaMaxY - bottomHalfVisible;
  if (minCamY >= maxCamY) return (arenaMinY + arenaMaxY) * 0.5;
  return clamp(y, minCamY, maxCamY);
}

/**
 * Pure Virtual Bounding-Box Calculator:
 * Wraps `targets` with 30% padding, locks aspect ratio to `9:16` or `16:9`, clamps zoom
 * (`<= 2.2x` for `9:16`, `<= 2.6x` for `16:9`), compensates for `9:16` `44%` optical center,
 * and keeps camera bounds strictly inside the arena.
 */
export function computeVirtualZoomBox(
  targets: readonly ZoomBoxTargetPoint[],
  bounds: ArenaBounds,
  aspectRatio: AspectRatio,
): VirtualZoomBoxResult {
  const { width: canvasW, height: canvasH } = getExportDimensions(aspectRatio);
  const targetAspect = canvasW / canvasH;
  const maxZoomMul = aspectRatio === '9:16' ? SUGGEST_MAX_ZOOM_9_16 : SUGGEST_MAX_ZOOM_16_9;

  const arenaMidX = (bounds.minX + bounds.maxX) * 0.5;
  const arenaMidY = (bounds.minY + bounds.maxY) * 0.5;

  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;

  for (let i = 0; i < targets.length; i++) {
    const t = targets[i];
    if (!t || !Number.isFinite(t.x) || !Number.isFinite(t.y)) continue;
    const r = Number.isFinite(t.radius) ? Math.max(0.15, t.radius) : 0.3;
    if (t.x - r < minX) minX = t.x - r;
    if (t.x + r > maxX) maxX = t.x + r;
    if (t.y - r < minY) minY = t.y - r;
    if (t.y + r > maxY) maxY = t.y + r;
  }

  if (!Number.isFinite(minX) || !Number.isFinite(minY)) {
    minX = arenaMidX - SUGGEST_BOX_MIN_SPAN_M * 0.5;
    maxX = arenaMidX + SUGGEST_BOX_MIN_SPAN_M * 0.5;
    minY = arenaMidY - SUGGEST_BOX_MIN_SPAN_M * 0.5;
    maxY = arenaMidY + SUGGEST_BOX_MIN_SPAN_M * 0.5;
  }

  // 1. Add 30% padding and enforce minimum readable span
  const rawW = Math.max(SUGGEST_BOX_MIN_SPAN_M, (maxX - minX) * SUGGEST_BOX_PADDING_MUL);
  const rawH = Math.max(SUGGEST_BOX_MIN_SPAN_M, (maxY - minY) * SUGGEST_BOX_PADDING_MUL);

  // 2. Lock box aspect ratio to active export canvas
  let boxW = rawW;
  let boxH = rawH;
  if (boxW / boxH < targetAspect) {
    boxW = boxH * targetAspect;
  } else {
    boxH = boxW / targetAspect;
  }

  // 3. Convert to zoomMultiplier relative to AutoDirectorCamera's fitWidthZoom
  const arenaWPx = Math.max(1, (bounds.maxX - bounds.minX) * PPM);
  const fitWidthZoom = canvasW / (arenaWPx + SIDE_MARGIN_PX * 2);
  const rawZoomMul = Math.min(canvasW / (boxW * PPM), canvasH / (boxH * PPM)) / fitWidthZoom;
  const zoomMultiplier =
    Math.round(
      clamp(rawZoomMul, Math.max(1.0, CAMERA_LIMITS.keyframeZoom.min), maxZoomMul) * 100,
    ) / 100;

  const actualZoom = Math.max(0.05, fitWidthZoom * zoomMultiplier);
  const midXPx = ((minX + maxX) * 0.5) * PPM;
  const midYPx = ((minY + maxY) * 0.5) * PPM;
  const opticalCenterY = getOpticalCenterY(canvasW, canvasH);

  // 4. Match AutoDirectorCamera.computeBoxFraming optical-center mapping & arena-bounds clamp
  const targetCamY = midYPx - (canvasH * 0.5 - opticalCenterY) / actualZoom;
  const clampedCamX = clampCameraX(bounds, midXPx, actualZoom, canvasW);
  const clampedCamY = clampCameraY(bounds, targetCamY, actualZoom, canvasW, canvasH);

  // Effective visible world-meter box after zoom & arena clamping
  const effW = Math.min(bounds.maxX - bounds.minX, canvasW / (actualZoom * PPM));
  const effH = Math.min(bounds.maxY - bounds.minY, canvasH / (actualZoom * PPM));
  const effCenterX = clampedCamX / PPM;
  const effCenterY = (clampedCamY + (canvasH * 0.5 - opticalCenterY) / actualZoom) / PPM;

  return {
    x: Math.round(clamp(effCenterX - effW * 0.5, bounds.minX, Math.max(bounds.minX, bounds.maxX - effW)) * 100) / 100,
    y: Math.round(clamp(effCenterY - effH * 0.5, bounds.minY, Math.max(bounds.minY, bounds.maxY - effH)) * 100) / 100,
    width: Math.round(effW * 100) / 100,
    height: Math.round(effH * 100) / 100,
    worldX: Math.round(clampedCamX * 100) / 100,
    worldY: Math.round(clampedCamY * 100) / 100,
    zoomMultiplier,
  };
}

function intervalsConflict(
  aStart: number,
  aEnd: number,
  bStart: number,
  bEnd: number,
  minGapSec: number,
): boolean {
  return aStart < bEnd + minGapSec - 1e-6 && bStart < aEnd + minGapSec - 1e-6;
}

/**
 * Greedy deterministic anti-jitter selector:
 * Picks highest-priority dramatic candidates (up to `maxBoxes`) enforcing `>= minGapSec`
 * clearance between every box's `[timeSec, timeSec + holdSec]` window and any preserved manual keyframes.
 */
export function selectSpacedCandidates(
  candidates: readonly ZoomBoxCandidate[],
  options: {
    readonly maxBoxes?: number;
    readonly minGapSec?: number;
    readonly minStartSec?: number;
    readonly existingManualKeyframes?: readonly CameraKeyframe[];
  } = {},
): ZoomBoxCandidate[] {
  const maxBoxes = Math.max(1, Math.min(12, Math.round(options.maxBoxes ?? DEFAULT_MAX_BOXES)));
  const minGapSec = Math.max(0.5, options.minGapSec ?? DEFAULT_MIN_GAP_SEC);
  const minStartSec = Math.max(0, options.minStartSec ?? 1.5);
  const preservedManual = (options.existingManualKeyframes ?? []).filter(
    (k) => k.source !== 'autoSuggest',
  );

  const ranked = [...candidates]
    .filter((c) => Number.isFinite(c.timeSec) && c.timeSec >= minStartSec && c.targets.length > 0)
    .sort((a, b) => {
      const scoreDiff = b.priority + b.tieScore - (a.priority + a.tieScore);
      if (Math.abs(scoreDiff) > 1e-6) return scoreDiff;
      return a.timeSec - b.timeSec;
    });

  const chosen: ZoomBoxCandidate[] = [];

  for (let i = 0; i < ranked.length && chosen.length < maxBoxes; i++) {
    const cand = ranked[i] as ZoomBoxCandidate;
    const cStart = cand.timeSec;
    const cEnd = cand.timeSec + cand.holdSec;

    let conflict = false;
    for (let j = 0; j < chosen.length; j++) {
      const other = chosen[j] as ZoomBoxCandidate;
      if (intervalsConflict(cStart, cEnd, other.timeSec, other.timeSec + other.holdSec, minGapSec)) {
        conflict = true;
        break;
      }
    }
    if (conflict) continue;

    for (let j = 0; j < preservedManual.length; j++) {
      const mk = preservedManual[j] as CameraKeyframe;
      const mEnd = mk.timeSec + (mk.holdSec ?? 0);
      if (intervalsConflict(cStart, cEnd, mk.timeSec, mEnd, minGapSec)) {
        conflict = true;
        break;
      }
    }
    if (conflict) continue;

    chosen.push(cand);
  }

  chosen.sort((a, b) => a.timeSec - b.timeSec);
  return chosen;
}

function formatStageLabel(rawLabel: string, stage: number): string {
  const upper = rawLabel.toUpperCase();
  if (upper.includes('GATE') || upper.includes('CRUSHER')) return 'Sudden Death Gate';
  if (upper.includes('LAVA')) return stage >= 3 ? 'Rising Lava Max' : `Rising Lava Stage ${stage}`;
  if (upper.includes('GRAVITY')) return 'Gravity Shift';
  if (upper.includes('LASER')) return 'Laser Sweeper';
  if (upper.includes('SAW')) return 'Sawblades Deploy';
  if (upper.includes('CLOSING')) return 'Closing Walls';
  return rawLabel.slice(0, CAMERA_LIMITS.maxKeyframeLabelLen).trim() || `Stage ${stage} Hazard`;
}

function extractClusterTargets(
  entities: readonly EntityRecord[],
  ranking: readonly number[],
  maxCount: number,
  maxDistFromLeadM = OUTLIER_MAX_DIST_M,
): ZoomBoxTargetPoint[] {
  const out: ZoomBoxTargetPoint[] = [];
  if (ranking.length === 0) return out;
  const leadId = ranking[0];
  const lead = leadId !== undefined ? entities[leadId] : undefined;
  if (!lead?.alive) return out;

  out.push({ x: lead.x, y: lead.y, radius: lead.radius });
  for (let i = 1; i < ranking.length && out.length < maxCount; i++) {
    const id = ranking[i];
    const e = id !== undefined ? entities[id] : undefined;
    if (!e?.alive) continue;
    const dist = Math.hypot(e.x - lead.x, e.y - lead.y);
    if (dist <= maxDistFromLeadM) {
      out.push({ x: e.x, y: e.y, radius: e.radius });
    }
  }
  return out;
}

/**
 * Spins up an isolated headless `SimulationEngine` (zero PixiJS, zero audio) for the exact
 * current `SimConfig` + `seed`, collects dramatic moments (`winner`, `final_showdown`,
 * `hazard_banner`, `lead_change`), enforces anti-jitter spacing (`3–6` boxes, `>= 2.0s` gap),
 * and outputs editable `CameraKeyframe` Zoom Box segments ready for Live Preview & `WebCodecsExporter`.
 */
export async function suggestZoomBoxes(
  baseConfig: SimConfig,
  aspectRatio: AspectRatio,
  options: SuggestZoomBoxOptions = {},
): Promise<SuggestZoomBoxesResult> {
  const maxBoxes = Math.max(1, Math.min(10, Math.round(options.maxBoxes ?? DEFAULT_MAX_BOXES)));
  const minBoxes = Math.max(1, Math.min(maxBoxes, Math.round(options.minBoxes ?? DEFAULT_MIN_BOXES)));
  const minGapSec = Math.max(0.5, options.minGapSec ?? DEFAULT_MIN_GAP_SEC);
  const maxSimCapSec = Math.max(15, Math.min(600, Math.round(options.maxSimCapSec ?? DEFAULT_MAX_SCAN_SEC)));

  const cleanCfg = sanitizeConfig({
    ...baseConfig,
    appendages: { ...baseConfig.appendages },
    rules: baseConfig.rules.map((r) => ({
      id: r.id,
      enabled: r.enabled,
      params: { ...r.params },
    })),
  });

  const engine = await SimulationEngine.create(
    buildProceduralTrack,
    cleanCfg,
    new RuleRegistry(),
  );

  try {
    const bounds = engine.arena.bounds;
    const totalEntities = engine.entities.length;
    const candidates: ZoomBoxCandidate[] = [];
    const periodicSnapshots: TargetSnapshot[] = [];
    const recentRing: TargetSnapshot[] = [];
    const RING_CAP = 16; // 1.6s rolling buffer at 10 Hz for pre-winner framing

    let capturedShowdown = false;
    let lockedLeaderId: number | null = null;
    let candidateLeaderId: number | null = null;
    let candidateDwellSamples = 0;

    // Attach lightweight dramatic event listeners (NO `collision` listener -> zero collision allocs)
    const offStage = engine.events.on('stageChanged', (ev) => {
      if (!ev.triggerSlowMo && ev.stage < 2) return;
      const targets = extractClusterTargets(engine.entities, engine.getRanking(), 3, 18);
      if (targets.length === 0) return;
      candidates.push({
        kind: 'hazard_banner',
        timeSec: Math.round(engine.simTime * 10) / 10,
        holdSec: ev.triggerSlowMo ? 2.1 : 1.7,
        priority: ev.triggerSlowMo ? 84 : 76,
        tieScore: Math.min(6, ev.stage * 2),
        label: formatStageLabel(ev.label, ev.stage),
        targets,
      });
    });

    const offSaw = engine.events.on('sawbladeDeploy', () => {
      const targets = extractClusterTargets(engine.entities, engine.getRanking(), 3, 18);
      if (targets.length === 0) return;
      candidates.push({
        kind: 'hazard_banner',
        timeSec: Math.round(engine.simTime * 10) / 10,
        holdSec: 1.8,
        priority: 77,
        tieScore: 3,
        label: 'Sawblades Deploy',
        targets,
      });
    });

    const offClosing = engine.events.on('closingWallsEngaged', () => {
      const targets = extractClusterTargets(engine.entities, engine.getRanking(), 4, 20);
      if (targets.length === 0) return;
      candidates.push({
        kind: 'hazard_banner',
        timeSec: Math.round(engine.simTime * 10) / 10,
        holdSec: 2.0,
        priority: 79,
        tieScore: 4,
        label: 'Closing Walls',
        targets,
      });
    });

    const offGravity = engine.events.on('gravityFlipPhaseChanged', (ev) => {
      if (ev.phase !== 'flipped') return;
      const targets = extractClusterTargets(engine.entities, engine.getRanking(), 3, 18);
      if (targets.length === 0) return;
      candidates.push({
        kind: 'hazard_banner',
        timeSec: Math.round(engine.simTime * 10) / 10,
        holdSec: 1.8,
        priority: 75,
        tieScore: 2,
        label: 'Gravity Shift',
        targets,
      });
    });

    const offLaser = engine.events.on('laserPhaseChanged', (ev) => {
      if (ev.phase !== 'firing') return;
      const targets = extractClusterTargets(engine.entities, engine.getRanking(), 3, 18);
      if (targets.length === 0) return;
      candidates.push({
        kind: 'hazard_banner',
        timeSec: Math.round(engine.simTime * 10) / 10,
        holdSec: 1.7,
        priority: 74,
        tieScore: 2,
        label: 'Laser Sweep',
        targets,
      });
    });

    const maxTicks = Math.max(1, Math.round(maxSimCapSec / FIXED_DT));

    try {
      for (let step = 0; step < maxTicks && engine.winner === null; step++) {
        engine.stepFixed();

        if (step % SAMPLE_INTERVAL_TICKS === 0) {
          const ranking = engine.getRanking();
          const aliveCount = ranking.length;
          if (aliveCount > 0) {
            const topTargets = extractClusterTargets(engine.entities, ranking, 3, 18);
            if (topTargets.length > 0) {
              const snap: TargetSnapshot = {
                timeSec: engine.simTime,
                targets: topTargets,
              };
              recentRing.push(snap);
              if (recentRing.length > RING_CAP) {
                recentRing.shift();
              }
              if (step % (SAMPLE_INTERVAL_TICKS * 10) === 0) {
                // 1 Hz periodic snapshots for fallback mid-run action beats
                periodicSnapshots.push(snap);
              }
            }

            // 1. Final Showdown / Survivor Milestone (alive <= 5)
            if (!capturedShowdown && totalEntities > 6 && aliveCount > 1 && aliveCount <= 5) {
              capturedShowdown = true;
              const showdownTargets = extractClusterTargets(
                engine.entities,
                ranking,
                aliveCount,
                OUTLIER_MAX_DIST_M,
              );
              if (showdownTargets.length > 0) {
                candidates.push({
                  kind: 'final_showdown',
                  timeSec: Math.round(engine.simTime * 10) / 10,
                  holdSec: 2.2,
                  priority: 90,
                  tieScore: 5,
                  label: `Final ${aliveCount} Showdown`,
                  targets: showdownTargets,
                });
              }
            }

            // 2. Filtered #1 Lead Change Detection (same hysteresis discipline as DramaScorer)
            const topId = ranking[0] as number;
            const topEntity = engine.entities[topId];
            if (lockedLeaderId === null) {
              lockedLeaderId = topId;
            } else {
              const lockedEntity = engine.entities[lockedLeaderId];
              if (!lockedEntity?.alive) {
                lockedLeaderId = topId;
                candidateLeaderId = null;
                candidateDwellSamples = 0;
              } else if (topId === lockedLeaderId) {
                candidateLeaderId = null;
                candidateDwellSamples = 0;
              } else if (topEntity?.alive) {
                const marginM = topEntity.progressScore - lockedEntity.progressScore;
                if (marginM > LEAD_CHANGE_MARGIN_M) {
                  if (candidateLeaderId === topId) {
                    candidateDwellSamples += 1;
                  } else {
                    candidateLeaderId = topId;
                    candidateDwellSamples = 1;
                  }
                  if (candidateDwellSamples >= LEAD_CHANGE_DWELL_SAMPLES) {
                    if (engine.simTime >= LEAD_CHANGE_WARMUP_SEC) {
                      const secondId = ranking[1];
                      const secondEntity = secondId !== undefined ? engine.entities[secondId] : undefined;
                      const gapM =
                        secondEntity?.alive
                          ? Math.hypot(topEntity.x - secondEntity.x, topEntity.y - secondEntity.y)
                          : 12;
                      const overtakeTargets = extractClusterTargets(engine.entities, ranking, 3, 14);
                      if (overtakeTargets.length > 0) {
                        candidates.push({
                          kind: 'lead_change',
                          timeSec: Math.round(engine.simTime * 10) / 10,
                          holdSec: 1.8,
                          priority: 68,
                          tieScore: Math.round(clamp(1 - gapM / 12, 0, 1) * 12 * 10) / 10,
                          label: 'Lead Overtake',
                          targets: overtakeTargets,
                        });
                      }
                    }
                    lockedLeaderId = topId;
                    candidateLeaderId = null;
                    candidateDwellSamples = 0;
                  }
                } else {
                  candidateLeaderId = null;
                  candidateDwellSamples = 0;
                }
              }
            }
          }
        }
      }
    } finally {
      offStage();
      offSaw();
      offClosing();
      offGravity();
      offLaser();
    }

    const scannedDurationSec = engine.winner ? engine.winner.timeSec : engine.simTime;

    // 3. Winner Hero Close-Up (scheduled ~1.1s before winnerFound so it frames the final approach
    //    cleanly into the Winner Showcase End-Card without fighting End-Card clearance)
    if (engine.winner !== null) {
      const targetTimeSec = Math.max(0.5, engine.winner.timeSec - 1.1);
      // Pick closest rolling snapshot near `targetTimeSec`, falling back to winner entity pose
      let winnerTargets: readonly ZoomBoxTargetPoint[] = [];
      let bestDist = Number.POSITIVE_INFINITY;
      for (let i = 0; i < recentRing.length; i++) {
        const snap = recentRing[i] as TargetSnapshot;
        const d = Math.abs(snap.timeSec - targetTimeSec);
        if (d < bestDist) {
          bestDist = d;
          winnerTargets = snap.targets.slice(0, 2);
        }
      }
      if (winnerTargets.length === 0) {
        const winEnt = engine.entities[engine.winner.id];
        if (winEnt) {
          winnerTargets = [{ x: winEnt.x, y: winEnt.y, radius: winEnt.radius }];
        }
      }
      if (winnerTargets.length > 0) {
        candidates.push({
          kind: 'winner',
          timeSec: Math.round(targetTimeSec * 10) / 10,
          holdSec: 1.5,
          priority: 100,
          tieScore: 10,
          label: 'Winner Approach',
          targets: winnerTargets,
        });
      }
    }

    const minStartSec = scannedDurationSec < 5 ? 0.5 : 1.5;
    let selected = selectSpacedCandidates(candidates, {
      maxBoxes,
      minGapSec,
      minStartSec,
      ...(options.existingManualKeyframes
        ? { existingManualKeyframes: options.existingManualKeyframes }
        : {}),
    });

    // 4. Deterministic fallback mid-run action checkpoints ONLY when fewer than `minBoxes` (3)
    //    genuine dramatic events survived spacing (keeps dramatic runs high signal-to-noise).
    if (selected.length < minBoxes && periodicSnapshots.length >= 2 && scannedDurationSec >= 8) {
      const fallbacks: ZoomBoxCandidate[] = [];
      const fracs = [0.25, 0.52, 0.78] as const;
      for (let fi = 0; fi < fracs.length; fi++) {
        const targetT = scannedDurationSec * (fracs[fi] as number);
        let closest = periodicSnapshots[0] as TargetSnapshot;
        let bestDiff = Math.abs(closest.timeSec - targetT);
        for (let si = 1; si < periodicSnapshots.length; si++) {
          const s = periodicSnapshots[si] as TargetSnapshot;
          const diff = Math.abs(s.timeSec - targetT);
          if (diff < bestDiff) {
            bestDiff = diff;
            closest = s;
          }
        }
        fallbacks.push({
          kind: 'action_beat',
          timeSec: Math.round(closest.timeSec * 10) / 10,
          holdSec: 1.8,
          priority: 30,
          tieScore: 3 - fi,
          label: `Action Highlight #${fi + 1}`,
          targets: closest.targets,
        });
      }
      selected = selectSpacedCandidates([...candidates, ...fallbacks], {
        maxBoxes: Math.max(selected.length, minBoxes),
        minGapSec,
        minStartSec,
        ...(options.existingManualKeyframes
          ? { existingManualKeyframes: options.existingManualKeyframes }
          : {}),
      });
    }

    const keyframes: CameraKeyframe[] = selected.map((cand, idx) => {
      const box = computeVirtualZoomBox(cand.targets, bounds, aspectRatio);
      return {
        id: `suggest-${idx + 1}-${cand.kind}-${Math.round(cand.timeSec * 100)}`,
        timeSec: Math.round(cand.timeSec * 100) / 100,
        type: 'manual',
        worldX: box.worldX,
        worldY: box.worldY,
        zoomMultiplier: box.zoomMultiplier,
        transition: 'smooth',
        holdSec: Math.round(clamp(cand.holdSec, 1.5, 2.5) * 10) / 10,
        source: 'autoSuggest',
        label: cand.label,
      };
    });

    return {
      keyframes: sanitizeCameraKeyframes(keyframes),
      scannedDurationSec: Math.round(scannedDurationSec * 100) / 100,
      candidateCount: candidates.length,
    };
  } finally {
    // MANDATORY: dispose isolated Rapier2D WASM world & event queue cleanly
    engine.dispose();
  }
}
