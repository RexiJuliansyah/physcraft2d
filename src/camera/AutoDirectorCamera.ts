import {
  CAMERA_LIMITS,
  DEFAULT_CAMERA_CONFIG,
  FIXED_DT,
  FOLLOW_SPRING_OMEGA_MAP,
  PIXELS_PER_METER,
  clamp,
  sanitizeCameraConfig,
  sanitizeCameraKeyframes,
} from '../engine/constants';
import type {
  CameraConfig,
  CameraKeyframe,
  CameraMode,
  EntityRecord,
  SimulationView,
  Vec2,
} from '../engine/types';

const PPM = PIXELS_PER_METER;
const SIDE_MARGIN_PX = 36;
const TOP_MARGIN_PX = 40;
const BOTTOM_MARGIN_PX = 110;

/** 2.5 seconds at 60 FPS render frames for deterministic Auto Slow-Mo. */
const SLOW_MO_DURATION_FRAMES = 150;
/** 10-second deterministic cooldown between sawblade proximity slow-mo beats. */
const SAWBLADE_SLOW_MO_COOLDOWN_FRAMES = 600;
/** Leader-to-active-sawblade proximity margin (meters) that triggers Auto Slow-Mo on Hazard. */
const SAWBLADE_SLOW_MO_MARGIN_M = 1.6;
/** 10-second deterministic cooldown between closing-wall squeeze slow-mo beats. */
const CLOSING_WALL_SLOW_MO_COOLDOWN_FRAMES = 600;
/** Leader-to-closing-wall face proximity margin (meters) for Auto Slow-Mo on Hazard. */
const CLOSING_WALL_SLOW_MO_MARGIN_M = 1.6;
/** Tight remaining-gap threshold (meters) for crush-mode closing wall slow-mo. */
const CLOSING_WALL_TIGHT_GAP_M = 4.0;
/** +14% dramatic zoom punch while 0.25x Auto Slow-Mo is active. */
const SLOW_MO_ZOOM_PUNCH = 1.14;
/** 1.5 seconds at 60 FPS render frames for non-slow-mo milestone beat pull-back. */
const MILESTONE_PULLBACK_FRAMES = 90;
const MILESTONE_PULLBACK_DEPTH = 0.12;

/** Intro Hook phase duration (seconds) for Smart Auto-Director. */
const INTRO_HOOK_DURATION_SEC = 4.0;
/** Anti-whip leader hysteresis thresholds (meters & seconds). */
const LEADER_HYSTERESIS_MARGIN_M = 1.5;
const LEADER_HYSTERESIS_OVERWHELM_M = 4.5;
const LEADER_HYSTERESIS_DWELL_SEC = 0.75;
/** Rising Lava tension window (meters below tracked pack). */
const LAVA_TENSION_RANGE_M = 20;
/** Max vertical spread (meters) before excluding a stuck outlier from Showdown bounding box. */
const SHOWDOWN_CONTENDER_SPAN_M = 26;

export interface CameraPose {
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
}

export interface CameraVelocity {
  readonly vx: number;
  readonly vy: number;
  readonly vZoom: number;
}

export interface BoxFramingResult {
  readonly worldX: number;
  readonly worldY: number;
  readonly zoomMultiplier: number;
}

/** Responsive zoom-in lead duration (seconds) before a Zoom Box segment (`holdSec > 0`). */
export const ZOOM_BOX_EASE_IN_SEC = 0.45;
/** Smooth zoom-out release duration (seconds) after a Zoom Box segment (`holdSec > 0`). */
export const ZOOM_BOX_EASE_OUT_SEC = 0.85;
/** Crisp spring tracking omega (rad/s) during Zoom Box asymmetric ease-in/out segments. */
const ZOOM_BOX_BLEND_OMEGA = 18.0;

interface TargetEvaluation {
  readonly pose: CameraPose;
  /** True when target is purely driven by pinned manual keyframe(s) (no auto-director entity jitter). */
  readonly isPureManual: boolean;
  /** True when crossing onto a `transition === 'cut'` keyframe on this frame. */
  readonly hardCut: boolean;
  /** True when entering keyframe[0] (`kfs[0].timeSec > 0`) from pre-keyframe Auto-Director with non-cut transition. */
  readonly enteringFirstFromAuto: boolean;
  /** True during asymmetric zoom-in or zoom-out of a Zoom Box segment (`holdSec > 0`). */
  readonly isSegmentBlend?: boolean;
}

interface SpringStep {
  readonly value: number;
  readonly velocity: number;
}

function smoothstep01(t: number): number {
  const u = clamp(t, 0, 1);
  return u * u * (3 - 2 * u);
}

/** Responsive ease-out cubic for snappy Zoom Box entry (fast punch, gentle settle). */
function easeOutCubic01(t: number): number {
  const inv = 1 - clamp(t, 0, 1);
  return 1 - inv * inv * inv;
}

function isZoomBoxSegment(kf: CameraKeyframe): boolean {
  return kf.type === 'manual' && typeof kf.holdSec === 'number' && kf.holdSec > 0;
}

/**
 * Unconditionally stable critically damped second-order spring step (zero overshoot).
 * Strictly deterministic for fixed `dt`.
 */
function stepCriticallyDamped(
  current: number,
  target: number,
  velocity: number,
  omega: number,
  dt: number,
): SpringStep {
  if (dt <= 0 || omega <= 0) return { value: current, velocity };
  const x = omega * dt;
  const expTerm = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
  const delta = current - target;
  const temp = (velocity + omega * delta) * dt;
  const nextVelocity = (velocity - omega * temp) * expTerm;
  const nextValue = target + (delta + temp) * expTerm;
  return { value: nextValue, velocity: nextVelocity };
}

/**
 * Layer 2 Headless Camera System v2 (`Smart Auto-Director`).
 * Pure TypeScript — zero PixiJS/React/DOM/Math.random/Date.now dependencies.
 *
 * Features:
 * - Critically damped spring kinematics (`vx`, `vy`, `vZoom`) stepped at fixed `dt = 1/60s`.
 * - 5-phase `smartDirector` choreography (Intro Hook → Mid-Race Look-Ahead → Milestone Beat
 *   Pull-Back → Showdown Multi-Target Box → Winner Finale).
 * - Hazard-aware Rising Lava tension framing, Anti-Whip leader hysteresis, Slow-Mo `+14%`
 *   zoom punch (with priority over pull-back), `9:16 Shorts` `44%` optical center bias, and
 *   asymmetric arena bounds clamping with safe midpoint fallback.
 */
export class AutoDirectorCamera {
  x = 0;
  y = 0;
  zoom = 1;

  private vx = 0;
  private vy = 0;
  private vZoom = 0;

  private config: CameraConfig = { ...DEFAULT_CAMERA_CONFIG };
  private keyframes: CameraKeyframe[] = [];
  private slowMoFramesRemaining = 0;
  private sawbladeSlowMoCooldownFrames = 0;
  private closingWallSlowMoCooldownFrames = 0;
  private triggeredFinalThree = false;
  private milestonePullbackFrames = 0;

  // Deterministic keyframe transition & arrival state (Guardrails #1 & #2)
  private prevEvaluatedTimeSec = -1;
  private wasSpringDriven = true;
  private easingIntoManual = false;

  // Anti-whip leader hysteresis state
  private lockedLeaderId: number | null = null;
  private candidateLeaderId: number | null = null;
  private candidateDwellSec = 0;

  setConfig(next: CameraConfig): void {
    this.config = sanitizeCameraConfig(next);
    if (!this.config.autoSlowMo) {
      this.slowMoFramesRemaining = 0;
    }
  }

  getConfig(): Readonly<CameraConfig> {
    return this.config;
  }

  setKeyframes(next: readonly CameraKeyframe[]): void {
    this.keyframes = sanitizeCameraKeyframes(next);
  }

  getKeyframes(): readonly CameraKeyframe[] {
    return this.keyframes;
  }

  get pose(): CameraPose {
    return { x: this.x, y: this.y, zoom: this.zoom };
  }

  get velocity(): CameraVelocity {
    return { vx: this.vx, vy: this.vy, vZoom: this.vZoom };
  }

  get trackedLeaderId(): number | null {
    return this.lockedLeaderId;
  }

  /** True when visual slow-mo (0.25x) is active. Never alters physics dt = 1/60. */
  get isSlowMoActive(): boolean {
    return this.config.autoSlowMo && this.slowMoFramesRemaining > 0;
  }

  get visualTimeScale(): number {
    return this.isSlowMoActive ? 0.25 : 1.0;
  }

  get isMilestonePullbackActive(): boolean {
    return this.milestonePullbackFrames > 0 && !this.isSlowMoActive;
  }

  /**
   * Vertical optical center in canvas pixels:
   * - `9:16 Shorts` (`canvasH > canvasW`): `44%` from top (centered in YouTube Shorts safe zone).
   * - `16:9 Long-Form`: `50%` from top.
   * Shared by both `worldToScreen()`, `screenToWorld()`, and `PixiRenderer.applyCamera()`.
   */
  getOpticalCenterY(canvasW: number, canvasH: number): number {
    return canvasH * (canvasH > canvasW ? 0.44 : 0.5);
  }

  /** Base horizontal fit-to-arena zoom used as the 1.0x reference for `baseZoom` and keyframe `zoomMultiplier`. */
  getFitWidthZoom(view: SimulationView, canvasW: number): number {
    const b = view.arena.bounds;
    const arenaW = (b.maxX - b.minX) * PPM;
    return canvasW / (arenaW + SIDE_MARGIN_PX * 2);
  }

  reset(view: SimulationView, canvasW: number, canvasH: number): void {
    this.slowMoFramesRemaining = 0;
    this.sawbladeSlowMoCooldownFrames = 0;
    this.closingWallSlowMoCooldownFrames = 0;
    this.triggeredFinalThree = false;
    this.milestonePullbackFrames = 0;
    this.lockedLeaderId = null;
    this.candidateLeaderId = null;
    this.candidateDwellSec = 0;
    // Guardrail #2: reset prevEvaluatedTimeSec = -1 so cut transitions at t = 0.0s or after reset fire cleanly
    this.prevEvaluatedTimeSec = -1;
    this.wasSpringDriven = true;
    this.easingIntoManual = false;
    this.zeroVelocities();
    this.fit(view, canvasW, canvasH, true, 1);
  }

  /** Trigger deterministic 2.5s visual slow-mo window (if Auto Slow-Mo is enabled). */
  triggerSlowMo(): void {
    if (!this.config.autoSlowMo) return;
    this.slowMoFramesRemaining = SLOW_MO_DURATION_FRAMES;
    // Guardrail #1: Slow-Mo Zoom Punch takes strict priority over Milestone Beat Pull-Back
    this.milestonePullbackFrames = 0;
  }

  /**
   * Notify camera of a discrete `stageChanged` milestone cue.
   * Guardrail #1: reserve Milestone Beat Pull-Back for non-slow-mo cues (or when autoSlowMo is off)
   * so pull-back never cancels out Slow-Mo Zoom Punch.
   */
  notifyStageCue(_stage: number, triggerSlowMo: boolean): void {
    if (triggerSlowMo && this.config.autoSlowMo) return;
    if (this.isSlowMoActive) return;
    this.milestonePullbackFrames = MILESTONE_PULLBACK_FRAMES;
  }

  /** Advance visual slow-mo countdown by 1 render frame (called only when slow-mo is active at 1x). */
  tickVisualSlowMoFrame(): void {
    if (this.slowMoFramesRemaining > 0) {
      this.slowMoFramesRemaining -= 1;
    }
  }

  /** Snap immediately to framing target and zero all spring velocities (Frame 0 / fast-forward). */
  snapToTarget(view: SimulationView, canvasW: number, canvasH: number, alpha = 1): void {
    this.fit(view, canvasW, canvasH, true, alpha);
  }

  fit(view: SimulationView, canvasW: number, canvasH: number, snap: boolean, alpha = 1): void {
    const visualSimTime = this.resolveVisualSimTime(view, alpha);
    if (snap) {
      this.zeroVelocities();
      this.milestonePullbackFrames = 0;
      this.easingIntoManual = false;
    }
    const evalRes = this.evaluateTarget(view, visualSimTime, canvasW, canvasH, 0, snap);
    const target = evalRes.pose;
    if (snap) {
      this.x = target.x;
      this.y = target.y;
      this.zoom = target.zoom;
      // Guardrail #2: sync prevEvaluatedTimeSec on snap
      this.prevEvaluatedTimeSec = visualSimTime;
      this.wasSpringDriven = !evalRes.isPureManual;
    } else {
      this.x = this.clampX(view, this.x, target.zoom, canvasW);
      this.y = this.clampY(view, this.y, target.zoom, canvasW, canvasH);
      this.zoom = target.zoom;
    }
  }

  /**
   * Advance critically damped camera springs by fixed visual frame `dt` (default `1/60s`).
   * Accepts visual interpolation `alpha` (`0..1`) so keyframe evaluation stays smooth at 60 FPS
   * during `0.25x` Auto Slow-Mo in both live preview and offline WebCodecs MP4 export.
   */
  update(view: SimulationView, canvasW: number, canvasH: number, dt = FIXED_DT, alpha = 1): void {
    if (this.sawbladeSlowMoCooldownFrames > 0) {
      this.sawbladeSlowMoCooldownFrames -= 1;
    }
    if (this.closingWallSlowMoCooldownFrames > 0) {
      this.closingWallSlowMoCooldownFrames -= 1;
    }

    // Auto-trigger slow-mo once when alive count drops into final 3 showdown (2..3 alive).
    if (
      this.config.autoSlowMo &&
      !this.triggeredFinalThree &&
      view.entities.length > 3 &&
      view.aliveCount > 1 &&
      view.aliveCount <= 3
    ) {
      this.triggeredFinalThree = true;
      this.triggerSlowMo();
    } else if (
      this.config.autoSlowMo &&
      !this.isSlowMoActive &&
      this.sawbladeSlowMoCooldownFrames === 0 &&
      view.winner === null &&
      view.sawblades.length > 0
    ) {
      // Auto Slow-Mo on Hazard: trigger dramatic slow-mo when tracked #1 leader brushes an active sawblade
      const ranking = view.getRanking();
      const leadId = ranking[0];
      const lead = leadId !== undefined ? view.entities[leadId] : undefined;
      if (lead?.alive) {
        for (let si = 0; si < view.sawblades.length; si++) {
          const saw = view.sawblades[si];
          if (!saw || saw.state !== 'active') continue;
          const thresh = saw.radius + lead.radius + SAWBLADE_SLOW_MO_MARGIN_M;
          const dx = lead.x - saw.x;
          const dy = lead.y - saw.y;
          if (dx * dx + dy * dy <= thresh * thresh) {
            this.sawbladeSlowMoCooldownFrames = SAWBLADE_SLOW_MO_COOLDOWN_FRAMES;
            this.triggerSlowMo();
            break;
          }
        }
      }
    } else if (
      this.config.autoSlowMo &&
      !this.isSlowMoActive &&
      this.closingWallSlowMoCooldownFrames === 0 &&
      view.winner === null &&
      view.closingWalls.length > 0
    ) {
      // Auto Slow-Mo on Hazard: trigger when #1 leader brushes a spiked closing wall or tight squeeze
      const ranking = view.getRanking();
      const leadId = ranking[0];
      const lead = leadId !== undefined ? view.entities[leadId] : undefined;
      if (lead?.alive) {
        const b = view.arena.bounds;
        for (let ci = 0; ci < view.closingWalls.length; ci++) {
          const w = view.closingWalls[ci];
          if (!w || (w.state !== 'closing' && w.state !== 'holding')) continue;
          const halfDepth = Math.abs(w.axisX) * w.width * 0.5 + Math.abs(w.axisY) * w.height * 0.5;
          const halfSpan = Math.abs(w.axisY) * w.width * 0.5 + Math.abs(w.axisX) * w.height * 0.5;
          const dx = lead.x - w.x;
          const dy = lead.y - w.y;
          const trans = Math.abs(-dx * w.axisY + dy * w.axisX);
          if (trans > halfSpan + lead.radius) continue;
          const signedDist = dx * w.axisX + dy * w.axisY - halfDepth;
          if (signedDist > lead.radius + CLOSING_WALL_SLOW_MO_MARGIN_M) continue;

          if (w.lethalOnTouch) {
            this.closingWallSlowMoCooldownFrames = CLOSING_WALL_SLOW_MO_COOLDOWN_FRAMES;
            this.triggerSlowMo();
            break;
          }

          // Crush mode: trigger only when remaining gap is genuinely tight
          const leadingFacePos = w.x * w.axisX + w.y * w.axisY + halfDepth;
          let opposingPos =
            w.axisX > 0.5
              ? b.maxX
              : w.axisX < -0.5
                ? -b.minX
                : w.axisY > 0.5
                  ? b.maxY
                  : -b.minY;
          for (let oi = 0; oi < view.closingWalls.length; oi++) {
            if (oi === ci) continue;
            const other = view.closingWalls[oi];
            if (!other || (other.state !== 'closing' && other.state !== 'holding')) continue;
            if (other.axisX * w.axisX + other.axisY * w.axisY >= -0.5) continue;
            const oHalfDepth =
              Math.abs(other.axisX) * other.width * 0.5 +
              Math.abs(other.axisY) * other.height * 0.5;
            const oFace = other.x * w.axisX + other.y * w.axisY - oHalfDepth;
            if (oFace < opposingPos) opposingPos = oFace;
          }
          if (opposingPos - leadingFacePos <= CLOSING_WALL_TIGHT_GAP_M) {
            this.closingWallSlowMoCooldownFrames = CLOSING_WALL_SLOW_MO_COOLDOWN_FRAMES;
            this.triggerSlowMo();
            break;
          }
        }
      }
    }

    if (this.milestonePullbackFrames > 0) {
      this.milestonePullbackFrames -= 1;
    }

    const visualSimTime = this.resolveVisualSimTime(view, alpha);
    const evalRes = this.evaluateTarget(view, visualSimTime, canvasW, canvasH, dt, false);
    const target = evalRes.pose;

    // Guardrail #2: instantaneous cut transition snaps pose and zeroes spring velocities
    if (evalRes.hardCut) {
      this.zoom = Math.max(0.05, target.zoom);
      this.x = this.clampX(view, target.x, this.zoom, canvasW);
      this.y = this.clampY(view, target.y, this.zoom, canvasW, canvasH);
      this.zeroVelocities();
      this.easingIntoManual = false;
      this.wasSpringDriven = !evalRes.isPureManual;
      this.prevEvaluatedTimeSec = visualSimTime;
      return;
    }

    // Guardrail #1:
    // - Crossing from pre-keyframe Auto-Director into kfs[0] (kfs[0].timeSec > 0) with non-cut
    //   transition eases smoothly via critically damped spring instead of hard-snapping.
    // - Pure manual->manual segments & steady manual holds (once arrived) apply the curve directly
    //   and zero velocities so arrival is exact on the exact timestamp regardless of Follow Weight.
    if (evalRes.isPureManual) {
      if (evalRes.enteringFirstFromAuto || this.wasSpringDriven) {
        this.easingIntoManual = true;
      }
      if (!this.easingIntoManual) {
        this.zoom = Math.max(0.05, target.zoom);
        this.x = this.clampX(view, target.x, this.zoom, canvasW);
        this.y = this.clampY(view, target.y, this.zoom, canvasW, canvasH);
        this.zeroVelocities();
        this.wasSpringDriven = false;
        this.prevEvaluatedTimeSec = visualSimTime;
        return;
      }
    } else {
      this.easingIntoManual = false;
    }

    const basePanOmega = FOLLOW_SPRING_OMEGA_MAP[this.config.followWeight];
    // Higher Smooth Zoom (0.85..1.0) = silkier gradual zoom transitions; lower = snappier.
    const baseZoomOmega = clamp(14.0 - this.config.smoothZoom * 10.5, 3.2, 13.0);
    const panOmega = evalRes.isSegmentBlend ? Math.max(basePanOmega, ZOOM_BOX_BLEND_OMEGA) : basePanOmega;
    const zoomOmega = evalRes.isSegmentBlend ? Math.max(baseZoomOmega, ZOOM_BOX_BLEND_OMEGA) : baseZoomOmega;

    const nextZoom = stepCriticallyDamped(this.zoom, target.zoom, this.vZoom, zoomOmega, dt);
    this.zoom = Math.max(0.05, nextZoom.value);
    this.vZoom = nextZoom.velocity;

    const clampedTargetX = this.clampX(view, target.x, this.zoom, canvasW);
    const clampedTargetY = this.clampY(view, target.y, this.zoom, canvasW, canvasH);

    const nextX = stepCriticallyDamped(this.x, clampedTargetX, this.vx, panOmega, dt);
    const nextY = stepCriticallyDamped(this.y, clampedTargetY, this.vy, panOmega, dt);
    this.x = nextX.value;
    this.vx = nextX.velocity;
    this.y = nextY.value;
    this.vy = nextY.velocity;

    if (evalRes.isPureManual && this.easingIntoManual) {
      const arrived =
        Math.abs(this.x - clampedTargetX) < 0.35 &&
        Math.abs(this.y - clampedTargetY) < 0.35 &&
        Math.abs(this.zoom - target.zoom) < 1e-3;
      if (arrived) {
        this.x = clampedTargetX;
        this.y = clampedTargetY;
        this.zoom = Math.max(0.05, target.zoom);
        this.zeroVelocities();
        this.easingIntoManual = false;
        this.wasSpringDriven = false;
      } else {
        this.wasSpringDriven = true;
      }
    } else {
      this.wasSpringDriven = true;
    }

    this.prevEvaluatedTimeSec = visualSimTime;
  }

  /** Project a world-pixel coordinate into canvas screen space (1:1 with PixiRenderer). */
  worldToScreen(wx: number, wy: number, canvasW: number, canvasH: number): Vec2 {
    return {
      x: (wx - this.x) * this.zoom + canvasW * 0.5,
      y: (wy - this.y) * this.zoom + this.getOpticalCenterY(canvasW, canvasH),
    };
  }

  /** Exact algebraic inverse of `worldToScreen()` matching `getOpticalCenterY(canvasW, canvasH)`. */
  screenToWorld(sx: number, sy: number, canvasW: number, canvasH: number): Vec2 {
    const safeZoom = Math.max(1e-6, this.zoom);
    return {
      x: (sx - canvasW * 0.5) / safeZoom + this.x,
      y: (sy - this.getOpticalCenterY(canvasW, canvasH)) / safeZoom + this.y,
    };
  }

  /**
   * Converts a dragged canvas-space framing box `(sx0, sy0) -> (sx1, sy1)` into exact
   * `(worldX, worldY, zoomMultiplier)` centered on the drawn box, accounting for `9:16`
   * `44%` optical-center offset and Guardrail #3 aspect-safe zoom rounding.
   */
  computeBoxFraming(
    view: SimulationView,
    sx0: number,
    sy0: number,
    sx1: number,
    sy1: number,
    canvasW: number,
    canvasH: number,
  ): BoxFramingResult {
    const p0 = this.screenToWorld(Math.min(sx0, sx1), Math.min(sy0, sy1), canvasW, canvasH);
    const p1 = this.screenToWorld(Math.max(sx0, sx1), Math.max(sy0, sy1), canvasW, canvasH);
    const boxWorldW = Math.max(1e-3, Math.abs(p1.x - p0.x));
    const boxWorldH = Math.max(1e-3, Math.abs(p1.y - p0.y));
    const fitWidthZoom = this.getFitWidthZoom(view, canvasW);

    // Guardrail #3: use min(W, H) ratio so integer pixel rounding during drag never clips the drawn box
    const rawZoomMul = Math.min(canvasW / boxWorldW, canvasH / boxWorldH) / fitWidthZoom;
    const zoomMultiplier =
      Math.round(
        clamp(rawZoomMul, CAMERA_LIMITS.keyframeZoom.min, CAMERA_LIMITS.keyframeZoom.max) * 100,
      ) / 100;

    const actualZoom = Math.max(0.05, fitWidthZoom * zoomMultiplier);
    const boxMidX = (p0.x + p1.x) * 0.5;
    const boxMidY = (p0.y + p1.y) * 0.5;
    const opticalCenterY = this.getOpticalCenterY(canvasW, canvasH);

    // Map geometric center of the drawn world box onto `canvasH * 0.5` despite `0.44` optical center bias
    const targetCamX = boxMidX;
    const targetCamY = boxMidY - (canvasH * 0.5 - opticalCenterY) / actualZoom;

    return {
      worldX: Math.round(this.clampX(view, targetCamX, actualZoom, canvasW) * 100) / 100,
      worldY: Math.round(this.clampY(view, targetCamY, actualZoom, canvasW, canvasH) * 100) / 100,
      zoomMultiplier,
    };
  }

  private resolveVisualSimTime(view: SimulationView, alpha: number): number {
    if (view.tick === 0 || alpha >= 1) return view.simTime;
    return Math.max(0, view.simTime - (1 - clamp(alpha, 0, 1)) * FIXED_DT);
  }

  private zeroVelocities(): void {
    this.vx = 0;
    this.vy = 0;
    this.vZoom = 0;
  }

  private evaluateTarget(
    view: SimulationView,
    visualSimTime: number,
    canvasW: number,
    canvasH: number,
    dt: number,
    snap: boolean,
  ): TargetEvaluation {
    const b = view.arena.bounds;
    const centerX = ((b.minX + b.maxX) * 0.5) * PPM;
    const centerY = ((b.minY + b.maxY) * 0.5) * PPM;
    const isPortrait = canvasH > canvasW;
    const vpScale = isPortrait ? canvasW / 1080 : canvasW / 1920;
    const fitWidthZoom = this.getFitWidthZoom(view, canvasW);

    // Winner Finale takes precedence once a winner is crowned so orb clears Winner Showcase + End-Card
    if (view.winner !== null && this.config.mode !== 'fullArena') {
      return {
        pose: this.computeWinnerTarget(
          view,
          centerX,
          centerY,
          fitWidthZoom,
          canvasW,
          canvasH,
          vpScale,
        ),
        isPureManual: false,
        hardCut: false,
        enteringFirstFromAuto: false,
      };
    }

    const kfs = this.keyframes;
    if (kfs.length === 0) {
      return {
        pose: this.computeAutoTarget(
          view,
          this.config.mode,
          this.config.baseZoom,
          canvasW,
          canvasH,
          dt,
          snap,
        ),
        isPureManual: false,
        hardCut: false,
        enteringFirstFromAuto: false,
      };
    }

    const first = kfs[0] as CameraKeyframe;
    const prevT = this.prevEvaluatedTimeSec;

    // Region 1: Before the first keyframe -> standard Auto-Director (or asymmetric ease-in if first is a Zoom Box segment)
    if (visualSimTime < first.timeSec) {
      const autoPose = this.computeAutoTarget(
        view,
        this.config.mode,
        this.config.baseZoom,
        canvasW,
        canvasH,
        dt,
        snap,
      );
      if (isZoomBoxSegment(first) && first.transition !== 'cut') {
        const leadIn = Math.min(ZOOM_BOX_EASE_IN_SEC, first.timeSec);
        const leadStart = first.timeSec - leadIn;
        if (leadIn > 1e-4 && visualSimTime >= leadStart) {
          const boxPose = this.resolveKeyframePose(first, view, fitWidthZoom, canvasW, canvasH, dt, snap);
          const rawU = clamp((visualSimTime - leadStart) / leadIn, 0, 1);
          const u = first.transition === 'linear' ? rawU : easeOutCubic01(rawU);
          const interpZoom = Math.max(0.05, autoPose.zoom + (boxPose.zoom - autoPose.zoom) * u);
          return {
            pose: {
              x: this.clampX(view, autoPose.x + (boxPose.x - autoPose.x) * u, interpZoom, canvasW),
              y: this.clampY(
                view,
                autoPose.y + (boxPose.y - autoPose.y) * u,
                interpZoom,
                canvasW,
                canvasH,
              ),
              zoom: interpZoom,
            },
            isPureManual: false,
            hardCut: false,
            enteringFirstFromAuto: false,
            isSegmentBlend: true,
          };
        }
      }
      return {
        pose: autoPose,
        isPureManual: false,
        hardCut: false,
        enteringFirstFromAuto: false,
      };
    }

    // Find active index i such that kfs[i].timeSec <= visualSimTime < kfs[i + 1].timeSec (or last)
    let activeIdx = 0;
    for (let i = 0; i < kfs.length; i++) {
      const kf = kfs[i] as CameraKeyframe;
      if (kf.timeSec <= visualSimTime + 1e-9) {
        activeIdx = i;
      } else {
        break;
      }
    }

    const curr = kfs[activeIdx] as CameraKeyframe;
    const next = activeIdx + 1 < kfs.length ? (kfs[activeIdx + 1] as CameraKeyframe) : null;

    // Detect if we just crossed any keyframe with `transition === 'cut'` on this tick (Guardrail #2)
    let crossedCut = false;
    if (!snap && visualSimTime >= prevT) {
      for (let i = activeIdx; i >= 0; i--) {
        const kf = kfs[i] as CameraKeyframe;
        if (kf.timeSec <= prevT) break;
        if (kf.timeSec <= visualSimTime + 1e-9 && kf.transition === 'cut') {
          crossedCut = true;
          break;
        }
      }
    }

    const enteringFirstFromAuto =
      !snap &&
      activeIdx === 0 &&
      first.timeSec > 0 &&
      prevT >= 0 &&
      prevT < first.timeSec &&
      first.transition !== 'cut';

    const poseA = this.resolveKeyframePose(curr, view, fitWidthZoom, canvasW, canvasH, dt, snap);

    // Zoom Box Segment path (`holdSec > 0`): rock-steady hold during [timeSec, tEnd],
    // then silky asymmetric zoom-out back to Auto-Director (and ease-in to next segment if present).
    if (isZoomBoxSegment(curr)) {
      const holdSec = curr.holdSec as number;
      const tEnd = curr.timeSec + holdSec;

      // Phase A: Holding inside the Zoom Box [curr.timeSec, tEnd]
      if (visualSimTime <= tEnd + 1e-9) {
        return {
          pose: poseA,
          isPureManual: true,
          hardCut: crossedCut,
          enteringFirstFromAuto: false,
        };
      }

      // Phase B: Past tEnd — compute smooth return to Auto-Director (and optional lead-in to next Zoom Box)
      const autoPose = this.computeAutoTarget(
        view,
        this.config.mode,
        this.config.baseZoom,
        canvasW,
        canvasH,
        dt,
        snap,
      );

      if (!next || next.transition === 'cut' || isZoomBoxSegment(next)) {
        const gapToNext = next ? Math.max(0, next.timeSec - tEnd) : Number.POSITIVE_INFINITY;
        const nextLeadIn =
          next && isZoomBoxSegment(next) && next.transition !== 'cut'
            ? Math.min(ZOOM_BOX_EASE_IN_SEC, gapToNext * 0.4)
            : 0;
        const releaseDur = Math.min(ZOOM_BOX_EASE_OUT_SEC, Math.max(0, gapToNext - nextLeadIn));

        // 1. Asymmetric Zoom-Out [tEnd, tEnd + releaseDur]
        if (releaseDur > 1e-4 && visualSimTime < tEnd + releaseDur) {
          const u = smoothstep01((visualSimTime - tEnd) / releaseDur);
          const interpZoom = Math.max(0.05, poseA.zoom + (autoPose.zoom - poseA.zoom) * u);
          return {
            pose: {
              x: this.clampX(view, poseA.x + (autoPose.x - poseA.x) * u, interpZoom, canvasW),
              y: this.clampY(
                view,
                poseA.y + (autoPose.y - poseA.y) * u,
                interpZoom,
                canvasW,
                canvasH,
              ),
              zoom: interpZoom,
            },
            isPureManual: false,
            hardCut: false,
            enteringFirstFromAuto: false,
            isSegmentBlend: true,
          };
        }

        // 2. Asymmetric Zoom-In into next Zoom Box [next.timeSec - nextLeadIn, next.timeSec)
        if (next && nextLeadIn > 1e-4 && visualSimTime >= next.timeSec - nextLeadIn) {
          const poseB = this.resolveKeyframePose(next, view, fitWidthZoom, canvasW, canvasH, dt, snap);
          const rawU = clamp((visualSimTime - (next.timeSec - nextLeadIn)) / nextLeadIn, 0, 1);
          const u = next.transition === 'linear' ? rawU : easeOutCubic01(rawU);
          const interpZoom = Math.max(0.05, autoPose.zoom + (poseB.zoom - autoPose.zoom) * u);
          return {
            pose: {
              x: this.clampX(view, autoPose.x + (poseB.x - autoPose.x) * u, interpZoom, canvasW),
              y: this.clampY(
                view,
                autoPose.y + (poseB.y - autoPose.y) * u,
                interpZoom,
                canvasW,
                canvasH,
              ),
              zoom: interpZoom,
            },
            isPureManual: false,
            hardCut: false,
            enteringFirstFromAuto: false,
            isSegmentBlend: true,
          };
        }

        // 3. Free Auto-Director window between zoom boxes (or after the final zoom box)
        return {
          pose: autoPose,
          isPureManual: false,
          hardCut: false,
          enteringFirstFromAuto: false,
        };
      }

      // Next keyframe is a traditional non-cut point keyframe: interpolate cleanly over [tEnd, next.timeSec]
      const poseB = this.resolveKeyframePose(next, view, fitWidthZoom, canvasW, canvasH, dt, snap);
      const span = next.timeSec - tEnd;
      const rawU = span <= 1e-4 ? 1 : clamp((visualSimTime - tEnd) / span, 0, 1);
      const u = next.transition === 'smooth' ? smoothstep01(rawU) : rawU;
      const interpZoom = Math.max(0.05, poseA.zoom + (poseB.zoom - poseA.zoom) * u);
      return {
        pose: {
          x: this.clampX(view, poseA.x + (poseB.x - poseA.x) * u, interpZoom, canvasW),
          y: this.clampY(view, poseA.y + (poseB.y - poseA.y) * u, interpZoom, canvasW, canvasH),
          zoom: interpZoom,
        },
        isPureManual: next.type === 'manual',
        hardCut: false,
        enteringFirstFromAuto: false,
      };
    }

    // Standard Point Keyframe path (100% bit-identical to original behavior when holdSec is omitted)
    // Region 3: After the last keyframe, OR next keyframe is a hard 'cut' (hold poseA until next.timeSec)
    if (!next || next.transition === 'cut') {
      return {
        pose: poseA,
        isPureManual: curr.type === 'manual',
        hardCut: crossedCut,
        enteringFirstFromAuto,
      };
    }

    // If curr is an 'auto' point keyframe and next is a Zoom Box segment, run Auto until next's lead-in
    if (curr.type === 'auto' && isZoomBoxSegment(next)) {
      const leadIn = Math.min(ZOOM_BOX_EASE_IN_SEC, Math.max(0, next.timeSec - curr.timeSec));
      if (leadIn > 1e-4 && visualSimTime >= next.timeSec - leadIn) {
        const poseB = this.resolveKeyframePose(next, view, fitWidthZoom, canvasW, canvasH, dt, snap);
        const rawU = clamp((visualSimTime - (next.timeSec - leadIn)) / leadIn, 0, 1);
        const u = next.transition === 'linear' ? rawU : easeOutCubic01(rawU);
        const interpZoom = Math.max(0.05, poseA.zoom + (poseB.zoom - poseA.zoom) * u);
        return {
          pose: {
            x: this.clampX(view, poseA.x + (poseB.x - poseA.x) * u, interpZoom, canvasW),
            y: this.clampY(view, poseA.y + (poseB.y - poseA.y) * u, interpZoom, canvasW, canvasH),
            zoom: interpZoom,
          },
          isPureManual: false,
          hardCut: false,
          enteringFirstFromAuto: false,
          isSegmentBlend: true,
        };
      }
      return {
        pose: poseA,
        isPureManual: false,
        hardCut: crossedCut,
        enteringFirstFromAuto,
      };
    }

    // Region 2: Between keyframe A (`curr`) and keyframe B (`next`) with 'smooth' or 'linear'
    const poseB = this.resolveKeyframePose(next, view, fitWidthZoom, canvasW, canvasH, dt, snap);
    const span = next.timeSec - curr.timeSec;
    // Guardrail #2: zero-span safety prevents NaN when timestamps are identical/near-identical
    const rawU = span <= 1e-4 ? 1 : clamp((visualSimTime - curr.timeSec) / span, 0, 1);
    const u = next.transition === 'smooth' ? smoothstep01(rawU) : rawU;

    const interpZoom = Math.max(0.05, poseA.zoom + (poseB.zoom - poseA.zoom) * u);
    const interpX = this.clampX(view, poseA.x + (poseB.x - poseA.x) * u, interpZoom, canvasW);
    const interpY = this.clampY(
      view,
      poseA.y + (poseB.y - poseA.y) * u,
      interpZoom,
      canvasW,
      canvasH,
    );

    return {
      pose: { x: interpX, y: interpY, zoom: interpZoom },
      isPureManual: curr.type === 'manual' && next.type === 'manual',
      hardCut: crossedCut,
      enteringFirstFromAuto,
    };
  }

  /**
   * Resolves a single keyframe pose:
   * - `manual` (Pinned Area): pure clamped `(worldX, worldY, zoomMultiplier * fitWidthZoom)`
   *   suppressing Intro Hook, Lava Tension, Milestone Pull-Back, and Slow-Mo Zoom Punch (Guardrail #1).
   * - `auto`: runs Auto-Director in `kf.autoMode ?? config.mode` scaled by `kf.zoomMultiplier`.
   */
  private resolveKeyframePose(
    kf: CameraKeyframe,
    view: SimulationView,
    fitWidthZoom: number,
    canvasW: number,
    canvasH: number,
    dt: number,
    snap: boolean,
  ): CameraPose {
    if (kf.type === 'manual') {
      const b = view.arena.bounds;
      const centerX = ((b.minX + b.maxX) * 0.5) * PPM;
      const centerY = ((b.minY + b.maxY) * 0.5) * PPM;
      const zoom = clamp(
        fitWidthZoom * kf.zoomMultiplier,
        0.05,
        fitWidthZoom * CAMERA_LIMITS.maxZoomHeadroom,
      );
      const wx = kf.worldX ?? centerX;
      const wy = kf.worldY ?? centerY;
      return {
        x: this.clampX(view, wx, zoom, canvasW),
        y: this.clampY(view, wy, zoom, canvasW, canvasH),
        zoom,
      };
    }

    return this.computeAutoTarget(
      view,
      kf.autoMode ?? this.config.mode,
      kf.zoomMultiplier,
      canvasW,
      canvasH,
      dt,
      snap,
    );
  }

  /**
   * Computes the natural tracking base zoom for horizontal corridor arenas (`orientation === 'horizontal'`).
   * Guardrail #4: in `9:16 Shorts`, frames an exciting ~12–16m press corridor window with full ceiling-to-floor
   * press visibility; in `16:9`, fits corridor height cleanly while panning smoothly left-to-right.
   */
  private getHorizontalTrackBaseZoom(
    view: SimulationView,
    canvasW: number,
    canvasH: number,
    vpScale: number,
  ): number {
    const b = view.arena.bounds;
    const arenaH = Math.max(1, (b.maxY - b.minY) * PPM);
    const isPortrait = canvasH > canvasW;
    if (isPortrait) {
      const targetWindowZoom = canvasW / (14.5 * PPM); // ~14.5m horizontal window
      const safeH = Math.max(240, canvasH - 460 * vpScale);
      const fitH = safeH / (arenaH + 40);
      const minZoom = Math.min(canvasW / (16.5 * PPM), Math.max(0.15, fitH));
      return clamp(Math.min(targetWindowZoom, fitH), minZoom, canvasW / (12.0 * PPM));
    }
    const safeH = Math.max(240, canvasH - 96 * vpScale);
    const fitH = safeH / (arenaH + 80);
    return clamp(fitH, 0.15, 1.6);
  }

  private computeAutoTarget(
    view: SimulationView,
    mode: CameraMode,
    zoomMultiplier: number,
    canvasW: number,
    canvasH: number,
    dt: number,
    snap: boolean,
  ): CameraPose {
    const b = view.arena.bounds;
    const arenaH = (b.maxY - b.minY) * PPM;
    const centerX = ((b.minX + b.maxX) * 0.5) * PPM;
    const centerY = ((b.minY + b.maxY) * 0.5) * PPM;
    const isPortrait = canvasH > canvasW;
    const isHorizontal = view.arena.orientation === 'horizontal';
    const vpScale = isPortrait ? canvasW / 1080 : canvasW / 1920;
    const fitWidthZoom = this.getFitWidthZoom(view, canvasW);
    const horizBaseZoom = isHorizontal
      ? this.getHorizontalTrackBaseZoom(view, canvasW, canvasH, vpScale)
      : fitWidthZoom;
    const refZoom = isHorizontal ? Math.max(fitWidthZoom, horizBaseZoom) : fitWidthZoom;
    const maxZoom = refZoom * CAMERA_LIMITS.maxZoomHeadroom;
    const safeMul = clamp(zoomMultiplier, CAMERA_LIMITS.keyframeZoom.min, CAMERA_LIMITS.maxZoomHeadroom);

    if (mode === 'fullArena') {
      const safeH = canvasH - (isPortrait ? 460 * vpScale : 96 * vpScale);
      const fitHeightZoom = Math.max(0.05, safeH / (arenaH + TOP_MARGIN_PX + BOTTOM_MARGIN_PX));
      const baseZoom = Math.min(fitWidthZoom, fitHeightZoom);
      const zoom = clamp(baseZoom * safeMul, 0.05, maxZoom);
      if (safeMul <= 1.0) {
        return { x: centerX, y: centerY, zoom };
      }
      return {
        x: this.clampX(view, centerX, zoom, canvasW),
        y: this.clampY(view, centerY, zoom, canvasW, canvasH),
        zoom,
      };
    }

    const ranking = view.getRanking();

    // Winner Finale (Smart Auto-Director & tracking modes when winner is crowned)
    if (view.winner !== null) {
      return this.computeWinnerTarget(
        view,
        centerX,
        centerY,
        isHorizontal ? horizBaseZoom : fitWidthZoom,
        canvasW,
        canvasH,
        vpScale,
      );
    }

    if (ranking.length === 0) {
      const zoom = clamp(refZoom * safeMul, 0.05, maxZoom);
      return {
        x: this.clampX(view, centerX, zoom, canvasW),
        y: this.clampY(view, centerY, zoom, canvasW, canvasH),
        zoom,
      };
    }

    // Update anti-whip leader hysteresis state deterministically
    const stableLeader = this.resolveStableLeader(view, ranking, dt, snap);

    if (mode === 'followLeader') {
      if (!stableLeader) {
        const zoom = clamp(refZoom * safeMul, 0.05, maxZoom);
        return {
          x: this.clampX(view, centerX, zoom, canvasW),
          y: this.clampY(view, centerY, zoom, canvasW, canvasH),
          zoom,
        };
      }
      if (isHorizontal) {
        const lookX = clamp(stableLeader.vx * PPM * 0.42, -70, 210);
        let targetX = stableLeader.x * PPM + lookX;
        let targetY = stableLeader.y * PPM * 0.25 + centerY * 0.75;
        let zoom = isPortrait
          ? clamp(
              horizBaseZoom * 1.08,
              Math.min(canvasW / (16.0 * PPM), horizBaseZoom),
              canvasW / (12.0 * PPM),
            )
          : horizBaseZoom * 1.16;
        const tensioned = this.applyLavaTension(
          view,
          targetX,
          targetY,
          stableLeader.x * PPM,
          stableLeader.x * PPM,
          stableLeader.y * PPM,
          stableLeader.y * PPM,
          zoom,
          horizBaseZoom,
          canvasW,
          canvasH,
          vpScale,
        );
        targetX = tensioned.x;
        targetY = tensioned.y;
        zoom = tensioned.zoom;
        zoom = this.applyDynamicZoomModifiers(zoom, false);
        zoom = clamp(zoom * safeMul, 0.05, maxZoom);
        targetX = this.clampX(view, targetX, zoom, canvasW);
        targetY = this.clampY(view, targetY, zoom, canvasW, canvasH);
        return { x: targetX, y: targetY, zoom };
      }

      const lookX = clamp(stableLeader.vx * PPM * 0.22, -75, 75);
      const lookY = clamp(stableLeader.vy * PPM * 0.34, -65, 145);
      let targetX = stableLeader.x * PPM + lookX;
      let targetY = stableLeader.y * PPM + lookY;
      let zoom = fitWidthZoom * 1.44;

      const tensioned = this.applyLavaTension(
        view,
        targetX,
        targetY,
        stableLeader.x * PPM,
        stableLeader.x * PPM,
        stableLeader.y * PPM,
        stableLeader.y * PPM,
        zoom,
        fitWidthZoom,
        canvasW,
        canvasH,
        vpScale,
      );
      targetX = tensioned.x;
      targetY = tensioned.y;
      zoom = tensioned.zoom;
      zoom = this.applyDynamicZoomModifiers(zoom, false);
      zoom = clamp(zoom * safeMul, 0.05, maxZoom);

      targetX = this.clampX(view, targetX, zoom, canvasW);
      targetY = this.clampY(view, targetY, zoom, canvasW, canvasH);
      return { x: targetX, y: targetY, zoom };
    }

    // Collect alive entities in ranked order
    const aliveEntities: EntityRecord[] = [];
    for (const id of ranking) {
      const e = view.entities[id];
      if (e?.alive) aliveEntities.push(e);
    }
    if (aliveEntities.length === 0) {
      const zoom = clamp(refZoom * safeMul, 0.05, maxZoom);
      return {
        x: this.clampX(view, centerX, zoom, canvasW),
        y: this.clampY(view, centerY, zoom, canvasW, canvasH),
        zoom,
      };
    }

    // Showdown Multi-Target Framing (Smart Auto-Director, 2..5 remaining finalists)
    if (mode === 'smartDirector' && aliveEntities.length <= 5) {
      return this.computeShowdownTarget(
        view,
        aliveEntities,
        centerX,
        centerY,
        isHorizontal ? horizBaseZoom : fitWidthZoom,
        safeMul,
        canvasW,
        canvasH,
        vpScale,
      );
    }

    // Dense Lead Cluster framing (used by `leadCluster` and `smartDirector` Intro + Mid-Race)
    const poolSize = Math.min(
      aliveEntities.length,
      Math.max(3, Math.ceil(aliveEntities.length * 0.65)),
    );
    const pool = aliveEntities
      .slice(0, poolSize)
      .sort((a, b2) => (isHorizontal ? a.x - b2.x : a.y - b2.y));
    const k = Math.min(pool.length, Math.max(3, Math.ceil(pool.length * 0.35)));

    let bestStart = 0;
    let bestSpan = Number.POSITIVE_INFINITY;
    for (let i = 0; i <= pool.length - k; i++) {
      const first = pool[i] as EntityRecord;
      const last = pool[i + k - 1] as EntityRecord;
      const span = isHorizontal ? last.x - first.x : last.y - first.y;
      if (span < bestSpan) {
        bestSpan = span;
        bestStart = i;
      }
    }

    let sumX = 0;
    let sumY = 0;
    let sumVx = 0;
    let sumVy = 0;
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (let i = bestStart; i < bestStart + k; i++) {
      const e = pool[i] as EntityRecord;
      const ex = e.x * PPM;
      const ey = e.y * PPM;
      sumX += ex;
      sumY += ey;
      sumVx += e.vx;
      sumVy += e.vy;
      if (ex < minX) minX = ex;
      if (ex > maxX) maxX = ex;
      if (ey < minY) minY = ey;
      if (ey > maxY) maxY = ey;
    }

    const clusterX = sumX / k;
    const clusterY = sumY / k;
    const avgVx = sumVx / k;
    const avgVy = sumVy / k;

    const isSmart = mode === 'smartDirector';
    const introEase = isSmart ? smoothstep01(view.simTime / INTRO_HOOK_DURATION_SEC) : 1;
    const lookFactor = isSmart ? introEase : 0.75;

    if (isHorizontal) {
      // Horizontal corridor tracking: pan smoothly left-to-right with upcoming press look-ahead
      const lookAheadX = clamp(avgVx * PPM * 0.46, -65, 220) * lookFactor;
      const horizontalSpanPx = Math.max(340, maxX - minX + 360);
      const minHZoom = isPortrait ? canvasW / (16.0 * PPM) : horizBaseZoom * 0.94;
      const maxHZoom = isPortrait ? canvasW / (12.0 * PPM) : horizBaseZoom * 1.18;
      const packZoom = clamp(canvasW / horizontalSpanPx, minHZoom, maxHZoom);
      const introZoom = isPortrait ? minHZoom : horizBaseZoom * 0.92;
      let desiredZoom = isSmart ? introZoom + (packZoom - introZoom) * introEase : packZoom;

      // Bias cleanly toward stable leader so camera leads the pack into upcoming presses
      const leaderBiasX =
        stableLeader ? (stableLeader.x * PPM - clusterX) * (isSmart ? 0.36 : 0.25) : 0;
      let targetX = clusterX + leaderBiasX + lookAheadX;
      let targetY = clusterY * 0.22 + centerY * 0.78;

      const tensioned = this.applyLavaTension(
        view,
        targetX,
        targetY,
        minX,
        maxX,
        minY,
        maxY,
        desiredZoom,
        horizBaseZoom,
        canvasW,
        canvasH,
        vpScale,
      );
      targetX = tensioned.x;
      targetY = tensioned.y;
      desiredZoom = tensioned.zoom;
      desiredZoom = this.applyDynamicZoomModifiers(desiredZoom, isSmart);
      desiredZoom = clamp(desiredZoom * safeMul, 0.05, maxZoom);

      return {
        x: this.clampX(view, targetX, desiredZoom, canvasW),
        y: this.clampY(view, targetY, desiredZoom, canvasW, canvasH),
        zoom: desiredZoom,
      };
    }

    // Velocity Look-Ahead keeps upcoming spinners, splitters & gates visible ahead of the falling pack
    const lookAheadX = clamp(avgVx * PPM * 0.26, -85, 85) * lookFactor;
    const lookAheadY = clamp(avgVy * PPM * 0.4, -75, 175) * lookFactor;

    const verticalSpanPx = Math.max(320, maxY - minY + 340);
    const safeVerticalH = isPortrait ? canvasH * 0.66 : canvasH * 0.88;
    const packZoom = clamp(safeVerticalH / verticalSpanPx, fitWidthZoom, fitWidthZoom * 1.34);

    // Intro Hook (00:00–00:04): start wider (0.86x) to showcase full 250–500 orb drop, then tighten
    let desiredZoom = isSmart
      ? fitWidthZoom * 0.86 + (packZoom - fitWidthZoom * 0.86) * introEase
      : packZoom;

    // Blend subtle anchor toward stable leader (hysteresis-smoothed) during mid-race
    const leaderBiasX =
      isSmart && stableLeader ? (stableLeader.x * PPM - clusterX) * 0.14 * introEase : 0;
    const targetX0 = (clusterX + leaderBiasX + lookAheadX) * 0.4 + centerX * 0.6;
    let targetX = targetX0;
    let targetY = clusterY + lookAheadY;

    const tensioned = this.applyLavaTension(
      view,
      targetX,
      targetY,
      minX,
      maxX,
      minY,
      maxY,
      desiredZoom,
      fitWidthZoom,
      canvasW,
      canvasH,
      vpScale,
    );
    targetX = tensioned.x;
    targetY = tensioned.y;
    desiredZoom = tensioned.zoom;
    desiredZoom = this.applyDynamicZoomModifiers(desiredZoom, isSmart);
    desiredZoom = clamp(desiredZoom * safeMul, 0.05, maxZoom);

    return {
      x: this.clampX(view, targetX, desiredZoom, canvasW),
      y: this.clampY(view, targetY, desiredZoom, canvasW, canvasH),
      zoom: desiredZoom,
    };
  }

  /**
   * Showdown Multi-Target Framing (`2 <= aliveCount <= 5`):
   * Frames a padded dynamic bounding box around contiguous finalists so photo finishes
   * never crop #2/#3 out of view while ignoring lone stuck stragglers far behind.
   */
  private computeShowdownTarget(
    view: SimulationView,
    finalists: readonly EntityRecord[],
    centerX: number,
    centerY: number,
    baseZoom: number,
    zoomMultiplier: number,
    canvasW: number,
    canvasH: number,
    vpScale: number,
  ): CameraPose {
    const isPortrait = canvasH > canvasW;
    const isHorizontal = view.arena.orientation === 'horizontal';
    const lead = finalists[0] as EntityRecord;

    const contenders: EntityRecord[] = [lead];
    for (let i = 1; i < finalists.length; i++) {
      const f = finalists[i] as EntityRecord;
      const delta = isHorizontal ? Math.abs(f.x - lead.x) : Math.abs(f.y - lead.y);
      if (delta <= SHOWDOWN_CONTENDER_SPAN_M) {
        contenders.push(f);
      }
    }
    // Always try to include at least the closest challenger if within 34m
    if (contenders.length === 1 && finalists.length > 1) {
      let nearest = finalists[1] as EntityRecord;
      let nearestDist = isHorizontal ? Math.abs(nearest.x - lead.x) : Math.abs(nearest.y - lead.y);
      for (let i = 2; i < finalists.length; i++) {
        const f = finalists[i] as EntityRecord;
        const d = isHorizontal ? Math.abs(f.x - lead.x) : Math.abs(f.y - lead.y);
        if (d < nearestDist) {
          nearestDist = d;
          nearest = f;
        }
      }
      if (nearestDist <= 34) contenders.push(nearest);
    }

    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    let sumVx = 0;
    let sumVy = 0;

    for (const c of contenders) {
      const cx = c.x * PPM;
      const cy = c.y * PPM;
      if (cx < minX) minX = cx;
      if (cx > maxX) maxX = cx;
      if (cy < minY) minY = cy;
      if (cy > maxY) maxY = cy;
      sumVx += c.vx;
      sumVy += c.vy;
    }

    const n = contenders.length;
    const spanX = Math.max(200, maxX - minX + 260);
    const spanY = Math.max(240, maxY - minY + 320);
    const safeH = isPortrait ? canvasH * 0.62 : canvasH * 0.78;
    const zoomX = canvasW / spanX;
    const zoomY = safeH / spanY;
    const minShowZoom =
      isHorizontal && isPortrait
        ? Math.min(canvasW / (16.0 * PPM), baseZoom * 0.9)
        : baseZoom * 0.9;
    const maxShowZoom = isHorizontal
      ? isPortrait
        ? canvasW / (12.0 * PPM)
        : baseZoom * 1.24
      : baseZoom * 1.46;
    let desiredZoom = clamp(Math.min(zoomX, zoomY), minShowZoom, maxShowZoom);

    const lookX = isHorizontal
      ? clamp((sumVx / n) * PPM * 0.35, -60, 175)
      : clamp((sumVx / n) * PPM * 0.2, -65, 65);
    const lookY = clamp((sumVy / n) * PPM * 0.3, -60, 120);
    const boxCenterX = (minX + maxX) * 0.5 + lookX;
    const boxCenterY = (minY + maxY) * 0.5 + lookY;

    let targetX = isHorizontal ? boxCenterX : boxCenterX * 0.65 + centerX * 0.35;
    let targetY = isHorizontal ? boxCenterY * 0.25 + centerY * 0.75 : boxCenterY;

    const tensioned = this.applyLavaTension(
      view,
      targetX,
      targetY,
      minX,
      maxX,
      minY,
      maxY,
      desiredZoom,
      baseZoom,
      canvasW,
      canvasH,
      vpScale,
    );
    targetX = tensioned.x;
    targetY = tensioned.y;
    desiredZoom = tensioned.zoom;
    desiredZoom = this.applyDynamicZoomModifiers(desiredZoom, true);
    desiredZoom = clamp(
      desiredZoom * zoomMultiplier,
      0.05,
      baseZoom * CAMERA_LIMITS.maxZoomHeadroom,
    );

    return {
      x: this.clampX(view, targetX, desiredZoom, canvasW),
      y: this.clampY(view, targetY, desiredZoom, canvasW, canvasH),
      zoom: desiredZoom,
    };
  }

  /**
   * Winner Finale Framing (Guardrail #2):
   * Zooms smoothly onto the winning orb while offsetting camera Y relative to viewport scale `s`
   * so the winner orb stays clearly visible above (or cleanly below when clamped) the centered
   * Winner Showcase Overlay + Custom End-Card in both 16:9 and 9:16 Shorts.
   */
  private computeWinnerTarget(
    view: SimulationView,
    centerX: number,
    centerY: number,
    fitWidthZoom: number,
    canvasW: number,
    canvasH: number,
    vpScale: number,
  ): CameraPose {
    const w = view.winner;
    const orb = w ? view.entities[w.id] : undefined;
    if (!orb) {
      return {
        x: centerX,
        y: this.clampY(view, centerY, fitWidthZoom, canvasW, canvasH),
        zoom: fitWidthZoom,
      };
    }

    const isHorizontal = view.arena.orientation === 'horizontal';
    const isPortrait = canvasH > canvasW;
    const zoom = isHorizontal
      ? fitWidthZoom * (isPortrait ? 1.06 : 1.18)
      : fitWidthZoom * 1.36;
    const orbX = orb.x * PPM;
    const orbY = orb.y * PPM;
    const opticalCenterY = this.getOpticalCenterY(canvasW, canvasH);

    // Winner Showcase + Custom End-Card spans roughly [cardCenterY - 190*s .. cardCenterY + 190*s]
    const cardCenterY = canvasH * 0.46;
    const cardHalfH = 190 * vpScale;
    const cardTop = cardCenterY - cardHalfH;
    const cardBottom = cardCenterY + cardHalfH;
    const clearance = 64 * vpScale;

    // Candidate A: frame winning orb clearly ABOVE the Winner Card
    const aboveScreenY = cardTop - clearance;
    const camYAbove = this.clampY(
      view,
      orbY + (opticalCenterY - aboveScreenY) / zoom,
      zoom,
      canvasW,
      canvasH,
    );
    const screenYAbove = (orbY - camYAbove) * zoom + opticalCenterY;

    // Candidate B: frame winning orb clearly BELOW the Winner Card
    const belowScreenY = cardBottom + clearance;
    const camYBelow = this.clampY(
      view,
      orbY + (opticalCenterY - belowScreenY) / zoom,
      zoom,
      canvasW,
      canvasH,
    );
    const screenYBelow = (orbY - camYBelow) * zoom + opticalCenterY;

    let chosenCamY: number;
    if (screenYAbove <= cardTop - 28 * vpScale) {
      chosenCamY = camYAbove;
    } else if (screenYBelow >= cardBottom + 28 * vpScale) {
      chosenCamY = camYBelow;
    } else {
      chosenCamY =
        Math.abs(screenYAbove - cardCenterY) >= Math.abs(screenYBelow - cardCenterY)
          ? camYAbove
          : camYBelow;
    }

    return {
      x: this.clampX(view, orbX, zoom, canvasW),
      y: chosenCamY,
      zoom,
    };
  }

  /**
   * Hazard-Aware Tension Framing (Guardrail #1 — all 4 lava sweep directions):
   * - `'bottom'`: keeps rising lava crest framed in the bottom ~15–20% of the safe viewport.
   * - `'top'`: keeps descending top lava front framed in the upper safe band.
   * - `'left'` / `'right'`: pulls horizontal pan gently toward an approaching molten magma wall
   *   and widens zoom slightly so both racing orbs and the chasing lava wall stay in frame.
   */
  private applyLavaTension(
    view: SimulationView,
    targetX: number,
    targetY: number,
    focusLeftPx: number,
    focusRightPx: number,
    focusTopPx: number,
    focusBottomPx: number,
    zoom: number,
    fitWidthZoom: number,
    canvasW: number,
    canvasH: number,
    vpScale: number,
  ): { readonly x: number; readonly y: number; readonly zoom: number } {
    const h = view.hazards;
    const lavaFront = h.lavaFront ?? h.lavaY;
    if (!h.lavaActive || lavaFront === null) return { x: targetX, y: targetY, zoom };

    const dir = h.lavaDirection;
    const isPortrait = canvasH > canvasW;

    if (dir === 'bottom') {
      const focusBottomM = focusBottomPx / PPM;
      const lavaDistM = lavaFront - focusBottomM;
      if (lavaDistM < -4 || lavaDistM >= LAVA_TENSION_RANGE_M) {
        return { x: targetX, y: targetY, zoom };
      }

      const tension = smoothstep01(1 - Math.max(0, lavaDistM) / LAVA_TENSION_RANGE_M);
      const opticalCenterY = this.getOpticalCenterY(canvasW, canvasH);
      const topKeepPx = isPortrait ? 190 * vpScale : 96 * vpScale;
      const lavaScreenTargetY = isPortrait ? canvasH - 360 * vpScale : canvasH * 0.85;
      const lavaWorldPx = lavaFront * PPM;

      const neededSpanPx = Math.max(240, lavaWorldPx - focusTopPx);
      const fitBothZoom = (lavaScreenTargetY - topKeepPx) / neededSpanPx;
      const minTensionZoom = fitWidthZoom * 0.68;
      const desiredTensionZoom = Math.max(minTensionZoom, Math.min(zoom * 0.88, fitBothZoom));
      const widenedZoom = zoom + (desiredTensionZoom - zoom) * tension;

      const camYForLava = lavaWorldPx - (lavaScreenTargetY - opticalCenterY) / widenedZoom;
      const maxCamYForTop = focusTopPx + (opticalCenterY - topKeepPx) / widenedZoom;
      const safeCamYForLava = Math.min(camYForLava, maxCamYForTop);

      const yPull = clamp(tension * 1.15, 0, 0.92);
      const nextY =
        safeCamYForLava > targetY ? targetY + (safeCamYForLava - targetY) * yPull : targetY;
      return { x: targetX, y: nextY, zoom: widenedZoom };
    }

    if (dir === 'top') {
      const focusTopM = focusTopPx / PPM;
      const lavaDistM = focusTopM - lavaFront;
      if (lavaDistM < -4 || lavaDistM >= LAVA_TENSION_RANGE_M) {
        return { x: targetX, y: targetY, zoom };
      }
      const tension = smoothstep01(1 - Math.max(0, lavaDistM) / LAVA_TENSION_RANGE_M);
      const opticalCenterY = this.getOpticalCenterY(canvasW, canvasH);
      const lavaScreenTargetY = isPortrait ? 200 * vpScale : canvasH * 0.16;
      const bottomKeepPx = isPortrait ? canvasH - 340 * vpScale : canvasH * 0.86;
      const lavaWorldPx = lavaFront * PPM;

      const neededSpanPx = Math.max(240, focusBottomPx - lavaWorldPx);
      const fitBothZoom = (bottomKeepPx - lavaScreenTargetY) / neededSpanPx;
      const minTensionZoom = fitWidthZoom * 0.68;
      const desiredTensionZoom = Math.max(minTensionZoom, Math.min(zoom * 0.88, fitBothZoom));
      const widenedZoom = zoom + (desiredTensionZoom - zoom) * tension;

      const camYForLava = lavaWorldPx + (opticalCenterY - lavaScreenTargetY) / widenedZoom;
      const yPull = clamp(tension * 0.9, 0, 0.85);
      const nextY =
        camYForLava < targetY ? targetY + (camYForLava - targetY) * yPull : targetY;
      return { x: targetX, y: nextY, zoom: widenedZoom };
    }

    // Horizontal lava sweeps ('left' -> right, or 'right' -> left)
    const isLeft = dir === 'left';
    const focusEdgeM = (isLeft ? focusLeftPx : focusRightPx) / PPM;
    const lavaDistM = isLeft ? focusEdgeM - lavaFront : lavaFront - focusEdgeM;
    if (lavaDistM < -4 || lavaDistM >= LAVA_TENSION_RANGE_M) {
      return { x: targetX, y: targetY, zoom };
    }
    const tension = smoothstep01(1 - Math.max(0, lavaDistM) / LAVA_TENSION_RANGE_M);
    const lavaWorldPx = lavaFront * PPM;
    const edgeScreenX = isLeft ? canvasW * 0.16 : canvasW * 0.84;
    const keepOppositeX = isLeft ? canvasW * 0.82 : canvasW * 0.18;
    const neededSpanPx = Math.max(
      240,
      isLeft ? focusRightPx - lavaWorldPx : lavaWorldPx - focusLeftPx,
    );
    const fitBothZoom = Math.abs(keepOppositeX - edgeScreenX) / neededSpanPx;
    const minTensionZoom = fitWidthZoom * 0.76;
    const desiredTensionZoom = Math.max(minTensionZoom, Math.min(zoom * 0.9, fitBothZoom));
    const widenedZoom = zoom + (desiredTensionZoom - zoom) * tension;

    const camXForLava = lavaWorldPx + (canvasW * 0.5 - edgeScreenX) / widenedZoom;
    const xPull = clamp(tension * 0.75, 0, 0.75);
    const pullMatchesDir = isLeft ? camXForLava < targetX : camXForLava > targetX;
    const nextX = pullMatchesDir ? targetX + (camXForLava - targetX) * xPull : targetX;
    return { x: nextX, y: targetY, zoom: widenedZoom };
  }

  /**
   * Applies Slow-Mo Zoom Punch (+14%) or Milestone Beat Pull-Back (-12% bell curve).
   * Guardrail #1: Slow-Mo Zoom Punch takes strict priority whenever `isSlowMoActive` is true.
   */
  private applyDynamicZoomModifiers(zoom: number, allowMilestonePullback: boolean): number {
    if (this.isSlowMoActive) {
      return zoom * SLOW_MO_ZOOM_PUNCH;
    }
    if (allowMilestonePullback && this.milestonePullbackFrames > 0) {
      const progress = 1 - this.milestonePullbackFrames / MILESTONE_PULLBACK_FRAMES;
      const pullbackMul = 1 - MILESTONE_PULLBACK_DEPTH * Math.sin(Math.PI * progress);
      return zoom * pullbackMul;
    }
    return zoom;
  }

  /**
   * Anti-Whip Leader Hysteresis:
   * Prevents ping-pong camera snapping when #1 and #2 trade leads by centimeters.
   * Requires both > 1.5m lead margin and >= 0.75s deterministic dwell (or > 4.5m runaway margin),
   * bypassed immediately if the currently tracked orb is eliminated.
   */
  private resolveStableLeader(
    view: SimulationView,
    ranking: readonly number[],
    dt: number,
    snap: boolean,
  ): EntityRecord | undefined {
    const topId = ranking[0];
    if (topId === undefined) {
      this.lockedLeaderId = null;
      this.candidateLeaderId = null;
      this.candidateDwellSec = 0;
      return undefined;
    }

    const topEntity = view.entities[topId];
    if (!topEntity?.alive) return undefined;

    if (snap || this.lockedLeaderId === null) {
      this.lockedLeaderId = topId;
      this.candidateLeaderId = null;
      this.candidateDwellSec = 0;
      return topEntity;
    }

    const lockedEntity = view.entities[this.lockedLeaderId];
    if (!lockedEntity?.alive) {
      // Immediate switch when tracked leader is eliminated
      this.lockedLeaderId = topId;
      this.candidateLeaderId = null;
      this.candidateDwellSec = 0;
      return topEntity;
    }

    if (topId === this.lockedLeaderId) {
      this.candidateLeaderId = null;
      this.candidateDwellSec = 0;
      return lockedEntity;
    }

    const marginM = Math.max(0, topEntity.progressScore - lockedEntity.progressScore);
    if (marginM >= LEADER_HYSTERESIS_OVERWHELM_M) {
      this.lockedLeaderId = topId;
      this.candidateLeaderId = null;
      this.candidateDwellSec = 0;
      return topEntity;
    }

    if (marginM > LEADER_HYSTERESIS_MARGIN_M) {
      if (this.candidateLeaderId === topId) {
        this.candidateDwellSec += dt;
      } else {
        this.candidateLeaderId = topId;
        this.candidateDwellSec = dt;
      }
      if (this.candidateDwellSec >= LEADER_HYSTERESIS_DWELL_SEC) {
        this.lockedLeaderId = topId;
        this.candidateLeaderId = null;
        this.candidateDwellSec = 0;
        return topEntity;
      }
    } else {
      this.candidateLeaderId = null;
      this.candidateDwellSec = 0;
    }

    return lockedEntity;
  }

  /**
   * Horizontal arena bounds clamp.
   * Guardrail #3: centers cleanly on arena midpoint whenever visible span >= arena span + margins.
   */
  private clampX(view: SimulationView, x: number, zoom: number, canvasW: number): number {
    const b = view.arena.bounds;
    const arenaMinX = b.minX * PPM - SIDE_MARGIN_PX;
    const arenaMaxX = b.maxX * PPM + SIDE_MARGIN_PX;
    const halfVisible = canvasW / zoom / 2;
    const minCamX = arenaMinX + halfVisible;
    const maxCamX = arenaMaxX - halfVisible;
    if (minCamX >= maxCamX) return (arenaMinX + arenaMaxX) * 0.5;
    return clamp(x, minCamX, maxCamX);
  }

  /**
   * Vertical arena bounds clamp aware of `9:16` asymmetric optical center bias.
   * Guardrail #3: centers cleanly on arena midpoint whenever visible span >= arena span + margins.
   */
  private clampY(
    view: SimulationView,
    y: number,
    zoom: number,
    canvasW: number,
    canvasH: number,
  ): number {
    const b = view.arena.bounds;
    const arenaMinY = b.minY * PPM - TOP_MARGIN_PX;
    const arenaMaxY = b.maxY * PPM + BOTTOM_MARGIN_PX;
    const opticalCenterY = this.getOpticalCenterY(canvasW, canvasH);
    const topHalfVisible = opticalCenterY / zoom;
    const bottomHalfVisible = (canvasH - opticalCenterY) / zoom;
    const minCamY = arenaMinY + topHalfVisible;
    const maxCamY = arenaMaxY - bottomHalfVisible;
    if (minCamY >= maxCamY) return (arenaMinY + arenaMaxY) * 0.5;
    return clamp(y, minCamY, maxCamY);
  }
}
