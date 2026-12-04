import { attachAppendages } from './AppendageFactory';
import { COLLISION_MASK } from './CollisionGroups';
import { computeLavaDistanceM } from './constants';
import { isScheduledActive } from './ObjectSchedule';
import type { PRNG } from './PRNG';
import type {
  AppendageConfig,
  AppendagePartSnapshot,
  ArenaOrientation,
  Bounds,
  ClosingWallObstacle,
  EntityLookup,
  EntityRecord,
  HazardRenderState,
  PistonObstacle,
  RapierModule,
  RapierWorld,
  SawbladeObstacle,
  SpawnZoneBounds,
} from './types';

/** Neon palette + name stems. Color & name are drawn from the seeded PRNG only. */
const NEON_ROSTER: readonly { readonly stem: string; readonly color: number }[] = [
  { stem: 'Cyan Spark', color: 0x22d3ee },
  { stem: 'Lime Hopper', color: 0x84cc16 },
  { stem: 'Fireball', color: 0xf97316 },
  { stem: 'Magenta Wheel', color: 0xe879f9 },
  { stem: 'Violet Ghost', color: 0xa855f7 },
  { stem: 'Amber Bolt', color: 0xf59e0b },
  { stem: 'Rose Comet', color: 0xf43f5e },
  { stem: 'Teal Drifter', color: 0x2dd4bf },
  { stem: 'Gold Nova', color: 0xfacc15 },
  { stem: 'Sky Glider', color: 0x38bdf8 },
  { stem: 'Mint Bubble', color: 0x4ade80 },
  { stem: 'Coral Blaze', color: 0xfb7185 },
  { stem: 'Indigo Pulse', color: 0x818cf8 },
  { stem: 'Ice Shard', color: 0xa5f3fc },
];

/** Contact force threshold (N) above resting pile weight so SizeGrowth fires on real bounces. */
const CONTACT_FORCE_THRESHOLD = 22.0;

/** Distance (meters) above Rising Lava or near closing Sudden Death Gate that triggers panic eyes. */
const LAVA_PANIC_DISTANCE_M = 8.5;
const GATE_PANIC_DISTANCE_M = 5.0;
const LASER_PANIC_MARGIN_M = 2.8;
const SAWBLADE_PANIC_MARGIN_M = 2.6;
const CLOSING_WALL_PANIC_MARGIN_M = 3.2;

/** Squared distance from point (px, py) to segment (ax, ay)-(bx, by). */
function pointToSegmentDistSq(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const vx = bx - ax;
  const vy = by - ay;
  const lenSq = vx * vx + vy * vy;
  let t = 0;
  if (lenSq > 1e-8) {
    t = ((px - ax) * vx + (py - ay) * vy) / lenSq;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
  }
  const dx = px - (ax + vx * t);
  const dy = py - (ay + vy * t);
  return dx * dx + dy * dy;
}

export interface SpawnParams {
  readonly count: number;
  readonly radiusM: number;
  readonly elasticity: number;
  readonly spawn: Bounds;
  /** Optional multi-zone spawns (`1–8`); when `length > 1`, orbs distribute round-robin deterministically. Zones may carry schedules (`SpawnZoneBounds`). */
  readonly spawnZones?: readonly SpawnZoneBounds[];
  readonly floorY: number;
  readonly orientation: ArenaOrientation;
  readonly survivalRanking: boolean;
  readonly appendages: AppendageConfig;
}

/**
 * Owns creature lifecycle, handle→entity maps (strictly parent orb colliders only),
 * transform snapshots (parent + appendage parts), and progress ranking.
 * Entities are stored by ascending id (array index === id) for stable deterministic iteration.
 */
export class EntityManager implements EntityLookup {
  private records: EntityRecord[] = [];
  private readonly colliderToEntity = new Map<number, number>();
  private ranking: number[] = [];
  private rankingDirty = true;
  private alive = 0;
  private infected = 0;
  private floorY = 100;
  private orientation: ArenaOrientation = 'vertical';
  private survivalRanking = true;
  /** Entities created at reset but held dormant until their spawn zone's `appearAtSec` crosses. */
  private pendingSpawns = 0;

  get all(): readonly EntityRecord[] {
    return this.records;
  }

  get aliveCount(): number {
    return this.alive;
  }

  /** Entities still waiting for their scheduled spawn zone to activate. */
  get pendingSpawnCount(): number {
    return this.pendingSpawns;
  }

  get infectedCount(): number {
    return this.infected;
  }

  get(id: number): EntityRecord | undefined {
    return this.records[id];
  }

  /** Strictly resolves parent orb colliders only (appendage colliders are never registered here). */
  byCollider(handle: number): EntityRecord | undefined {
    const id = this.colliderToEntity.get(handle);
    return id === undefined ? undefined : this.records[id];
  }

  setSurvivalRanking(enabled: boolean): void {
    if (this.survivalRanking !== enabled) {
      this.survivalRanking = enabled;
      this.rankingDirty = true;
    }
  }

  markInfected(id: number): boolean {
    const e = this.records[id];
    if (!e?.alive || e.infected) return false;
    e.infected = true;
    this.infected += 1;
    return true;
  }

  clear(): void {
    this.records = [];
    this.colliderToEntity.clear();
    this.ranking = [];
    this.rankingDirty = true;
    this.alive = 0;
    this.infected = 0;
    this.pendingSpawns = 0;
  }

  /**
   * Deterministically spawn creatures + optional procedural appendages.
   * Fixed PRNG consumption order:
   * 1) shuffle spawn grid cells, 2) per entity (ascending id): roster, jitter x, jitter y, phase, wingOffset.
   */
  spawnAll(world: RapierWorld, rapier: RapierModule, rng: PRNG, p: SpawnParams): void {
    this.clear();
    this.floorY = p.floorY;
    this.orientation = p.orientation;
    this.survivalRanking = p.survivalRanking;

    const r = p.radiusM;
    const cell = Math.max(2 * r * 1.3, 0.7);
    const jitter = Math.max(0, (cell - 2 * r) * 0.45);
    // Preserve legacy single-zone placement/PRNG order unless that one zone is scheduled.
    const singleScheduledZone = p.spawnZones?.[0];
    const zones =
      p.spawnZones &&
      (p.spawnZones.length > 1 || (singleScheduledZone?.appearAtSec ?? 0) > 0)
        ? p.spawnZones
        : null;

    // Preserve single-zone PRNG & placement stream 100% bit-identically on all built-in presets
    const spawnCentersX: number[] = new Array<number>(p.count);
    const spawnCentersY: number[] = new Array<number>(p.count);
    const spawnAtSecById: number[] = new Array<number>(p.count).fill(0);

    if (!zones) {
      const width = p.spawn.maxX - p.spawn.minX;
      const height = p.spawn.maxY - p.spawn.minY;
      const cols = Math.max(1, Math.floor(width / cell));
      const rows = Math.max(1, Math.floor(height / cell));

      const cells: number[] = [];
      for (let i = 0; i < cols * rows; i++) cells.push(i);
      rng.shuffle(cells);
      const chosen =
        cells.length >= p.count
          ? cells.slice(0, p.count).sort((a, b) => b - a)
          : Array.from({ length: p.count }, (_, idx) => cells[idx % cells.length] as number);

      const offsetX = p.spawn.minX + (width - cols * cell) * 0.5 + cell * 0.5;
      for (let id = 0; id < p.count; id++) {
        const cellIndex = chosen[id] as number;
        spawnCentersX[id] = offsetX + (cellIndex % cols) * cell;
        spawnCentersY[id] = p.spawn.minY + Math.floor(cellIndex / cols) * cell + cell * 0.5;
      }
    } else {
      // Deterministic round-robin assignment across `zones.length` spawn regions
      const zoneGrids = zones.map((z) => {
        const w = Math.max(cell, z.maxX - z.minX);
        const h = Math.max(cell, z.maxY - z.minY);
        const cols = Math.max(1, Math.floor(w / cell));
        const rows = Math.max(1, Math.floor(h / cell));
        const cells: number[] = [];
        for (let i = 0; i < cols * rows; i++) cells.push(i);
        rng.shuffle(cells);
        const offsetX = z.minX + (w - cols * cell) * 0.5 + cell * 0.5;
        return { z, cols, rows, cells, cursor: 0, offsetX };
      });

      for (let id = 0; id < p.count; id++) {
        const g = zoneGrids[id % zoneGrids.length] as (typeof zoneGrids)[number];
        const cap = g.cells.length;
        const cellIndex = g.cells[g.cursor % cap] as number;
        g.cursor += 1;
        spawnCentersX[id] = g.offsetX + (cellIndex % g.cols) * cell;
        spawnCentersY[id] = g.z.minY + Math.floor(cellIndex / g.cols) * cell + cell * 0.5;
        // Empty schedule windows (`disappear <= appear`) deliberately never spawn. Use -1 so
        // they do not leave `pendingSpawnCount` stuck forever / block a legitimate winner.
        const appear = g.z.appearAtSec ?? 0;
        spawnAtSecById[id] =
          appear > 0 && !isScheduledActive(g.z, appear) ? -1 : appear;
      }
    }

    for (let id = 0; id < p.count; id++) {
      const cx = spawnCentersX[id] as number;
      const cy = spawnCentersY[id] as number;
      const roster = rng.pick(NEON_ROSTER);
      const x = cx + rng.range(-jitter, jitter);
      const y = cy + rng.range(-jitter, jitter);
      const phaseOffset = rng.range(0, Math.PI * 2);
      const wingOffsetTicks = rng.int(0, 23);

      const body = world.createRigidBody(
        rapier.RigidBodyDesc.dynamic()
          .setTranslation(x, y)
          .setCanSleep(false)
          .setLinearDamping(0.02),
      );
      const collider = world.createCollider(
        rapier.ColliderDesc.ball(r)
          .setDensity(1.0)
          .setFriction(0.15)
          .setRestitution(p.elasticity)
          .setRestitutionCombineRule(rapier.CoefficientCombineRule.Max)
          .setCollisionGroups(COLLISION_MASK.CREATURE)
          .setActiveEvents(
            rapier.ActiveEvents.COLLISION_EVENTS | rapier.ActiveEvents.CONTACT_FORCE_EVENTS,
          )
          .setContactForceEventThreshold(CONTACT_FORCE_THRESHOLD),
        body,
      );

      const appendageBodyHandles: number[] = [];
      const appendageJointHandles: number[] = [];
      const appendageParts: AppendagePartSnapshot[] = [];

      if (p.appendages.legged || p.appendages.miniWheel) {
        attachAppendages(
          world,
          rapier,
          body,
          x,
          y,
          r,
          p.appendages,
          appendageBodyHandles,
          appendageJointHandles,
          appendageParts,
        );
      }

      const rec: EntityRecord = {
        id,
        name: `${roster.stem} #${id + 1}`,
        colorHex: roster.color,
        bodyHandle: body.handle,
        colliderHandle: collider.handle,
        appendageBodyHandles,
        appendageJointHandles,
        appendageParts,
        hasWings: p.appendages.wings,
        wingOffsetTicks,
        phaseOffset,
        alive: true,
        spawnAtSec: spawnAtSecById[id] ?? 0,
        infected: false,
        isPanicking: false,
        radius: r,
        lastGrowthTick: -1,
        idleTicks: 0,
        eliminatedAtTick: null,
        eliminatedBy: null,
        prevX: x,
        prevY: y,
        prevAngle: 0,
        x,
        y,
        angle: 0,
        vx: 0,
        vy: 0,
        speed: 0,
        progressScore:
          this.orientation === 'horizontal' ? x : this.survivalRanking ? this.floorY - y : y,
      };
      this.records.push(rec);
      // Only register the parent orb collider handle (Guardrail #1: rules ignore appendages).
      this.colliderToEntity.set(collider.handle, id);

      // Scheduled spawn zones: hold entities dormant (physics disabled, not counted alive)
      // until `updateScheduledSpawns()` crosses `spawnAtSec` — PRNG stream untouched.
      if (rec.spawnAtSec !== 0) {
        rec.alive = false;
        body.setEnabled(false);
        for (const h of appendageBodyHandles) world.getRigidBody(h).setEnabled(false);
        if (rec.spawnAtSec > 0) this.pendingSpawns += 1;
      }
    }
    this.alive = p.count - this.pendingSpawns;
    this.rankingDirty = true;
  }

  /**
   * Activates dormant scheduled-spawn entities whose zone `appearAtSec` has just been crossed.
   * Pure function of `simTime` — identical result when scrubbing, slow-mo, or offline export.
   */
  updateScheduledSpawns(world: RapierWorld, simTime: number): void {
    if (this.pendingSpawns === 0) return;
    for (const e of this.records) {
      if (e.alive || e.spawnAtSec <= 0) continue;
      if (simTime + 1e-6 < e.spawnAtSec) continue;
      e.alive = true;
      this.alive += 1;
      this.pendingSpawns -= 1;
      world.getRigidBody(e.bodyHandle).setEnabled(true);
      for (const h of e.appendageBodyHandles) world.getRigidBody(h).setEnabled(true);
      this.rankingDirty = true;
    }
  }

  snapshotPrev(): void {
    for (const e of this.records) {
      if (!e.alive) continue;
      e.prevX = e.x;
      e.prevY = e.y;
      e.prevAngle = e.angle;
      for (const part of e.appendageParts) {
        part.prevX = part.x;
        part.prevY = part.y;
        part.prevAngle = part.angle;
      }
    }
  }

  syncCurrent(
    world: RapierWorld,
    hazards: HazardRenderState,
    gateZoneY: number,
    pistons: readonly PistonObstacle[] = [],
    sawblades: readonly SawbladeObstacle[] = [],
    closingWalls: readonly ClosingWallObstacle[] = [],
  ): void {
    const lavaFront = hazards.lavaFront ?? hazards.lavaY;
    const lavaActive = hazards.lavaActive && lavaFront !== null;
    const lavaDir = hazards.lavaDirection;
    const gate = hazards.suddenDeathGate;
    const gateActive = gate?.active ?? false;
    const gateCenterX = gate ? gate.leftWall.x + gate.leftWall.width * 0.5 : 0;
    const bh = hazards.blackHole;
    const bhPanicActive = Boolean(bh?.active && bh.mode === 'eventHorizon' && bh.intensity > 0.05);
    const bhPanicRadiusSq = bhPanicActive && bh ? (bh.pullRadius * 0.65) ** 2 : 0;
    const ls = hazards.laserSweeper;
    const lsBeams =
      ls?.active && (ls.phase === 'charging' || ls.phase === 'firing') && ls.beams.length > 0
        ? ls.beams
        : null;
    const lsHalfW = ls ? ls.beamHalfWidth : 0;
    const isHorizontal = this.orientation === 'horizontal';

    for (const e of this.records) {
      if (!e.alive) continue;
      const body = world.getRigidBody(e.bodyHandle);
      if (!body) continue;
      const t = body.translation();
      const v = body.linvel();
      e.x = t.x;
      e.y = t.y;
      e.angle = body.rotation();
      e.vx = v.x;
      e.vy = v.y;
      e.speed = Math.hypot(v.x, v.y);
      e.progressScore = isHorizontal ? t.x : this.survivalRanking ? this.floorY - t.y : t.y;

      const nearLava =
        lavaActive &&
        lavaFront !== null &&
        computeLavaDistanceM(lavaDir, lavaFront, t.x, t.y) < LAVA_PANIC_DISTANCE_M;
      const nearGate =
        gateActive &&
        (isHorizontal
          ? Math.abs(t.x - gateCenterX) < GATE_PANIC_DISTANCE_M
          : Math.abs(t.y - gateZoneY) < GATE_PANIC_DISTANCE_M);
      const nearBlackHole =
        bhPanicActive && bh !== null && (t.x - bh.x) ** 2 + (t.y - bh.y) ** 2 < bhPanicRadiusSq;
      let underPress = false;
      for (let i = 0; i < pistons.length; i++) {
        const p = pistons[i] as PistonObstacle;
        if (!p.crushesOrbs) continue;
        if (p.phase01 < 0.48 || p.phase01 >= 0.88) continue;
        if (Math.abs(t.x - p.x) <= p.width * 0.5 + e.radius * 0.5 && t.y >= p.y) {
          underPress = true;
          break;
        }
      }
      let nearLaser = false;
      if (lsBeams !== null) {
        const thresh = lsHalfW + e.radius + LASER_PANIC_MARGIN_M;
        const threshSq = thresh * thresh;
        for (let bi = 0; bi < lsBeams.length; bi++) {
          const b = lsBeams[bi];
          if (!b) continue;
          if (pointToSegmentDistSq(t.x, t.y, b.originX, b.originY, b.endX, b.endY) <= threshSq) {
            nearLaser = true;
            break;
          }
        }
      }
      let nearSawblade = false;
      if (sawblades.length > 0) {
        for (let si = 0; si < sawblades.length; si++) {
          const saw = sawblades[si] as SawbladeObstacle;
          if (saw.state === 'inactive') continue;
          const thresh = saw.radius + e.radius + SAWBLADE_PANIC_MARGIN_M;
          const dx = t.x - saw.x;
          const dy = t.y - saw.y;
          if (dx * dx + dy * dy <= thresh * thresh) {
            nearSawblade = true;
            break;
          }
        }
      }
      let nearClosingWall = false;
      if (closingWalls.length > 0) {
        for (let ci = 0; ci < closingWalls.length; ci++) {
          const w = closingWalls[ci] as ClosingWallObstacle;
          if (w.state === 'inactive') continue;
          const halfDepth = Math.abs(w.axisX) * w.width * 0.5 + Math.abs(w.axisY) * w.height * 0.5;
          const halfSpan = Math.abs(w.axisY) * w.width * 0.5 + Math.abs(w.axisX) * w.height * 0.5;
          const dx = t.x - w.x;
          const dy = t.y - w.y;
          const trans = Math.abs(-dx * w.axisY + dy * w.axisX);
          if (trans > halfSpan + e.radius) continue;
          const signedDist = dx * w.axisX + dy * w.axisY - halfDepth;
          if (signedDist <= e.radius + CLOSING_WALL_PANIC_MARGIN_M) {
            nearClosingWall = true;
            break;
          }
        }
      }
      e.isPanicking =
        nearLava ||
        nearGate ||
        nearBlackHole ||
        underPress ||
        nearLaser ||
        nearSawblade ||
        nearClosingWall;

      if (e.speed < 0.18) e.idleTicks += 1;
      else e.idleTicks = 0;

      for (const part of e.appendageParts) {
        const pb = world.getRigidBody(part.bodyHandle);
        if (!pb) continue;
        const pt = pb.translation();
        part.x = pt.x;
        part.y = pt.y;
        part.angle = pb.rotation();
      }
    }
    this.rankingDirty = true;
  }

  /** Alive ids sorted by progressScore desc, ties broken by ascending id. Cached per tick. */
  getRanking(): readonly number[] {
    if (!this.rankingDirty) return this.ranking;
    const out = this.ranking;
    out.length = 0;
    for (const e of this.records) if (e.alive) out.push(e.id);
    const recs = this.records;
    out.sort((a, b) => {
      const ea = recs[a] as EntityRecord;
      const eb = recs[b] as EntityRecord;
      return eb.progressScore - ea.progressScore || a - b;
    });
    this.rankingDirty = false;
    return out;
  }

  /** Returns entities eliminated on `tick`, used for simultaneous final elimination tiebreaker. */
  getEliminatedAtTick(tick: number): EntityRecord[] {
    const out: EntityRecord[] = [];
    for (const e of this.records) {
      if (!e.alive && e.eliminatedAtTick === tick) out.push(e);
    }
    return out;
  }

  /** Remove an entity's joints, appendage bodies, and parent orb cleanly. ONLY call post-step. */
  removeEntity(
    world: RapierWorld,
    id: number,
    reason: string,
    tick: number,
  ): EntityRecord | undefined {
    const e = this.records[id];
    if (!e?.alive) return undefined;
    // 1. Remove impulse joints first
    for (const jh of e.appendageJointHandles) {
      const joint = world.getImpulseJoint(jh);
      if (joint) world.removeImpulseJoint(joint, true);
    }
    // 2. Remove appendage rigid bodies
    for (const bh of e.appendageBodyHandles) {
      const b = world.getRigidBody(bh);
      if (b) world.removeRigidBody(b);
    }
    // 3. Remove parent orb rigid body
    const body = world.getRigidBody(e.bodyHandle);
    if (body) world.removeRigidBody(body);

    this.colliderToEntity.delete(e.colliderHandle);
    if (e.infected) this.infected = Math.max(0, this.infected - 1);
    e.alive = false;
    e.isPanicking = false;
    e.eliminatedAtTick = tick;
    e.eliminatedBy = reason;
    this.alive -= 1;
    this.rankingDirty = true;
    return e;
  }

  setRestitutionAll(world: RapierWorld, restitution: number): void {
    for (const e of this.records) {
      if (!e.alive) continue;
      world.getCollider(e.colliderHandle)?.setRestitution(restitution);
    }
  }
}
