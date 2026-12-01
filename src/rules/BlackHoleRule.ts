import {
  FIXED_DT,
  PIXELS_PER_METER,
  clamp,
  decodeBlackHoleParams,
} from '../engine/constants';
import type {
  BlackHoleMode,
  BlackHoleViewState,
  Bounds,
  RuleContext,
  RuleHazardInfo,
  RulePlugin,
} from '../engine/types';

/** Smooth spawn intensity ramp duration (seconds) from `onsetTime`. */
const INTENSITY_RAMP_SEC = 1.5;
/** Safe wall clearance added beyond `coreRadius` (world pixels -> converted once to meters). */
const WALL_MARGIN_PX = 60;
/** Per-entity deterministic slingshot cooldown (`36` ticks = `0.6s` at 60 Hz). */
const SLINGSHOT_COOLDOWN_TICKS = 36;
/** Tangential swirl ratio relative to radial inward pull (clockwise). */
const SWIRL_RATIO = 0.18;
/** Outward radial blend (~30%) in slingshot launch vector so orbs clear the core cleanly. */
const SLINGSHOT_OUTWARD_BLEND = 0.3;
const SLINGSHOT_TANGENT_BLEND = Math.sqrt(1 - SLINGSHOT_OUTWARD_BLEND * SLINGSHOT_OUTWARD_BLEND);
/** Hard velocity guards (m/s) preventing Rapier wall tunneling or instability. */
const MAX_PULL_DV_PER_TICK = 1.65;
const MAX_ENTITY_SPEED_MPS = 32.0;
const MAX_SLINGSHOT_SPEED_MPS = 28.0;
const ZERO_DIST_EPS = 1e-4;

/**
 * Pure deterministic fallback unit vector when an entity sits directly on the singularity center.
 * Zero `Math.random()`, zero PRNG consumption.
 */
function fallbackUnitVector(entityId: number): { readonly nx: number; readonly ny: number } {
  const hash = Math.imul((entityId + 1) >>> 0, 2654435761) >>> 0;
  const angle = (hash / 4294967296) * Math.PI * 2;
  return { nx: Math.cos(angle), ny: Math.sin(angle) };
}

/**
 * Rule Plugin #5: Black Hole Gravity Well (`blackHole`).
 *
 * Pure headless TypeScript — zero DOM, PixiJS, React, `Math.random()`, or `Date.now()`.
 * Applies softened inverse-square radial attraction + clockwise tangential swirl, and supports:
 * - `'slingshot'`: bounded tangential + outward slingshot impulse with 36-tick per-entity cooldown.
 * - `'eventHorizon'`: deferred elimination inside the singularity core (`reason: 'blackHole'`).
 */
export class BlackHoleRule implements RulePlugin {
  readonly id = 'blackHole' as const;
  readonly label = 'Black Hole Gravity Well';
  enabled: boolean;
  params: Record<string, number>;

  private bounds: Bounds = { minX: 0, minY: 0, maxX: 48, maxY: 100 };
  private active = false;
  private x = 24;
  private y = 50;
  private pullRadiusM = 260 / PIXELS_PER_METER;
  private coreRadiusM = 28 / PIXELS_PER_METER;
  private mode: BlackHoleMode = 'slingshot';
  private intensity = 0;
  private announced = false;
  private readonly slingshotCooldowns = new Map<number, number>();

  constructor(enabled: boolean, params: Record<string, number>) {
    this.enabled = enabled;
    this.params = { ...params };
  }

  /** Resets all internal state (cooldowns, activation flags, and banner announcement). */
  reset(): void {
    this.active = false;
    this.intensity = 0;
    this.announced = false;
    this.slingshotCooldowns.clear();
  }

  onInit(ctx: RuleContext): void {
    this.bounds = { ...ctx.arena.bounds };
    this.reset();
    const p = decodeBlackHoleParams(this.params);
    this.pullRadiusM = p.pullRadius / PIXELS_PER_METER;
    this.coreRadiusM = p.coreRadius / PIXELS_PER_METER;
    this.mode = p.mode;
    this.x = (this.bounds.minX + this.bounds.maxX) * 0.5;
    this.y = (this.bounds.minY + this.bounds.maxY) * 0.5;
  }

  onPreStep(ctx: RuleContext): void {
    if (!this.enabled) {
      this.active = false;
      this.intensity = 0;
      return;
    }

    const p = decodeBlackHoleParams(this.params);
    const pullRadiusM = p.pullRadius / PIXELS_PER_METER;
    const coreRadiusM = p.coreRadius / PIXELS_PER_METER;
    this.pullRadiusM = pullRadiusM;
    this.coreRadiusM = coreRadiusM;
    this.mode = p.mode;

    if (ctx.simTime < p.onsetTime) {
      this.active = false;
      this.intensity = 0;
      return;
    }

    const elapsed = Math.max(0, ctx.simTime - p.onsetTime);
    const intensity = clamp(elapsed / INTENSITY_RAMP_SEC, 0, 1);
    this.active = true;
    this.intensity = intensity;

    // Guardrail #1 & #4: convert pixel margin once, bound horizontal arenas cleanly before finishLineX,
    // and guard narrow corridors (minClamp >= maxClamp -> clean fallback to midX / midY).
    const marginM = coreRadiusM + WALL_MARGIN_PX / PIXELS_PER_METER;
    const b = ctx.arena.bounds;
    this.bounds = b;
    const effMaxX =
      ctx.arena.orientation === 'horizontal' && ctx.arena.finishLineX !== null
        ? Math.min(b.maxX, ctx.arena.finishLineX)
        : b.maxX;
    const spanX = Math.max(0, effMaxX - b.minX);
    const spanY = Math.max(0, b.maxY - b.minY);
    const midX = (b.minX + effMaxX) * 0.5;
    const midY = (b.minY + b.maxY) * 0.5;
    const safeSpanX = Math.max(0, spanX * 0.5 - marginM);
    const safeSpanY = Math.max(0, spanY * 0.5 - marginM);
    const minClampX = midX - safeSpanX;
    const maxClampX = midX + safeSpanX;
    const minClampY = midY - safeSpanY;
    const maxClampY = midY + safeSpanY;

    if (p.drift) {
      const rawX = midX + Math.sin(elapsed * 0.55) * safeSpanX;
      const rawY = midY + Math.sin(elapsed * 0.37 + 1.1) * safeSpanY;
      this.x = minClampX >= maxClampX ? midX : clamp(rawX, minClampX, maxClampX);
      this.y = minClampY >= maxClampY ? midY : clamp(rawY, minClampY, maxClampY);
    } else if (p.anchorX === 0.5 && p.anchorY === 0.5 && effMaxX === b.maxX) {
      // Exact bit-identical center placement for legacy stationary default
      this.x = midX;
      this.y = midY;
    } else {
      const rawX = b.minX + spanX * p.anchorX;
      const rawY = b.minY + spanY * p.anchorY;
      this.x = minClampX >= maxClampX ? midX : clamp(rawX, minClampX, maxClampX);
      this.y = minClampY >= maxClampY ? midY : clamp(rawY, minClampY, maxClampY);
    }

    if (!this.announced) {
      this.announced = true;
      ctx.emit('stageChanged', {
        stage: 2,
        label: 'BLACK HOLE SINGULARITY ACTIVE',
        triggerSlowMo: false,
      });
    }

    if (intensity <= 1e-6) return;

    const bx = this.x;
    const by = this.y;
    const softMin = Math.max(0.1, coreRadiusM * 0.85);
    const pullRadiusSq = pullRadiusM * pullRadiusM;
    const dt = FIXED_DT;

    // Iterate entities in ascending numeric id order for strict determinism
    for (const e of ctx.entities.all) {
      if (!e.alive) continue;

      const dx = bx - e.x;
      const dy = by - e.y;
      const distSq = dx * dx + dy * dy;
      if (distSq > pullRadiusSq) continue;

      const body = ctx.world.getRigidBody(e.bodyHandle);
      if (!body) continue;

      const d = Math.sqrt(distSq);
      let nx: number;
      let ny: number;
      // Guardrail #2: zero-distance NaN protection using deterministic id-hashed fallback direction
      if (d < ZERO_DIST_EPS) {
        const fb = fallbackUnitVector(e.id);
        nx = fb.nx;
        ny = fb.ny;
      } else {
        nx = dx / d;
        ny = dy / d;
      }

      // Clockwise tangent in Y-down world coordinates (+X right, +Y down)
      const tx = ny;
      const ty = -nx;

      const vel = body.linvel();
      let vx = Number.isFinite(vel.x) ? vel.x : 0;
      let vy = Number.isFinite(vel.y) ? vel.y : 0;

      // Slingshot trigger inside core + orb radius
      if (p.mode === 'slingshot' && d <= coreRadiusM + e.radius) {
        const lastTick = this.slingshotCooldowns.get(e.id);
        if (lastTick === undefined || ctx.tick - lastTick >= SLINGSHOT_COOLDOWN_TICKS) {
          this.slingshotCooldowns.set(e.id, ctx.tick);

          // Guardrail #2: blend ~30% outward push (-nx, -ny) with clockwise tangent (tx, ty)
          const lx = tx * SLINGSHOT_TANGENT_BLEND - nx * SLINGSHOT_OUTWARD_BLEND;
          const ly = ty * SLINGSHOT_TANGENT_BLEND - ny * SLINGSHOT_OUTWARD_BLEND;
          const launchDv = clamp((10.5 + p.pullStrength * 4.2) * intensity, 7.5, 22.0);

          vx += lx * launchDv;
          vy += ly * launchDv;

          const spd = Math.hypot(vx, vy);
          if (spd > MAX_SLINGSHOT_SPEED_MPS && spd > 1e-6) {
            const scale = MAX_SLINGSHOT_SPEED_MPS / spd;
            vx *= scale;
            vy *= scale;
          }
          body.setLinvel({ x: vx, y: vy }, true);

          ctx.emit('blackHoleSlingshot', {
            entityId: e.id,
            x: e.x,
            y: e.y,
            speed: Math.min(spd, MAX_SLINGSHOT_SPEED_MPS),
            colorHex: e.colorHex,
          });
          continue;
        }
      }

      // Softened inverse-square radial pull + subtle clockwise tangential swirl (~18%)
      const softDist = Math.max(d, softMin);
      const invSq = Math.min(pullRadiusSq / (softDist * softDist), 16.0);
      const normDist = clamp(d / pullRadiusM, 0, 1);
      const edgeFade = 1 - normDist * normDist;
      const radialAccel = p.pullStrength * 14.0 * intensity * invSq * (0.25 + 0.75 * edgeFade);
      const dvRadial = clamp(radialAccel * dt, 0, MAX_PULL_DV_PER_TICK);
      const dvTangent = dvRadial * SWIRL_RATIO;

      vx += nx * dvRadial + tx * dvTangent;
      vy += ny * dvRadial + ty * dvTangent;

      const nextSpd = Math.hypot(vx, vy);
      if (nextSpd > MAX_ENTITY_SPEED_MPS && nextSpd > 1e-6) {
        const scale = MAX_ENTITY_SPEED_MPS / nextSpd;
        vx *= scale;
        vy *= scale;
      }

      if (Number.isFinite(vx) && Number.isFinite(vy)) {
        body.setLinvel({ x: vx, y: vy }, true);
      }
    }
  }

  onPostStep(ctx: RuleContext): void {
    if (!this.enabled || !this.active || this.mode !== 'eventHorizon' || this.intensity <= 1e-6) {
      return;
    }
    const bx = this.x;
    const by = this.y;
    const coreRadiusM = this.coreRadiusM;

    for (const e of ctx.entities.all) {
      if (!e.alive) continue;
      const threshold = coreRadiusM + e.radius * 0.45;
      const dx = bx - e.x;
      const dy = by - e.y;
      if (dx * dx + dy * dy <= threshold * threshold) {
        ctx.queueEntityRemoval(e.id, 'blackHole');
      }
    }
  }

  getHazardLevel(): RuleHazardInfo {
    // Guardrail #5: live toggle-off immediately clears hazards.blackHole
    if (!this.enabled || !this.active) {
      return {
        active: false,
        stage: 0,
        blackHole: null,
      };
    }

    const state: BlackHoleViewState = {
      active: true,
      x: this.x,
      y: this.y,
      pullRadius: this.pullRadiusM,
      coreRadius: this.coreRadiusM,
      mode: this.mode,
      intensity: this.intensity,
    };

    return {
      active: true,
      stage: 2,
      blackHole: state,
    };
  }
}
