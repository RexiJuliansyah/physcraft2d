import { Container, Graphics, Rectangle, Sprite, type Renderer, type Texture } from 'pixi.js';
import { MAX_ENTITIES, PIXELS_PER_METER } from '../engine/constants';
import type { SimulationView } from '../engine/types';

const PPM = PIXELS_PER_METER;
/** Stored history points per entity (5 stretched ribbon segments per orb = crisp 60 FPS WebGL2 batch). */
const HISTORY_LEN = 7;
const SEGMENTS_PER_ENTITY = HISTORY_LEN - 1;
const MIN_TRAIL_SPEED = 1.6; // m/s
const TEX_W = 32;
const TEX_H = 16;

/**
 * Zero-allocation Sprite-batched Neon Motion Trails (`TrailPool`).
 * Pre-allocates `MAX_ENTITIES * 6` reusable Sprites sharing ONE pre-baked soft capsule texture
 * (`blendMode = 'add'`) so PixiJS v8 renders all 250–500 trails in a single GPU batch (< 0.5ms).
 *
 * Guardrail #2: records ring-buffer samples strictly on physics ticks (not duplicate slow-mo
 * render frames) so trails stay full-length during 0.25x Auto Slow-Mo.
 */
export class TrailPool {
  readonly container = new Container();

  private readonly xs = new Float32Array(MAX_ENTITIES * HISTORY_LEN);
  private readonly ys = new Float32Array(MAX_ENTITIES * HISTORY_LEN);
  private readonly heads = new Uint8Array(MAX_ENTITIES);
  private readonly counts = new Uint8Array(MAX_ENTITIES);

  private readonly sprites: Sprite[] = [];
  private ribbonTex: Texture | null = null;
  private lastSampledTick = -1;
  private enabled = true;

  init(renderer: Renderer): void {
    // Pre-bake one soft horizontal pill texture (32x16) shared by every trail segment sprite
    const g = new Graphics()
      .roundRect(0, 1, TEX_W, TEX_H - 2, (TEX_H - 2) * 0.5)
      .fill({ color: 0xffffff, alpha: 0.45 })
      .roundRect(2, 4, TEX_W - 4, TEX_H - 8, (TEX_H - 8) * 0.5)
      .fill({ color: 0xffffff, alpha: 0.95 });

    this.ribbonTex = renderer.generateTexture({
      target: g,
      frame: new Rectangle(0, 0, TEX_W, TEX_H),
      antialias: true,
      resolution: 1,
    });
    g.destroy();

    const totalSprites = MAX_ENTITIES * SEGMENTS_PER_ENTITY;
    for (let i = 0; i < totalSprites; i++) {
      const sp = new Sprite(this.ribbonTex);
      sp.anchor.set(0.5);
      sp.blendMode = 'add';
      sp.visible = false;
      this.container.addChild(sp);
      this.sprites.push(sp);
    }
  }

  setEnabled(enabled: boolean): void {
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    this.container.visible = enabled;
    if (!enabled) {
      this.clear();
    }
  }

  clear(): void {
    this.counts.fill(0);
    this.heads.fill(0);
    this.lastSampledTick = -1;
    for (const sp of this.sprites) {
      if (sp.visible) sp.visible = false;
    }
  }

  clearEntity(entityIndex: number): void {
    if (entityIndex < 0 || entityIndex >= MAX_ENTITIES) return;
    this.counts[entityIndex] = 0;
    this.heads[entityIndex] = 0;
    const base = entityIndex * SEGMENTS_PER_ENTITY;
    for (let s = 0; s < SEGMENTS_PER_ENTITY; s++) {
      const sp = this.sprites[base + s];
      if (sp?.visible) sp.visible = false;
    }
  }

  sync(view: SimulationView, alpha: number): void {
    if (!this.enabled || this.sprites.length === 0) return;

    const ents = view.entities;
    const count = Math.min(ents.length, MAX_ENTITIES);

    // Reset ring buffers if simulation reset/jumped backward.
    if (view.tick < this.lastSampledTick) {
      this.clear();
    }

    // Only record new ring-buffer points when a physics tick actually advanced (Guardrail #2).
    if (view.tick !== this.lastSampledTick) {
      const jumped = this.lastSampledTick >= 0 && view.tick - this.lastSampledTick > 4;
      if (jumped) {
        this.clear();
      }
      for (let i = 0; i < count; i++) {
        const e = ents[i];
        if (!e?.alive) {
          this.counts[i] = 0;
          continue;
        }
        const h = this.heads[i] ?? 0;
        const offset = i * HISTORY_LEN + h;
        this.xs[offset] = e.x * PPM;
        this.ys[offset] = e.y * PPM;
        this.heads[i] = (h + 1) % HISTORY_LEN;
        const c = this.counts[i] ?? 0;
        if (c < HISTORY_LEN) this.counts[i] = c + 1;
      }
      this.lastSampledTick = view.tick;
    }

    // Position & stretch pooled segment sprites with quadratic alpha falloff.
    for (let i = 0; i < count; i++) {
      const e = ents[i];
      const spriteBase = i * SEGMENTS_PER_ENTITY;
      const n = this.counts[i] ?? 0;

      if (!e?.alive || e.speed < MIN_TRAIL_SPEED || n < 2) {
        for (let s = 0; s < SEGMENTS_PER_ENTITY; s++) {
          const sp = this.sprites[spriteBase + s];
          if (sp?.visible) sp.visible = false;
        }
        continue;
      }

      const head = this.heads[i] ?? 0;
      const bufBase = i * HISTORY_LEN;
      const oldest = (head - n + HISTORY_LEN) % HISTORY_LEN;
      const speedFactor = Math.min(1, (e.speed - MIN_TRAIL_SPEED) / 9);
      const maxWidth = Math.max(4, e.radius * PPM * 1.25);

      const curX = (e.prevX + (e.x - e.prevX) * alpha) * PPM;
      const curY = (e.prevY + (e.y - e.prevY) * alpha) * PPM;

      const segCount = n - 1;
      for (let s = 0; s < SEGMENTS_PER_ENTITY; s++) {
        const sp = this.sprites[spriteBase + s] as Sprite;
        if (s >= segCount) {
          if (sp.visible) sp.visible = false;
          continue;
        }

        const idxA = (oldest + s) % HISTORY_LEN;
        const ax = this.xs[bufBase + idxA] ?? 0;
        const ay = this.ys[bufBase + idxA] ?? 0;

        let bx: number;
        let by: number;
        if (s === segCount - 1) {
          // Leading segment connects smoothly to the interpolated orb position (60 FPS slow-mo)
          bx = curX;
          by = curY;
        } else {
          const idxB = (oldest + s + 1) % HISTORY_LEN;
          bx = this.xs[bufBase + idxB] ?? 0;
          by = this.ys[bufBase + idxB] ?? 0;
        }

        const dx = bx - ax;
        const dy = by - ay;
        const len = Math.hypot(dx, dy);
        if (len < 0.8) {
          if (sp.visible) sp.visible = false;
          continue;
        }

        const t = (s + 1) / segCount;
        const width = maxWidth * (0.28 + 0.72 * t);
        sp.visible = true;
        sp.tint = e.colorHex;
        sp.alpha = t * t * 0.52 * speedFactor;
        sp.position.set((ax + bx) * 0.5, (ay + by) * 0.5);
        sp.rotation = Math.atan2(dy, dx);
        sp.scale.set((len + width * 0.55) / TEX_W, width / TEX_H);
      }
    }

    for (let i = count; i < MAX_ENTITIES; i++) {
      const spriteBase = i * SEGMENTS_PER_ENTITY;
      const first = this.sprites[spriteBase];
      if (!first?.visible) continue;
      for (let s = 0; s < SEGMENTS_PER_ENTITY; s++) {
        const sp = this.sprites[spriteBase + s];
        if (sp?.visible) sp.visible = false;
      }
    }
  }

  destroy(): void {
    this.container.destroy({ children: true });
    if (this.ribbonTex) {
      this.ribbonTex.destroy(true);
      this.ribbonTex = null;
    }
  }
}
