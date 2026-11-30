import {
  Container,
  Graphics,
  ImageSource,
  Sprite,
  Text,
  Texture,
  TilingSprite,
} from 'pixi.js';
import type { AutoDirectorCamera } from '../camera/AutoDirectorCamera';
import {
  DEFAULT_BG_IMAGE_CONFIG,
  PIXELS_PER_METER,
  clamp,
  sanitizeBgImageConfig,
} from '../engine/constants';
import type { Arena, BgImageConfig, VisualThemeId } from '../engine/types';
import { THEME } from './theme';

const PPM = PIXELS_PER_METER;
const BULKHEAD_W = 72;
const PARALLAX_FACTOR = 0.35; // Procedural rear shaft scrolls at 0.35x camera vertical speed

const SECTOR_TITLES = [
  'SECTOR 01 // DROP BAY',
  'SECTOR 02 // KINETIC GAUNTLET',
  'SECTOR 03 // CRUSHER CHASM',
  'SECTOR 04 // MOLTEN CORE',
] as const;

/**
 * Multi-layer arena backdrop supporting:
 * - `industrial25d` (0.35x parallax shaft, depth stencils, spotlights, armored side bulkheads)
 * - `blueprintFlat` (classic dark-slate lab grid)
 * - Optional Custom Background Image (`PNG / JPG / WebP`) in `cover` (zoom-independent viewport
 *   layer behind `worldContainer`) or `tile` (shaft-confined `TilingSprite` behind bulkheads).
 *
 * Guardrail #1: procedural girders (`parallaxContainer`) hide cleanly in BOTH `tile` and `cover`
 * modes when a custom background image is active, keeping spotlights, depth stencils, and thick
 * armored bulkheads crisp in front.
 * Guardrail #2: `layoutCoverSprite()` recomputes overscan & scrim on both viewport resize and
 * `bgImage` config changes (`mode`, `parallax`, `dim`).
 */
export class BackdropLayer {
  /** Mounted at `app.stage` index 0 (strictly behind `worldContainer` & `hudContainer`) for `cover` mode. */
  readonly viewportCoverContainer = new Container();
  /** Mounted at `worldContainer` index 0 (strictly behind obstacles, orbs & lava). */
  readonly container = new Container();

  // Viewport Cover nodes (zoom-independent)
  private readonly coverSprite = new Sprite(Texture.EMPTY);
  private readonly coverScrimG = new Graphics();

  // Classic 2D Blueprint nodes (split so grid lines can subtly overlay custom backgrounds)
  private readonly flatGridBgG = new Graphics();
  private readonly flatGridLinesG = new Graphics();

  // 2.5D Industrial Sci-Fi nodes
  private readonly outerVoidG = new Graphics();
  private readonly parallaxContainer = new Container();
  private readonly parallaxG = new Graphics();
  private readonly tileContainer = new Container();
  private readonly tileSprite = new TilingSprite({ texture: Texture.EMPTY, width: 1280, height: 1280 });
  private readonly tileScrimG = new Graphics();
  private readonly spotlightContainer = new Container();
  private readonly spotlightG = new Graphics();
  private readonly stencilContainer = new Container();
  private readonly stencilG = new Graphics();
  private readonly stencilTexts = new Container();
  private readonly bulkheadG = new Graphics();

  private theme: VisualThemeId = 'industrial25d';
  private bgImage: BgImageConfig = { ...DEFAULT_BG_IMAGE_CONFIG };
  private customBgTex: Texture | null = null;
  private customBgBitmap: ImageBitmap | null = null;

  private viewportW = 1920;
  private viewportH = 1080;
  private coverMaxShiftPx = 0;

  private arenaMinX = 0;
  private arenaMaxX = 1280;
  private arenaMinY = 0;
  private arenaMaxY = 11200;
  private arenaMidY = 5600;
  private arenaH = 11200;
  private lastCameraY = 5600;

  constructor() {
    this.coverSprite.anchor.set(0.5);
    this.viewportCoverContainer.addChild(this.coverSprite, this.coverScrimG);
    this.viewportCoverContainer.visible = false;

    this.spotlightG.blendMode = 'add';
    this.parallaxContainer.addChild(this.parallaxG);
    this.tileContainer.addChild(this.tileSprite, this.tileScrimG);
    this.spotlightContainer.addChild(this.spotlightG);
    this.stencilContainer.addChild(this.stencilG, this.stencilTexts);

    this.container.addChild(
      this.flatGridBgG,
      this.outerVoidG,
      this.parallaxContainer,
      this.tileContainer,
      this.flatGridLinesG,
      this.spotlightContainer,
      this.stencilContainer,
      this.bulkheadG,
    );
    this.applyVisibility();
  }

  get hasCustomBackground(): boolean {
    return this.customBgTex !== null;
  }

  setTheme(theme: VisualThemeId): void {
    if (this.theme === theme) return;
    this.theme = theme;
    this.applyVisibility();
  }

  setBgImageConfig(config: BgImageConfig): void {
    this.bgImage = sanitizeBgImageConfig(config);
    // Guardrail #2: recompute cover overscan & scrims immediately on parallax/mode/dim change
    this.layoutCoverSprite();
    this.layoutTileSprite();
    this.applyVisibility();
    this.applyCameraOffsets(this.lastCameraY);
  }

  /**
   * Binds a decoded `ImageBitmap` (or `null` to clear) into a PixiJS v8 repeating texture.
   * Strictly detaches `Texture.EMPTY`, destroys previous `Texture` + `ImageSource`, and closes
   * previous `ImageBitmap` to prevent GPU VRAM and bitmap leaks.
   */
  setCustomBackground(bitmap: ImageBitmap | null): void {
    this.releaseCustomTexture();
    if (bitmap !== null) {
      const source = new ImageSource({
        resource: bitmap,
        addressMode: 'repeat',
        autoGenerateMipmaps: false,
      });
      const tex = new Texture({ source });
      this.customBgTex = tex;
      this.customBgBitmap = bitmap;
      this.coverSprite.texture = tex;
      this.tileSprite.texture = tex;
    }
    this.layoutCoverSprite();
    this.layoutTileSprite();
    this.applyVisibility();
    this.applyCameraOffsets(this.lastCameraY);
  }

  /** Recomputes zoom-independent `cover` sprite & scrim for preview or WebCodecs export resolution. */
  resizeViewport(width: number, height: number): void {
    this.viewportW = Math.max(1, width);
    this.viewportH = Math.max(1, height);
    this.layoutCoverSprite();
    this.applyCameraOffsets(this.lastCameraY);
  }

  build(arena: Arena): void {
    const b = arena.bounds;
    this.arenaMinX = b.minX * PPM;
    this.arenaMaxX = b.maxX * PPM;
    this.arenaMinY = b.minY * PPM;
    this.arenaMaxY = b.maxY * PPM;
    this.arenaMidY = (this.arenaMinY + this.arenaMaxY) * 0.5;
    this.arenaH = Math.max(1, this.arenaMaxY - this.arenaMinY);

    this.buildFlatGrid(arena);
    this.buildIndustrialShaft(arena);
    this.layoutTileSprite();
    this.applyVisibility();
    this.applyCameraOffsets(this.lastCameraY);
  }

  sync(camera: AutoDirectorCamera): void {
    this.lastCameraY = camera.y;
    this.applyCameraOffsets(camera.y);
  }

  destroy(): void {
    this.releaseCustomTexture();
    this.viewportCoverContainer.destroy({ children: true });
    this.container.destroy({ children: true });
  }

  private releaseCustomTexture(): void {
    this.coverSprite.texture = Texture.EMPTY;
    this.tileSprite.texture = Texture.EMPTY;
    if (this.customBgTex) {
      this.customBgTex.destroy(true);
      this.customBgTex = null;
    }
    if (this.customBgBitmap) {
      try {
        this.customBgBitmap.close();
      } catch {
        // Ignore if already closed
      }
      this.customBgBitmap = null;
    }
  }

  private applyVisibility(): void {
    const is25d = this.theme === 'industrial25d';
    const hasCustom = this.customBgTex !== null && this.bgImage.enabled;
    const isCoverActive = hasCustom && this.bgImage.mode === 'cover';
    const isTileActive = hasCustom && this.bgImage.mode === 'tile';

    this.viewportCoverContainer.visible = isCoverActive;

    // Classic 2D Blueprint layers
    this.flatGridBgG.visible = !is25d && !hasCustom;
    this.flatGridLinesG.visible = !is25d;
    this.flatGridLinesG.alpha = hasCustom ? 0.24 : 1;

    // 2.5D Industrial Sci-Fi layers
    // Guardrail #1: hide procedural girders (`parallaxContainer`) in BOTH `tile` and `cover` modes
    this.outerVoidG.visible = is25d && !isCoverActive;
    this.parallaxContainer.visible = is25d && !hasCustom;
    this.tileContainer.visible = isTileActive;
    this.spotlightContainer.visible = is25d;
    this.stencilContainer.visible = is25d;
    this.bulkheadG.visible = is25d;
  }

  private layoutCoverSprite(): void {
    const w = this.viewportW;
    const h = this.viewportH;
    this.coverScrimG
      .clear()
      .rect(0, 0, w, h)
      .fill({ color: 0x04070d, alpha: this.bgImage.dim });

    const tex = this.customBgTex;
    if (!tex || tex.width <= 0 || tex.height <= 0) {
      this.coverMaxShiftPx = 0;
      return;
    }

    const baseScale = Math.max(w / tex.width, h / tex.height);
    // Guardrail #2: vertical overscan headroom scales with parallax so edges are never exposed
    const overscan = 1 + this.bgImage.parallax * 0.45;
    const scale = baseScale * overscan;
    this.coverSprite.scale.set(scale);
    this.coverSprite.x = w * 0.5;
    this.coverMaxShiftPx = Math.max(0, (tex.height * scale - h) * 0.48);
  }

  private layoutTileSprite(): void {
    const shaftW = Math.max(10, this.arenaMaxX - this.arenaMinX);
    const tileTop = this.arenaMinY - 800;
    const tileH = this.arenaH + 1600;

    this.tileSprite.position.set(this.arenaMinX, tileTop);
    this.tileSprite.width = shaftW;
    this.tileSprite.height = tileH;

    const tex = this.customBgTex;
    if (tex && tex.width > 0) {
      // Fit texture seamlessly across the playable shaft width (zero horizontal seam)
      const s = shaftW / tex.width;
      this.tileSprite.tileScale.set(s, s);
      this.tileSprite.tilePosition.x = 0;
    }

    this.tileScrimG
      .clear()
      .rect(this.arenaMinX, tileTop, shaftW, tileH)
      .fill({ color: 0x04070d, alpha: this.bgImage.dim });
  }

  private applyCameraOffsets(cameraY: number): void {
    const hasCustom = this.customBgTex !== null && this.bgImage.enabled;
    if (this.theme === 'industrial25d' && !hasCustom) {
      this.parallaxContainer.y = (cameraY - this.arenaMidY) * (1 - PARALLAX_FACTOR);
    }
    if (hasCustom) {
      if (this.bgImage.mode === 'cover') {
        const normY = clamp((cameraY - this.arenaMidY) / Math.max(1, this.arenaH * 0.5), -1, 1);
        this.coverSprite.y = this.viewportH * 0.5 - normY * this.coverMaxShiftPx;
      } else {
        this.tileSprite.tilePosition.y = (cameraY - this.arenaMidY) * (1 - this.bgImage.parallax);
      }
    }
  }

  private buildFlatGrid(arena: Arena): void {
    const b = arena.bounds;
    const x0 = b.minX * PPM - 200;
    const x1 = b.maxX * PPM + 200;
    const y0 = b.minY * PPM - 200;
    const y1 = b.maxY * PPM + 400;

    this.flatGridBgG.clear().rect(x0, y0, x1 - x0, y1 - y0).fill(THEME.bgArena);

    const g = this.flatGridLinesG.clear();
    const step = PPM;
    for (let x = Math.floor(x0 / step) * step; x <= x1; x += step) {
      const major = Math.round(x / step) % 5 === 0;
      g.moveTo(x, y0)
        .lineTo(x, y1)
        .stroke({ width: major ? 1.5 : 1, color: major ? THEME.gridMajor : THEME.gridMinor, alpha: 1 });
    }
    for (let y = Math.floor(y0 / step) * step; y <= y1; y += step) {
      const major = Math.round(y / step) % 5 === 0;
      g.moveTo(x0, y)
        .lineTo(x1, y)
        .stroke({ width: major ? 1.5 : 1, color: major ? THEME.gridMajor : THEME.gridMinor, alpha: 1 });
    }
  }

  private buildIndustrialShaft(arena: Arena): void {
    const b = arena.bounds;
    const minX = this.arenaMinX;
    const maxX = this.arenaMaxX;
    const minY = this.arenaMinY;
    const maxY = this.arenaMaxY;
    const shaftW = maxX - minX;
    const shaftH = this.arenaH;

    // 1. Deep dark industrial void outside the bulkheads (clean wide 16:9 framing)
    const voidPadX = 1400;
    const voidPadY = 1200;
    this.outerVoidG
      .clear()
      .rect(minX - voidPadX, minY - voidPadY, shaftW + voidPadX * 2, shaftH + voidPadY * 2)
      .fill(0x04070d)
      .rect(minX, minY - 400, shaftW, shaftH + 900)
      .fill(THEME.shaftVoid);

    // 2. Far Parallax Shaft (0.35x scroll) — STRICTLY confined within [minX, maxX]
    const pg = this.parallaxG.clear();
    const pTop = minY - shaftH * 0.45 - 600;
    const pBot = maxY + shaftH * 0.45 + 600;

    const gridStep = PPM * 2;
    for (let x = minX + gridStep; x < maxX; x += gridStep) {
      pg.moveTo(x, pTop)
        .lineTo(x, pBot)
        .stroke({ width: 1, color: THEME.shaftSubGrid, alpha: 0.72 });
    }
    for (let y = Math.floor(pTop / gridStep) * gridStep; y <= pBot; y += gridStep) {
      pg.moveTo(minX, y)
        .lineTo(maxX, y)
        .stroke({ width: 1, color: THEME.shaftSubGrid, alpha: 0.65 });
    }

    const col1X = minX + shaftW * 0.24;
    const col2X = minX + shaftW * 0.76;
    for (const cx of [col1X, col2X]) {
      pg.rect(cx - 18, pTop, 36, pBot - pTop).fill({ color: THEME.girderDark, alpha: 0.85 });
      pg.moveTo(cx - 18, pTop)
        .lineTo(cx - 18, pBot)
        .moveTo(cx + 18, pTop)
        .lineTo(cx + 18, pBot)
        .stroke({ width: 1.5, color: THEME.girderEdge, alpha: 0.5 });
      pg.moveTo(cx, pTop)
        .lineTo(cx, pBot)
        .stroke({ width: 2, color: 0x05080f, alpha: 0.7 });
    }

    const bayH = 12 * PPM;
    for (let y = Math.floor(pTop / bayH) * bayH; y <= pBot; y += bayH) {
      pg.rect(minX, y - 14, shaftW, 28).fill({ color: THEME.girderDark, alpha: 0.92 });
      pg.moveTo(minX, y - 14)
        .lineTo(maxX, y - 14)
        .stroke({ width: 1.5, color: THEME.girderEdge, alpha: 0.62 });
      pg.moveTo(minX, y + 14)
        .lineTo(maxX, y + 14)
        .stroke({ width: 2, color: 0x020408, alpha: 0.85 });

      const nextY = y + bayH;
      pg.moveTo(col1X + 18, y + 14)
        .lineTo(col2X - 18, nextY - 14)
        .moveTo(col2X - 18, y + 14)
        .lineTo(col1X + 18, nextY - 14)
        .stroke({ width: 6, color: THEME.girderDark, alpha: 0.75 });
      pg.moveTo(col1X + 18, y + 14)
        .lineTo(col2X - 18, nextY - 14)
        .moveTo(col2X - 18, y + 14)
        .lineTo(col1X + 18, nextY - 14)
        .stroke({ width: 1, color: THEME.girderEdge, alpha: 0.35 });
    }

    const vigW = Math.min(140, shaftW * 0.14);
    for (let step = 0; step < 4; step++) {
      const w = vigW * (1 - step * 0.22);
      const a = 0.22 - step * 0.04;
      pg.rect(minX, pTop, w, pBot - pTop).fill({ color: 0x010205, alpha: a });
      pg.rect(maxX - w, pTop, w, pBot - pTop).fill({ color: 0x010205, alpha: a });
    }

    // 3. Soft angled top volumetric spotlight cones confined strictly inside [minX, maxX]
    const sg = this.spotlightG.clear();
    const beamTopY = minY - 60;
    const beamBotY = minY + Math.min(1800, shaftH * 0.35);
    sg.poly(
      [
        minX + shaftW * 0.16,
        beamTopY,
        minX + shaftW * 0.34,
        beamTopY,
        minX + shaftW * 0.62,
        beamBotY,
        minX + shaftW * 0.08,
        beamBotY,
      ],
      true,
    ).fill({ color: 0x38bdf8, alpha: 0.042 });
    sg.poly(
      [
        minX + shaftW * 0.66,
        beamTopY,
        minX + shaftW * 0.84,
        beamTopY,
        minX + shaftW * 0.92,
        beamBotY,
        minX + shaftW * 0.38,
        beamBotY,
      ],
      true,
    ).fill({ color: 0x22d3ee, alpha: 0.038 });

    // 4. Calibrated World-Locked Depth Stencils & Sector Labels (1.0x)
    const stG = this.stencilG.clear();
    const oldChildren = this.stencilTexts.removeChildren();
    for (const ch of oldChildren) ch.destroy();

    const totalHeightM = Math.max(1, Math.round(b.maxY - b.minY));
    const markerStepM = 25;
    for (let depthM = 0; depthM <= totalHeightM; depthM += markerStepM) {
      const wy = (b.minY + depthM) * PPM;
      stG
        .moveTo(minX + 10, wy)
        .lineTo(minX + 54, wy)
        .moveTo(maxX - 54, wy)
        .lineTo(maxX - 10, wy)
        .stroke({ width: 1.5, color: THEME.cyan, alpha: 0.24 });

      const elevLabel = depthM === 0 ? '000m' : `-${String(depthM).padStart(3, '0')}m`;
      const leftTick = new Text({
        text: elevLabel,
        style: {
          fontFamily: 'JetBrains Mono, monospace',
          fontSize: 16,
          fontWeight: '700',
          fill: THEME.cyan,
        },
      });
      leftTick.alpha = 0.24;
      leftTick.position.set(minX + 16, wy - 22);
      this.stencilTexts.addChild(leftTick);

      const rightTick = new Text({
        text: elevLabel,
        style: {
          fontFamily: 'JetBrains Mono, monospace',
          fontSize: 16,
          fontWeight: '700',
          fill: THEME.cyan,
        },
      });
      rightTick.alpha = 0.24;
      rightTick.anchor.set(1, 0);
      rightTick.position.set(maxX - 16, wy - 22);
      this.stencilTexts.addChild(rightTick);
    }

    const sectorFracs = [0.06, 0.32, 0.58, 0.82];
    for (let i = 0; i < SECTOR_TITLES.length; i++) {
      const frac = sectorFracs[i] ?? 0.5;
      const title = SECTOR_TITLES[i] as string;
      const sy = minY + shaftH * frac;
      const label = new Text({
        text: title,
        style: {
          fontFamily: 'Space Grotesk, Inter, sans-serif',
          fontSize: 30,
          fontWeight: '700',
          letterSpacing: 4,
          fill: THEME.textSecondary,
        },
      });
      label.anchor.set(0.5);
      label.alpha = 0.16;
      label.position.set(minX + shaftW * 0.5, sy);
      this.stencilTexts.addChild(label);

      stG
        .moveTo(minX + shaftW * 0.2, sy + 24)
        .lineTo(minX + shaftW * 0.8, sy + 24)
        .stroke({ width: 1.5, color: THEME.textSecondary, alpha: 0.12 });
    }

    // 5. Thick Armored Side Bulkhead Walls (1.0x world-locked flanking minX / maxX)
    const bg = this.bulkheadG.clear();
    const wallTop = minY - 220;
    const wallH = shaftH + 620;

    for (const side of [-1, 1] as const) {
      const isLeft = side === -1;
      const bx = isLeft ? minX - BULKHEAD_W : maxX;
      const innerEdge = isLeft ? minX : maxX;
      const bevelDir = isLeft ? -1 : 1;

      bg.rect(bx, wallTop, BULKHEAD_W, wallH).fill(THEME.bulkheadPlate);
      bg.rect(bx + 8, wallTop, BULKHEAD_W - 16, wallH).fill(THEME.bulkheadPanel);

      const segH = 4 * PPM;
      for (let y = wallTop; y < wallTop + wallH; y += segH) {
        bg.moveTo(bx + 4, y)
          .lineTo(bx + BULKHEAD_W - 4, y)
          .stroke({ width: 2, color: 0x05080f, alpha: 0.9 });
        bg.moveTo(bx + 4, y + 2)
          .lineTo(bx + BULKHEAD_W - 4, y + 2)
          .stroke({ width: 1, color: THEME.bulkheadBevel, alpha: 0.55 });
      }

      const stripePeriod = 20 * PPM;
      const stripeBlockH = 3.2 * PPM;
      const stripeX = isLeft ? innerEdge - 24 : innerEdge + 8;
      const stripeW = 16;
      for (let y = minY + 6 * PPM; y < maxY - 4 * PPM; y += stripePeriod) {
        bg.rect(stripeX, y, stripeW, stripeBlockH).fill(0x090d14);
        for (let sy = 0; sy < stripeBlockH; sy += 18) {
          const y1 = y + sy;
          const y2 = Math.min(y + stripeBlockH, y1 + 9);
          bg.poly(
            [
              stripeX,
              y1,
              stripeX + stripeW,
              Math.min(y + stripeBlockH, y1 + 8),
              stripeX + stripeW,
              Math.min(y + stripeBlockH, y2 + 8),
              stripeX,
              y2,
            ],
            true,
          ).fill({ color: THEME.amber, alpha: 0.85 });
        }
        bg.rect(stripeX, y, stripeW, stripeBlockH).stroke({
          width: 1,
          color: 0x334155,
          alpha: 0.8,
        });
      }

      bg.rect(innerEdge + (isLeft ? -6 : 0), wallTop, 6, wallH).fill(THEME.bulkheadBevel);

      const ledX = innerEdge + bevelDir * 3;
      bg.moveTo(ledX, wallTop)
        .lineTo(ledX, wallTop + wallH)
        .stroke({ width: 5, color: THEME.cyan, alpha: 0.16 });
      bg.moveTo(ledX, wallTop)
        .lineTo(ledX, wallTop + wallH)
        .stroke({ width: 1.5, color: THEME.specularEdge, alpha: 0.88 });

      for (let y = minY + 4 * PPM; y < maxY; y += 10 * PPM) {
        const diodeX = isLeft ? innerEdge - 34 : innerEdge + 34;
        bg.circle(diodeX, y, 6).fill({ color: THEME.amber, alpha: 0.22 });
        bg.circle(diodeX, y, 2.5).fill({ color: 0xfde68a, alpha: 0.95 });
      }
    }
  }
}
