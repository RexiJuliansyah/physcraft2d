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
    this.container.visible = this.enabled;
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

  sync(dtRenderSec = FIXED_DT): void {
    if (!this.enabled) return;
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
