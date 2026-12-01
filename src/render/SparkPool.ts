import { Container, Graphics, Rectangle, Sprite, type Renderer, type Texture } from 'pixi.js';
import { FIXED_DT, PIXELS_PER_METER } from '../engine/constants';
import type { VisualThemeId } from '../engine/types';
import { THEME } from './theme';

const PPM = PIXELS_PER_METER;
const SPARK_POOL_SIZE = 120;
const SPARK_GRAVITY = 520; // px/s^2
/** Guardrail #5: cap bursts per physics tick so 250–500 orb pileups never overwrite all 120 slots. */
const MAX_BURSTS_PER_TICK = 3;
const MIN_SPARK_IMPULSE = 12.5;

interface SparkSlot {
  readonly sprite: Sprite;
  active: boolean;
  x: number;
  y: number;
  vx: number;
  vy: number;
  age: number;
  life: number;
  baseScale: number;
}

function hashUint32(seed: number): number {
  let h = seed >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

/**
 * Pooled metallic impact spark emitter (120 pre-allocated additive streak sprites).
 * Zero per-frame allocations, zero `Math.random()`, deterministic bit-hashed scatter.
 */
export class SparkPool {
  readonly container = new Container();

  private readonly pool: SparkSlot[] = [];
  private tex: Texture | null = null;
  private nextSlot = 0;
  private enabled = true;
  private lastTickSalt = -1;
  private burstsThisTick = 0;

  init(renderer: Renderer): void {
    // Elongated horizontal streak texture (22x6) rotated along velocity vector per frame
    const g = new Graphics()
      .roundRect(-10, -2.5, 20, 5, 2.5)
      .fill({ color: 0xffffff, alpha: 0.45 })
      .roundRect(-7, -1.2, 14, 2.4, 1.2)
      .fill({ color: 0xffffff, alpha: 1 });
    this.tex = renderer.generateTexture({
      target: g,
      frame: new Rectangle(-11, -4, 22, 8),
      antialias: true,
      resolution: 1,
    });
    g.destroy();

    for (let i = 0; i < SPARK_POOL_SIZE; i++) {
      const sprite = new Sprite(this.tex);
      sprite.anchor.set(0.5);
      sprite.blendMode = 'add';
      sprite.visible = false;
      this.container.addChild(sprite);
      this.pool.push({
        sprite,
        active: false,
        x: 0,
        y: 0,
        vx: 0,
        vy: 0,
        age: 0,
        life: 0.28,
        baseScale: 1,
      });
    }
  }

  setTheme(theme: VisualThemeId): void {
    this.enabled = theme === 'industrial25d';
    // Keep container visible so hydraulic crush splats & anvil impacts render crisply in both themes
    this.container.visible = true;
    if (!this.enabled) this.clear();
  }

  clear(): void {
    for (const s of this.pool) {
      s.active = false;
      s.sprite.visible = false;
    }
    this.nextSlot = 0;
    this.lastTickSalt = -1;
    this.burstsThisTick = 0;
  }

  /** Spawns 3–5 deterministic yellow-orange metallic micro-sparks on high-impulse impacts. */
  spawnImpact(worldX: number, worldY: number, impulse: number, tickSalt: number): void {
    if (!this.enabled || this.pool.length === 0 || impulse < MIN_SPARK_IMPULSE) return;

    if (tickSalt !== this.lastTickSalt) {
      this.lastTickSalt = tickSalt;
      this.burstsThisTick = 0;
    }
    if (this.burstsThisTick >= MAX_BURSTS_PER_TICK) return;
    this.burstsThisTick += 1;

    const px = worldX * PPM;
    const py = worldY * PPM;
    const burstCount = impulse >= 20 ? 5 : 3;
    const baseHash = hashUint32(
      Math.imul(tickSalt + 1, 2654435761) ^
        Math.imul(Math.round(px), 374761393) ^
        Math.imul(Math.round(py), 668265263) ^
        this.burstsThisTick,
    );

    for (let i = 0; i < burstCount; i++) {
      const slot = this.pool[this.nextSlot] as SparkSlot;
      this.nextSlot = (this.nextSlot + 1) % SPARK_POOL_SIZE;

      const h1 = hashUint32(baseHash + i * 7919) / 4294967296;
      const h2 = hashUint32(baseHash + i * 15485863 + 17) / 4294967296;
      const h3 = hashUint32(baseHash + i * 32452843 + 31) / 4294967296;

      // Upper/outward metallic spray fan
      const angle = -Math.PI * 0.1 - h1 * Math.PI * 0.8 + (h3 - 0.5) * 0.4;
      const speed = 150 + h2 * 240 + Math.min(120, (impulse - MIN_SPARK_IMPULSE) * 8);

      slot.active = true;
      slot.x = px;
      slot.y = py;
      slot.vx = Math.cos(angle) * speed;
      slot.vy = Math.sin(angle) * speed;
      slot.age = 0;
      slot.life = 0.16 + h3 * 0.18;
      slot.baseScale = 0.55 + h2 * 0.65;

      slot.sprite.tint = i === 0 ? THEME.sparkCore : i % 2 === 0 ? THEME.amber : THEME.lava;
      slot.sprite.position.set(slot.x, slot.y);
      slot.sprite.rotation = Math.atan2(slot.vy, slot.vx);
      slot.sprite.scale.set(slot.baseScale, slot.baseScale * 0.85);
      slot.sprite.alpha = 1;
      slot.sprite.visible = true;
    }
  }

  /** Spawns 4–6 electric cyan/violet sparks when the Black Hole slingshots an orb. */
  spawnSlingshotBurst(worldX: number, worldY: number, speed: number, tickSalt: number): void {
    if (!this.enabled || this.pool.length === 0) return;

    const px = worldX * PPM;
    const py = worldY * PPM;
    const burstCount = speed >= 18 ? 6 : 4;
    const baseHash = hashUint32(
      Math.imul(tickSalt + 17, 2654435761) ^
        Math.imul(Math.round(px), 374761393) ^
        Math.imul(Math.round(py), 668265263),
    );

    for (let i = 0; i < burstCount; i++) {
      const slot = this.pool[this.nextSlot] as SparkSlot;
      this.nextSlot = (this.nextSlot + 1) % SPARK_POOL_SIZE;

      const h1 = hashUint32(baseHash + i * 7919) / 4294967296;
      const h2 = hashUint32(baseHash + i * 15485863 + 17) / 4294967296;
      const h3 = hashUint32(baseHash + i * 32452843 + 31) / 4294967296;

      const angle = h1 * Math.PI * 2;
      const spd = 190 + h2 * 260;

      slot.active = true;
      slot.x = px;
      slot.y = py;
      slot.vx = Math.cos(angle) * spd;
      slot.vy = Math.sin(angle) * spd;
      slot.age = 0;
      slot.life = 0.18 + h3 * 0.18;
      slot.baseScale = 0.6 + h2 * 0.7;

      slot.sprite.tint = i === 0 ? 0xffffff : i % 2 === 0 ? THEME.cyan : THEME.violet;
      slot.sprite.position.set(slot.x, slot.y);
      slot.sprite.rotation = Math.atan2(slot.vy, slot.vx);
      slot.sprite.scale.set(slot.baseScale, slot.baseScale * 0.85);
      slot.sprite.alpha = 1;
      slot.sprite.visible = true;
    }
  }

  /**
   * Emits a vivid horizontal floor-skimming burst of colored orb debris + bright white core sparks
   * when an orb is crushed underneath a vertical hydraulic press.
   */
  spawnCrushSplat(worldX: number, worldY: number, colorHex: number, tickSalt: number): void {
    if (this.pool.length === 0) return;
    const px = worldX * PPM;
    const py = worldY * PPM - 4;
    const burstCount = 12;
    const baseHash = hashUint32(
      Math.imul(tickSalt + 37, 2654435761) ^
        Math.imul(Math.round(px), 374761393) ^
        Math.imul(Math.round(py), 668265263),
    );

    for (let i = 0; i < burstCount; i++) {
      const slot = this.pool[this.nextSlot] as SparkSlot;
      this.nextSlot = (this.nextSlot + 1) % SPARK_POOL_SIZE;

      const h1 = hashUint32(baseHash + i * 7919) / 4294967296;
      const h2 = hashUint32(baseHash + i * 15485863 + 19) / 4294967296;
      const h3 = hashUint32(baseHash + i * 32452843 + 41) / 4294967296;

      // Shoot strongly left & right skimming just above the floor anvil
      const dir = i % 2 === 0 ? 1 : -1;
      const elevAngle = -0.05 - h1 * 0.38; // flat outward jet
      const spd = 230 + h2 * 310;

      slot.active = true;
      slot.x = px + dir * (6 + h3 * 16);
      slot.y = py - h1 * 8;
      slot.vx = dir * Math.cos(elevAngle) * spd;
      slot.vy = Math.sin(elevAngle) * spd;
      slot.age = 0;
      slot.life = 0.24 + h3 * 0.22;
      slot.baseScale = 0.78 + h2 * 0.85;

      slot.sprite.tint = i < 2 ? 0xffffff : i % 3 === 0 ? THEME.amber : colorHex;
      slot.sprite.position.set(slot.x, slot.y);
      slot.sprite.rotation = Math.atan2(slot.vy, slot.vx);
      slot.sprite.scale.set(slot.baseScale * 1.25, slot.baseScale * 0.9);
      slot.sprite.alpha = 1;
      slot.sprite.visible = true;
    }
  }

  /**
   * Emits metallic amber spark puffs bursting symmetrically from both left & right edges
   * of a steel floor anvil on the exact tick a vertical hydraulic press slams bottom.
   */
  spawnAnvilImpact(worldX: number, worldY: number, widthM: number, tickSalt: number): void {
    if (this.pool.length === 0) return;
    const halfWPx = widthM * 0.5 * PPM;
    const cx = worldX * PPM;
    const py = worldY * PPM - 3;
    const baseHash = hashUint32(
      Math.imul(tickSalt + 71, 2654435761) ^ Math.imul(Math.round(cx), 374761393),
    );

    for (const side of [-1, 1] as const) {
      const edgeX = cx + side * (halfWPx - 4);
      for (let i = 0; i < 4; i++) {
        const slot = this.pool[this.nextSlot] as SparkSlot;
        this.nextSlot = (this.nextSlot + 1) % SPARK_POOL_SIZE;

        const salt = (side > 0 ? 100 : 0) + i;
        const h1 = hashUint32(baseHash + salt * 7919) / 4294967296;
        const h2 = hashUint32(baseHash + salt * 15485863 + 13) / 4294967296;
        const h3 = hashUint32(baseHash + salt * 32452843 + 29) / 4294967296;

        const elevAngle = -0.14 - h1 * 0.55;
        const spd = 160 + h2 * 230;

        slot.active = true;
        slot.x = edgeX;
        slot.y = py;
        slot.vx = side * Math.cos(elevAngle) * spd;
        slot.vy = Math.sin(elevAngle) * spd;
        slot.age = 0;
        slot.life = 0.18 + h3 * 0.16;
        slot.baseScale = 0.62 + h2 * 0.6;

        slot.sprite.tint = i === 0 ? THEME.sparkCore : i % 2 === 0 ? THEME.amber : THEME.lava;
        slot.sprite.position.set(slot.x, slot.y);
        slot.sprite.rotation = Math.atan2(slot.vy, slot.vx);
        slot.sprite.scale.set(slot.baseScale, slot.baseScale * 0.8);
        slot.sprite.alpha = 1;
        slot.sprite.visible = true;
      }
    }
  }

  /**
   * Emits a directional cyan/emerald thruster spark burst along `(dirX, dirY)` when an orb
   * triggers a Boost Pad. Reuses the pre-allocated 120-slot pool (zero allocations).
   */
  emitBoostBurst(
    worldX: number,
    worldY: number,
    dirX: number,
    dirY: number,
    tickSalt: number,
  ): void {
    if (this.pool.length === 0) return;
    const px = worldX * PPM;
    const py = worldY * PPM;
    const baseAngle = Math.atan2(dirY, dirX);
    const burstCount = 7;
    const baseHash = hashUint32(
      Math.imul(tickSalt + 53, 2654435761) ^
        Math.imul(Math.round(px), 374761393) ^
        Math.imul(Math.round(py), 668265263),
    );

    for (let i = 0; i < burstCount; i++) {
      const slot = this.pool[this.nextSlot] as SparkSlot;
      this.nextSlot = (this.nextSlot + 1) % SPARK_POOL_SIZE;

      const h1 = hashUint32(baseHash + i * 7919) / 4294967296;
      const h2 = hashUint32(baseHash + i * 15485863 + 23) / 4294967296;
      const h3 = hashUint32(baseHash + i * 32452843 + 47) / 4294967296;

      const angle = baseAngle + (h1 - 0.5) * 0.52;
      const spd = 220 + h2 * 280;

      slot.active = true;
      slot.x = px + (h3 - 0.5) * 18;
      slot.y = py + (h1 - 0.5) * 18;
      slot.vx = Math.cos(angle) * spd;
      slot.vy = Math.sin(angle) * spd;
      slot.age = 0;
      slot.life = 0.18 + h3 * 0.16;
      slot.baseScale = 0.68 + h2 * 0.65;

      slot.sprite.tint = i === 0 ? 0xffffff : i % 2 === 0 ? THEME.cyan : 0x34d399;
      slot.sprite.position.set(slot.x, slot.y);
      slot.sprite.rotation = Math.atan2(slot.vy, slot.vx);
      slot.sprite.scale.set(slot.baseScale * 1.15, slot.baseScale * 0.85);
      slot.sprite.alpha = 1;
      slot.sprite.visible = true;
    }
  }

  /**
   * Emits a radial white-core / crimson / orange plasma vaporization burst when an orb is
   * disintegrated by the Industrial Laser Sweeper (zero allocations).
   */
  emitLaserVaporize(worldX: number, worldY: number, colorHex: number, tickSalt: number): void {
    if (this.pool.length === 0) return;
    const px = worldX * PPM;
    const py = worldY * PPM;
    const burstCount = 12;
    const baseHash = hashUint32(
      Math.imul(tickSalt + 89, 2654435761) ^
        Math.imul(Math.round(px), 374761393) ^
        Math.imul(Math.round(py), 668265263),
    );

    for (let i = 0; i < burstCount; i++) {
      const slot = this.pool[this.nextSlot] as SparkSlot;
      this.nextSlot = (this.nextSlot + 1) % SPARK_POOL_SIZE;

      const h1 = hashUint32(baseHash + i * 7919) / 4294967296;
      const h2 = hashUint32(baseHash + i * 15485863 + 29) / 4294967296;
      const h3 = hashUint32(baseHash + i * 32452843 + 53) / 4294967296;

      const angle = (i / burstCount) * Math.PI * 2 + (h1 - 0.5) * 0.45;
      const spd = 210 + h2 * 310;

      slot.active = true;
      slot.x = px + (h3 - 0.5) * 14;
      slot.y = py + (h1 - 0.5) * 14;
      slot.vx = Math.cos(angle) * spd;
      slot.vy = Math.sin(angle) * spd;
      slot.age = 0;
      slot.life = 0.22 + h3 * 0.22;
      slot.baseScale = 0.75 + h2 * 0.85;

      slot.sprite.tint = i < 2 ? 0xffffff : i % 3 === 0 ? 0xef4444 : i % 3 === 1 ? THEME.lava : colorHex;
      slot.sprite.position.set(slot.x, slot.y);
      slot.sprite.rotation = Math.atan2(slot.vy, slot.vx);
      slot.sprite.scale.set(slot.baseScale * 1.25, slot.baseScale * 0.85);
      slot.sprite.alpha = 1;
      slot.sprite.visible = true;
    }
  }

  /**
   * Emits a directional amber/crimson plasma ricochet burst along `(nx, ny)` when an orb is
   * deflected by the Industrial Laser Sweeper in `'deflect'` mode.
   */
  emitLaserDeflect(
    worldX: number,
    worldY: number,
    nx: number,
    ny: number,
    colorHex: number,
    tickSalt: number,
  ): void {
    if (this.pool.length === 0) return;
    const px = worldX * PPM;
    const py = worldY * PPM;
    const baseAngle = Math.atan2(ny, nx);
    const burstCount = 7;
    const baseHash = hashUint32(
      Math.imul(tickSalt + 101, 2654435761) ^
        Math.imul(Math.round(px), 374761393) ^
        Math.imul(Math.round(py), 668265263),
    );

    for (let i = 0; i < burstCount; i++) {
      const slot = this.pool[this.nextSlot] as SparkSlot;
      this.nextSlot = (this.nextSlot + 1) % SPARK_POOL_SIZE;

      const h1 = hashUint32(baseHash + i * 7919) / 4294967296;
      const h2 = hashUint32(baseHash + i * 15485863 + 17) / 4294967296;
      const h3 = hashUint32(baseHash + i * 32452843 + 37) / 4294967296;

      const angle = baseAngle + (h1 - 0.5) * 0.72;
      const spd = 210 + h2 * 270;

      slot.active = true;
      slot.x = px;
      slot.y = py;
      slot.vx = Math.cos(angle) * spd;
      slot.vy = Math.sin(angle) * spd;
      slot.age = 0;
      slot.life = 0.17 + h3 * 0.17;
      slot.baseScale = 0.65 + h2 * 0.65;

      slot.sprite.tint = i === 0 ? 0xffffff : i % 2 === 0 ? THEME.amber : i === 1 ? 0xef4444 : colorHex;
      slot.sprite.position.set(slot.x, slot.y);
      slot.sprite.rotation = Math.atan2(slot.vy, slot.vx);
      slot.sprite.scale.set(slot.baseScale * 1.15, slot.baseScale * 0.82);
      slot.sprite.alpha = 1;
      slot.sprite.visible = true;
    }
  }

  /**
   * Emits high-velocity tangential metallic gold sparks + orb-colored shred droplets
   * when an orb is shredded by a Circular Sawblade (reuses 120-slot pool, zero allocations).
   */
  emitSawSlice(worldX: number, worldY: number, colorHex: number, tickSalt: number): void {
    if (this.pool.length === 0) return;
    const px = worldX * PPM;
    const py = worldY * PPM;
    const burstCount = 12;
    const baseHash = hashUint32(
      Math.imul(tickSalt + 131, 2654435761) ^
        Math.imul(Math.round(px), 374761393) ^
        Math.imul(Math.round(py), 668265263),
    );
    // Base tangential spray axis deterministic from world coords & tickSalt
    const baseTangent = ((baseHash & 0xff) / 255) * Math.PI * 2;

    for (let i = 0; i < burstCount; i++) {
      const slot = this.pool[this.nextSlot] as SparkSlot;
      this.nextSlot = (this.nextSlot + 1) % SPARK_POOL_SIZE;

      const h1 = hashUint32(baseHash + i * 7919) / 4294967296;
      const h2 = hashUint32(baseHash + i * 15485863 + 31) / 4294967296;
      const h3 = hashUint32(baseHash + i * 32452843 + 59) / 4294967296;

      // 7 tight tangential metallic sparks + 5 wider orb-colored shred droplets
      const isMetalSpark = i < 7;
      const side = i % 2 === 0 ? 0 : Math.PI;
      const angle = isMetalSpark
        ? baseTangent + side + (h1 - 0.5) * 0.55
        : (i / burstCount) * Math.PI * 2 + (h1 - 0.5) * 0.6;
      const spd = isMetalSpark ? 260 + h2 * 340 : 170 + h2 * 250;

      slot.active = true;
      slot.x = px + (h3 - 0.5) * 12;
      slot.y = py + (h1 - 0.5) * 12;
      slot.vx = Math.cos(angle) * spd;
      slot.vy = Math.sin(angle) * spd;
      slot.age = 0;
      slot.life = isMetalSpark ? 0.19 + h3 * 0.17 : 0.24 + h3 * 0.2;
      slot.baseScale = isMetalSpark ? 0.78 + h2 * 0.72 : 0.72 + h2 * 0.65;

      slot.sprite.tint = isMetalSpark
        ? i === 0
          ? 0xffffff
          : i % 2 === 0
            ? THEME.sparkCore
            : THEME.amber
        : i === 7
          ? THEME.lava
          : colorHex;
      slot.sprite.position.set(slot.x, slot.y);
      slot.sprite.rotation = Math.atan2(slot.vy, slot.vx);
      slot.sprite.scale.set(
        slot.baseScale * (isMetalSpark ? 1.35 : 0.95),
        slot.baseScale * (isMetalSpark ? 0.72 : 0.95),
      );
      slot.sprite.alpha = 1;
      slot.sprite.visible = true;
    }
  }

  /**
   * Emits crisp ice-blue/white aerodynamic wind streak puffs along `(dirX, dirY)` when an orb
   * catches an active Wind / Air Jet gust (reuses 120-slot pool, zero allocations).
   */
  emitWindPuff(
    worldX: number,
    worldY: number,
    dirX: number,
    dirY: number,
    tickSalt: number,
  ): void {
    if (this.pool.length === 0) return;
    const px = worldX * PPM;
    const py = worldY * PPM;
    const baseAngle = Math.atan2(dirY, dirX);
    const burstCount = 5;
    const baseHash = hashUint32(
      Math.imul(tickSalt + 163, 2654435761) ^
        Math.imul(Math.round(px), 374761393) ^
        Math.imul(Math.round(py), 668265263),
    );

    for (let i = 0; i < burstCount; i++) {
      const slot = this.pool[this.nextSlot] as SparkSlot;
      this.nextSlot = (this.nextSlot + 1) % SPARK_POOL_SIZE;

      const h1 = hashUint32(baseHash + i * 7919) / 4294967296;
      const h2 = hashUint32(baseHash + i * 15485863 + 19) / 4294967296;
      const h3 = hashUint32(baseHash + i * 32452843 + 43) / 4294967296;

      const angle = baseAngle + (h1 - 0.5) * 0.34;
      const spd = 230 + h2 * 240;

      slot.active = true;
      slot.x = px + (h3 - 0.5) * 16;
      slot.y = py + (h1 - 0.5) * 16;
      slot.vx = Math.cos(angle) * spd;
      slot.vy = Math.sin(angle) * spd;
      slot.age = 0;
      slot.life = 0.16 + h3 * 0.14;
      slot.baseScale = 0.65 + h2 * 0.55;

      slot.sprite.tint = i === 0 ? 0xffffff : i % 2 === 0 ? 0x38bdf8 : 0xbae6fd;
      slot.sprite.position.set(slot.x, slot.y);
      slot.sprite.rotation = Math.atan2(slot.vy, slot.vx);
      slot.sprite.scale.set(slot.baseScale * 1.4, slot.baseScale * 0.62);
      slot.sprite.alpha = 0.9;
      slot.sprite.visible = true;
    }
  }

  /**
   * Emits orb-colored crush splat & crimson/metallic sparks when a Closing Wall eliminates an orb
   * (handles both `'closingWall'` crush and `'closingWallSpiked'` impale; reuses 120-slot pool).
   */
  emitClosingWallCrush(
    worldX: number,
    worldY: number,
    colorHex: number,
    spiked: boolean,
    tickSalt: number,
  ): void {
    if (this.pool.length === 0) return;
    const px = worldX * PPM;
    const py = worldY * PPM;
    const burstCount = spiked ? 10 : 8;
    const baseHash = hashUint32(
      Math.imul(tickSalt + 211, 2654435761) ^
        Math.imul(Math.round(px), 374761393) ^
        Math.imul(Math.round(py), 668265263) ^
        colorHex,
    );

    for (let i = 0; i < burstCount; i++) {
      const slot = this.pool[this.nextSlot] as SparkSlot;
      this.nextSlot = (this.nextSlot + 1) % SPARK_POOL_SIZE;

      const h1 = hashUint32(baseHash + i * 7919) / 4294967296;
      const h2 = hashUint32(baseHash + i * 15485863 + 23) / 4294967296;
      const h3 = hashUint32(baseHash + i * 32452843 + 47) / 4294967296;

      const angle = (i / burstCount) * Math.PI * 2 + (h1 - 0.5) * 0.45;
      const spd = (spiked ? 220 : 170) + h2 * 280;
      const isAccentSpark = i % 3 === 0;

      slot.active = true;
      slot.x = px + (h3 - 0.5) * 12;
      slot.y = py + (h1 - 0.5) * 12;
      slot.vx = Math.cos(angle) * spd;
      slot.vy = Math.sin(angle) * spd - 45;
      slot.age = 0;
      slot.life = 0.22 + h3 * 0.2;
      slot.baseScale = isAccentSpark ? 0.8 + h2 * 0.65 : 0.72 + h2 * 0.6;

      slot.sprite.tint = isAccentSpark
        ? spiked
          ? i === 0
            ? 0xffffff
            : 0xe11d48
          : i === 0
            ? THEME.sparkCore
            : THEME.amber
        : colorHex;
      slot.sprite.position.set(slot.x, slot.y);
      slot.sprite.rotation = Math.atan2(slot.vy, slot.vx);
      slot.sprite.scale.set(
        slot.baseScale * (isAccentSpark ? 1.3 : 1.0),
        slot.baseScale * (isAccentSpark ? 0.7 : 0.9),
      );
      slot.sprite.alpha = 1;
      slot.sprite.visible = true;
    }
  }

  sync(dtRenderSec = FIXED_DT): void {
    const dt = Math.min(0.05, Math.max(0.004, dtRenderSec));
    for (const s of this.pool) {
      if (!s.active) continue;
      s.age += dt;
      if (s.age >= s.life) {
        s.active = false;
        s.sprite.visible = false;
        continue;
      }
      s.vy += SPARK_GRAVITY * dt;
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      const remain = 1 - s.age / s.life;
      s.sprite.position.set(s.x, s.y);
      s.sprite.rotation = Math.atan2(s.vy, s.vx);
      s.sprite.alpha = remain;
      s.sprite.scale.set(s.baseScale * (0.4 + 0.6 * remain), s.baseScale * 0.75 * remain);
    }
  }

  destroy(): void {
    this.container.destroy({ children: true });
    if (this.tex) {
      this.tex.destroy(true);
      this.tex = null;
    }
  }
}
