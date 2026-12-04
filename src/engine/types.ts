/**
 * Canonical domain contracts (docs/ARCHITECTURE.md §3).
 * Pure type module — no runtime imports.
 */
import type RAPIER from '@dimforge/rapier2d-compat';
import type { StageBlueprint } from '../obstacles/StageBlueprint';
import type { PRNG } from './PRNG';
import type { EventBus } from './EventBus';

export type RapierModule = typeof RAPIER;
export type RapierWorld = InstanceType<RapierModule['World']>;

export type AppendageType = 'legged' | 'miniWheel' | 'wings';
export type CameraMode = 'smartDirector' | 'leadCluster' | 'followLeader' | 'fullArena';
export type FollowWeightKey = 'low' | 'medium' | 'high' | 'locked';
export type SpeedMultiplier = 1 | 2 | 4 | 8 | 'MAX';
export type ExportProfileId = '1080p-16:9' | '4k-16:9' | 'shorts-9:16';
export type AspectRatio = '16:9' | '9:16';
export type ObstaclePresetId =
  | 'abyssal-plunge'
  | 'spinner-gauntlet'
  | 'pinball-drop'
  | 'hydraulic-crusher'
  | 'gravity-chamber';
export type RuleId =
  | 'rising-lava'
  | 'infection'
  | 'size-growth'
  | 'sudden-death-gate'
  | 'blackHole'
  | 'gravityFlip'
  | 'laserSweeper'
  | 'sawblades'
  | 'windZones'
  | 'closingWalls';
export type SawbladeState = 'inactive' | 'deploying' | 'active';
export type SawbladeOrientationCode = 0 | 1 | 2;
export type SawbladeOrientationSetting = 'auto' | 'horizontal' | 'vertical';
export type WindDirectionCode = 0 | 1 | 2 | 3 | 4;
export type WindDirectionSetting = 'auto' | 'up' | 'left' | 'right' | 'down';
export type ClosingWallAxisCode = 0 | 1 | 2 | 3;
export type ClosingWallAxisSetting = 'auto' | 'horizontal' | 'vertical' | 'both';
export type ClosingWallModeCode = 0 | 1;
export type ClosingWallMode = 'crush' | 'spiked';
export type ClosingWallState = 'inactive' | 'warning' | 'closing' | 'holding';

export interface ClosingWallsRuleParams {
  onsetTime: number; // 0–120 s
  closeSpeedPx: number; // 10–120 world px/s
  minGapRatio: number; // 0.0–0.5 fraction of arena span left open at full closure
  axis: ClosingWallAxisCode; // 0 = auto, 1 = horizontal, 2 = vertical, 3 = both
  mode: ClosingWallModeCode; // 0 = crush, 1 = spiked
}

export interface WindZonesRuleParams {
  count: number; // 1–6
  onsetTime: number; // 0–120 s
  strength: number; // 8–34 m/s²
  direction: WindDirectionCode; // 0 = auto, 1 = up, 2 = left, 3 = right, 4 = down
  pulseSec: number; // 0 = steady continuous, > 0 = cyclic gusting period (0–12 s)
  jetSpan: number; // 0.25–0.75 fraction of arena cross-span
}

export interface SawbladesRuleParams {
  count: number; // 1–6
  onsetTime: number; // 0–120 s
  radiusPx: number; // 20–52 world px
  patrolSpeed: number; // 0–4.0 rad/s (0 = stationary spinning sawblade)
  railSpan: number; // 0.0–0.8 fraction of available cross-corridor width/height
  orientation: SawbladeOrientationCode; // 0 = auto, 1 = horizontal, 2 = vertical
}
export type BlackHoleMode = 'slingshot' | 'eventHorizon';
export type GravityFlipPhase = 'normal' | 'warning' | 'flipped';
export type GravityShiftDirection = 'up' | 'left' | 'right';
export type LaserSweeperPhase = 'idle' | 'charging' | 'firing';
export type LaserSweeperMode = 'eliminate' | 'deflect';
export type LaserMountWall = 'left' | 'right' | 'top' | 'bottom';
export type LaserMountSetting = 'auto' | LaserMountWall;
export type LavaDirection = 'bottom' | 'left' | 'right' | 'top';
export type LavaDirectionSetting = 'auto' | LavaDirection;

export interface LaserSweeperRuleParams {
  onsetTime: number; // 0–120 s
  intervalSec: number; // 5–30 s
  chargeSec: number; // 0.8–3.0 s
  sweepDurationSec: number; // 1.5–8.0 s (clamped so chargeSec + sweepDurationSec <= intervalSec - 1.0)
  beamWidth: number; // 6–24 world px
  mode: LaserSweeperMode;
  dualEmitter: boolean;
  mountWall: LaserMountSetting; // 'auto' | 'left' | 'right' | 'top' | 'bottom'
  anchorPos: number; // 0 = auto-track active orb band, 0.1–0.9 = fixed normalized wall anchor
}

/** World-meter ray geometry for a single laser beam (clipped cleanly to arena.bounds). */
export interface LaserBeamState {
  readonly originX: number;
  readonly originY: number;
  readonly endX: number;
  readonly endY: number;
  readonly angle: number;
}

/** Read-only Industrial Laser Sweeper state consumed by renderer, HUD, and ScrubCache. */
export interface LaserSweeperViewState {
  readonly active: boolean;
  readonly phase: LaserSweeperPhase;
  readonly phaseProgress: number; // 0..1 within current phase
  readonly mode: LaserSweeperMode;
  readonly beamHalfWidth: number; // world meters
  readonly beams: readonly LaserBeamState[];
}

export interface GravityFlipRuleParams {
  onsetTime: number; // 0–120 s
  intervalSec: number; // 6–45 s
  flipDurationSec: number; // 2–12 s (clamped <= intervalSec - 2.5)
  warningSec: number; // 1.0–3.0 s
  flipStrength: number; // 0.6–1.6x relative to base SimConfig.gravity
  shiftDir: GravityShiftDirection; // 'up' (anti-gravity) | 'left' | 'right'
}

/** Read-only Gravity Flip cycle state consumed by renderer, HUD, and ScrubCache. */
export interface GravityFlipViewState {
  readonly active: boolean;
  readonly phase: GravityFlipPhase;
  readonly phaseProgress: number; // 0..1 within current phase
  readonly countdownSec: number; // seconds until next flip (normal/warning) or flip end (flipped)
  readonly effectiveGravityX: number; // active Rapier world.gravity.x (0 when 'up' or 'normal')
  readonly effectiveGravityY: number; // active Rapier world.gravity.y
}

export interface BlackHoleRuleParams {
  onsetTime: number; // 0–120 s
  pullRadius: number; // 120–480 world px
  pullStrength: number; // 0.5–4.0
  coreRadius: number; // 18–56 world px
  mode: BlackHoleMode;
  drift: boolean;
  anchorX: number; // 0.1–0.9 normalized horizontal placement when drift === false (default 0.5)
  anchorY: number; // 0.1–0.9 normalized vertical placement when drift === false (default 0.5)
}

/** World-space Black Hole Gravity Well state (meters, matching EntityRecord & Arena.bounds). */
export interface BlackHoleViewState {
  readonly active: boolean;
  readonly x: number; // meters
  readonly y: number; // meters
  readonly pullRadius: number; // meters
  readonly coreRadius: number; // meters
  readonly mode: BlackHoleMode;
  readonly intensity: number; // 0..1 smooth ramp over 1.5s from onsetTime
}
export type WatermarkPosition = 'top-left' | 'bottom-left' | 'bottom-center';
export type VisualThemeId = 'industrial25d' | 'blueprintFlat';
export type BgImageMode = 'cover' | 'tile';

export interface BgImageConfig {
  enabled: boolean;
  mode: BgImageMode;
  dim: number; // 0.0–0.85
  parallax: number; // 0.0–0.50
}

export interface BrandingConfig {
  watermarkEnabled: boolean;
  watermarkText: string;
  watermarkOpacity: number; // 0.20–0.80
  watermarkPosition: WatermarkPosition;
  endCardEnabled: boolean;
  endCardCta: string;
}

export interface Vec2 {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface AppendageConfig {
  legged: boolean;
  miniWheel: boolean;
  wings: boolean;
}

export interface AudioConfig {
  collisionPop: number; // 0–100
  lowRumble: number; // 0–100
  masterVolume: number; // 0–100
}

export interface RuleConfigEntry {
  id: RuleId;
  enabled: boolean;
  params: Record<string, number>;
}

export type RuleStackConfig = RuleConfigEntry[];

export type CameraKeyframeType = 'manual' | 'auto';
export type CameraKeyframeTransition = 'smooth' | 'linear' | 'cut';
export type CameraKeyframeSource = 'manual' | 'autoSuggest';

export interface CameraKeyframe {
  id: string;
  timeSec: number; // >= 0, sorted chronologically
  type: CameraKeyframeType;
  worldX?: number; // world pixels (required when type === 'manual')
  worldY?: number; // world pixels (required when type === 'manual')
  zoomMultiplier: number; // 0.7–5.0 relative to fitWidthZoom
  autoMode?: CameraMode; // used when type === 'auto'
  transition: CameraKeyframeTransition; // easing from previous keyframe into this keyframe
  /** Optional Zoom Box hold duration (seconds, 0..10). When > 0 on a manual box, eases in, holds, and returns to Auto-Director. */
  holdSec?: number;
  /** Origin tag distinguishing Auto-Suggested Zoom Boxes from manually drawn keyframes. */
  source?: CameraKeyframeSource;
  label?: string;
}

export interface CameraConfig {
  mode: CameraMode;
  baseZoom: number; // 0.8–3.5 (default 1.0)
  smoothZoom: number;
  followWeight: FollowWeightKey;
  autoSlowMo: boolean;
}

/** Engine-level simulation configuration (structural + live physics params + appendages + rule stack). */
export interface SimConfig {
  seed: number;
  count: number;
  baseRadiusPx: number;
  elasticity: number;
  gravity: number;
  presetId: ObstaclePresetId;
  obstacleSpacingPx: number;
  appendages: AppendageConfig;
  rules: RuleStackConfig;
  /** Optional custom JSON stage blueprint; when non-null, overrides `presetId` track generation. */
  customStage?: StageBlueprint | null;
}

/** Transform snapshot for a rigid-body appendage part (leg capsule or mini wheel). */
export interface AppendagePartSnapshot {
  readonly kind: 'leg' | 'wheel';
  readonly bodyHandle: number;
  readonly jointHandle: number;
  readonly legIndex: number; // 0 or 1 for legs; 0 for wheel
  readonly radius: number; // meters
  readonly halfHeight: number; // meters (capsule half-height; 0 for wheel)
  prevX: number;
  prevY: number;
  prevAngle: number;
  x: number;
  y: number;
  angle: number;
}

export interface EntityRecord {
  readonly id: number;
  readonly name: string;
  readonly colorHex: number;
  readonly bodyHandle: number;
  readonly colliderHandle: number;
  readonly appendageBodyHandles: number[];
  readonly appendageJointHandles: number[];
  readonly appendageParts: AppendagePartSnapshot[];
  readonly hasWings: boolean;
  readonly wingOffsetTicks: number;
  readonly phaseOffset: number;

  // Dynamic simulation state
  alive: boolean;
  /** Seconds from run start when this entity's spawn zone activates (`0` = spawned at reset). */
  spawnAtSec: number;
  infected: boolean;
  isPanicking: boolean;
  radius: number; // meters
  lastGrowthTick: number;
  idleTicks: number;
  eliminatedAtTick: number | null;
  eliminatedBy: string | null;

  // Transform snapshots (meters / radians) for deterministic visual interpolation
  prevX: number;
  prevY: number;
  prevAngle: number;
  x: number;
  y: number;
  angle: number;
  vx: number;
  vy: number;
  speed: number;
  progressScore: number; // Higher = closer to lead
}

export interface TimelineEvent {
  readonly id: string;
  readonly timeSec: number;
  readonly label: string;
  readonly category: 'spawn' | 'hazard' | 'gate' | 'showdown';
  triggered: boolean;
}

export interface WinnerRecord {
  readonly id: number;
  readonly name: string;
  readonly colorHex: number;
  readonly timeSec: number;
  readonly seed: number;
}

export interface SuddenDeathGateRenderState {
  readonly active: boolean;
  readonly progress: number;
  readonly leftWall: Rect;
  readonly rightWall: Rect;
}

export interface HazardRenderState {
  readonly lavaActive: boolean;
  readonly lavaDirection: LavaDirection;
  readonly lavaFront: number | null;
  readonly lavaY: number | null;
  readonly lavaStage: number;
  readonly bannerText: string | null;
  readonly suddenDeathGate: SuddenDeathGateRenderState | null;
  readonly blackHole: BlackHoleViewState | null;
  readonly gravityFlip: GravityFlipViewState | null;
  readonly laserSweeper: LaserSweeperViewState | null;
  readonly sawblades?: readonly SawbladeObstacle[];
  readonly windZones?: readonly WindZoneObstacle[];
  readonly closingWalls?: readonly ClosingWallObstacle[];
}

export type RunState = 'running' | 'paused' | 'winner' | 'exporting';

export interface TelemetrySnapshot {
  runState: RunState;
  fps: number;
  aliveCount: number;
  totalCount: number;
  eliminatedCount: number;
  infectedCount: number;
  simTime: number;
  tick: number;
  seed: number;
  physicsStepMs: number;
  memoryMb: number | null;
  activeStageBanner: string | null;
  winner: WinnerRecord | null;
  timelineEvents: TimelineEvent[];
}

// ---------------------------------------------------------------------------
// RulePlugin contracts (Layer 2 `src/rules/`)
// ---------------------------------------------------------------------------

export interface EntityLookup {
  readonly all: readonly EntityRecord[];
  readonly aliveCount: number;
  get(id: number): EntityRecord | undefined;
  byCollider(handle: number): EntityRecord | undefined;
  markInfected(id: number): boolean;
}

export interface RuleContext {
  readonly world: RapierWorld;
  readonly rapier: RapierModule;
  readonly arena: Arena;
  readonly entities: EntityLookup;
  readonly baseGravity: number;
  /** Active Rising Lava Y elevation in world meters (`null` when lava is inactive or horizontal). */
  readonly activeLavaY?: number | null;
  /** Active Rising Lava sweep direction (`'bottom'` default). */
  readonly activeLavaDirection?: LavaDirection;
  /** Active Rising Lava front position in world meters along sweep axis (`null` when inactive). */
  readonly activeLavaFront?: number | null;
  readonly simTime: number;
  readonly tick: number;
  readonly dt: number;
  readonly rng: PRNG;
  readonly emit: EventBus['emit'];
  readonly queueEntityRemoval: (entityId: number, reason: string) => void;
  readonly queueRadiusUpdate: (entityId: number, newRadius: number) => void;
}

export interface RuleHazardInfo {
  readonly active: boolean;
  readonly stage: number;
  readonly lavaDirection?: LavaDirection;
  readonly lavaFront?: number;
  readonly lavaY?: number;
  readonly bannerText?: string;
  readonly suddenDeathGate?: SuddenDeathGateRenderState;
  readonly blackHole?: BlackHoleViewState | null;
  readonly gravityFlip?: GravityFlipViewState | null;
  readonly laserSweeper?: LaserSweeperViewState | null;
  readonly sawblades?: readonly SawbladeObstacle[];
  readonly windZones?: readonly WindZoneObstacle[];
  readonly closingWalls?: readonly ClosingWallObstacle[];
}

export interface RulePlugin {
  readonly id: RuleId;
  readonly label: string;
  enabled: boolean;
  params: Record<string, number>;
  onInit?(ctx: RuleContext): void;
  onConfigSync?(ctx: RuleContext): void;
  onPreStep?(ctx: RuleContext): void;
  onCollision?(ctx: RuleContext, aHandle: number, bHandle: number, impulse: number): void;
  onContactForce?(ctx: RuleContext, aHandle: number, bHandle: number, forceMagnitude: number): void;
  onPostStep?(ctx: RuleContext): void;
  getHazardLevel?(): RuleHazardInfo;
}

// ---------------------------------------------------------------------------
// Arena contracts (implemented by Layer 2 `src/obstacles/`, injected into engine)
// ---------------------------------------------------------------------------

export type ObstacleKind =
  | 'wall'
  | 'ramp'
  | 'funnel'
  | 'splitter'
  | 'basin'
  | 'spinner'
  | 'peg'
  | 'piston'
  | 'boostPad'
  | 'conveyorBelt'
  | 'sawblade'
  | 'windZone'
  | 'closingWall'
  | 'lavaZone'
  | 'blackHole'
  | 'laserBeam'
  | 'suddenDeathGate';

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/**
 * Optional per-object timed appearance & disappearance contract shared by every
 * stage obstacle / hazard / zone (schema + runtime). Absent/zero fields mean
 * "active from run start until run end" (100% backward compatible).
 */
export interface ScheduledFields {
  /** Seconds from run start when the object becomes active (`0`/absent = active from start). */
  readonly appearAtSec?: number;
  /** Seconds from run start when the object deactivates (`null`/absent = stays active until run end). */
  readonly disappearAtSec?: number | null;
  /** Optional ghost-telegraph warning duration before appearing (s). */
  readonly telegraphSec?: number;
}

/** Spawn region bounds carrying an optional per-zone schedule (`Bounds`-compatible for legacy consumers). */
export interface SpawnZoneBounds extends ScheduledFields {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** Static obstacle polygon in world meters (closed, convex). */
export interface StaticObstacleShape extends ScheduledFields {
  readonly id: number;
  readonly kind: Exclude<
    ObstacleKind,
    | 'spinner'
    | 'piston'
    | 'boostPad'
    | 'conveyorBelt'
    | 'sawblade'
    | 'windZone'
    | 'closingWall'
    | 'lavaZone'
    | 'blackHole'
    | 'laserBeam'
    | 'suddenDeathGate'
  >;
  readonly points: readonly Vec2[];
}

/** Kinematic rotating obstacle. `angle` is updated by `Arena.preStep`. */
export interface KinematicObstacle extends ScheduledFields {
  readonly id: number;
  readonly kind: 'spinner';
  readonly centerX: number;
  readonly centerY: number;
  readonly radius: number;
  readonly localPolygons: readonly (readonly Vec2[])[];
  /** Angular velocity (rad/s) stored for lossless StageBlueprint export. */
  readonly omega?: number;
  /** Number of symmetric blades stored for lossless StageBlueprint export. */
  readonly blades?: number;
  /** Initial phase offset (radians) stored for lossless StageBlueprint export. */
  readonly phase?: number;
  angle: number;
}

export type ArenaOrientation = 'vertical' | 'horizontal';

export type PistonMotionProfile = 'sine' | 'crusher';

/** Kinematic reciprocating hydraulic piston (world meters). `prevX/prevY/x/y` updated by `Arena.preStep`. */
export interface PistonObstacle extends ScheduledFields {
  readonly id: number;
  readonly kind: 'piston';
  readonly colliderHandle: number;
  readonly originX: number;
  readonly originY: number;
  readonly width: number;
  readonly height: number;
  readonly axisX: number;
  readonly axisY: number;
  readonly travel: number;
  readonly speedRadPerSec: number;
  readonly phaseOffset: number;
  readonly restitution: number;
  readonly motionProfile: PistonMotionProfile;
  readonly crushesOrbs: boolean;
  /** Optional explicit crush enable flag (defaults to `crushesOrbs` when omitted). */
  readonly crushEnabled?: boolean;
  readonly anvilY: number;
  /**
   * Optional opposing crush surface position projected along `(axisX, axisY)` in world meters.
   * When omitted on vertical downward presses, `anvilY` is used bit-identically.
   */
  readonly anvilPos?: number | null;
  phase01: number;
  inCrushWindow: boolean;
  prevX: number;
  prevY: number;
  x: number;
  y: number;
}

/**
 * Stage-Editor-ready multi-instance placeable Conveyor Belt (world meters).
 * Guardrail #1: canonicalized so `dirX > 0 || (dirX === 0 && dirY >= 0)` and
 * `angle === Math.atan2(dirY, dirX)` strictly, guaranteeing local `-Y` is always the top deck.
 */
export interface ConveyorBeltObstacle extends ScheduledFields {
  readonly id: number;
  readonly kind: 'conveyorBelt';
  /** Center X in world meters. */
  readonly x: number;
  /** Center Y in world meters. */
  readonly y: number;
  /** Belt length along `(dirX, dirY)` in world meters. */
  readonly width: number;
  /** Belt chassis thickness perpendicular to `(dirX, dirY)` in world meters. */
  readonly height: number;
  /** Canonical unit belt axis X (`dirX >= 0`). */
  readonly dirX: number;
  /** Canonical unit belt axis Y. */
  readonly dirY: number;
  /** Exact orientation angle `Math.atan2(dirY, dirX)` in radians (`[-π/2, π/2]`). */
  readonly angle: number;
  /** Signed tangential drive speed in m/s (`[-15, 15]`; negative drives opposite `(dirX, dirY)`). */
  readonly speed: number;
}

/** Oriented finish gate zone for custom stages (`0–4` per blueprint). */
export interface StageFinishGate extends ScheduledFields {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly angle: number;
  readonly label?: string;
}

/** Interactive directional Boost Pad (world meters). `angle === Math.atan2(dirY, dirX)` strictly. */
export interface BoostPadObstacle extends ScheduledFields {
  readonly id: number;
  readonly kind: 'boostPad';
  readonly x: number;
  readonly y: number;
  /** Pad length along the launch axis `(dirX, dirY)` in world meters. */
  readonly width: number;
  /** Pad thickness perpendicular to the launch axis in world meters. */
  readonly height: number;
  /** Exact orientation angle `Math.atan2(dirY, dirX)` in radians. */
  readonly angle: number;
  readonly dirX: number;
  readonly dirY: number;
  /** Target launch speed along `(dirX, dirY)` in world m/s (bounded 14–22 m/s). */
  readonly boostSpeed: number;
  /** Per-(entityId, padId) cooldown in fixed 60 Hz ticks (default 18 = 0.3s). */
  readonly cooldownTicks: number;
}

/**
 * Stage-Editor-ready multi-instance patrolling or stationary Circular Sawblade (world meters).
 * Fully JSON-serializable; runtime pose (`x`, `y`, `prevX`, `prevY`, `angle`, `prevAngle`, `state`)
 * is evaluated deterministically via `stepSawbladePose()`.
 */
export interface SawbladeObstacle extends ScheduledFields {
  readonly id: number;
  readonly kind: 'sawblade';
  readonly originX: number;
  readonly originY: number;
  /** Normalized rail direction unit vector (`(0, 0)` when stationary). */
  readonly axisX: number;
  readonly axisY: number;
  /** Rail length in world meters (`0` = stationary mounted sawblade). */
  readonly travel: number;
  /** Sinusoidal oscillation angular speed along rail (rad/s; `0` = stationary). */
  readonly patrolSpeed: number;
  /** Deterministic phase offset in radians. */
  readonly phaseOffset: number;
  /** Outer cutting blade radius in world meters. */
  readonly radius: number;
  /** Blade angular spin speed in rad/s (e.g., ±14 rad/s). */
  readonly spinRadPerSec: number;
  // Runtime kinematic state (meters / monotonic radians)
  x: number;
  y: number;
  prevX: number;
  prevY: number;
  angle: number;
  prevAngle: number;
  state: SawbladeState;
}

/**
 * Stage-Editor-ready multi-instance directional Wind / Air Jet Zone (world meters).
 * Fully JSON-serializable; `angle === Math.atan2(dirY, dirX)` strictly so hitbox,
 * turbine nozzle housing, and aerodynamic wind streaks stay 100% aligned.
 */
export interface WindZoneObstacle extends ScheduledFields {
  readonly id: number;
  readonly kind: 'windZone';
  /** Zone center X/Y in world meters. */
  readonly x: number;
  readonly y: number;
  /** Jet length along flow axis `(dirX, dirY)` in world meters. */
  readonly width: number;
  /** Jet breadth perpendicular to flow axis in world meters. */
  readonly height: number;
  /** Normalized unit flow direction vector. */
  readonly dirX: number;
  readonly dirY: number;
  /** Exact orientation angle `Math.atan2(dirY, dirX)` in radians. */
  readonly angle: number;
  /** Wind acceleration in world m/s² (bounded 6–38 m/s²). */
  readonly accel: number;
  /** Cyclic gust period in seconds (`0` = steady continuous airflow). */
  readonly pulseIntervalSec: number;
  /** Active duty cycle fraction (`0.25`–`1.0`; `1.0` when steady). */
  readonly dutyCycle: number;
  /** Deterministic cycle phase offset in seconds. */
  readonly phaseOffset: number;
  /** Guardrail #1: true once deployed (`simTime >= onsetTime`); keeps turbine mounted during pulse troughs. */
  deployed: boolean;
  /** Current deterministic gust strength (`0..1`). */
  intensity: number;
}

/**
 * Stage-Editor-ready multi-instance armored hydraulic Closing / Shrinking Wall (world meters).
 * Fully JSON-serializable; advances inward along `(axisX, axisY)` from `(originX, originY)`.
 */
export interface ClosingWallObstacle extends ScheduledFields {
  readonly id: number;
  readonly kind: 'closingWall';
  /** Initial wall center X/Y at rest flush against outer arena edge (world meters). */
  readonly originX: number;
  readonly originY: number;
  /** Full slab dimensions in world meters (`width` = X extent, `height` = Y extent). */
  readonly width: number;
  readonly height: number;
  /** Normalized inward advance direction unit vector: `(1,0)`, `(-1,0)`, `(0,1)`, or `(0,-1)`. */
  readonly axisX: number;
  readonly axisY: number;
  /** Maximum inward displacement in world meters (`>= 0`). */
  readonly maxTravel: number;
  /** Advance speed in world m/s. */
  readonly closeSpeed: number;
  /** `false` = `'crush'` push + pinch elimination; `true` = `'spiked'` lethal leading face. */
  readonly lethalOnTouch: boolean;
  /** Optional deployment delay in seconds for stage-placed closing walls (default `0`). */
  readonly onsetTime?: number;
  // Runtime kinematic state (world meters)
  x: number;
  y: number;
  prevX: number;
  prevY: number;
  travel: number;
  prevTravel: number;
  state: ClosingWallState;
}

export type LavaZoneMode = 'static' | 'rising';
export type LavaZoneDirection = 'up' | 'right';

/** Stage-placed Lava Zone hazard (`static` pool or `rising` expanding magma front, world meters). */
export interface LavaZoneObstacle extends ScheduledFields {
  readonly id: number;
  readonly kind: 'lavaZone';
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly mode: LavaZoneMode;
  readonly direction: LavaZoneDirection;
  readonly riseSpeed: number;
  readonly maxRise: number;
  readonly onsetTime: number;
  // Runtime state (world meters)
  active: boolean;
  currentRise: number;
  curMinX: number;
  curMaxX: number;
  curMinY: number;
  curMaxY: number;
}

/** Stage-placed Black Hole singularity hazard (world meters). */
export interface BlackHoleObstacle extends ScheduledFields {
  readonly id: number;
  readonly kind: 'blackHole';
  readonly centerX: number;
  readonly centerY: number;
  readonly pullRadius: number;
  readonly killRadius: number;
  readonly strength: number;
  readonly onsetTime: number;
  // Runtime state
  active: boolean;
  intensity: number;
}

/** Stage-placed static or sweeping Laser Beam hazard (world meters). */
export interface LaserBeamObstacle extends ScheduledFields {
  readonly id: number;
  readonly kind: 'laserBeam';
  readonly originX: number;
  readonly originY: number;
  readonly angle: number;
  readonly length: number;
  readonly sweepAngle: number;
  readonly sweepSpeed: number;
  readonly onsetTime: number;
  readonly pulseIntervalSec: number;
  readonly dutyCycle: number;
  // Runtime state (world meters / radians)
  phase: LaserSweeperPhase;
  currentAngle: number;
  endX: number;
  endY: number;
}

/** Stage-placed oriented Sudden Death Gate barrier (world meters). */
export interface SuddenDeathGateObstacle extends ScheduledFields {
  readonly id: number;
  readonly kind: 'suddenDeathGate';
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly angle: number;
  readonly onsetTime: number;
  readonly closeDuration: number;
  // Runtime state
  active: boolean;
  progress: number;
}

export interface Arena {
  readonly presetId: ObstaclePresetId;
  readonly label: string;
  /** Primary race progression axis (`'vertical'` top->bottom or `'horizontal'` left->right). */
  readonly orientation: ArenaOrientation;
  /** Floor conveyor drive speed (m/s rightward; `0` on vertical presets). */
  readonly conveyorSpeed: number;
  /** World-meter X finish threshold for horizontal race arenas (`null` on vertical presets). */
  readonly finishLineX: number | null;
  /** Interior playable bounds (meters). */
  readonly bounds: Bounds;
  /** Primary region where creatures are spawned (meters). */
  readonly spawn: Bounds;
  /** All spawn regions (`[spawn]` on built-in presets; `1–8` on custom stages; optional per-zone schedule). */
  readonly spawnZones: readonly SpawnZoneBounds[];
  /** Oriented finish gates (`[]` on built-in presets; `0–4` on custom stages). */
  readonly finishGates: readonly StageFinishGate[];
  /** Vertical elevation (meters) where SuddenDeathGate crusher walls mount. */
  readonly gateZoneY: number;
  readonly statics: readonly StaticObstacleShape[];
  readonly kinematics: readonly KinematicObstacle[];
  readonly pistons: readonly PistonObstacle[];
  readonly boostPads: readonly BoostPadObstacle[];
  readonly conveyorBelts: readonly ConveyorBeltObstacle[];
  readonly sawblades: readonly SawbladeObstacle[];
  readonly windZones: readonly WindZoneObstacle[];
  readonly closingWalls: readonly ClosingWallObstacle[];
  readonly lavaZones?: readonly LavaZoneObstacle[];
  readonly blackHoles?: readonly BlackHoleObstacle[];
  readonly laserBeams?: readonly LaserBeamObstacle[];
  readonly suddenDeathGates?: readonly SuddenDeathGateObstacle[];
  /** Drive kinematic bodies toward their pose at `nextSimTime` (called before world.step). */
  preStep(nextSimTime: number, onPistonSlam?: (piston: PistonObstacle) => void): void;
}

export interface ArenaBuildParams {
  readonly world: RapierWorld;
  readonly rapier: RapierModule;
  readonly rng: PRNG;
  readonly presetId: ObstaclePresetId;
  readonly spacingM: number;
  readonly spawnCount: number;
  readonly creatureRadiusM: number;
}

export type ArenaFactory = (params: ArenaBuildParams) => Arena;

/** Read-only view of the simulation consumed by the renderer / camera / controller. */
export interface SimulationView {
  readonly entities: readonly EntityRecord[];
  readonly arena: Arena;
  readonly pistons: readonly PistonObstacle[];
  readonly boostPads: readonly BoostPadObstacle[];
  readonly conveyorBelts: readonly ConveyorBeltObstacle[];
  readonly sawblades: readonly SawbladeObstacle[];
  readonly windZones: readonly WindZoneObstacle[];
  readonly closingWalls: readonly ClosingWallObstacle[];
  readonly lavaZones?: readonly LavaZoneObstacle[];
  readonly blackHoles?: readonly BlackHoleObstacle[];
  readonly laserBeams?: readonly LaserBeamObstacle[];
  readonly suddenDeathGates?: readonly SuddenDeathGateObstacle[];
  readonly tick: number;
  readonly simTime: number;
  readonly seed: number;
  readonly aliveCount: number;
  readonly infectedCount: number;
  readonly hazards: HazardRenderState;
  readonly blackHole: BlackHoleViewState | null;
  readonly gravityFlip: GravityFlipViewState | null;
  readonly laserSweeper: LaserSweeperViewState | null;
  readonly winner: WinnerRecord | null;
  readonly timelineEvents: readonly TimelineEvent[];
  /** Alive entity ids ordered by rank (#1 first). */
  getRanking(): readonly number[];
}
