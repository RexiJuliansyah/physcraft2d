import RAPIER from '@dimforge/rapier2d-compat';
import { driveAppendagesPreStep, rescaleAppendageAnchors } from './AppendageFactory';
import { isScheduledActive } from './ObjectSchedule';
import { ensureRapierInit } from './rapierInit';
import { PRNG } from './PRNG';
import { EventBus } from './EventBus';
import { EntityManager } from './EntityManager';
import { TimelineScheduler } from './TimelineScheduler';
import {
  FIXED_DT,
  MAX_CLOSING_WALLS,
  MAX_FAST_FORWARD_TICKS,
  MAX_SAWBLADES,
  MAX_WIND_ZONES,
  PIXELS_PER_METER,
  clamp,
  getPistonLocalDims,
  sanitizeConfig,
} from './constants';
import { buildArenaFromBlueprint } from '../obstacles/StageBuilder';
import { pointToSegmentDistance } from '../rules/LaserSweeperRule';
import type {
  Arena,
  ArenaFactory,
  BlackHoleObstacle,
  BlackHoleViewState,
  BoostPadObstacle,
  ClosingWallObstacle,
  ConveyorBeltObstacle,
  EntityRecord,
  GravityFlipViewState,
  HazardRenderState,
  LaserBeamObstacle,
  LaserSweeperViewState,
  LavaZoneObstacle,
  PistonObstacle,
  RapierWorld,
  RuleConfigEntry,
  RuleContext,
  RulePlugin,
  RuleStackConfig,
  SawbladeObstacle,
  SimConfig,
  SimulationView,
  SuddenDeathGateObstacle,
  TimelineEvent,
  WindZoneObstacle,
  WinnerRecord,
} from './types';

type EventQueue = InstanceType<typeof RAPIER.EventQueue>;

/** Consecutive low-speed ticks (1.5s) before applying deterministic anti-stall nudge above basin. */
const IDLE_NUDGE_THRESHOLD_TICKS = 90;
/** Hard maximum entity speed (m/s) enforced on Boost Pad & Wind Zone forces to prevent wall tunneling. */
const MAX_BOOST_SPEED_MPS = 30.0;
/** Fraction of velocity perpendicular to the boost pad launch axis retained on launch. */
const BOOST_PERP_RETENTION = 0.35;
/** Per-(entityId, zoneId) windGustHit event cooldown in fixed 60 Hz ticks (0.5s). */
const WIND_GUST_HIT_COOLDOWN_TICKS = 30;

export interface RuleRunner {
  load(config: RuleStackConfig): void;
  isEnabled(id: RuleConfigEntry['id']): boolean;
  hasEliminationRule(): boolean;
  syncConfig(config: RuleStackConfig, ctx?: RuleContext): void;
  syncWorldGravity?(world: RapierWorld | null, simTime: number, baseGravity: number): void;
  onInit(ctx: RuleContext): void;
  onPreStep(ctx: RuleContext): void;
  onCollision(ctx: RuleContext, aHandle: number, bHandle: number, impulse: number): void;
  onContactForce(ctx: RuleContext, aHandle: number, bHandle: number, forceMagnitude: number): void;
  onPostStep(ctx: RuleContext): void;
  getHazardState(): HazardRenderState;
}

const EMPTY_HAZARDS: HazardRenderState = {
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
};

const EMPTY_LAVA_ZONES: readonly LavaZoneObstacle[] = [];
const EMPTY_BLACK_HOLES: readonly BlackHoleObstacle[] = [];
const EMPTY_LASER_BEAMS: readonly LaserBeamObstacle[] = [];
const EMPTY_SUDDEN_DEATH_GATES: readonly SuddenDeathGateObstacle[] = [];

/**
 * Canonical fixed-timestep orchestrator (headless — no DOM, no renderer, no store).
 *
 * Tick lifecycle (AGENTS.md):
 *   snapshotPrev → rules.onPreStep → driveAppendagesPreStep → antiIdleNudge → arena.preStep
 *   → world.step → drainCollisionEvents + drainContactForceEvents (queue only)
 *   → processQueuedEvents → flushDeferredWorldMutations → syncCurrent
 *   → rules.onPostStep → flushDeferredWorldMutations → tick++ → evaluateWinner → timeline.evaluate
 */
export class SimulationEngine implements SimulationView {
  readonly events = new EventBus();
  private readonly entityManager = new EntityManager();
  private readonly timeline = new TimelineScheduler();

  private world: RapierWorld | null = null;
  private eventQueue: EventQueue | null = null;
  private currentArena: Arena | null = null;
  private rng = new PRNG(0);
  private cfg: SimConfig;
  private tickCount = 0;
  private winnerRecord: WinnerRecord | null = null;

  private readonly pendingCollisions: number[] = []; // flat [h1, h2, ...]
  private readonly pendingContactForces: number[] = []; // flat [h1, h2, force, ...]
  private readonly pendingRemovals = new Map<number, string>();
  private readonly pendingRadius = new Map<number, number>();
  /** Per-(entityId, padId) deterministic cooldown map keyed by `entityId * 4096 + padId`. */
  private readonly boostPadCooldowns = new Map<number, number>();
  /** Per-(entityId, zoneId) deterministic windGustHit cooldown map keyed by `entityId * 4096 + zoneId`. */
  private readonly windGustCooldowns = new Map<number, number>();
  /** Guardrail #2: reusable zero-allocation unified buffer of stage + rule sawblades (cap 16). */
  private readonly mergedSawblades: SawbladeObstacle[] = [];
  /** Reusable zero-allocation unified buffer of stage + rule wind zones (cap 12). */
  private readonly mergedWindZones: WindZoneObstacle[] = [];
  /** Reusable zero-allocation unified buffer of stage + rule closing walls (cap 8). */
  private readonly mergedClosingWalls: ClosingWallObstacle[] = [];

  private constructor(
    private readonly arenaFactory: ArenaFactory,
    private readonly rules: RuleRunner | null,
    config: SimConfig,
  ) {
    this.cfg = sanitizeConfig(config);
  }

  static async create(
    arenaFactory: ArenaFactory,
    config: SimConfig,
    rules: RuleRunner | null = null,
  ): Promise<SimulationEngine> {
    await ensureRapierInit();
    const engine = new SimulationEngine(arenaFactory, rules, config);
    engine.reset(config);
    return engine;
  }

  // ---------------------------------------------------------------------------
  // Read-only view
  // ---------------------------------------------------------------------------
  get entities(): readonly EntityRecord[] {
    return this.entityManager.all;
  }
  get arena(): Arena {
    if (!this.currentArena) throw new Error('SimulationEngine: not initialized');
    return this.currentArena;
  }
  get pistons(): readonly PistonObstacle[] {
    return this.arena.pistons;
  }
  get boostPads(): readonly BoostPadObstacle[] {
    return this.arena.boostPads;
  }
  get conveyorBelts(): readonly ConveyorBeltObstacle[] {
    return this.arena.conveyorBelts;
  }
  get sawblades(): readonly SawbladeObstacle[] {
    return this.mergedSawblades;
  }
  get windZones(): readonly WindZoneObstacle[] {
    return this.mergedWindZones;
  }
  get closingWalls(): readonly ClosingWallObstacle[] {
    return this.mergedClosingWalls;
  }
  get lavaZones(): readonly LavaZoneObstacle[] {
    return this.currentArena?.lavaZones ?? EMPTY_LAVA_ZONES;
  }
  get blackHoles(): readonly BlackHoleObstacle[] {
    return this.currentArena?.blackHoles ?? EMPTY_BLACK_HOLES;
  }
  get laserBeams(): readonly LaserBeamObstacle[] {
    return this.currentArena?.laserBeams ?? EMPTY_LASER_BEAMS;
  }
  get suddenDeathGates(): readonly SuddenDeathGateObstacle[] {
    return this.currentArena?.suddenDeathGates ?? EMPTY_SUDDEN_DEATH_GATES;
  }
  get tick(): number {
    return this.tickCount;
  }
  get simTime(): number {
    return this.tickCount * FIXED_DT;
  }
  get seed(): number {
    return this.cfg.seed;
  }
  get aliveCount(): number {
    return this.entityManager.aliveCount;
  }
  get infectedCount(): number {
    return this.entityManager.infectedCount;
  }
  get hazards(): HazardRenderState {
    return this.rules ? this.rules.getHazardState() : EMPTY_HAZARDS;
  }
  get blackHole(): BlackHoleViewState | null {
    return this.hazards.blackHole;
  }
  get gravityFlip(): GravityFlipViewState | null {
    return this.hazards.gravityFlip;
  }
  get laserSweeper(): LaserSweeperViewState | null {
    return this.hazards.laserSweeper;
  }
  /** Active Rapier world horizontal gravity (non-zero during Left/Right Gravity Shift). */
  get activeWorldGravityX(): number {
    return this.world ? this.world.gravity.x : 0;
  }
  /** Active Rapier world vertical gravity (differs from `config.gravity` during Gravity Flip). */
  get activeWorldGravityY(): number {
    return this.world ? this.world.gravity.y : this.cfg.gravity;
  }
  get winner(): WinnerRecord | null {
    return this.winnerRecord;
  }
  get timelineEvents(): readonly TimelineEvent[] {
    return this.timeline.getEvents();
  }
  get config(): Readonly<SimConfig> {
    return this.cfg;
  }
  getRanking(): readonly number[] {
    return this.entityManager.getRanking();
  }
  cloneTimelineEvents(): TimelineEvent[] {
    return this.timeline.cloneEvents();
  }

  // ---------------------------------------------------------------------------
  // Lifecycle
  // ---------------------------------------------------------------------------
  reset(config: SimConfig): void {
    this.cfg = sanitizeConfig(config);
    this.freeWorld();

    const world = new RAPIER.World({ x: 0, y: this.cfg.gravity });
    world.timestep = FIXED_DT;
    this.world = world;
    this.eventQueue = new RAPIER.EventQueue(true);
    this.rng = new PRNG(this.cfg.seed);
    this.tickCount = 0;
    this.winnerRecord = null;
    this.pendingCollisions.length = 0;
    this.pendingContactForces.length = 0;
    this.pendingRemovals.clear();
    this.pendingRadius.clear();
    this.boostPadCooldowns.clear();
    this.windGustCooldowns.clear();

    const radiusM = this.cfg.baseRadiusPx / PIXELS_PER_METER;
    // Fixed PRNG consumption order: 1) arena, 2) entities + appendages, 3) rule initialization.
    const arena = this.cfg.customStage
      ? buildArenaFromBlueprint(world, RAPIER, this.cfg.customStage, this.cfg.presetId)
      : this.arenaFactory({
          world,
          rapier: RAPIER,
          rng: this.rng,
          presetId: this.cfg.presetId,
          spacingM: this.cfg.obstacleSpacingPx / PIXELS_PER_METER,
          spawnCount: this.cfg.count,
          creatureRadiusM: radiusM,
        });
    this.currentArena = arena;

    const risingLavaEnabled =
      this.cfg.rules.find((r) => r.id === 'rising-lava')?.enabled ?? false;
    this.entityManager.spawnAll(world, RAPIER, this.rng, {
      count: this.cfg.count,
      radiusM,
      elasticity: this.cfg.elasticity,
      spawn: arena.spawn,
      spawnZones: arena.spawnZones,
      floorY: arena.bounds.maxY,
      orientation: arena.orientation,
      survivalRanking: risingLavaEnabled,
      appendages: this.cfg.appendages,
    });

    this.timeline.reset(this.cfg.rules);
    if (this.rules) {
      this.rules.load(this.cfg.rules);
      this.rules.onInit(this.buildRuleContext(world, arena));
    }
    this.refreshMergedSawblades();
    this.refreshMergedWindZones();
    this.refreshMergedClosingWalls();
  }

  dispose(): void {
    this.freeWorld();
    this.events.clear();
  }

  private freeWorld(): void {
    this.eventQueue?.free();
    this.world?.free();
    this.eventQueue = null;
    this.world = null;
    this.entityManager.clear();
  }

  // ---------------------------------------------------------------------------
  // Live parameters (no reset required)
  // ---------------------------------------------------------------------------
  setGravity(gravity: number): void {
    this.cfg = sanitizeConfig({ ...this.cfg, gravity });
    if (this.world) {
      if (this.rules?.syncWorldGravity) {
        this.rules.syncWorldGravity(this.world, this.simTime, this.cfg.gravity);
      } else {
        this.world.gravity = { x: 0, y: this.cfg.gravity };
      }
    }
  }

  setElasticity(elasticity: number): void {
    this.cfg = sanitizeConfig({ ...this.cfg, elasticity });
    if (this.world) this.entityManager.setRestitutionAll(this.world, this.cfg.elasticity);
  }

  syncRules(rules: RuleStackConfig): void {
    this.cfg = sanitizeConfig({ ...this.cfg, rules });
    const ctx =
      this.world && this.currentArena
        ? this.buildRuleContext(this.world, this.currentArena)
        : undefined;
    this.rules?.syncConfig(this.cfg.rules, ctx);
    if (this.world) {
      if (this.rules?.syncWorldGravity) {
        this.rules.syncWorldGravity(this.world, this.simTime, this.cfg.gravity);
      } else {
        this.world.gravity = { x: 0, y: this.cfg.gravity };
      }
    }
    const risingLavaEnabled =
      this.cfg.rules.find((r) => r.id === 'rising-lava')?.enabled ?? false;
    this.entityManager.setSurvivalRanking(risingLavaEnabled);
    this.refreshMergedSawblades();
    this.refreshMergedWindZones();
    this.refreshMergedClosingWalls();
  }

  // ---------------------------------------------------------------------------
  // Deferred mutation API (NEVER called inside Rapier drain callbacks directly)
  // ---------------------------------------------------------------------------
  queueEntityRemoval = (entityId: number, reason: string): void => {
    if (!this.pendingRemovals.has(entityId)) this.pendingRemovals.set(entityId, reason);
  };

  queueRadiusUpdate = (entityId: number, newRadius: number): void => {
    this.pendingRadius.set(entityId, newRadius);
  };

  // ---------------------------------------------------------------------------
  // Fixed step & deterministic fast-forward
  // ---------------------------------------------------------------------------
  stepFixed(): void {
    const world = this.world;
    const queue = this.eventQueue;
    const arena = this.currentArena;
    if (!world || !queue || !arena) return;

    this.entityManager.snapshotPrev();
    const ctx = this.buildRuleContext(world, arena);

    this.rules?.onPreStep(ctx);
    driveAppendagesPreStep(world, this.entityManager.all, this.simTime, this.tickCount);
    this.entityManager.updateScheduledSpawns(world, (this.tickCount + 1) * FIXED_DT);
    this.applyConveyorDrive(world, arena);
    this.applyAntiStallNudges(world, arena);
    arena.preStep((this.tickCount + 1) * FIXED_DT, this.handlePistonSlam);
    this.applyStageBlackHolePull(world, arena);
    this.refreshMergedClosingWalls();

    // Guardrail #2 / #3: pre-step geometric pinch crush & spiked wall detection flushes trapped orbs BEFORE
    // Rapier steps kinematic slabs against opposing walls/floors (prevents violent squeezing/tunneling).
    this.detectCrushedOrbs(arena);
    this.detectClosingWallEliminations(arena);
    this.detectStageSuddenDeathGatePinch(arena);
    if (this.pendingRemovals.size > 0) {
      this.flushDeferredWorldMutations(world);
    }

    world.step(queue);

    // Queue only — never mutate world while Rapier holds the event borrow.
    queue.drainCollisionEvents((h1, h2, started) => {
      if (started) this.pendingCollisions.push(h1, h2);
    });
    queue.drainContactForceEvents((ev) => {
      this.pendingContactForces.push(ev.collider1(), ev.collider2(), ev.totalForceMagnitude());
    });

    this.processQueuedEvents(ctx);
    this.flushDeferredWorldMutations(world);

    this.refreshMergedSawblades();
    this.refreshMergedWindZones();
    this.refreshMergedClosingWalls();
    this.entityManager.syncCurrent(
      world,
      this.hazards,
      arena.gateZoneY,
      arena.pistons,
      this.mergedSawblades,
      this.mergedClosingWalls,
    );
    // Post-step geometric pinch crush & closing wall safety passes
    this.detectCrushedOrbs(arena);
    this.detectClosingWallEliminations(arena);
    this.detectStageSuddenDeathGatePinch(arena);
    this.applyBoostPads(world, arena);
    this.applyWindZones(world);
    this.detectSawbladeSlices();
    this.detectStageLavaZoneEliminations(arena);
    this.detectStageBlackHoleEliminations(arena);
    this.detectStageLaserBeamEliminations(arena);
    this.rules?.onPostStep(ctx);
    this.flushDeferredWorldMutations(world);

    this.tickCount += 1;
    this.evaluateWinner();
    this.timeline.evaluate(this.simTime, this.events.emit);
  }

  /**
   * Deterministic post-step oriented-box Boost Pad launcher.
   * Zero Rapier sensor misses on high-speed orbs, zero extra collision allocations,
   * strict `entityId * 4096 + padId` cooldown enforcement, body wake, and <= 30 m/s speed clamp.
   */
  private applyBoostPads(world: RapierWorld, arena: Arena): void {
    const pads = arena.boostPads;
    if (pads.length === 0) return;

    const tick = this.tickCount;
    const entities = this.entityManager.all;

    for (let pi = 0; pi < pads.length; pi++) {
      const pad = pads[pi] as BoostPadObstacle;
      if (!isScheduledActive(pad, this.simTime)) continue;
      const halfW = pad.width * 0.5;
      const halfH = pad.height * 0.5;
      // Rotate world offset by -angle: cos(-a) = dirX, sin(-a) = -dirY
      const cosNeg = pad.dirX;
      const sinNeg = -pad.dirY;
      const perpX = -pad.dirY;
      const perpY = pad.dirX;

      for (let ei = 0; ei < entities.length; ei++) {
        const e = entities[ei] as EntityRecord;
        if (!e.alive || this.pendingRemovals.has(e.id)) continue;

        const dx = e.x - pad.x;
        const dy = e.y - pad.y;
        const localX = dx * cosNeg - dy * sinNeg;
        const localY = dx * sinNeg + dy * cosNeg;
        const rPad = e.radius * 0.75;
        if (Math.abs(localX) > halfW + rPad || Math.abs(localY) > halfH + rPad) continue;

        const cdKey = e.id * 4096 + pad.id;
        const nextAllowed = this.boostPadCooldowns.get(cdKey);
        if (nextAllowed !== undefined && tick < nextAllowed) continue;

        const body = world.getRigidBody(e.bodyHandle);
        if (!body) continue;

        const v = body.linvel();
        const vx0 = Number.isFinite(v.x) ? v.x : 0;
        const vy0 = Number.isFinite(v.y) ? v.y : 0;
        const along = vx0 * pad.dirX + vy0 * pad.dirY;
        const perp = vx0 * perpX + vy0 * perpY;

        const targetAlong = Math.max(along, pad.boostSpeed);
        const retainedPerp = perp * BOOST_PERP_RETENTION;
        let nextVx = pad.dirX * targetAlong + perpX * retainedPerp;
        let nextVy = pad.dirY * targetAlong + perpY * retainedPerp;

        const spd = Math.hypot(nextVx, nextVy);
        if (!Number.isFinite(spd) || spd <= 1e-6) {
          nextVx = pad.dirX * pad.boostSpeed;
          nextVy = pad.dirY * pad.boostSpeed;
        } else if (spd > MAX_BOOST_SPEED_MPS) {
          const scale = MAX_BOOST_SPEED_MPS / spd;
          nextVx *= scale;
          nextVy *= scale;
        }

        body.setLinvel({ x: nextVx, y: nextVy }, true);
        e.vx = nextVx;
        e.vy = nextVy;
        e.speed = Math.hypot(nextVx, nextVy);
        e.idleTicks = 0;
        this.boostPadCooldowns.set(cdKey, tick + pad.cooldownTicks);

        this.events.emit('boostPadHit', {
          padId: pad.id,
          entityId: e.id,
          x: pad.x,
          y: pad.y,
          dirX: pad.dirX,
          dirY: pad.dirY,
        });
      }
    }
  }

  private readonly handlePistonSlam = (p: PistonObstacle): void => {
    const isLegacyDown = Math.abs(p.axisX) < 1e-6 && p.axisY > 0.999999 && p.anvilPos == null;
    if (isLegacyDown) {
      this.events.emit('pistonSlam', {
        pistonId: p.id,
        x: p.x,
        y: p.anvilY,
        width: p.width,
      });
      return;
    }
    const dims = getPistonLocalDims(p);
    this.events.emit('pistonSlam', {
      pistonId: p.id,
      x: p.x + p.axisX * dims.depth * 0.5,
      y: p.y + p.axisY * dims.depth * 0.5,
      width: dims.span,
    });
  };

  /**
   * Deterministic floor conveyor drive for horizontal arenas (`arena.conveyorSpeed > 0`)
   * plus placeable multi-instance `ConveyorBeltObstacle` top-deck drive (`arena.conveyorBelts`).
   */
  private applyConveyorDrive(world: RapierWorld, arena: Arena): void {
    const targetVx = arena.conveyorSpeed;
    if (targetVx > 0 && world.gravity.y >= 0 && Math.abs(world.gravity.x) <= 0.5) {
      const floorY = arena.bounds.maxY;
      const bandY = floorY - 0.38;
      for (const e of this.entityManager.all) {
        if (!e.alive) continue;
        if (e.y + e.radius < bandY) continue;
        const body = world.getRigidBody(e.bodyHandle);
        if (!body) continue;
        const v = body.linvel();
        const dvx = targetVx - v.x;
        if (Math.abs(dvx) < 0.04) continue;
        const mass = body.mass();
        const stepDv = clamp(dvx * 0.22, -0.45, 0.38);
        body.applyImpulse({ x: stepDv * mass, y: 0 }, true);
      }
    }

    const belts = arena.conveyorBelts;
    if (belts.length === 0) return;

    const gx = world.gravity.x;
    const gy = world.gravity.y;
    const entities = this.entityManager.all;

    // Ascending entity id order for strict determinism
    for (let ei = 0; ei < entities.length; ei++) {
      const e = entities[ei] as EntityRecord;
      if (!e.alive || this.pendingRemovals.has(e.id)) continue;

      for (let bi = 0; bi < belts.length; bi++) {
        const belt = belts[bi] as ConveyorBeltObstacle;
        if (Math.abs(belt.speed) < 1e-4) continue;
        if (!isScheduledActive(belt, this.simTime)) continue;

        // Guardrail #1: canonical orientation guarantees local -Y (dirY, -dirX) is always the top deck
        const outTopX = belt.dirY;
        const outTopY = -belt.dirX;
        // Yield cleanly when Gravity Flip actively pulls orbs away from the top deck
        if (gx * outTopX + gy * outTopY > 1.0) continue;

        const halfW = belt.width * 0.5;
        const halfH = belt.height * 0.5;
        const dx = e.x - belt.x;
        const dy = e.y - belt.y;
        const lx = dx * belt.dirX + dy * belt.dirY;
        const ly = -dx * belt.dirY + dy * belt.dirX;

        if (Math.abs(lx) > halfW + e.radius * 0.65) continue;

        // Strictly top-deck contact only (never pull orbs touching the underside where ly > 0)
        const distAboveTop = -halfH - ly;
        if (distAboveTop < e.radius * 0.35 || distAboveTop > e.radius + 0.16) continue;

        const body = world.getRigidBody(e.bodyHandle);
        if (!body) break;
        const v = body.linvel();
        const vx0 = Number.isFinite(v.x) ? v.x : 0;
        const vy0 = Number.isFinite(v.y) ? v.y : 0;

        // Do not clamp orbs that are already launching upward off the belt
        if (vx0 * outTopX + vy0 * outTopY > 2.5) continue;

        const vTang = vx0 * belt.dirX + vy0 * belt.dirY;
        const vNorm = -vx0 * belt.dirY + vy0 * belt.dirX;
        const diff = belt.speed - vTang;
        if (Math.abs(diff) < 0.03) {
          body.wakeUp();
          continue;
        }
        const dv = clamp(diff * 0.28, -0.75, 0.75);
        const nextTang = vTang + dv;
        let nextVx = nextTang * belt.dirX - vNorm * belt.dirY;
        let nextVy = nextTang * belt.dirY + vNorm * belt.dirX;

        let spd = Math.hypot(nextVx, nextVy);
        if (!Number.isFinite(spd)) {
          nextVx = 0;
          nextVy = 0;
          spd = 0;
        } else if (spd > MAX_BOOST_SPEED_MPS) {
          const s = MAX_BOOST_SPEED_MPS / spd;
          nextVx *= s;
          nextVy *= s;
          spd = MAX_BOOST_SPEED_MPS;
        }

        body.setLinvel({ x: nextVx, y: nextVy }, true);
        e.vx = nextVx;
        e.vy = nextVy;
        e.speed = spd;
        if (spd >= 0.4) e.idleTicks = 0;
        break;
      }
    }
  }

  /**
   * Guardrail #2: refreshes the single pre-allocated unified `mergedSawblades` buffer
   * (`arena.sawblades` + rule-spawned sawblades, capped at `MAX_SAWBLADES = 16`, zero allocations).
   */
  private refreshMergedSawblades(): void {
    const buf = this.mergedSawblades;
    buf.length = 0;
    const arenaSaws = this.currentArena?.sawblades;
    if (arenaSaws) {
      for (let i = 0; i < arenaSaws.length && buf.length < MAX_SAWBLADES; i++) {
        buf.push(arenaSaws[i] as SawbladeObstacle);
      }
    }
    const ruleSaws = this.hazards.sawblades;
    if (ruleSaws) {
      for (let i = 0; i < ruleSaws.length && buf.length < MAX_SAWBLADES; i++) {
        buf.push(ruleSaws[i] as SawbladeObstacle);
      }
    }
  }

  /**
   * Refreshes the single pre-allocated unified `mergedWindZones` buffer
   * (`arena.windZones` + rule-spawned wind zones, capped at `MAX_WIND_ZONES = 12`, zero allocations).
   */
  private refreshMergedWindZones(): void {
    const buf = this.mergedWindZones;
    buf.length = 0;
    const arenaZones = this.currentArena?.windZones;
    if (arenaZones) {
      for (let i = 0; i < arenaZones.length && buf.length < MAX_WIND_ZONES; i++) {
        buf.push(arenaZones[i] as WindZoneObstacle);
      }
    }
    const ruleZones = this.hazards.windZones;
    if (ruleZones) {
      for (let i = 0; i < ruleZones.length && buf.length < MAX_WIND_ZONES; i++) {
        buf.push(ruleZones[i] as WindZoneObstacle);
      }
    }
  }

  /**
   * Refreshes the single pre-allocated unified `mergedClosingWalls` buffer
   * (`arena.closingWalls` + rule-spawned closing walls, capped at `MAX_CLOSING_WALLS = 8`, zero allocations).
   */
  private refreshMergedClosingWalls(): void {
    const buf = this.mergedClosingWalls;
    buf.length = 0;
    const arenaWalls = this.currentArena?.closingWalls;
    if (arenaWalls) {
      for (let i = 0; i < arenaWalls.length && buf.length < MAX_CLOSING_WALLS; i++) {
        buf.push(arenaWalls[i] as ClosingWallObstacle);
      }
    }
    const ruleWalls = this.hazards.closingWalls;
    if (ruleWalls) {
      for (let i = 0; i < ruleWalls.length && buf.length < MAX_CLOSING_WALLS; i++) {
        buf.push(ruleWalls[i] as ClosingWallObstacle);
      }
    }
  }

  /**
   * Guardrails #3 & #4: deterministic pre-step & post-step Closing Wall elimination pass.
   * - Computes exact `signedDist` from leading inner face along `(axisX, axisY)` and verifies
   *   transverse overlap (`|transverseOffset| <= halfSpan + r * 0.5`).
   * - `'spiked'` (`lethalOnTouch === true`) emits `'closingWallSpiked'` on contact.
   * - `'crush'` (`lethalOnTouch === false`) evaluates dual-axis `remainingGap` independently against
   *   opposing active closing walls & opposite arena walls and emits `'closingWall'` on pinch/embed.
   */
  private detectClosingWallEliminations(arena: Arena): void {
    const walls = this.mergedClosingWalls;
    if (walls.length === 0) return;

    const bounds = arena.bounds;
    const entities = this.entityManager.all;

    for (let ei = 0; ei < entities.length; ei++) {
      const e = entities[ei] as EntityRecord;
      if (!e.alive || this.pendingRemovals.has(e.id)) continue;

      for (let wi = 0; wi < walls.length; wi++) {
        const w = walls[wi] as ClosingWallObstacle;
        if (w.state !== 'closing' && w.state !== 'holding') continue;

        const halfDepth = Math.abs(w.axisX) * w.width * 0.5 + Math.abs(w.axisY) * w.height * 0.5;
        const halfSpan = Math.abs(w.axisY) * w.width * 0.5 + Math.abs(w.axisX) * w.height * 0.5;

        const dx = e.x - w.x;
        const dy = e.y - w.y;
        const projAxis = dx * w.axisX + dy * w.axisY;
        const signedDist = projAxis - halfDepth;
        const transverseOffset = Math.abs(-dx * w.axisY + dy * w.axisX);
        if (transverseOffset > halfSpan + e.radius * 0.5) continue;

        if (w.lethalOnTouch) {
          if (signedDist <= e.radius * 0.85) {
            this.queueEntityRemoval(e.id, 'closingWallSpiked');
            break;
          }
          continue;
        }

        // 'crush' mode: check overtaken/embedded behind inner face first
        if (signedDist <= -e.radius * 0.25) {
          this.queueEntityRemoval(e.id, 'closingWall');
          break;
        }

        // Dual-axis remainingGap check against opposite arena boundary & any opposing active wall
        if (signedDist <= e.radius * 1.15) {
          const leadingFacePos = w.x * w.axisX + w.y * w.axisY + halfDepth;
          let opposingPos =
            w.axisX > 0.5
              ? bounds.maxX
              : w.axisX < -0.5
                ? -bounds.minX
                : w.axisY > 0.5
                  ? bounds.maxY
                  : -bounds.minY;

          for (let oi = 0; oi < walls.length; oi++) {
            if (oi === wi) continue;
            const other = walls[oi] as ClosingWallObstacle;
            if (other.state !== 'closing' && other.state !== 'holding') continue;
            // Opposing wall has axis dot product < -0.5
            if (other.axisX * w.axisX + other.axisY * w.axisY >= -0.5) continue;
            const otherHalfSpan =
              Math.abs(other.axisY) * other.width * 0.5 +
              Math.abs(other.axisX) * other.height * 0.5;
            const odx = e.x - other.x;
            const ody = e.y - other.y;
            const otherTrans = Math.abs(-odx * other.axisY + ody * other.axisX);
            if (otherTrans > otherHalfSpan + e.radius * 0.5) continue;

            const otherHalfDepth =
              Math.abs(other.axisX) * other.width * 0.5 +
              Math.abs(other.axisY) * other.height * 0.5;
            const otherLeadingInWFrame = other.x * w.axisX + other.y * w.axisY - otherHalfDepth;
            if (otherLeadingInWFrame < opposingPos) {
              opposingPos = otherLeadingInWFrame;
            }
          }

          const remainingGap = opposingPos - leadingFacePos;
          if (remainingGap <= e.radius * 1.65) {
            this.queueEntityRemoval(e.id, 'closingWall');
            break;
          }
        }
      }
    }
  }

  /**
   * Deterministic post-step oriented-box Wind / Air Jet force pass (Guardrail #2).
   * Iterates alive entities in ascending `id` order against active wind zones (`intensity > 0.02`),
   * applies nozzle-to-tail falloff (`1.0 -> 0.6`), wakes Rapier bodies, clamps total speed `<= 30 m/s`,
   * immediately refreshes `e.vx / e.vy / e.speed`, and emits rate-limited `'windGustHit'`.
   */
  private applyWindZones(world: RapierWorld): void {
    const zones = this.mergedWindZones;
    if (zones.length === 0) return;

    const tick = this.tickCount;
    const entities = this.entityManager.all;

    for (let ei = 0; ei < entities.length; ei++) {
      const e = entities[ei] as EntityRecord;
      if (!e.alive || this.pendingRemovals.has(e.id)) continue;

      const rPad = e.radius * 0.5;
      let body: ReturnType<RapierWorld['getRigidBody']> | null = null;
      let vx = e.vx;
      let vy = e.vy;
      let modified = false;

      for (let zi = 0; zi < zones.length; zi++) {
        const z = zones[zi] as WindZoneObstacle;
        if (!z.deployed || z.intensity <= 0.02) continue;

        const halfW = z.width * 0.5;
        const halfH = z.height * 0.5;
        const dx = e.x - z.x;
        const dy = e.y - z.y;
        // Exact local projection (Guardrail #2): lx along (dirX, dirY), ly perpendicular
        const lx = dx * z.dirX + dy * z.dirY;
        const ly = -dx * z.dirY + dy * z.dirX;
        if (Math.abs(lx) > halfW + rPad || Math.abs(ly) > halfH + rPad) continue;

        if (!body) {
          body = world.getRigidBody(e.bodyHandle);
          if (!body) break;
          const v = body.linvel();
          vx = Number.isFinite(v.x) ? v.x : 0;
          vy = Number.isFinite(v.y) ? v.y : 0;
        }

        // Nozzle (lx = -halfW) -> 1.0 tapering smoothly to far tail (lx = +halfW) -> 0.6
        const u = clamp((lx + halfW) / Math.max(1e-4, z.width), 0, 1);
        const falloff = 1.0 - 0.4 * u;
        const dv = z.accel * z.intensity * falloff * FIXED_DT;
        vx += z.dirX * dv;
        vy += z.dirY * dv;
        modified = true;

        const cdKey = e.id * 4096 + z.id;
        const nextAllowed = this.windGustCooldowns.get(cdKey);
        if (nextAllowed === undefined || tick >= nextAllowed) {
          this.windGustCooldowns.set(cdKey, tick + WIND_GUST_HIT_COOLDOWN_TICKS);
          this.events.emit('windGustHit', {
            zoneId: z.id,
            entityId: e.id,
            x: e.x,
            y: e.y,
            dirX: z.dirX,
            dirY: z.dirY,
          });
        }
      }

      if (modified && body) {
        let spd = Math.hypot(vx, vy);
        if (!Number.isFinite(spd)) {
          vx = 0;
          vy = 0;
          spd = 0;
        } else if (spd > MAX_BOOST_SPEED_MPS) {
          const s = MAX_BOOST_SPEED_MPS / spd;
          vx *= s;
          vy *= s;
          spd = MAX_BOOST_SPEED_MPS;
        }
        body.setLinvel({ x: vx, y: vy }, true);
        // Guardrail #2: refresh cached entity velocity immediately on same tick
        e.vx = vx;
        e.vy = vy;
        e.speed = spd;
        if (spd >= 0.4) e.idleTicks = 0;
      }
    }
  }

  /**
   * Pure deterministic geometric circle-circle slice elimination against all `'active'` sawblades
   * (both stage-placed and rule-spawned). Iterates alive entities in ascending `id` order.
   */
  private detectSawbladeSlices(): void {
    const saws = this.mergedSawblades;
    if (saws.length === 0) return;

    const entities = this.entityManager.all;
    for (let ei = 0; ei < entities.length; ei++) {
      const e = entities[ei] as EntityRecord;
      if (!e.alive || this.pendingRemovals.has(e.id)) continue;
      const orbR = e.radius * 0.65;
      for (let si = 0; si < saws.length; si++) {
        const saw = saws[si] as SawbladeObstacle;
        if (saw.state !== 'active') continue;
        const dx = e.x - saw.x;
        const dy = e.y - saw.y;
        const hitR = saw.radius + orbR;
        if (dx * dx + dy * dy <= hitR * hitR) {
          this.queueEntityRemoval(e.id, 'sawblade');
          break;
        }
      }
    }
  }

  /** Softened inverse-square gravitational pull + clockwise swirl for stage-placed Black Holes. */
  private applyStageBlackHolePull(world: RapierWorld, arena: Arena): void {
    const holes = arena.blackHoles;
    if (!holes || holes.length === 0) return;

    const entities = this.entityManager.all;
    for (let hi = 0; hi < holes.length; hi++) {
      const bh = holes[hi] as BlackHoleObstacle;
      if (!bh.active || bh.intensity <= 1e-6) continue;

      const pullR = bh.pullRadius;
      const pullSq = pullR * pullR;
      const softMin = Math.max(0.12, bh.killRadius * 0.85);

      for (let ei = 0; ei < entities.length; ei++) {
        const e = entities[ei] as EntityRecord;
        if (!e.alive || this.pendingRemovals.has(e.id)) continue;

        const dx = bh.centerX - e.x;
        const dy = bh.centerY - e.y;
        const distSq = dx * dx + dy * dy;
        if (distSq > pullSq) continue;

        const body = world.getRigidBody(e.bodyHandle);
        if (!body) continue;

        const d = Math.sqrt(distSq);
        let nx: number;
        let ny: number;
        if (d < 1e-4) {
          const hash = Math.imul((e.id + 1) >>> 0, 2654435761) >>> 0;
          const a = (hash / 4294967296) * Math.PI * 2;
          nx = Math.cos(a);
          ny = Math.sin(a);
        } else {
          nx = dx / d;
          ny = dy / d;
        }
        const tx = ny;
        const ty = -nx;

        const vel = body.linvel();
        let vx = Number.isFinite(vel.x) ? vel.x : 0;
        let vy = Number.isFinite(vel.y) ? vel.y : 0;

        const softDist = Math.max(d, softMin);
        const invSq = Math.min(pullSq / (softDist * softDist), 16.0);
        const normDist = clamp(d / pullR, 0, 1);
        const edgeFade = 1 - normDist * normDist;
        const radialAccel = bh.strength * 14.0 * bh.intensity * invSq * (0.25 + 0.75 * edgeFade);
        const dvRadial = clamp(radialAccel * FIXED_DT, 0, 1.65);
        const dvTangent = dvRadial * 0.18;

        vx += nx * dvRadial + tx * dvTangent;
        vy += ny * dvRadial + ty * dvTangent;

        const spd = Math.hypot(vx, vy);
        if (spd > 32.0 && spd > 1e-6) {
          const s = 32.0 / spd;
          vx *= s;
          vy *= s;
        }
        if (Number.isFinite(vx) && Number.isFinite(vy)) {
          body.setLinvel({ x: vx, y: vy }, true);
        }
      }
    }
  }

  /** Event-horizon core elimination for active stage-placed Black Holes. */
  private detectStageBlackHoleEliminations(arena: Arena): void {
    const holes = arena.blackHoles;
    if (!holes || holes.length === 0) return;

    const entities = this.entityManager.all;
    for (let ei = 0; ei < entities.length; ei++) {
      const e = entities[ei] as EntityRecord;
      if (!e.alive || this.pendingRemovals.has(e.id)) continue;
      for (let hi = 0; hi < holes.length; hi++) {
        const bh = holes[hi] as BlackHoleObstacle;
        if (!bh.active) continue;
        const dx = bh.centerX - e.x;
        const dy = bh.centerY - e.y;
        const hitR = bh.killRadius + e.radius * 0.45;
        if (dx * dx + dy * dy <= hitR * hitR) {
          this.queueEntityRemoval(e.id, 'blackHole');
          break;
        }
      }
    }
  }

  /** Circle-vs-AABB contact elimination for active stage-placed Lava Zones (`static` or `rising`). */
  private detectStageLavaZoneEliminations(arena: Arena): void {
    const zones = arena.lavaZones;
    if (!zones || zones.length === 0) return;

    const entities = this.entityManager.all;
    for (let ei = 0; ei < entities.length; ei++) {
      const e = entities[ei] as EntityRecord;
      if (!e.alive || this.pendingRemovals.has(e.id)) continue;
      const hitR = e.radius * 0.55;
      const hitRSq = hitR * hitR;
      for (let zi = 0; zi < zones.length; zi++) {
        const z = zones[zi] as LavaZoneObstacle;
        if (!z.active) continue;
        const cx = clamp(e.x, z.curMinX, z.curMaxX);
        const cy = clamp(e.y, z.curMinY, z.curMaxY);
        const dx = e.x - cx;
        const dy = e.y - cy;
        if (dx * dx + dy * dy <= hitRSq) {
          this.queueEntityRemoval(e.id, 'Lava');
          break;
        }
      }
    }
  }

  /** Segment-vs-circle elimination for firing stage-placed Laser Sweeper beams. */
  private detectStageLaserBeamEliminations(arena: Arena): void {
    const beams = arena.laserBeams;
    if (!beams || beams.length === 0) return;

    const entities = this.entityManager.all;
    for (let ei = 0; ei < entities.length; ei++) {
      const e = entities[ei] as EntityRecord;
      if (!e.alive || this.pendingRemovals.has(e.id)) continue;
      const hitR = 0.16 + e.radius * 0.75;
      for (let bi = 0; bi < beams.length; bi++) {
        const b = beams[bi] as LaserBeamObstacle;
        if (b.phase !== 'firing') continue;
        const { dist } = pointToSegmentDistance(e.x, e.y, b.originX, b.originY, b.endX, b.endY);
        if (dist <= hitR) {
          this.queueEntityRemoval(e.id, 'laser');
          break;
        }
      }
    }
  }

  /** Oriented jaw pinch/embed safety elimination for stage-placed Sudden Death Gates. */
  private detectStageSuddenDeathGatePinch(arena: Arena): void {
    const gates = arena.suddenDeathGates;
    if (!gates || gates.length === 0) return;

    const entities = this.entityManager.all;
    for (let gi = 0; gi < gates.length; gi++) {
      const g = gates[gi] as SuddenDeathGateObstacle;
      if (!g.active || g.progress < 0.05) continue;

      const cosNeg = Math.cos(-g.angle);
      const sinNeg = Math.sin(-g.angle);
      const halfW = g.width * 0.5;
      const halfH = g.height * 0.5;
      const innerHalfGap = halfW * (1 - g.progress);

      for (let ei = 0; ei < entities.length; ei++) {
        const e = entities[ei] as EntityRecord;
        if (!e.alive || this.pendingRemovals.has(e.id)) continue;

        const dx = e.x - g.x;
        const dy = e.y - g.y;
        const lx = dx * cosNeg - dy * sinNeg;
        const ly = dx * sinNeg + dy * cosNeg;
        if (Math.abs(ly) > halfH + e.radius * 0.3 || Math.abs(lx) > halfW + e.radius * 0.3) {
          continue;
        }

        const embedded = Math.abs(lx) >= innerHalfGap + e.radius * 0.3 && Math.abs(ly) <= halfH * 0.85;
        const pinched =
          g.progress >= 0.85 &&
          innerHalfGap * 2 <= e.radius * 1.65 &&
          Math.abs(lx) <= innerHalfGap + e.radius;
        if (embedded || pinched) {
          this.queueEntityRemoval(e.id, 'Sudden Death Gate');
        }
      }
    }
  }

  /**
   * Deterministic geometric pinch crush detection for vertical & multi-axis hydraulic presses.
   * - Preserves the legacy `'hydraulic-crusher'` downward `anvilY` branch 100% bit-identically.
   * - Supports arbitrary unit axes `(axisX, axisY)` (horizontal, upward, downward, angled) via
   *   shared `getPistonLocalDims()` (Guardrail #2) for both static anvil/boundary pinch AND
   *   head-to-head opposing piston pinch.
   * - Runs both pre-step and post-step to prevent high-speed tunneling.
   */
  private detectCrushedOrbs(arena: Arena): void {
    const pistons = arena.pistons;
    if (pistons.length === 0) return;
    const bounds = arena.bounds;
    const entities = this.entityManager.all;

    for (let i = 0; i < pistons.length; i++) {
      const p = pistons[i] as PistonObstacle;
      const crushOn = p.crushEnabled ?? p.crushesOrbs;
      if (!crushOn) continue;

      // Exact legacy vertical downward press branch (100% bit-identical for 'hydraulic-crusher')
      const isLegacyVerticalDown =
        Math.abs(p.axisX) < 1e-6 &&
        p.axisY > 0.999999 &&
        p.anvilPos == null &&
        p.crushEnabled === undefined;
      if (isLegacyVerticalDown) {
        if (!p.inCrushWindow) continue;
        const ramBottomY = p.y + p.height * 0.5;
        const gap = p.anvilY - ramBottomY;
        const halfW = p.width * 0.5;
        for (const e of entities) {
          if (!e.alive || this.pendingRemovals.has(e.id)) continue;
          if (Math.abs(e.x - p.x) > halfW + e.radius * 0.35) continue;
          if (e.y < ramBottomY - e.radius * 0.5 || e.y > p.anvilY + e.radius * 0.5) continue;
          if (gap <= e.radius * 1.45) {
            this.queueEntityRemoval(e.id, 'crushed');
          }
        }
        continue;
      }

      // Generalized multi-axis crush detection using shared canonical dimensions (Guardrail #2)
      const ax = p.axisX;
      const ay = p.axisY;
      const dims = getPistonLocalDims(p);
      const headHalfDepth = dims.depth * 0.5;
      const headHalfSpan = dims.span * 0.5;
      const vAlong = ((p.x - p.prevX) * ax + (p.y - p.prevY) * ay) / FIXED_DT;
      const pAdvancing = p.inCrushWindow || vAlong > 0.25;
      const headLead = p.x * ax + p.y * ay + headHalfDepth;

      // Resolve static anvil surface projection along (ax, ay)
      let opposingPos: number;
      if (p.anvilPos !== undefined && p.anvilPos !== null && Number.isFinite(p.anvilPos)) {
        opposingPos = p.anvilPos;
      } else if (Math.abs(ax) < 1e-3 && ay > 0.99 && Number.isFinite(p.anvilY)) {
        opposingPos = p.anvilY;
      } else {
        let tMax = Number.POSITIVE_INFINITY;
        if (ax > 1e-6) tMax = Math.min(tMax, (bounds.maxX - p.x) / ax);
        else if (ax < -1e-6) tMax = Math.min(tMax, (bounds.minX - p.x) / ax);
        if (ay > 1e-6) tMax = Math.min(tMax, (bounds.maxY - p.y) / ay);
        else if (ay < -1e-6) tMax = Math.min(tMax, (bounds.minY - p.y) / ay);
        opposingPos = p.x * ax + p.y * ay + (Number.isFinite(tMax) ? Math.max(0, tMax) : 0);
      }

      // 1. Piston-vs-static anvil / arena boundary pinch
      if (pAdvancing) {
        const remainingGap = opposingPos - headLead;
        for (let ei = 0; ei < entities.length; ei++) {
          const e = entities[ei] as EntityRecord;
          if (!e.alive || this.pendingRemovals.has(e.id)) continue;
          const dx = e.x - p.x;
          const dy = e.y - p.y;
          const transverse = Math.abs(-dx * ay + dy * ax);
          if (transverse > headHalfSpan + e.radius * 0.4) continue;
          const orbPos = e.x * ax + e.y * ay;
          if (orbPos < headLead - e.radius * 0.65 || orbPos > opposingPos + e.radius * 0.5) continue;
          if (remainingGap <= e.radius * 1.65) {
            this.queueEntityRemoval(e.id, 'crushed');
          }
        }
      }

      // 2. Head-to-head opposing piston pinch (pairs checked once with j > i)
      for (let j = i + 1; j < pistons.length; j++) {
        const q = pistons[j] as PistonObstacle;
        const qCrushOn = q.crushEnabled ?? q.crushesOrbs;
        if (!qCrushOn) continue;
        if (ax * q.axisX + ay * q.axisY >= -0.9) continue;

        const qDims = getPistonLocalDims(q);
        const qHalfDepth = qDims.depth * 0.5;
        const qHalfSpan = qDims.span * 0.5;
        const qvAlong = ((q.x - q.prevX) * q.axisX + (q.y - q.prevY) * q.axisY) / FIXED_DT;
        const qAdvancing = q.inCrushWindow || qvAlong > 0.25;
        if (!pAdvancing && !qAdvancing) continue;

        // Check transverse overlap between the two opposing heads
        const headTransOffset = Math.abs(-(q.x - p.x) * ay + (q.y - p.y) * ax);
        if (headTransOffset > headHalfSpan + qHalfSpan) continue;

        const qLeadInP = q.x * ax + q.y * ay - qHalfDepth;
        const headGap = qLeadInP - headLead;
        if (headGap < -2.0) continue;

        for (let ei = 0; ei < entities.length; ei++) {
          const e = entities[ei] as EntityRecord;
          if (!e.alive || this.pendingRemovals.has(e.id)) continue;
          if (headGap > e.radius * 1.65) continue;
          const pTrans = Math.abs(-(e.x - p.x) * ay + (e.y - p.y) * ax);
          if (pTrans > headHalfSpan + e.radius * 0.4) continue;
          const qTrans = Math.abs(-(e.x - q.x) * q.axisY + (e.y - q.y) * q.axisX);
          if (qTrans > qHalfSpan + e.radius * 0.4) continue;
          const orbPos = e.x * ax + e.y * ay;
          if (orbPos >= headLead - e.radius * 0.65 && orbPos <= qLeadInP + e.radius * 0.65) {
            this.queueEntityRemoval(e.id, 'crushed');
          }
        }
      }
    }
  }

  /** Run `n` fixed steps back-to-back (used for 2x/4x/8x batching and headless tests). */
  stepFixedBatch(n: number): void {
    for (let i = 0; i < n; i++) this.stepFixed();
  }

  /**
   * Deterministic headless fast-forward to `targetTimeSec`.
   * Stops early if a winner is found and enforces `maxTicks` safety cap.
   */
  fastForwardTo(targetTimeSec: number, maxTicks = MAX_FAST_FORWARD_TICKS): number {
    let steps = 0;
    while (
      steps < maxTicks &&
      this.simTime < targetTimeSec - 1e-6 &&
      this.winnerRecord === null
    ) {
      this.stepFixed();
      steps += 1;
    }
    return steps;
  }

  /** Fast-forwards to the next untriggered scheduled timeline event. */
  jumpToNextEvent(maxTicks = MAX_FAST_FORWARD_TICKS): TimelineEvent | null {
    const next = this.timeline.getNextPendingEvent(this.simTime);
    if (!next) return null;
    this.fastForwardTo(next.timeSec, maxTicks);
    return next;
  }

  /**
   * Deterministic anti-stall safeguard (Polish Fix #1): nudges any orb that sits nearly stationary
   * on an upper ledge or pin apex above the catch basin for >= 1.5s. Uses bit-hash sign (zero PRNG calls).
   */
  private applyAntiStallNudges(world: RapierWorld, arena: Arena): void {
    if (arena.orientation === 'horizontal') {
      const finishX = arena.finishLineX ?? arena.bounds.maxX - 2;
      for (const e of this.entityManager.all) {
        if (!e.alive || e.idleTicks < IDLE_NUDGE_THRESHOLD_TICKS) continue;
        if (e.x >= finishX) continue;
        const body = world.getRigidBody(e.bodyHandle);
        if (!body) continue;
        const mass = body.mass();
        body.applyImpulse({ x: mass * 2.8, y: -mass * 1.4 }, true);
        e.idleTicks = 0;
      }
      return;
    }

    const basinThresholdY = arena.bounds.maxY - 14;
    const midX = (arena.bounds.minX + arena.bounds.maxX) * 0.5;
    for (const e of this.entityManager.all) {
      if (!e.alive || e.idleTicks < IDLE_NUDGE_THRESHOLD_TICKS) continue;
      if (e.y >= basinThresholdY) continue;
      const body = world.getRigidBody(e.bodyHandle);
      if (!body) continue;
      // Nudge gently inward toward track center + downward so top corners always clear.
      const toCenter = e.x < midX ? 1 : -1;
      const jitterSign = ((e.id * 31 + this.tickCount) & 1) === 0 ? 1 : -1;
      const dirX = Math.abs(e.x - midX) > 4 ? toCenter : jitterSign;
      const mass = body.mass();
      body.applyImpulse({ x: dirX * mass * 2.2, y: mass * 1.1 }, true);
      e.idleTicks = 0;
    }
  }

  private buildRuleContext(world: RapierWorld, arena: Arena): RuleContext {
    const h = this.hazards;
    return {
      world,
      rapier: RAPIER,
      arena,
      entities: this.entityManager,
      baseGravity: this.cfg.gravity,
      activeLavaY: h.lavaActive ? h.lavaY : null,
      activeLavaDirection: h.lavaDirection,
      activeLavaFront: h.lavaActive ? h.lavaFront : null,
      simTime: this.simTime,
      tick: this.tickCount,
      dt: FIXED_DT,
      rng: this.rng,
      emit: this.events.emit,
      queueEntityRemoval: this.queueEntityRemoval,
      queueRadiusUpdate: this.queueRadiusUpdate,
    };
  }

  private processQueuedEvents(ctx: RuleContext): void {
    const pc = this.pendingCollisions;
    const emitCollision = this.events.has('collision');
    for (let i = 0; i < pc.length; i += 2) {
      const h1 = pc[i] as number;
      const h2 = pc[i + 1] as number;
      const a = this.entityManager.byCollider(h1);
      const b = this.entityManager.byCollider(h2);
      const src = a ?? b;
      const rvx = src ? src.vx - (a && b ? b.vx : 0) : 0;
      const rvy = src ? src.vy - (a && b ? b.vy : 0) : 0;
      const impulse = Math.hypot(rvx, rvy);

      this.rules?.onCollision(ctx, h1, h2, impulse);
      if (emitCollision && src) {
        this.events.emit('collision', {
          x: src.x,
          y: src.y,
          impulse,
          radius: src.radius,
          colliderA: h1,
          colliderB: h2,
          ...(a ? { entityA: a.id } : {}),
          ...(b ? { entityB: b.id } : {}),
        });
      }
    }
    pc.length = 0;

    const pf = this.pendingContactForces;
    if (this.rules) {
      for (let i = 0; i < pf.length; i += 3) {
        const h1 = pf[i] as number;
        const h2 = pf[i + 1] as number;
        const force = pf[i + 2] as number;
        this.rules.onContactForce(ctx, h1, h2, force);
      }
    }
    pf.length = 0;
  }

  private flushDeferredWorldMutations(world: RapierWorld): void {
    if (this.pendingRemovals.size > 0) {
      // Ascending id order for strict determinism.
      const ids = [...this.pendingRemovals.keys()].sort((a, b) => a - b);
      for (const id of ids) {
        const reason = this.pendingRemovals.get(id) ?? 'Hazard';
        const e = this.entityManager.removeEntity(world, id, reason, this.tickCount);
        if (e) {
          this.events.emit('eliminated', {
            entityId: e.id,
            name: e.name,
            colorHex: e.colorHex,
            reason,
            x: e.x,
            y: e.y,
            tick: this.tickCount,
          });
        }
      }
      this.pendingRemovals.clear();
    }

    if (this.pendingRadius.size > 0) {
      const ids = [...this.pendingRadius.keys()].sort((a, b) => a - b);
      for (const id of ids) {
        const e = this.entityManager.get(id);
        const r = this.pendingRadius.get(id);
        if (!e?.alive || r === undefined) continue;
        const collider = world.getCollider(e.colliderHandle);
        if (!collider) continue;
        const oldRadius = e.radius;
        collider.setRadius(r);
        rescaleAppendageAnchors(world, e, oldRadius, r);
        e.radius = r;
        this.events.emit('sizeChanged', { entityId: id, newRadius: r });
      }
      this.pendingRadius.clear();
    }
  }

  /**
   * Crowns a single winner:
   * 1. Horizontal finish-line arenas (`arena.finishLineX !== null`): first alive orb crossing
   *    `x + radius >= finishLineX` wins (farthest past line, ties break by lowest id).
   * 2. Elimination / last-survivor fallback (`aliveCount <= 1`): active when an elimination rule
   *    is enabled OR the arena itself has crushing presses / a finish line.
   *    Simultaneous final elimination tiebreaker: highest `prevX` (horizontal) or smallest `prevY`
   *    (vertical); ties break by lowest id.
   */
  private evaluateWinner(): void {
    if (this.winnerRecord !== null) return;
    // A run cannot end while scheduled spawn zones still hold dormant entities
    if (this.entityManager.pendingSpawnCount > 0) return;
    const arena = this.currentArena;
    const arenaSelfTerminates =
      arena !== null &&
      (arena.finishLineX !== null ||
        arena.finishGates.length > 0 ||
        arena.pistons.some((p) => p.crushEnabled ?? p.crushesOrbs) ||
        arena.sawblades.length > 0 ||
        arena.closingWalls.some((w) => w.lethalOnTouch || w.maxTravel > 0) ||
        (arena.lavaZones?.length ?? 0) > 0 ||
        (arena.blackHoles?.length ?? 0) > 0 ||
        (arena.laserBeams?.length ?? 0) > 0 ||
        (arena.suddenDeathGates?.length ?? 0) > 0);
    if (!this.rules?.hasEliminationRule() && !arenaSelfTerminates) return;
    if (this.entityManager.all.length <= 1) return;

    let champ: EntityRecord | undefined;

    // 1. Horizontal finish-line race win check
    const finishLineX = arena?.finishLineX ?? null;
    if (finishLineX !== null) {
      let bestReach = Number.NEGATIVE_INFINITY;
      for (const e of this.entityManager.all) {
        if (!e.alive) continue;
        const reach = e.x + e.radius;
        if (reach >= finishLineX) {
          if (
            champ === undefined ||
            reach > bestReach ||
            (reach === bestReach && e.id < champ.id)
          ) {
            bestReach = reach;
            champ = e;
          }
        }
      }
    }

    // 1b. Oriented multi-instance StageFinishGate crossing check (ascending entity id order)
    if (!champ && arena && arena.finishGates.length > 0) {
      const gates = arena.finishGates;
      const entities = this.entityManager.all;
      for (let ei = 0; ei < entities.length && !champ; ei++) {
        const e = entities[ei] as EntityRecord;
        if (!e.alive) continue;
        for (let gi = 0; gi < gates.length; gi++) {
          const g = gates[gi];
          if (!g) continue;
          if (!isScheduledActive(g, this.simTime)) continue;
          const cosNeg = Math.cos(-g.angle);
          const sinNeg = Math.sin(-g.angle);
          const dx = e.x - g.x;
          const dy = e.y - g.y;
          const lx = dx * cosNeg - dy * sinNeg;
          const ly = dx * sinNeg + dy * cosNeg;
          if (
            Math.abs(lx) <= g.width * 0.5 + e.radius * 0.65 &&
            Math.abs(ly) <= g.height * 0.5 + e.radius * 0.65
          ) {
            champ = e;
            break;
          }
        }
      }
    }

    // 2. Last-survivor check (also handles everyone crushed before reaching finish line)
    if (!champ) {
      const alive = this.entityManager.aliveCount;
      if (alive > 1) return;
      if (alive === 1) {
        champ = this.entityManager.all.find((e) => e.alive);
      } else {
        const finalTickElims = this.entityManager.getEliminatedAtTick(this.tickCount - 1);
        if (arena?.orientation === 'horizontal') {
          finalTickElims.sort((a, b) => b.prevX - a.prevX || a.id - b.id);
        } else {
          finalTickElims.sort((a, b) => a.prevY - b.prevY || a.id - b.id);
        }
        champ = finalTickElims[0];
      }
    }

    if (!champ) return;
    this.winnerRecord = {
      id: champ.id,
      name: champ.name,
      colorHex: champ.colorHex,
      timeSec: this.simTime,
      seed: this.cfg.seed,
    };
    this.events.emit('winnerFound', {
      entityId: champ.id,
      name: champ.name,
      colorHex: champ.colorHex,
      simTime: this.simTime,
      seed: this.cfg.seed,
    });
  }
}

export type { RulePlugin };
