/**
 * Compact Visual Scrub Cache (Layer 2 — Pure Headless TypeScript).
 *
 * Stores sampled visual snapshots of a deterministic simulation in compact typed-array chunks
 * so the studio can scrub across the timeline at 60 FPS with zero renderer duplication and
 * zero-copy `Transferable` streaming from the background pre-bake Web Worker.
 *
 * Guardrail: Pure ES2022 only — NO DOM, React, PixiJS, Zustand, Math.random, or Date.now.
 */
import {
  FIXED_DT,
  MAX_CLOSING_WALLS,
  MAX_SAWBLADES,
  MAX_WIND_ZONES,
  clamp,
  decodeBlackHoleMode,
  encodeBlackHoleMode,
} from '../engine/constants';
import { copyScheduleFields, isScheduledActive } from '../engine/ObjectSchedule';
import { computePistonPhase01, isCrusherInCrushWindow } from '../obstacles/ProceduralTrackGen';
import {
  stepBlackHoleObstacle,
  stepLaserBeamObstacle,
  stepLavaZonePose,
  stepSuddenDeathGateObstacle,
} from '../obstacles/StageHazards';
import type {
  Arena,
  BlackHoleObstacle,
  BlackHoleViewState,
  ClosingWallObstacle,
  ClosingWallState,
  EntityRecord,
  GravityFlipPhase,
  GravityFlipViewState,
  HazardRenderState,
  KinematicObstacle,
  LaserBeamObstacle,
  LaserBeamState,
  LaserSweeperMode,
  LaserSweeperPhase,
  LaserSweeperViewState,
  LavaDirection,
  LavaZoneObstacle,
  PistonObstacle,
  SawbladeObstacle,
  SawbladeState,
  ScheduledFields,
  SimulationView,
  SuddenDeathGateObstacle,
  SuddenDeathGateRenderState,
  TimelineEvent,
  WindZoneObstacle,
  WinnerRecord,
} from '../engine/types';

/** Sample every 12 physics ticks (0.20s / 5 Hz) plus tick 0 and exact winner tick. */
export const SCRUB_SAMPLE_STRIDE_TICKS = 12;
/** Hard duration cap for background pre-bake (180s = 10,800 ticks ≈ < 10 MB at 500 entities). */
export const SCRUB_MAX_DURATION_SEC = 180;
export const SCRUB_MAX_TICKS = SCRUB_MAX_DURATION_SEC * 60;
/** Stream one chunk every 50 sampled frames (~10s of sim time) for smooth buffered bar fill. */
export const SCRUB_CHUNK_FRAMES = 50;

/** Entity floats per frame: [x, y, rot, radius, flagsBitmask]. */
export const SCRUB_ENTITY_STRIDE = 5;
/** Sudden-Death Gate floats per frame: [active, progress, lX, lY, lW, lH, rX, rY, rW, rH]. */
export const SCRUB_GATE_STRIDE = 10;
/** Black Hole floats per frame: [active, x, y, pullRadius, coreRadius, intensity]. */
export const SCRUB_BLACK_HOLE_STRIDE = 6;
/** Gravity Flip floats per frame: [phaseProgress, countdownSec, effectiveGravityX, effectiveGravityY]. */
export const SCRUB_GRAVITY_FLIP_STRIDE = 4;
/** Laser Sweeper floats per frame: [phaseProgress, beamHalfWidth, b0ox, b0oy, b0ex, b0ey, b1ox, b1oy, b1ex, b1ey]. */
export const SCRUB_LASER_STRIDE = 10;
/** Piston floats per frame per piston: [x, y]. */
export const SCRUB_PISTON_STRIDE = 2;
/** Sawblade floats per frame per sawblade: [x, y, monotonicAngle]. */
export const SCRUB_SAWBLADE_STRIDE = 3;
/** Closing Wall floats per frame per wall: [x, y]. */
export const SCRUB_CLOSING_WALL_STRIDE = 2;

function encodeClosingWallStateCode(state: ClosingWallState | undefined): number {
  if (state === 'warning') return 1;
  if (state === 'closing') return 2;
  if (state === 'holding') return 3;
  return 0;
}

function decodeClosingWallStateCode(code: number | undefined): ClosingWallState {
  if (code === 1) return 'warning';
  if (code === 2) return 'closing';
  if (code === 3) return 'holding';
  return 'inactive';
}

function encodeSawbladeStateCode(state: SawbladeState | undefined): number {
  if (state === 'deploying') return 1;
  if (state === 'active') return 2;
  return 0;
}

function decodeSawbladeStateCode(code: number | undefined): SawbladeState {
  if (code === 1) return 'deploying';
  if (code === 2) return 'active';
  return 'inactive';
}

/**
 * Guardrail #1: 1-byte Wind Zone encoding (`0` = hidden/pre-onset, `1` = deployed idle,
 * `2..255` = deployed active with `intensity = (v - 1) / 254`).
 */
function encodeWindZoneByte(z: Pick<WindZoneObstacle, 'deployed' | 'intensity'> | undefined): number {
  if (!z || !z.deployed) return 0;
  if (z.intensity <= 1e-4) return 1;
  return 1 + Math.max(1, Math.min(254, Math.round(clamp(z.intensity, 0, 1) * 254)));
}

function decodeWindZoneByte(code: number | undefined): {
  readonly deployed: boolean;
  readonly intensity: number;
} {
  if (!code || code <= 0) return { deployed: false, intensity: 0 };
  if (code === 1) return { deployed: true, intensity: 0 };
  return { deployed: true, intensity: clamp((code - 1) / 254, 0, 1) };
}

function encodeGravityFlipPhaseCode(gf: GravityFlipViewState | null): number {
  if (!gf || !gf.active) return 0;
  if (gf.phase === 'warning') return 2;
  if (gf.phase === 'flipped') return 3;
  return 1;
}

function decodeGravityFlipPhaseCode(code: number | undefined): GravityFlipPhase | null {
  if (code === 1) return 'normal';
  if (code === 2) return 'warning';
  if (code === 3) return 'flipped';
  return null;
}

function encodeLaserPhaseCode(ls: LaserSweeperViewState | null): number {
  if (!ls || !ls.active) return 0;
  if (ls.phase === 'charging') return 2;
  if (ls.phase === 'firing') return 3;
  return 1;
}

function decodeLaserPhaseCode(code: number | undefined): LaserSweeperPhase | null {
  if (code === 2) return 'charging';
  if (code === 3) return 'firing';
  return null;
}

function decodeLaserModeBit(meta: number): LaserSweeperMode {
  return (meta & 0x4) !== 0 ? 'deflect' : 'eliminate';
}

function encodeLavaDirCode(active: boolean, dir: LavaDirection): number {
  if (!active) return 0;
  if (dir === 'left') return 2;
  if (dir === 'right') return 3;
  if (dir === 'top') return 4;
  return 1;
}

function decodeLavaDirCode(code: number | undefined): LavaDirection | null {
  if (code === 1) return 'bottom';
  if (code === 2) return 'left';
  if (code === 3) return 'right';
  if (code === 4) return 'top';
  return null;
}

export const SCRUB_FLAG_ALIVE = 1;
export const SCRUB_FLAG_INFECTED = 2;
export const SCRUB_FLAG_PANIC = 4;

/** Static per-entity metadata needed to materialize a full `SimulationView`. */
export interface ScrubEntityMeta {
  readonly id: number;
  readonly name: string;
  readonly colorHex: number;
  readonly hasWings: boolean;
  readonly wingOffsetTicks: number;
  readonly phaseOffset: number;
}

/** Static per-sawblade rail & geometry metadata (stored once per cache/chunk). */
export interface ScrubSawbladeMeta extends ScheduledFields {
  readonly id: number;
  readonly originX: number;
  readonly originY: number;
  readonly axisX: number;
  readonly axisY: number;
  readonly travel: number;
  readonly patrolSpeed: number;
  readonly phaseOffset: number;
  readonly radius: number;
  readonly spinRadPerSec: number;
}

/** Static per-wind-zone geometry metadata (stored once per cache/chunk). */
export interface ScrubWindZoneMeta extends ScheduledFields {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly dirX: number;
  readonly dirY: number;
  readonly angle: number;
  readonly accel: number;
  readonly pulseIntervalSec: number;
  readonly dutyCycle: number;
  readonly phaseOffset: number;
}

/** Static per-closing-wall geometry metadata (stored once per cache/chunk). */
export interface ScrubClosingWallMeta extends ScheduledFields {
  readonly id: number;
  readonly originX: number;
  readonly originY: number;
  readonly width: number;
  readonly height: number;
  readonly axisX: number;
  readonly axisY: number;
  readonly maxTravel: number;
  readonly closeSpeed: number;
  readonly lethalOnTouch: boolean;
}

/** Zero-copy transferable frame chunk produced by the pre-bake worker. */
export interface ScrubCacheChunk {
  readonly frameCount: number;
  readonly entityCount: number;
  readonly kinematicCount: number;
  readonly pistonCount: number;
  readonly sawbladeCount: number;
  readonly sawbladeMeta: readonly ScrubSawbladeMeta[];
  readonly windZoneCount: number;
  readonly windZoneMeta: readonly ScrubWindZoneMeta[];
  readonly closingWallCount: number;
  readonly closingWallMeta: readonly ScrubClosingWallMeta[];
  readonly ticks: Int32Array;
  readonly simTimes: Float32Array;
  readonly entityData: Float32Array;
  readonly spinnerAngles: Float32Array;
  readonly pistonPositions: Float32Array;
  readonly sawbladeState: Uint8Array;
  readonly sawbladePos: Float32Array;
  readonly windZoneIntensity: Uint8Array;
  readonly closingWallState: Uint8Array;
  readonly closingWallPos: Float32Array;
  readonly gateData: Float32Array;
  readonly blackHoleData: Float32Array;
  readonly blackHoleMode: Uint8Array;
  readonly gravityFlipPhase: Uint8Array;
  readonly gravityFlipData: Float32Array;
  readonly laserPhase: Uint8Array;
  readonly laserMeta: Uint8Array;
  readonly laserData: Float32Array;
  readonly lavaY: Float32Array;
  readonly lavaDirection: Uint8Array;
  readonly lavaStage: Uint8Array;
  readonly aliveCounts: Uint16Array;
  readonly infectedCounts: Uint16Array;
  readonly top3Ids: Int32Array;
  readonly bannerIndices: Int16Array;
  readonly bannerTable: readonly string[];
}

export interface ScrubCacheInit {
  readonly seed: number;
  readonly entityCount: number;
  readonly kinematicCount: number;
  readonly pistonCount?: number;
  readonly sawbladeCount?: number;
  readonly sawbladeMeta?: readonly ScrubSawbladeMeta[];
  readonly windZoneCount?: number;
  readonly windZoneMeta?: readonly ScrubWindZoneMeta[];
  readonly closingWallCount?: number;
  readonly closingWallMeta?: readonly ScrubClosingWallMeta[];
  readonly survivalRanking: boolean;
}

/** Reusable mutable scratch buffers so 60 FPS scrubbing allocates zero objects per frame. */
export interface ScrubViewScratch {
  readonly entities: EntityRecord[];
  readonly kinematics: KinematicObstacle[];
  readonly pistons: PistonObstacle[];
  readonly sawblades: SawbladeObstacle[];
  readonly windZones: WindZoneObstacle[];
  readonly closingWalls: ClosingWallObstacle[];
  readonly lavaZones: LavaZoneObstacle[];
  readonly blackHoles: BlackHoleObstacle[];
  readonly laserBeams: LaserBeamObstacle[];
  readonly suddenDeathGates: SuddenDeathGateObstacle[];
  readonly arena: Arena;
  readonly ranking: number[];
  readonly seenTop: Uint8Array;
  readonly timelineEvents: TimelineEvent[];
  readonly baseTimelineEvents: readonly TimelineEvent[];
  readonly view: MutableScrubView;
}

interface MutableScrubView extends SimulationView {
  tick: number;
  simTime: number;
  seed: number;
  aliveCount: number;
  infectedCount: number;
  hazards: HazardRenderState;
  blackHole: BlackHoleViewState | null;
  gravityFlip: GravityFlipViewState | null;
  laserSweeper: LaserSweeperViewState | null;
  winner: WinnerRecord | null;
}

interface FrameCursor {
  readonly chunk: ScrubCacheChunk;
  readonly localIdx: number;
}

export function extractEntityMeta(entities: readonly EntityRecord[]): ScrubEntityMeta[] {
  const meta: ScrubEntityMeta[] = new Array<ScrubEntityMeta>(entities.length);
  for (let i = 0; i < entities.length; i++) {
    const e = entities[i] as EntityRecord;
    meta[i] = {
      id: e.id,
      name: e.name,
      colorHex: e.colorHex,
      hasWings: e.hasWings,
      wingOffsetTicks: e.wingOffsetTicks,
      phaseOffset: e.phaseOffset,
    };
  }
  return meta;
}

export function extractSawbladeMeta(
  sawblades: readonly SawbladeObstacle[],
): ScrubSawbladeMeta[] {
  const n = Math.min(MAX_SAWBLADES, sawblades.length);
  const meta: ScrubSawbladeMeta[] = new Array<ScrubSawbladeMeta>(n);
  for (let i = 0; i < n; i++) {
    const s = sawblades[i] as SawbladeObstacle;
    meta[i] = {
      id: s.id,
      originX: s.originX,
      originY: s.originY,
      axisX: s.axisX,
      axisY: s.axisY,
      travel: s.travel,
      patrolSpeed: s.patrolSpeed,
      phaseOffset: s.phaseOffset,
      radius: s.radius,
      spinRadPerSec: s.spinRadPerSec,
      ...(s.appearAtSec !== undefined ? { appearAtSec: s.appearAtSec } : {}),
      ...(s.disappearAtSec !== undefined ? { disappearAtSec: s.disappearAtSec } : {}),
      ...(s.telegraphSec !== undefined ? { telegraphSec: s.telegraphSec } : {}),
    };
  }
  return meta;
}

export function extractWindZoneMeta(
  windZones: readonly WindZoneObstacle[],
): ScrubWindZoneMeta[] {
  const n = Math.min(MAX_WIND_ZONES, windZones.length);
  const meta: ScrubWindZoneMeta[] = new Array<ScrubWindZoneMeta>(n);
  for (let i = 0; i < n; i++) {
    const z = windZones[i] as WindZoneObstacle;
    meta[i] = {
      id: z.id,
      x: z.x,
      y: z.y,
      width: z.width,
      height: z.height,
      dirX: z.dirX,
      dirY: z.dirY,
      angle: z.angle,
      accel: z.accel,
      pulseIntervalSec: z.pulseIntervalSec,
      dutyCycle: z.dutyCycle,
      phaseOffset: z.phaseOffset,
      ...(z.appearAtSec !== undefined ? { appearAtSec: z.appearAtSec } : {}),
      ...(z.disappearAtSec !== undefined ? { disappearAtSec: z.disappearAtSec } : {}),
      ...(z.telegraphSec !== undefined ? { telegraphSec: z.telegraphSec } : {}),
    };
  }
  return meta;
}

export function extractClosingWallMeta(
  closingWalls: readonly ClosingWallObstacle[],
): ScrubClosingWallMeta[] {
  const n = Math.min(MAX_CLOSING_WALLS, closingWalls.length);
  const meta: ScrubClosingWallMeta[] = new Array<ScrubClosingWallMeta>(n);
  for (let i = 0; i < n; i++) {
    const w = closingWalls[i] as ClosingWallObstacle;
    meta[i] = {
      id: w.id,
      originX: w.originX,
      originY: w.originY,
      width: w.width,
      height: w.height,
      axisX: w.axisX,
      axisY: w.axisY,
      maxTravel: w.maxTravel,
      closeSpeed: w.closeSpeed,
      lethalOnTouch: w.lethalOnTouch,
      ...(w.appearAtSec !== undefined ? { appearAtSec: w.appearAtSec } : {}),
      ...(w.disappearAtSec !== undefined ? { disappearAtSec: w.disappearAtSec } : {}),
      ...(w.telegraphSec !== undefined ? { telegraphSec: w.telegraphSec } : {}),
    };
  }
  return meta;
}

/** Returns underlying ArrayBuffers of a chunk for zero-copy `postMessage(..., transfer)`. */
export function collectChunkTransferables(chunk: ScrubCacheChunk): ArrayBuffer[] {
  const buffers: ArrayBuffer[] = [
    chunk.ticks.buffer as ArrayBuffer,
    chunk.simTimes.buffer as ArrayBuffer,
    chunk.entityData.buffer as ArrayBuffer,
    chunk.gateData.buffer as ArrayBuffer,
    chunk.blackHoleData.buffer as ArrayBuffer,
    chunk.blackHoleMode.buffer as ArrayBuffer,
    chunk.gravityFlipPhase.buffer as ArrayBuffer,
    chunk.gravityFlipData.buffer as ArrayBuffer,
    chunk.laserPhase.buffer as ArrayBuffer,
    chunk.laserMeta.buffer as ArrayBuffer,
    chunk.laserData.buffer as ArrayBuffer,
    chunk.lavaY.buffer as ArrayBuffer,
    chunk.lavaDirection.buffer as ArrayBuffer,
    chunk.lavaStage.buffer as ArrayBuffer,
    chunk.aliveCounts.buffer as ArrayBuffer,
    chunk.infectedCounts.buffer as ArrayBuffer,
    chunk.top3Ids.buffer as ArrayBuffer,
    chunk.bannerIndices.buffer as ArrayBuffer,
  ];
  if (chunk.spinnerAngles.byteLength > 0) {
    buffers.push(chunk.spinnerAngles.buffer as ArrayBuffer);
  }
  // Guardrail #5: skip zero-byte pistonPositions buffer when pistonCount === 0
  if (chunk.pistonPositions.byteLength > 0) {
    buffers.push(chunk.pistonPositions.buffer as ArrayBuffer);
  }
  // Guardrail #2: skip zero-byte sawblade buffers when sawbladeCount === 0
  if (chunk.sawbladeState.byteLength > 0) {
    buffers.push(chunk.sawbladeState.buffer as ArrayBuffer);
  }
  if (chunk.sawbladePos.byteLength > 0) {
    buffers.push(chunk.sawbladePos.buffer as ArrayBuffer);
  }
  // Guardrail #5: skip zero-byte windZoneIntensity buffer when windZoneCount === 0
  if (chunk.windZoneIntensity.byteLength > 0) {
    buffers.push(chunk.windZoneIntensity.buffer as ArrayBuffer);
  }
  // Skip zero-byte closingWall buffers when closingWallCount === 0
  if (chunk.closingWallState.byteLength > 0) {
    buffers.push(chunk.closingWallState.buffer as ArrayBuffer);
  }
  if (chunk.closingWallPos.byteLength > 0) {
    buffers.push(chunk.closingWallPos.buffer as ArrayBuffer);
  }
  return buffers;
}

/**
 * Reusable chunk builder used inside the pre-bake worker (and headless tests) to pack
 * sampled `SimulationView` frames into compact `Transferable` chunks.
 */
export class ScrubChunkBuilder {
  private readonly entityCount: number;
  private readonly kinematicCount: number;
  private readonly pistonCount: number;
  private readonly sawbladeCount: number;
  private readonly windZoneCount: number;
  private readonly closingWallCount: number;
  private readonly capacity: number;
  private count = 0;

  private sawbladeMeta: ScrubSawbladeMeta[] = [];
  private windZoneMeta: ScrubWindZoneMeta[] = [];
  private closingWallMeta: ScrubClosingWallMeta[] = [];
  private ticks: Int32Array;
  private simTimes: Float32Array;
  private entityData: Float32Array;
  private spinnerAngles: Float32Array;
  private pistonPositions: Float32Array;
  private sawbladeState: Uint8Array;
  private sawbladePos: Float32Array;
  private windZoneIntensity: Uint8Array;
  private closingWallState: Uint8Array;
  private closingWallPos: Float32Array;
  private gateData: Float32Array;
  private blackHoleData: Float32Array;
  private blackHoleMode: Uint8Array;
  private gravityFlipPhase: Uint8Array;
  private gravityFlipData: Float32Array;
  private laserPhase: Uint8Array;
  private laserMeta: Uint8Array;
  private laserData: Float32Array;
  private lavaY: Float32Array;
  private lavaDirection: Uint8Array;
  private lavaStage: Uint8Array;
  private aliveCounts: Uint16Array;
  private infectedCounts: Uint16Array;
  private top3Ids: Int32Array;
  private bannerIndices: Int16Array;
  private bannerTable: string[] = [];
  private bannerMap = new Map<string, number>();

  constructor(
    entityCount: number,
    kinematicCount: number,
    capacity = SCRUB_CHUNK_FRAMES,
    pistonCount = 0,
    sawbladeCount = 0,
    windZoneCount = 0,
    closingWallCount = 0,
  ) {
    this.entityCount = Math.max(0, entityCount);
    this.kinematicCount = Math.max(0, kinematicCount);
    this.pistonCount = Math.max(0, pistonCount);
    this.sawbladeCount = clamp(Math.round(sawbladeCount), 0, MAX_SAWBLADES);
    this.windZoneCount = clamp(Math.round(windZoneCount), 0, MAX_WIND_ZONES);
    this.closingWallCount = clamp(Math.round(closingWallCount), 0, MAX_CLOSING_WALLS);
    this.capacity = Math.max(1, capacity);

    this.ticks = new Int32Array(this.capacity);
    this.simTimes = new Float32Array(this.capacity);
    this.entityData = new Float32Array(this.capacity * this.entityCount * SCRUB_ENTITY_STRIDE);
    this.spinnerAngles = new Float32Array(this.capacity * this.kinematicCount);
    this.pistonPositions = new Float32Array(this.capacity * this.pistonCount * SCRUB_PISTON_STRIDE);
    this.sawbladeState = new Uint8Array(this.capacity * this.sawbladeCount);
    this.sawbladePos = new Float32Array(
      this.capacity * this.sawbladeCount * SCRUB_SAWBLADE_STRIDE,
    );
    this.windZoneIntensity = new Uint8Array(this.capacity * this.windZoneCount);
    this.closingWallState = new Uint8Array(this.capacity * this.closingWallCount);
    this.closingWallPos = new Float32Array(
      this.capacity * this.closingWallCount * SCRUB_CLOSING_WALL_STRIDE,
    );
    this.gateData = new Float32Array(this.capacity * SCRUB_GATE_STRIDE);
    this.blackHoleData = new Float32Array(this.capacity * SCRUB_BLACK_HOLE_STRIDE);
    this.blackHoleMode = new Uint8Array(this.capacity);
    this.gravityFlipPhase = new Uint8Array(this.capacity);
    this.gravityFlipData = new Float32Array(this.capacity * SCRUB_GRAVITY_FLIP_STRIDE);
    this.laserPhase = new Uint8Array(this.capacity);
    this.laserMeta = new Uint8Array(this.capacity);
    this.laserData = new Float32Array(this.capacity * SCRUB_LASER_STRIDE);
    this.lavaY = new Float32Array(this.capacity);
    this.lavaDirection = new Uint8Array(this.capacity);
    this.lavaStage = new Uint8Array(this.capacity);
    this.aliveCounts = new Uint16Array(this.capacity);
    this.infectedCounts = new Uint16Array(this.capacity);
    this.top3Ids = new Int32Array(this.capacity * 3);
    this.bannerIndices = new Int16Array(this.capacity);
  }

  get frameCount(): number {
    return this.count;
  }

  get isFull(): boolean {
    return this.count >= this.capacity;
  }

  captureFrame(view: SimulationView): void {
    if (this.count >= this.capacity) {
      throw new Error('ScrubChunkBuilder: capacity exceeded before flush()');
    }
    const f = this.count;
    this.ticks[f] = view.tick;
    this.simTimes[f] = view.simTime;

    const ents = view.entities;
    const nEnt = Math.min(this.entityCount, ents.length);
    const eBase = f * this.entityCount * SCRUB_ENTITY_STRIDE;
    for (let i = 0; i < nEnt; i++) {
      const e = ents[i] as EntityRecord;
      const off = eBase + i * SCRUB_ENTITY_STRIDE;
      this.entityData[off] = e.x;
      this.entityData[off + 1] = e.y;
      this.entityData[off + 2] = e.angle;
      this.entityData[off + 3] = e.radius;
      const flags =
        (e.alive ? SCRUB_FLAG_ALIVE : 0) |
        (e.infected ? SCRUB_FLAG_INFECTED : 0) |
        (e.isPanicking ? SCRUB_FLAG_PANIC : 0);
      this.entityData[off + 4] = flags;
    }

    const kins = view.arena.kinematics;
    const nKin = Math.min(this.kinematicCount, kins.length);
    const kBase = f * this.kinematicCount;
    for (let i = 0; i < nKin; i++) {
      const k = kins[i] as KinematicObstacle;
      this.spinnerAngles[kBase + i] = k.angle;
    }

    if (this.pistonCount > 0) {
      const pistons = view.arena.pistons;
      const nPis = Math.min(this.pistonCount, pistons.length);
      const pBase = f * this.pistonCount * SCRUB_PISTON_STRIDE;
      for (let i = 0; i < nPis; i++) {
        const ps = pistons[i] as PistonObstacle;
        const off = pBase + i * SCRUB_PISTON_STRIDE;
        this.pistonPositions[off] = ps.x;
        this.pistonPositions[off + 1] = ps.y;
      }
    }

    if (this.sawbladeCount > 0) {
      const saws = view.sawblades;
      const nSaw = Math.min(this.sawbladeCount, saws.length);
      if (this.sawbladeMeta.length === 0 && nSaw > 0) {
        this.sawbladeMeta = extractSawbladeMeta(saws).slice(0, this.sawbladeCount);
      }
      const stBase = f * this.sawbladeCount;
      const posBase = f * this.sawbladeCount * SCRUB_SAWBLADE_STRIDE;
      for (let i = 0; i < this.sawbladeCount; i++) {
        const saw = i < nSaw ? saws[i] : undefined;
        const off = posBase + i * SCRUB_SAWBLADE_STRIDE;
        if (saw) {
          this.sawbladeState[stBase + i] = encodeSawbladeStateCode(saw.state);
          this.sawbladePos[off] = saw.x;
          this.sawbladePos[off + 1] = saw.y;
          // Monotonic angle (no % 2pi wrap) for smooth ScrubCache interpolation
          this.sawbladePos[off + 2] = saw.angle;
        } else {
          this.sawbladeState[stBase + i] = 0;
          this.sawbladePos[off] = 0;
          this.sawbladePos[off + 1] = 0;
          this.sawbladePos[off + 2] = 0;
        }
      }
    }

    if (this.windZoneCount > 0) {
      const zones = view.windZones;
      const nWind = Math.min(this.windZoneCount, zones.length);
      if (this.windZoneMeta.length === 0 && nWind > 0) {
        this.windZoneMeta = extractWindZoneMeta(zones).slice(0, this.windZoneCount);
      }
      const wBase = f * this.windZoneCount;
      for (let i = 0; i < this.windZoneCount; i++) {
        this.windZoneIntensity[wBase + i] = encodeWindZoneByte(i < nWind ? zones[i] : undefined);
      }
    }

    if (this.closingWallCount > 0) {
      const walls = view.closingWalls;
      const nWall = Math.min(this.closingWallCount, walls.length);
      if (this.closingWallMeta.length === 0 && nWall > 0) {
        this.closingWallMeta = extractClosingWallMeta(walls).slice(0, this.closingWallCount);
      }
      const stBase = f * this.closingWallCount;
      const posBase = f * this.closingWallCount * SCRUB_CLOSING_WALL_STRIDE;
      for (let i = 0; i < this.closingWallCount; i++) {
        const wall = i < nWall ? walls[i] : undefined;
        const off = posBase + i * SCRUB_CLOSING_WALL_STRIDE;
        if (wall) {
          const code = encodeClosingWallStateCode(wall.state);
          this.closingWallState[stBase + i] = code;
          // Guardrail #5: store park-free (originX, originY) when inactive (state === 0)
          this.closingWallPos[off] = code === 0 ? wall.originX : wall.x;
          this.closingWallPos[off + 1] = code === 0 ? wall.originY : wall.y;
        } else {
          const meta = this.closingWallMeta[i];
          this.closingWallState[stBase + i] = 0;
          this.closingWallPos[off] = meta ? meta.originX : 0;
          this.closingWallPos[off + 1] = meta ? meta.originY : 0;
        }
      }
    }

    const h = view.hazards;
    const gBase = f * SCRUB_GATE_STRIDE;
    const gate = h.suddenDeathGate;
    if (gate && gate.active) {
      this.gateData[gBase] = 1;
      this.gateData[gBase + 1] = gate.progress;
      this.gateData[gBase + 2] = gate.leftWall.x;
      this.gateData[gBase + 3] = gate.leftWall.y;
      this.gateData[gBase + 4] = gate.leftWall.width;
      this.gateData[gBase + 5] = gate.leftWall.height;
      this.gateData[gBase + 6] = gate.rightWall.x;
      this.gateData[gBase + 7] = gate.rightWall.y;
      this.gateData[gBase + 8] = gate.rightWall.width;
      this.gateData[gBase + 9] = gate.rightWall.height;
    } else {
      this.gateData[gBase] = 0;
      this.gateData[gBase + 1] = 0;
    }

    const bh = h.blackHole;
    const bhBase = f * SCRUB_BLACK_HOLE_STRIDE;
    if (bh && bh.active) {
      this.blackHoleData[bhBase] = 1;
      this.blackHoleData[bhBase + 1] = bh.x;
      this.blackHoleData[bhBase + 2] = bh.y;
      this.blackHoleData[bhBase + 3] = bh.pullRadius;
      this.blackHoleData[bhBase + 4] = bh.coreRadius;
      this.blackHoleData[bhBase + 5] = bh.intensity;
      this.blackHoleMode[f] = encodeBlackHoleMode(bh.mode);
    } else {
      this.blackHoleData[bhBase] = 0;
      this.blackHoleData[bhBase + 1] = 0;
      this.blackHoleData[bhBase + 2] = 0;
      this.blackHoleData[bhBase + 3] = 0;
      this.blackHoleData[bhBase + 4] = 0;
      this.blackHoleData[bhBase + 5] = 0;
      this.blackHoleMode[f] = 0;
    }

    const gf = h.gravityFlip;
    const gfBase = f * SCRUB_GRAVITY_FLIP_STRIDE;
    const gfCode = encodeGravityFlipPhaseCode(gf);
    this.gravityFlipPhase[f] = gfCode;
    if (gf && gfCode !== 0) {
      this.gravityFlipData[gfBase] = gf.phaseProgress;
      this.gravityFlipData[gfBase + 1] = gf.countdownSec;
      this.gravityFlipData[gfBase + 2] = gf.effectiveGravityX;
      this.gravityFlipData[gfBase + 3] = gf.effectiveGravityY;
    } else {
      this.gravityFlipData[gfBase] = 0;
      this.gravityFlipData[gfBase + 1] = 0;
      this.gravityFlipData[gfBase + 2] = 0;
      this.gravityFlipData[gfBase + 3] = 0;
    }

    const ls = h.laserSweeper;
    const lsBase = f * SCRUB_LASER_STRIDE;
    const lsCode = encodeLaserPhaseCode(ls);
    this.laserPhase[f] = lsCode;
    if (ls && (lsCode === 2 || lsCode === 3) && ls.beams.length > 0) {
      const cnt = Math.min(2, ls.beams.length);
      this.laserMeta[f] = (cnt & 0x3) | ((ls.mode === 'deflect' ? 1 : 0) << 2);
      this.laserData[lsBase] = ls.phaseProgress;
      this.laserData[lsBase + 1] = ls.beamHalfWidth;
      for (let bi = 0; bi < 2; bi++) {
        const off = lsBase + 2 + bi * 4;
        const b = ls.beams[bi];
        if (b && bi < cnt) {
          this.laserData[off] = b.originX;
          this.laserData[off + 1] = b.originY;
          this.laserData[off + 2] = b.endX;
          this.laserData[off + 3] = b.endY;
        } else {
          this.laserData[off] = 0;
          this.laserData[off + 1] = 0;
          this.laserData[off + 2] = 0;
          this.laserData[off + 3] = 0;
        }
      }
    } else {
      this.laserMeta[f] = 0;
      for (let k = 0; k < SCRUB_LASER_STRIDE; k++) {
        this.laserData[lsBase + k] = 0;
      }
    }

    const lFront = h.lavaFront ?? h.lavaY;
    const lavaIsOn = h.lavaActive && lFront !== null;
    this.lavaY[f] = lavaIsOn ? lFront : Number.NaN;
    this.lavaDirection[f] = encodeLavaDirCode(lavaIsOn, h.lavaDirection);
    this.lavaStage[f] = h.lavaStage;
    this.aliveCounts[f] = view.aliveCount;
    this.infectedCounts[f] = view.infectedCount;

    const ranking = view.getRanking();
    const tBase = f * 3;
    this.top3Ids[tBase] = ranking[0] ?? -1;
    this.top3Ids[tBase + 1] = ranking[1] ?? -1;
    this.top3Ids[tBase + 2] = ranking[2] ?? -1;

    const banner = h.bannerText;
    if (banner !== null && banner.length > 0) {
      let bIdx = this.bannerMap.get(banner);
      if (bIdx === undefined) {
        bIdx = this.bannerTable.length;
        this.bannerTable.push(banner);
        this.bannerMap.set(banner, bIdx);
      }
      this.bannerIndices[f] = bIdx;
    } else {
      this.bannerIndices[f] = -1;
    }

    this.count += 1;
  }

  /**
   * Emits a tightly-sized chunk ready for zero-copy transfer and resets internal buffers.
   * Returns `null` if no frames have been captured since the last flush.
   */
  flush(): ScrubCacheChunk | null {
    const n = this.count;
    if (n === 0) return null;

    const exact = n === this.capacity;
    const chunk: ScrubCacheChunk = {
      frameCount: n,
      entityCount: this.entityCount,
      kinematicCount: this.kinematicCount,
      pistonCount: this.pistonCount,
      sawbladeCount: this.sawbladeCount,
      sawbladeMeta: this.sawbladeCount > 0 ? this.sawbladeMeta.slice() : [],
      windZoneCount: this.windZoneCount,
      windZoneMeta: this.windZoneCount > 0 ? this.windZoneMeta.slice() : [],
      closingWallCount: this.closingWallCount,
      closingWallMeta: this.closingWallCount > 0 ? this.closingWallMeta.slice() : [],
      ticks: exact ? this.ticks : this.ticks.slice(0, n),
      simTimes: exact ? this.simTimes : this.simTimes.slice(0, n),
      entityData: exact
        ? this.entityData
        : this.entityData.slice(0, n * this.entityCount * SCRUB_ENTITY_STRIDE),
      spinnerAngles: exact
        ? this.spinnerAngles
        : this.spinnerAngles.slice(0, n * this.kinematicCount),
      pistonPositions: exact
        ? this.pistonPositions
        : this.pistonPositions.slice(0, n * this.pistonCount * SCRUB_PISTON_STRIDE),
      sawbladeState: exact
        ? this.sawbladeState
        : this.sawbladeState.slice(0, n * this.sawbladeCount),
      sawbladePos: exact
        ? this.sawbladePos
        : this.sawbladePos.slice(0, n * this.sawbladeCount * SCRUB_SAWBLADE_STRIDE),
      windZoneIntensity: exact
        ? this.windZoneIntensity
        : this.windZoneIntensity.slice(0, n * this.windZoneCount),
      closingWallState: exact
        ? this.closingWallState
        : this.closingWallState.slice(0, n * this.closingWallCount),
      closingWallPos: exact
        ? this.closingWallPos
        : this.closingWallPos.slice(0, n * this.closingWallCount * SCRUB_CLOSING_WALL_STRIDE),
      gateData: exact ? this.gateData : this.gateData.slice(0, n * SCRUB_GATE_STRIDE),
      blackHoleData: exact
        ? this.blackHoleData
        : this.blackHoleData.slice(0, n * SCRUB_BLACK_HOLE_STRIDE),
      blackHoleMode: exact ? this.blackHoleMode : this.blackHoleMode.slice(0, n),
      gravityFlipPhase: exact ? this.gravityFlipPhase : this.gravityFlipPhase.slice(0, n),
      gravityFlipData: exact
        ? this.gravityFlipData
        : this.gravityFlipData.slice(0, n * SCRUB_GRAVITY_FLIP_STRIDE),
      laserPhase: exact ? this.laserPhase : this.laserPhase.slice(0, n),
      laserMeta: exact ? this.laserMeta : this.laserMeta.slice(0, n),
      laserData: exact ? this.laserData : this.laserData.slice(0, n * SCRUB_LASER_STRIDE),
      lavaY: exact ? this.lavaY : this.lavaY.slice(0, n),
      lavaDirection: exact ? this.lavaDirection : this.lavaDirection.slice(0, n),
      lavaStage: exact ? this.lavaStage : this.lavaStage.slice(0, n),
      aliveCounts: exact ? this.aliveCounts : this.aliveCounts.slice(0, n),
      infectedCounts: exact ? this.infectedCounts : this.infectedCounts.slice(0, n),
      top3Ids: exact ? this.top3Ids : this.top3Ids.slice(0, n * 3),
      bannerIndices: exact ? this.bannerIndices : this.bannerIndices.slice(0, n),
      bannerTable: this.bannerTable,
    };

    // Allocate fresh backing buffers so transferred buffers are never touched again.
    this.count = 0;
    this.ticks = new Int32Array(this.capacity);
    this.simTimes = new Float32Array(this.capacity);
    this.entityData = new Float32Array(this.capacity * this.entityCount * SCRUB_ENTITY_STRIDE);
    this.spinnerAngles = new Float32Array(this.capacity * this.kinematicCount);
    this.pistonPositions = new Float32Array(this.capacity * this.pistonCount * SCRUB_PISTON_STRIDE);
    this.sawbladeState = new Uint8Array(this.capacity * this.sawbladeCount);
    this.sawbladePos = new Float32Array(
      this.capacity * this.sawbladeCount * SCRUB_SAWBLADE_STRIDE,
    );
    this.windZoneIntensity = new Uint8Array(this.capacity * this.windZoneCount);
    this.closingWallState = new Uint8Array(this.capacity * this.closingWallCount);
    this.closingWallPos = new Float32Array(
      this.capacity * this.closingWallCount * SCRUB_CLOSING_WALL_STRIDE,
    );
    this.gateData = new Float32Array(this.capacity * SCRUB_GATE_STRIDE);
    this.blackHoleData = new Float32Array(this.capacity * SCRUB_BLACK_HOLE_STRIDE);
    this.blackHoleMode = new Uint8Array(this.capacity);
    this.gravityFlipPhase = new Uint8Array(this.capacity);
    this.gravityFlipData = new Float32Array(this.capacity * SCRUB_GRAVITY_FLIP_STRIDE);
    this.laserPhase = new Uint8Array(this.capacity);
    this.laserMeta = new Uint8Array(this.capacity);
    this.laserData = new Float32Array(this.capacity * SCRUB_LASER_STRIDE);
    this.lavaY = new Float32Array(this.capacity);
    this.lavaDirection = new Uint8Array(this.capacity);
    this.lavaStage = new Uint8Array(this.capacity);
    this.aliveCounts = new Uint16Array(this.capacity);
    this.infectedCounts = new Uint16Array(this.capacity);
    this.top3Ids = new Int32Array(this.capacity * 3);
    this.bannerIndices = new Int16Array(this.capacity);
    this.bannerTable = [];
    this.bannerMap = new Map<string, number>();

    return chunk;
  }
}

function lerpAngleShortest(a0: number, a1: number, t: number): number {
  const twoPi = Math.PI * 2;
  let diff = (a1 - a0 + Math.PI) % twoPi;
  if (diff < 0) diff += twoPi;
  diff -= Math.PI;
  return a0 + diff * t;
}

/**
 * Segmented, zero-copy visual scrub cache.
 * Supports streaming chunks from the background worker and O(log N) binary-search
 * materialization into a `SimulationView` compatible with `PixiRenderer` and `AutoDirectorCamera`.
 */
export class ScrubCache {
  readonly seed: number;
  readonly entityCount: number;
  readonly kinematicCount: number;
  readonly pistonCount: number;
  readonly sawbladeCount: number;
  readonly windZoneCount: number;
  readonly closingWallCount: number;
  readonly survivalRanking: boolean;

  private sawbladeMeta: ScrubSawbladeMeta[];
  private windZoneMeta: ScrubWindZoneMeta[];
  private closingWallMeta: ScrubClosingWallMeta[];
  private readonly chunks: ScrubCacheChunk[] = [];
  private readonly chunkStartIndex: number[] = [];
  private totalFrames = 0;
  private maxBufferedSec = 0;
  private finalDurationSec: number | null = null;
  private winnerRecord: WinnerRecord | null = null;
  private complete = false;
  private totalBytes = 0;

  constructor(init: ScrubCacheInit) {
    this.seed = init.seed >>> 0;
    this.entityCount = Math.max(0, init.entityCount);
    this.kinematicCount = Math.max(0, init.kinematicCount);
    this.pistonCount = Math.max(0, init.pistonCount ?? 0);
    this.sawbladeCount = clamp(Math.round(init.sawbladeCount ?? 0), 0, MAX_SAWBLADES);
    this.sawbladeMeta = init.sawbladeMeta ? init.sawbladeMeta.slice(0, this.sawbladeCount) : [];
    this.windZoneCount = clamp(Math.round(init.windZoneCount ?? 0), 0, MAX_WIND_ZONES);
    this.windZoneMeta = init.windZoneMeta ? init.windZoneMeta.slice(0, this.windZoneCount) : [];
    this.closingWallCount = clamp(Math.round(init.closingWallCount ?? 0), 0, MAX_CLOSING_WALLS);
    this.closingWallMeta = init.closingWallMeta
      ? init.closingWallMeta.slice(0, this.closingWallCount)
      : [];
    this.survivalRanking = init.survivalRanking;
  }

  get frameCount(): number {
    return this.totalFrames;
  }

  get bufferedSec(): number {
    return this.maxBufferedSec;
  }

  get actualDurationSec(): number | null {
    return this.finalDurationSec;
  }

  get isComplete(): boolean {
    return this.complete;
  }

  get winner(): WinnerRecord | null {
    return this.winnerRecord;
  }

  get estimatedBytes(): number {
    return this.totalBytes;
  }

  appendChunk(chunk: ScrubCacheChunk): void {
    if (chunk.frameCount <= 0) return;
    this.chunkStartIndex.push(this.totalFrames);
    this.chunks.push(chunk);
    this.totalFrames += chunk.frameCount;

    const lastTime = chunk.simTimes[chunk.frameCount - 1] ?? this.maxBufferedSec;
    if (lastTime > this.maxBufferedSec) {
      this.maxBufferedSec = lastTime;
    }

    if (this.sawbladeMeta.length === 0 && chunk.sawbladeMeta.length > 0) {
      this.sawbladeMeta = chunk.sawbladeMeta.slice(0, Math.max(this.sawbladeCount, chunk.sawbladeCount));
    }
    if (this.windZoneMeta.length === 0 && chunk.windZoneMeta.length > 0) {
      this.windZoneMeta = chunk.windZoneMeta.slice(0, Math.max(this.windZoneCount, chunk.windZoneCount));
    }
    if (this.closingWallMeta.length === 0 && chunk.closingWallMeta.length > 0) {
      this.closingWallMeta = chunk.closingWallMeta.slice(
        0,
        Math.max(this.closingWallCount, chunk.closingWallCount),
      );
    }

    this.totalBytes +=
      chunk.ticks.byteLength +
      chunk.simTimes.byteLength +
      chunk.entityData.byteLength +
      chunk.spinnerAngles.byteLength +
      chunk.pistonPositions.byteLength +
      chunk.sawbladeState.byteLength +
      chunk.sawbladePos.byteLength +
      chunk.windZoneIntensity.byteLength +
      chunk.closingWallState.byteLength +
      chunk.closingWallPos.byteLength +
      chunk.gateData.byteLength +
      chunk.blackHoleData.byteLength +
      chunk.blackHoleMode.byteLength +
      chunk.gravityFlipPhase.byteLength +
      chunk.gravityFlipData.byteLength +
      chunk.laserPhase.byteLength +
      chunk.laserMeta.byteLength +
      chunk.laserData.byteLength +
      chunk.lavaY.byteLength +
      chunk.lavaDirection.byteLength +
      chunk.lavaStage.byteLength +
      chunk.aliveCounts.byteLength +
      chunk.infectedCounts.byteLength +
      chunk.top3Ids.byteLength +
      chunk.bannerIndices.byteLength;
  }

  markComplete(actualDurationSec: number, winner: WinnerRecord | null): void {
    this.complete = true;
    this.finalDurationSec = Math.max(0, actualDurationSec);
    this.winnerRecord = winner;
    if (this.finalDurationSec > this.maxBufferedSec) {
      this.maxBufferedSec = this.finalDurationSec;
    }
  }

  /** Pre-allocates reusable `SimulationView` scratch structures once per scene reset. */
  createScratch(
    arena: Arena,
    entityMeta: readonly ScrubEntityMeta[],
    baseTimelineEvents: readonly TimelineEvent[],
  ): ScrubViewScratch {
    const entities: EntityRecord[] = new Array<EntityRecord>(entityMeta.length);
    for (let i = 0; i < entityMeta.length; i++) {
      const m = entityMeta[i] as ScrubEntityMeta;
      entities[i] = {
        id: m.id,
        name: m.name,
        colorHex: m.colorHex,
        bodyHandle: -1,
        colliderHandle: -1,
        appendageBodyHandles: [],
        appendageJointHandles: [],
        appendageParts: [],
        hasWings: m.hasWings,
        wingOffsetTicks: m.wingOffsetTicks,
        phaseOffset: m.phaseOffset,
        alive: true,
        spawnAtSec: 0,
        infected: false,
        isPanicking: false,
        radius: 0.3,
        lastGrowthTick: -1,
        idleTicks: 0,
        eliminatedAtTick: null,
        eliminatedBy: null,
        prevX: 0,
        prevY: 0,
        prevAngle: 0,
        x: 0,
        y: 0,
        angle: 0,
        vx: 0,
        vy: 0,
        speed: 0,
        progressScore: 0,
      };
    }

    const kinematics: KinematicObstacle[] = arena.kinematics.map((k) => ({
      ...k,
      angle: k.angle,
    }));

    const pistons: PistonObstacle[] = arena.pistons.map((p) => ({
      ...p,
      prevX: p.x,
      prevY: p.y,
      x: p.x,
      y: p.y,
    }));

    const sawblades: SawbladeObstacle[] = this.sawbladeMeta.map((m) => ({
      id: m.id,
      kind: 'sawblade',
      originX: m.originX,
      originY: m.originY,
      axisX: m.axisX,
      axisY: m.axisY,
      travel: m.travel,
      patrolSpeed: m.patrolSpeed,
      phaseOffset: m.phaseOffset,
      radius: m.radius,
      spinRadPerSec: m.spinRadPerSec,
      x: m.originX,
      y: m.originY,
      prevX: m.originX,
      prevY: m.originY,
      angle: m.phaseOffset,
      prevAngle: m.phaseOffset,
      state: 'inactive',
      ...copyScheduleFields(m),
    }));

    const windZones: WindZoneObstacle[] = this.windZoneMeta.map((m) => ({
      id: m.id,
      kind: 'windZone',
      x: m.x,
      y: m.y,
      width: m.width,
      height: m.height,
      dirX: m.dirX,
      dirY: m.dirY,
      angle: m.angle,
      accel: m.accel,
      pulseIntervalSec: m.pulseIntervalSec,
      dutyCycle: m.dutyCycle,
      phaseOffset: m.phaseOffset,
      deployed: false,
      intensity: 0,
      ...copyScheduleFields(m),
    }));

    const closingWalls: ClosingWallObstacle[] = this.closingWallMeta.map((m) => ({
      id: m.id,
      kind: 'closingWall',
      originX: m.originX,
      originY: m.originY,
      width: m.width,
      height: m.height,
      axisX: m.axisX,
      axisY: m.axisY,
      maxTravel: m.maxTravel,
      closeSpeed: m.closeSpeed,
      lethalOnTouch: m.lethalOnTouch,
      x: m.originX,
      y: m.originY,
      prevX: m.originX,
      prevY: m.originY,
      travel: 0,
      prevTravel: 0,
      state: 'inactive',
      ...copyScheduleFields(m),
    }));

    const lavaZones: LavaZoneObstacle[] = (arena.lavaZones ?? []).map((lz) => ({ ...lz }));
    const blackHoles: BlackHoleObstacle[] = (arena.blackHoles ?? []).map((bh) => ({ ...bh }));
    const laserBeams: LaserBeamObstacle[] = (arena.laserBeams ?? []).map((lb) => ({ ...lb }));
    const suddenDeathGates: SuddenDeathGateObstacle[] = (arena.suddenDeathGates ?? []).map((g) => ({
      ...g,
    }));

    const clonedArena: Arena = {
      presetId: arena.presetId,
      label: arena.label,
      orientation: arena.orientation,
      conveyorSpeed: arena.conveyorSpeed,
      finishLineX: arena.finishLineX,
      bounds: arena.bounds,
      spawn: arena.spawn,
      spawnZones: arena.spawnZones,
      finishGates: arena.finishGates,
      gateZoneY: arena.gateZoneY,
      statics: arena.statics,
      kinematics,
      pistons,
      boostPads: arena.boostPads,
      conveyorBelts: arena.conveyorBelts,
      sawblades: arena.sawblades,
      windZones: arena.windZones,
      closingWalls: arena.closingWalls,
      lavaZones,
      blackHoles,
      laserBeams,
      suddenDeathGates,
      preStep: () => {
        // Read-only visual preview arena
      },
    };

    const ranking: number[] = [];
    const seenTop = new Uint8Array(Math.max(1, entityMeta.length));
    const timelineEvents: TimelineEvent[] = baseTimelineEvents.map((e) => ({ ...e }));

    const view: MutableScrubView = {
      entities,
      arena: clonedArena,
      pistons,
      boostPads: arena.boostPads,
      conveyorBelts: arena.conveyorBelts,
      sawblades,
      windZones,
      closingWalls,
      lavaZones,
      blackHoles,
      laserBeams,
      suddenDeathGates,
      tick: 0,
      simTime: 0,
      seed: this.seed,
      aliveCount: entityMeta.length,
      infectedCount: 0,
      hazards: {
        lavaActive: false,
        lavaDirection: 'bottom',
        lavaFront: null,
        lavaY: null,
        lavaStage: 0,
        bannerText: null,
        suddenDeathGate: null,
        blackHole: null,
        gravityFlip: null,
        laserSweeper: null,
      },
      blackHole: null,
      gravityFlip: null,
      laserSweeper: null,
      winner: null,
      timelineEvents,
      getRanking: () => ranking,
    };

    return {
      entities,
      kinematics,
      pistons,
      sawblades,
      windZones,
      closingWalls,
      lavaZones,
      blackHoles,
      laserBeams,
      suddenDeathGates,
      arena: clonedArena,
      ranking,
      seenTop,
      timelineEvents,
      baseTimelineEvents: baseTimelineEvents.map((e) => ({ ...e })),
      view,
    };
  }

  /**
   * Materializes a `SimulationView` at `timeSec` with lightweight linear interpolation between
   * adjacent cached frames, exact `progressScore` ranking parity for `AutoDirectorCamera`,
   * and zero per-frame object churn when reusing `scratch`.
   */
  materializeSimulationView(timeSec: number, scratch: ScrubViewScratch): SimulationView | null {
    if (this.totalFrames === 0) return null;

    const clampedTime = clamp(timeSec, 0, this.maxBufferedSec);
    const { idx0, idx1, u } = this.findBracketingFrames(clampedTime);
    const c0 = this.resolveCursor(idx0);
    const c1 = this.resolveCursor(idx1);
    const useRightDiscrete = u >= 0.5;
    const discrete = useRightDiscrete ? c1 : c0;

    // Velocity estimation pair (when idx0 === idx1 and idx0 > 0, use [idx0-1, idx0] so eyes/speed stay live)
    const velA = idx0 === idx1 && idx0 > 0 ? this.resolveCursor(idx0 - 1) : c0;
    const velB = c1;
    const velT0 = velA.chunk.simTimes[velA.localIdx] ?? 0;
    const velT1 = velB.chunk.simTimes[velB.localIdx] ?? velT0;
    const velDt = velT1 - velT0;
    const invVelDt = velDt > 1e-5 ? 1 / velDt : 0;

    const t0 = c0.chunk.simTimes[c0.localIdx] ?? 0;
    const t1 = c1.chunk.simTimes[c1.localIdx] ?? t0;
    const interpTime = idx0 === idx1 ? t0 : t0 + (t1 - t0) * u;
    const interpTick = Math.round(interpTime / FIXED_DT);

    // 1. Entities: interpolate position/angle/radius when alive in both frames; compute progressScore
    const ents = scratch.entities;
    const nEnt = Math.min(this.entityCount, ents.length);
    const floorY = scratch.arena.bounds.maxY;
    const isHorizontal = scratch.arena.orientation === 'horizontal';
    const survivalRanking = this.survivalRanking;

    const e0Base = c0.localIdx * c0.chunk.entityCount * SCRUB_ENTITY_STRIDE;
    const e1Base = c1.localIdx * c1.chunk.entityCount * SCRUB_ENTITY_STRIDE;
    const vABase = velA.localIdx * velA.chunk.entityCount * SCRUB_ENTITY_STRIDE;
    const vBBase = velB.localIdx * velB.chunk.entityCount * SCRUB_ENTITY_STRIDE;
    const d0 = c0.chunk.entityData;
    const d1 = c1.chunk.entityData;
    const dvA = velA.chunk.entityData;
    const dvB = velB.chunk.entityData;

    for (let i = 0; i < nEnt; i++) {
      const e = ents[i] as EntityRecord;
      const off0 = e0Base + i * SCRUB_ENTITY_STRIDE;
      const off1 = e1Base + i * SCRUB_ENTITY_STRIDE;
      const f0 = Math.round(d0[off0 + 4] ?? 0);
      const f1 = Math.round(d1[off1 + 4] ?? 0);
      const alive0 = (f0 & SCRUB_FLAG_ALIVE) !== 0;
      const alive1 = (f1 & SCRUB_FLAG_ALIVE) !== 0;
      const discFlags = useRightDiscrete ? f1 : f0;
      const alive = (discFlags & SCRUB_FLAG_ALIVE) !== 0;

      e.alive = alive;
      e.infected = (discFlags & SCRUB_FLAG_INFECTED) !== 0;
      e.isPanicking = (discFlags & SCRUB_FLAG_PANIC) !== 0;

      if (!alive) {
        e.vx = 0;
        e.vy = 0;
        e.speed = 0;
        continue;
      }

      let x: number;
      let y: number;
      let rot: number;
      let radius: number;

      if (alive0 && alive1 && idx0 !== idx1) {
        const x0 = d0[off0] ?? 0;
        const y0 = d0[off0 + 1] ?? 0;
        const r0 = d0[off0 + 2] ?? 0;
        const rad0 = d0[off0 + 3] ?? 0.3;
        const x1 = d1[off1] ?? x0;
        const y1 = d1[off1 + 1] ?? y0;
        const r1 = d1[off1 + 2] ?? r0;
        const rad1 = d1[off1 + 3] ?? rad0;
        x = x0 + (x1 - x0) * u;
        y = y0 + (y1 - y0) * u;
        rot = lerpAngleShortest(r0, r1, u);
        radius = rad0 + (rad1 - rad0) * u;
      } else {
        const src = useRightDiscrete ? d1 : d0;
        const off = useRightDiscrete ? off1 : off0;
        x = src[off] ?? 0;
        y = src[off + 1] ?? 0;
        rot = src[off + 2] ?? 0;
        radius = src[off + 3] ?? 0.3;
      }

      // Derive velocity from bracketing frames when alive in both endpoints
      let vx = 0;
      let vy = 0;
      if (invVelDt > 0) {
        const oA = vABase + i * SCRUB_ENTITY_STRIDE;
        const oB = vBBase + i * SCRUB_ENTITY_STRIDE;
        const aAlive = (Math.round(dvA[oA + 4] ?? 0) & SCRUB_FLAG_ALIVE) !== 0;
        const bAlive = (Math.round(dvB[oB + 4] ?? 0) & SCRUB_FLAG_ALIVE) !== 0;
        if (aAlive && bAlive) {
          vx = ((dvB[oB] ?? x) - (dvA[oA] ?? x)) * invVelDt;
          vy = ((dvB[oB + 1] ?? y) - (dvA[oA + 1] ?? y)) * invVelDt;
        }
      }

      e.prevX = x;
      e.prevY = y;
      e.prevAngle = rot;
      e.x = x;
      e.y = y;
      e.angle = rot;
      e.radius = radius;
      e.vx = vx;
      e.vy = vy;
      e.speed = Math.hypot(vx, vy);
      // Guardrail #3: exact EntityManager progressScore formula (vertical or horizontal)
      e.progressScore = isHorizontal ? x : survivalRanking ? floorY - y : y;
    }

    // 2. Kinematic obstacle angles (monotonically spinning gears) + Piston positions
    const kins = scratch.kinematics;
    const nKin = Math.min(this.kinematicCount, kins.length);
    const k0Base = c0.localIdx * c0.chunk.kinematicCount;
    const k1Base = c1.localIdx * c1.chunk.kinematicCount;
    for (let i = 0; i < nKin; i++) {
      const k = kins[i] as KinematicObstacle;
      const a0 = c0.chunk.spinnerAngles[k0Base + i] ?? 0;
      const a1 = c1.chunk.spinnerAngles[k1Base + i] ?? a0;
      k.angle = idx0 === idx1 ? a0 : a0 + (a1 - a0) * u;
    }

    // Guardrail #3 (zero-RAM phase01/inCrushWindow parity) & smooth piston interpolation
    if (this.pistonCount > 0 && scratch.pistons.length > 0) {
      const pistons = scratch.pistons;
      const nPis = Math.min(this.pistonCount, pistons.length);
      const p0Base = c0.localIdx * c0.chunk.pistonCount * SCRUB_PISTON_STRIDE;
      const p1Base = c1.localIdx * c1.chunk.pistonCount * SCRUB_PISTON_STRIDE;
      const pd0 = c0.chunk.pistonPositions;
      const pd1 = c1.chunk.pistonPositions;
      for (let i = 0; i < nPis; i++) {
        const ps = pistons[i] as PistonObstacle;
        const off0 = p0Base + i * SCRUB_PISTON_STRIDE;
        const off1 = p1Base + i * SCRUB_PISTON_STRIDE;
        const x0 = pd0[off0] ?? ps.originX;
        const y0 = pd0[off0 + 1] ?? ps.originY;
        const x1 = pd1[off1] ?? x0;
        const y1 = pd1[off1 + 1] ?? y0;
        const px = idx0 === idx1 ? x0 : x0 + (x1 - x0) * u;
        const py = idx0 === idx1 ? y0 : y0 + (y1 - y0) * u;
        ps.prevX = px;
        ps.prevY = py;
        ps.x = px;
        ps.y = py;
        ps.phase01 = computePistonPhase01(interpTime, ps.speedRadPerSec, ps.phaseOffset);
        const crushOn = ps.crushEnabled ?? ps.crushesOrbs;
        if (!isScheduledActive(ps, interpTime)) {
          // Scheduled-inactive: park at mount with no crush window (matches live preStep)
          ps.prevX = ps.originX;
          ps.prevY = ps.originY;
          ps.x = ps.originX;
          ps.y = ps.originY;
          ps.inCrushWindow = false;
        } else if (crushOn && ps.motionProfile === 'crusher') {
          ps.inCrushWindow = isCrusherInCrushWindow(ps.phase01);
        } else if (crushOn) {
          const ext01 = 0.5 * (1 - Math.cos(interpTime * ps.speedRadPerSec + ps.phaseOffset));
          ps.inCrushWindow = ext01 >= 0.35;
        } else {
          ps.inCrushWindow = false;
        }
      }
    }

    // 2.5. Sawblades (Guardrail #2: linear lerp (x, y, monotonic angle) between matching active/deploying frames)
    const activeSawCount = Math.min(c0.chunk.sawbladeCount, c1.chunk.sawbladeCount);
    if (activeSawCount > 0) {
      // Lazily populate scratch.sawblades if chunks arrived after createScratch()
      while (scratch.sawblades.length < activeSawCount && scratch.sawblades.length < this.sawbladeMeta.length) {
        const m = this.sawbladeMeta[scratch.sawblades.length] as ScrubSawbladeMeta;
        scratch.sawblades.push({
          id: m.id,
          kind: 'sawblade',
          originX: m.originX,
          originY: m.originY,
          axisX: m.axisX,
          axisY: m.axisY,
          travel: m.travel,
          patrolSpeed: m.patrolSpeed,
          phaseOffset: m.phaseOffset,
          radius: m.radius,
          spinRadPerSec: m.spinRadPerSec,
          x: m.originX,
          y: m.originY,
          prevX: m.originX,
          prevY: m.originY,
          angle: m.phaseOffset,
          prevAngle: m.phaseOffset,
          state: 'inactive',
          ...copyScheduleFields(m),
        });
      }

      const nSaw = Math.min(activeSawCount, scratch.sawblades.length);
      const st0Base = c0.localIdx * c0.chunk.sawbladeCount;
      const st1Base = c1.localIdx * c1.chunk.sawbladeCount;
      const pos0Base = c0.localIdx * c0.chunk.sawbladeCount * SCRUB_SAWBLADE_STRIDE;
      const pos1Base = c1.localIdx * c1.chunk.sawbladeCount * SCRUB_SAWBLADE_STRIDE;
      const sSt0 = c0.chunk.sawbladeState;
      const sSt1 = c1.chunk.sawbladeState;
      const sPos0 = c0.chunk.sawbladePos;
      const sPos1 = c1.chunk.sawbladePos;

      for (let i = 0; i < nSaw; i++) {
        const saw = scratch.sawblades[i] as SawbladeObstacle;
        const code0 = sSt0[st0Base + i] ?? 0;
        const code1 = sSt1[st1Base + i] ?? 0;
        const off0 = pos0Base + i * SCRUB_SAWBLADE_STRIDE;
        const off1 = pos1Base + i * SCRUB_SAWBLADE_STRIDE;

        let sx: number;
        let sy: number;
        let sAngle: number;
        let stateCode: number;

        if (code0 > 0 && code0 === code1 && idx0 !== idx1) {
          const x0 = sPos0[off0] ?? saw.originX;
          const y0 = sPos0[off0 + 1] ?? saw.originY;
          const a0 = sPos0[off0 + 2] ?? saw.phaseOffset;
          const x1 = sPos1[off1] ?? x0;
          const y1 = sPos1[off1 + 1] ?? y0;
          const a1 = sPos1[off1 + 2] ?? a0;
          sx = x0 + (x1 - x0) * u;
          sy = y0 + (y1 - y0) * u;
          sAngle = a0 + (a1 - a0) * u;
          stateCode = code0;
        } else {
          const srcPos = useRightDiscrete ? sPos1 : sPos0;
          const srcOff = useRightDiscrete ? off1 : off0;
          sx = srcPos[srcOff] ?? saw.originX;
          sy = srcPos[srcOff + 1] ?? saw.originY;
          sAngle = srcPos[srcOff + 2] ?? saw.phaseOffset;
          stateCode = useRightDiscrete ? code1 : code0;
        }

        saw.prevX = sx;
        saw.prevY = sy;
        saw.prevAngle = sAngle;
        saw.x = sx;
        saw.y = sy;
        saw.angle = sAngle;
        saw.state = decodeSawbladeStateCode(stateCode);
      }
    }

    // 2.6. Wind Zones (Guardrail #1: 1-byte encoding with smooth interpolation across deployed frames
    //      and clean snap across 0 <-> >=1 onset boundary so physical turbine nozzles never pop)
    const activeWindCount = Math.min(c0.chunk.windZoneCount, c1.chunk.windZoneCount);
    if (activeWindCount > 0) {
      while (
        scratch.windZones.length < activeWindCount &&
        scratch.windZones.length < this.windZoneMeta.length
      ) {
        const m = this.windZoneMeta[scratch.windZones.length] as ScrubWindZoneMeta;
        scratch.windZones.push({
          id: m.id,
          kind: 'windZone',
          x: m.x,
          y: m.y,
          width: m.width,
          height: m.height,
          dirX: m.dirX,
          dirY: m.dirY,
          angle: m.angle,
          accel: m.accel,
          pulseIntervalSec: m.pulseIntervalSec,
          dutyCycle: m.dutyCycle,
          phaseOffset: m.phaseOffset,
          deployed: false,
          intensity: 0,
          ...copyScheduleFields(m),
        });
      }

      const nWind = Math.min(activeWindCount, scratch.windZones.length);
      const w0Base = c0.localIdx * c0.chunk.windZoneCount;
      const w1Base = c1.localIdx * c1.chunk.windZoneCount;
      const wArr0 = c0.chunk.windZoneIntensity;
      const wArr1 = c1.chunk.windZoneIntensity;

      for (let i = 0; i < nWind; i++) {
        const zone = scratch.windZones[i] as WindZoneObstacle;
        const code0 = wArr0[w0Base + i] ?? 0;
        const code1 = wArr1[w1Base + i] ?? 0;

        if (code0 >= 1 && code1 >= 1 && idx0 !== idx1) {
          const d0 = decodeWindZoneByte(code0);
          const d1 = decodeWindZoneByte(code1);
          zone.deployed = true;
          zone.intensity = clamp(d0.intensity + (d1.intensity - d0.intensity) * u, 0, 1);
        } else {
          const disc = decodeWindZoneByte(useRightDiscrete ? code1 : code0);
          zone.deployed = disc.deployed;
          zone.intensity = disc.intensity;
        }
      }
    }

    // 2.7. Closing Walls (Guardrail #5: park-free origin coords, linear lerp across active states,
    //      clean snap across 0 <-> >=1 boundary, exact travel recomputed for hydraulic struts)
    const activeWallCount = Math.min(c0.chunk.closingWallCount, c1.chunk.closingWallCount);
    if (activeWallCount > 0) {
      while (
        scratch.closingWalls.length < activeWallCount &&
        scratch.closingWalls.length < this.closingWallMeta.length
      ) {
        const m = this.closingWallMeta[scratch.closingWalls.length] as ScrubClosingWallMeta;
        scratch.closingWalls.push({
          id: m.id,
          kind: 'closingWall',
          originX: m.originX,
          originY: m.originY,
          width: m.width,
          height: m.height,
          axisX: m.axisX,
          axisY: m.axisY,
          maxTravel: m.maxTravel,
          closeSpeed: m.closeSpeed,
          lethalOnTouch: m.lethalOnTouch,
          x: m.originX,
          y: m.originY,
          prevX: m.originX,
          prevY: m.originY,
          travel: 0,
          prevTravel: 0,
          state: 'inactive',
          ...copyScheduleFields(m),
        });
      }

      const nWall = Math.min(activeWallCount, scratch.closingWalls.length);
      const st0Base = c0.localIdx * c0.chunk.closingWallCount;
      const st1Base = c1.localIdx * c1.chunk.closingWallCount;
      const pos0Base = c0.localIdx * c0.chunk.closingWallCount * SCRUB_CLOSING_WALL_STRIDE;
      const pos1Base = c1.localIdx * c1.chunk.closingWallCount * SCRUB_CLOSING_WALL_STRIDE;
      const wSt0 = c0.chunk.closingWallState;
      const wSt1 = c1.chunk.closingWallState;
      const wPos0 = c0.chunk.closingWallPos;
      const wPos1 = c1.chunk.closingWallPos;

      for (let i = 0; i < nWall; i++) {
        const wall = scratch.closingWalls[i] as ClosingWallObstacle;
        const code0 = wSt0[st0Base + i] ?? 0;
        const code1 = wSt1[st1Base + i] ?? 0;
        const off0 = pos0Base + i * SCRUB_CLOSING_WALL_STRIDE;
        const off1 = pos1Base + i * SCRUB_CLOSING_WALL_STRIDE;

        let wx: number;
        let wy: number;
        let stateCode: number;

        if (code0 >= 1 && code1 >= 1 && idx0 !== idx1) {
          const x0 = wPos0[off0] ?? wall.originX;
          const y0 = wPos0[off0 + 1] ?? wall.originY;
          const x1 = wPos1[off1] ?? x0;
          const y1 = wPos1[off1 + 1] ?? y0;
          wx = x0 + (x1 - x0) * u;
          wy = y0 + (y1 - y0) * u;
          stateCode = code0 === code1 ? code0 : useRightDiscrete ? code1 : code0;
        } else {
          // Guardrail #5: snap cleanly across 0 <-> >=1 state boundary
          const srcPos = useRightDiscrete ? wPos1 : wPos0;
          const srcOff = useRightDiscrete ? off1 : off0;
          stateCode = useRightDiscrete ? code1 : code0;
          if (stateCode === 0) {
            wx = wall.originX;
            wy = wall.originY;
          } else {
            wx = srcPos[srcOff] ?? wall.originX;
            wy = srcPos[srcOff + 1] ?? wall.originY;
          }
        }

        const travel =
          stateCode === 0
            ? 0
            : Math.max(0, (wx - wall.originX) * wall.axisX + (wy - wall.originY) * wall.axisY);
        wall.prevX = wx;
        wall.prevY = wy;
        wall.prevTravel = travel;
        wall.x = wx;
        wall.y = wy;
        wall.travel = travel;
        wall.state = decodeClosingWallStateCode(stateCode);
      }
    }

    // 3. Hazard state (Multi-Direction Rising Lava + Sudden Death Gate)
    // Guardrail #5: never interpolate across mismatched directions or inactive frames (X vs Y axis safety)
    const lf0 = c0.chunk.lavaY[c0.localIdx] ?? Number.NaN;
    const lf1 = c1.chunk.lavaY[c1.localIdx] ?? Number.NaN;
    const ld0 = c0.chunk.lavaDirection[c0.localIdx] ?? 0;
    const ld1 = c1.chunk.lavaDirection[c1.localIdx] ?? 0;
    const lava0 = ld0 !== 0 && Number.isFinite(lf0);
    const lava1 = ld1 !== 0 && Number.isFinite(lf1);
    let lavaActive = false;
    let lavaDirection: LavaDirection = 'bottom';
    let lavaFront: number | null = null;
    if (lava0 && lava1 && ld0 === ld1) {
      const dir = decodeLavaDirCode(ld0);
      if (dir !== null) {
        lavaActive = true;
        lavaDirection = dir;
        lavaFront = idx0 === idx1 ? lf0 : lf0 + (lf1 - lf0) * u;
      }
    } else if (useRightDiscrete ? lava1 : lava0) {
      const dir = decodeLavaDirCode(useRightDiscrete ? ld1 : ld0);
      if (dir !== null) {
        lavaActive = true;
        lavaDirection = dir;
        lavaFront = useRightDiscrete ? lf1 : lf0;
      }
    }
    const lavaY = lavaActive && lavaDirection === 'bottom' ? lavaFront : null;
    const lavaStage = discrete.chunk.lavaStage[discrete.localIdx] ?? 0;

    const g0Base = c0.localIdx * SCRUB_GATE_STRIDE;
    const g1Base = c1.localIdx * SCRUB_GATE_STRIDE;
    const g0Active = (c0.chunk.gateData[g0Base] ?? 0) > 0.5;
    const g1Active = (c1.chunk.gateData[g1Base] ?? 0) > 0.5;
    let suddenDeathGate: SuddenDeathGateRenderState | null = null;
    if (g0Active && g1Active && idx0 !== idx1) {
      const gd0 = c0.chunk.gateData;
      const gd1 = c1.chunk.gateData;
      const lerpG = (k: number): number => {
        const a = gd0[g0Base + k] ?? 0;
        const b = gd1[g1Base + k] ?? a;
        return a + (b - a) * u;
      };
      suddenDeathGate = {
        active: true,
        progress: lerpG(1),
        leftWall: { x: lerpG(2), y: lerpG(3), width: lerpG(4), height: lerpG(5) },
        rightWall: { x: lerpG(6), y: lerpG(7), width: lerpG(8), height: lerpG(9) },
      };
    } else if (useRightDiscrete ? g1Active : g0Active) {
      const gd = useRightDiscrete ? c1.chunk.gateData : c0.chunk.gateData;
      const gb = useRightDiscrete ? g1Base : g0Base;
      suddenDeathGate = {
        active: true,
        progress: gd[gb + 1] ?? 0,
        leftWall: {
          x: gd[gb + 2] ?? 0,
          y: gd[gb + 3] ?? 0,
          width: gd[gb + 4] ?? 0,
          height: gd[gb + 5] ?? 0,
        },
        rightWall: {
          x: gd[gb + 6] ?? 0,
          y: gd[gb + 7] ?? 0,
          width: gd[gb + 8] ?? 0,
          height: gd[gb + 9] ?? 0,
        },
      };
    }

    // Black Hole Gravity Well state (Guardrail #3: snap coords across onset boundary, lerp intensity only)
    const bh0Base = c0.localIdx * SCRUB_BLACK_HOLE_STRIDE;
    const bh1Base = c1.localIdx * SCRUB_BLACK_HOLE_STRIDE;
    const bhd0 = c0.chunk.blackHoleData;
    const bhd1 = c1.chunk.blackHoleData;
    const bh0Active = (bhd0[bh0Base] ?? 0) > 0.5;
    const bh1Active = (bhd1[bh1Base] ?? 0) > 0.5;
    let blackHole: BlackHoleViewState | null = null;
    if (bh0Active && bh1Active) {
      if (idx0 === idx1) {
        blackHole = {
          active: true,
          x: bhd0[bh0Base + 1] ?? 0,
          y: bhd0[bh0Base + 2] ?? 0,
          pullRadius: bhd0[bh0Base + 3] ?? 0,
          coreRadius: bhd0[bh0Base + 4] ?? 0,
          intensity: bhd0[bh0Base + 5] ?? 0,
          mode: decodeBlackHoleMode(c0.chunk.blackHoleMode[c0.localIdx]),
        };
      } else {
        const lerpBh = (k: number): number => {
          const a = bhd0[bh0Base + k] ?? 0;
          const b = bhd1[bh1Base + k] ?? a;
          return a + (b - a) * u;
        };
        blackHole = {
          active: true,
          x: lerpBh(1),
          y: lerpBh(2),
          pullRadius: lerpBh(3),
          coreRadius: lerpBh(4),
          intensity: clamp(lerpBh(5), 0, 1),
          mode: decodeBlackHoleMode(discrete.chunk.blackHoleMode[discrete.localIdx]),
        };
      }
    } else if (!bh0Active && bh1Active && idx0 !== idx1) {
      const intensity = clamp((bhd1[bh1Base + 5] ?? 0) * u, 0, 1);
      if (intensity > 1e-4) {
        blackHole = {
          active: true,
          x: bhd1[bh1Base + 1] ?? 0,
          y: bhd1[bh1Base + 2] ?? 0,
          pullRadius: bhd1[bh1Base + 3] ?? 0,
          coreRadius: bhd1[bh1Base + 4] ?? 0,
          intensity,
          mode: decodeBlackHoleMode(c1.chunk.blackHoleMode[c1.localIdx]),
        };
      }
    } else if (bh0Active && !bh1Active && idx0 !== idx1) {
      const intensity = clamp((bhd0[bh0Base + 5] ?? 0) * (1 - u), 0, 1);
      if (intensity > 1e-4) {
        blackHole = {
          active: true,
          x: bhd0[bh0Base + 1] ?? 0,
          y: bhd0[bh0Base + 2] ?? 0,
          pullRadius: bhd0[bh0Base + 3] ?? 0,
          coreRadius: bhd0[bh0Base + 4] ?? 0,
          intensity,
          mode: decodeBlackHoleMode(c0.chunk.blackHoleMode[c0.localIdx]),
        };
      }
    }

    // Gravity Flip state: interpolate smoothly within matching phase; snap cleanly across transitions
    const gfCode0 = c0.chunk.gravityFlipPhase[c0.localIdx] ?? 0;
    const gfCode1 = c1.chunk.gravityFlipPhase[c1.localIdx] ?? 0;
    const gf0Base = c0.localIdx * SCRUB_GRAVITY_FLIP_STRIDE;
    const gf1Base = c1.localIdx * SCRUB_GRAVITY_FLIP_STRIDE;
    let gravityFlip: GravityFlipViewState | null = null;
    if (gfCode0 !== 0 && gfCode0 === gfCode1) {
      const phase = decodeGravityFlipPhaseCode(gfCode0);
      if (phase !== null) {
        const gd0 = c0.chunk.gravityFlipData;
        const gd1 = c1.chunk.gravityFlipData;
        const lerpGf = (k: number): number => {
          const a = gd0[gf0Base + k] ?? 0;
          const b = gd1[gf1Base + k] ?? a;
          return idx0 === idx1 ? a : a + (b - a) * u;
        };
        gravityFlip = {
          active: true,
          phase,
          phaseProgress: clamp(lerpGf(0), 0, 1),
          countdownSec: Math.max(0, lerpGf(1)),
          effectiveGravityX: lerpGf(2),
          effectiveGravityY: lerpGf(3),
        };
      }
    } else {
      const discCode = discrete.chunk.gravityFlipPhase[discrete.localIdx] ?? 0;
      const phase = decodeGravityFlipPhaseCode(discCode);
      if (phase !== null) {
        const gd = discrete.chunk.gravityFlipData;
        const gb = discrete.localIdx * SCRUB_GRAVITY_FLIP_STRIDE;
        gravityFlip = {
          active: true,
          phase,
          phaseProgress: clamp(gd[gb] ?? 0, 0, 1),
          countdownSec: Math.max(0, gd[gb + 1] ?? 0),
          effectiveGravityX: gd[gb + 2] ?? 0,
          effectiveGravityY: gd[gb + 3] ?? 0,
        };
      }
    }

    // Laser Sweeper state: interpolate smoothly within matching active phase & beamCount,
    // recomputing beam.angle from materialized endpoints (Guardrail #4); snap cleanly across transitions.
    const lsCode0 = c0.chunk.laserPhase[c0.localIdx] ?? 0;
    const lsCode1 = c1.chunk.laserPhase[c1.localIdx] ?? 0;
    const lsMeta0 = c0.chunk.laserMeta[c0.localIdx] ?? 0;
    const lsMeta1 = c1.chunk.laserMeta[c1.localIdx] ?? 0;
    const lsCnt0 = lsMeta0 & 0x3;
    const lsCnt1 = lsMeta1 & 0x3;
    let laserSweeper: LaserSweeperViewState | null = null;
    if ((lsCode0 === 2 || lsCode0 === 3) && lsCode0 === lsCode1 && lsCnt0 > 0 && lsCnt0 === lsCnt1) {
      const phase = decodeLaserPhaseCode(lsCode0);
      if (phase !== null) {
        const ld0 = c0.chunk.laserData;
        const ld1 = c1.chunk.laserData;
        const b0 = c0.localIdx * SCRUB_LASER_STRIDE;
        const b1 = c1.localIdx * SCRUB_LASER_STRIDE;
        const lerpLs = (k: number): number => {
          const a = ld0[b0 + k] ?? 0;
          const b = ld1[b1 + k] ?? a;
          return idx0 === idx1 ? a : a + (b - a) * u;
        };
        const beams: LaserBeamState[] = [];
        for (let bi = 0; bi < lsCnt0; bi++) {
          const k = 2 + bi * 4;
          const ox = lerpLs(k);
          const oy = lerpLs(k + 1);
          const ex = lerpLs(k + 2);
          const ey = lerpLs(k + 3);
          beams.push({
            originX: ox,
            originY: oy,
            endX: ex,
            endY: ey,
            angle: Math.atan2(ey - oy, ex - ox),
          });
        }
        laserSweeper = {
          active: true,
          phase,
          phaseProgress: clamp(lerpLs(0), 0, 1),
          mode: decodeLaserModeBit(useRightDiscrete ? lsMeta1 : lsMeta0),
          beamHalfWidth: Math.max(0.02, lerpLs(1)),
          beams,
        };
      }
    } else {
      const discCode = discrete.chunk.laserPhase[discrete.localIdx] ?? 0;
      const discMeta = discrete.chunk.laserMeta[discrete.localIdx] ?? 0;
      const discCnt = discMeta & 0x3;
      const phase = decodeLaserPhaseCode(discCode);
      if (phase !== null && discCnt > 0) {
        const ld = discrete.chunk.laserData;
        const lb = discrete.localIdx * SCRUB_LASER_STRIDE;
        const beams: LaserBeamState[] = [];
        for (let bi = 0; bi < discCnt; bi++) {
          const k = lb + 2 + bi * 4;
          const ox = ld[k] ?? 0;
          const oy = ld[k + 1] ?? 0;
          const ex = ld[k + 2] ?? 0;
          const ey = ld[k + 3] ?? 0;
          beams.push({
            originX: ox,
            originY: oy,
            endX: ex,
            endY: ey,
            angle: Math.atan2(ey - oy, ex - ox),
          });
        }
        laserSweeper = {
          active: true,
          phase,
          phaseProgress: clamp(ld[lb] ?? 0, 0, 1),
          mode: decodeLaserModeBit(discMeta),
          beamHalfWidth: Math.max(0.02, ld[lb + 1] ?? 0.15),
          beams,
        };
      }
    }

    const bannerIdx = discrete.chunk.bannerIndices[discrete.localIdx] ?? -1;
    const bannerText =
      bannerIdx >= 0 ? (discrete.chunk.bannerTable[bannerIdx] ?? null) : null;

    // 4. Ranking: preserve cached Top 3 first, then sort remaining alive entities by progressScore
    //    (Guardrail #3: exact AutoDirectorCamera cluster & showdown framing parity)
    const ranking = scratch.ranking;
    ranking.length = 0;
    const seen = scratch.seenTop;
    seen.fill(0);

    const topBase = discrete.localIdx * 3;
    for (let k = 0; k < 3; k++) {
      const id = discrete.chunk.top3Ids[topBase + k] ?? -1;
      if (id >= 0 && id < nEnt && seen[id] === 0 && ents[id]?.alive) {
        seen[id] = 1;
        ranking.push(id);
      }
    }
    const tailStart = ranking.length;
    for (let i = 0; i < nEnt; i++) {
      if (seen[i] === 0 && ents[i]?.alive) {
        ranking.push(i);
      }
    }
    if (ranking.length - tailStart > 1) {
      // Insertion/timsort tail in-place by progressScore desc, ties by ascending id
      const tail = ranking.slice(tailStart);
      tail.sort((a, b) => {
        const ea = ents[a] as EntityRecord;
        const eb = ents[b] as EntityRecord;
        return eb.progressScore - ea.progressScore || a - b;
      });
      for (let i = 0; i < tail.length; i++) {
        ranking[tailStart + i] = tail[i] as number;
      }
    }

    // 5. Timeline events triggered flags & stage-placed closed-form spatial hazards
    for (let i = 0; i < scratch.lavaZones.length; i++) {
      stepLavaZonePose(scratch.lavaZones[i] as LavaZoneObstacle, interpTime);
    }
    for (let i = 0; i < scratch.blackHoles.length; i++) {
      stepBlackHoleObstacle(scratch.blackHoles[i] as BlackHoleObstacle, interpTime);
    }
    for (let i = 0; i < scratch.laserBeams.length; i++) {
      stepLaserBeamObstacle(
        scratch.laserBeams[i] as LaserBeamObstacle,
        interpTime,
        scratch.arena.bounds,
      );
    }
    for (let i = 0; i < scratch.suddenDeathGates.length; i++) {
      stepSuddenDeathGateObstacle(
        scratch.suddenDeathGates[i] as SuddenDeathGateObstacle,
        interpTime,
      );
    }
    for (let i = 0; i < scratch.timelineEvents.length; i++) {
      const ev = scratch.timelineEvents[i] as TimelineEvent;
      ev.triggered = ev.timeSec <= interpTime + 1e-6;
    }

    // 6. Winner & HUD scalar state
    const winner =
      this.winnerRecord !== null && clampedTime >= this.winnerRecord.timeSec - 1e-4
        ? this.winnerRecord
        : null;

    const view = scratch.view;
    view.tick = interpTick;
    view.simTime = interpTime;
    view.seed = this.seed;
    view.aliveCount = discrete.chunk.aliveCounts[discrete.localIdx] ?? ranking.length;
    view.infectedCount = discrete.chunk.infectedCounts[discrete.localIdx] ?? 0;
    view.hazards = {
      lavaActive,
      lavaDirection,
      lavaFront,
      lavaY,
      lavaStage,
      bannerText,
      suddenDeathGate,
      blackHole,
      gravityFlip,
      laserSweeper,
    };
    view.blackHole = blackHole;
    view.gravityFlip = gravityFlip;
    view.laserSweeper = laserSweeper;
    view.winner = winner;

    return view;
  }

  private getFrameTimeAt(globalIdx: number): number {
    const c = this.resolveCursor(globalIdx);
    return c.chunk.simTimes[c.localIdx] ?? 0;
  }

  private resolveCursor(globalIdx: number): FrameCursor {
    const clamped = clamp(globalIdx, 0, this.totalFrames - 1);
    let lo = 0;
    let hi = this.chunks.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      const start = this.chunkStartIndex[mid] ?? 0;
      if (start <= clamped) lo = mid;
      else hi = mid - 1;
    }
    const chunk = this.chunks[lo] as ScrubCacheChunk;
    const localIdx = clamped - (this.chunkStartIndex[lo] ?? 0);
    return { chunk, localIdx };
  }

  private findBracketingFrames(timeSec: number): { idx0: number; idx1: number; u: number } {
    const last = this.totalFrames - 1;
    if (last <= 0) return { idx0: 0, idx1: 0, u: 0 };

    const firstT = this.getFrameTimeAt(0);
    if (timeSec <= firstT) return { idx0: 0, idx1: 0, u: 0 };

    const lastT = this.getFrameTimeAt(last);
    if (timeSec >= lastT) return { idx0: last, idx1: last, u: 0 };

    // Binary search largest idx0 where time[idx0] <= timeSec
    let lo = 0;
    let hi = last;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.getFrameTimeAt(mid) <= timeSec) lo = mid;
      else hi = mid - 1;
    }
    const idx0 = lo;
    const idx1 = Math.min(last, idx0 + 1);
    const t0 = this.getFrameTimeAt(idx0);
    const t1 = this.getFrameTimeAt(idx1);
    const span = t1 - t0;
    if (span <= 1e-6) return { idx0, idx1: idx0, u: 0 };
    return { idx0, idx1, u: clamp((timeSec - t0) / span, 0, 1) };
  }
}
