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
  private readonly conveyorContainer = new Container();
  private readonly conveyorBaseG = new Graphics();
  private readonly conveyorStripG = new Graphics();
  private readonly conveyorMaskG = new Graphics();

  private theme: VisualThemeId = 'industrial25d';
  private bgImage: BgImageConfig = { ...DEFAULT_BG_IMAGE_CONFIG };
  private customBgTex: Texture | null = null;
  private customBgBitmap: ImageBitmap | null = null;

  private viewportW = 1920;
  private viewportH = 1080;
  private coverMaxShiftPx = 0;

  private arenaOrientation: 'vertical' | 'horizontal' = 'vertical';
  private conveyorSpeedMps = 0;
  private readonly conveyorPitchPx = 72;
  private arenaMinX = 0;
  private arenaMaxX = 1280;
  private arenaMidX = 640;
  private arenaMinY = 0;
  private arenaMaxY = 11200;
  private arenaMidY = 5600;
  private arenaH = 11200;
  private lastCameraX = 640;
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
    this.conveyorStripG.mask = this.conveyorMaskG;
    this.conveyorContainer.addChild(this.conveyorBaseG, this.conveyorStripG, this.conveyorMaskG);
    this.conveyorContainer.visible = false;

    this.container.addChild(
      this.flatGridBgG,
      this.outerVoidG,
      this.parallaxContainer,
      this.tileContainer,
      this.flatGridLinesG,
      this.spotlightContainer,
      this.stencilContainer,
      this.bulkheadG,
      this.conveyorContainer,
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
    this.applyCameraOffsets(this.lastCameraX, this.lastCameraY);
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
    this.applyCameraOffsets(this.lastCameraX, this.lastCameraY);
  }

  /** Recomputes zoom-independent `cover` sprite & scrim for preview or WebCodecs export resolution. */
  resizeViewport(width: number, height: number): void {
    this.viewportW = Math.max(1, width);
    this.viewportH = Math.max(1, height);
    this.layoutCoverSprite();
    this.applyCameraOffsets(this.lastCameraX, this.lastCameraY);
  }

  build(arena: Arena): void {
    const b = arena.bounds;
    this.arenaOrientation = arena.orientation;
    this.conveyorSpeedMps = arena.conveyorSpeed;
    this.arenaMinX = b.minX * PPM;
    this.arenaMaxX = b.maxX * PPM;
    this.arenaMidX = (this.arenaMinX + this.arenaMaxX) * 0.5;
    this.arenaMinY = b.minY * PPM;
    this.arenaMaxY = b.maxY * PPM;
    this.arenaMidY = (this.arenaMinY + this.arenaMaxY) * 0.5;
    this.arenaH = Math.max(1, this.arenaMaxY - this.arenaMinY);

    this.buildFlatGrid(arena);
    if (arena.orientation === 'horizontal') {
      this.buildHorizontalIndustrialCorridor(arena);
    } else {
      this.buildIndustrialShaft(arena);
    }
    this.buildConveyorStrip(arena);
    this.layoutTileSprite();
    this.applyVisibility();
    this.applyCameraOffsets(this.lastCameraX, this.lastCameraY);
    this.updateConveyor(0);
  }

  sync(camera: AutoDirectorCamera): void {
    this.lastCameraX = camera.x;
    this.lastCameraY = camera.y;
    this.applyCameraOffsets(camera.x, camera.y);
  }

  /**
   * Pure deterministic conveyor chevron scroll driven by `visualSimTime` (zero redraws/allocations).
   * Works identically during live play, 0.25x Auto Slow-Mo, video-player scrubbing, and MP4 export.
   */
  updateConveyor(visualSimTime: number): void {
    if (this.conveyorSpeedMps <= 0) return;
    const pitch = this.conveyorPitchPx;
    const raw = (visualSimTime * this.conveyorSpeedMps * PPM) % pitch;
    const offset = raw < 0 ? raw + pitch : raw;
    this.conveyorStripG.x = offset - pitch;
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
    // Conveyor belt renders in BOTH 2.5D Industrial Sci-Fi and 2D Blueprint whenever active
    this.conveyorContainer.visible = this.conveyorSpeedMps > 0;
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

  private applyCameraOffsets(cameraX: number, cameraY: number): void {
    const hasCustom = this.customBgTex !== null && this.bgImage.enabled;
    if (this.theme === 'industrial25d' && !hasCustom) {
      if (this.arenaOrientation === 'horizontal') {
        this.parallaxContainer.x = (cameraX - this.arenaMidX) * (1 - PARALLAX_FACTOR);
        this.parallaxContainer.y = 0;
      } else {
        this.parallaxContainer.x = 0;
        this.parallaxContainer.y = (cameraY - this.arenaMidY) * (1 - PARALLAX_FACTOR);
      }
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

  /**
   * Builds the 2.5D Horizontal Industrial Gauntlet corridor backdrop:
   * - Horizontal rear structural wall & 0.35x horizontal-parallax bay trusses
   * - Overhead industrial lamp spotlight cones
   * - Calibrated horizontal distance stencils (`00m`, `10m`, ... `FINISH`)
   * - Armored top ceiling girder, bottom steel sub-floor deck, and end bulkheads
   */
  private buildHorizontalIndustrialCorridor(arena: Arena): void {
    const b = arena.bounds;
    const minX = this.arenaMinX;
    const maxX = this.arenaMaxX;
    const minY = this.arenaMinY;
    const maxY = this.arenaMaxY;
    const corrW = maxX - minX;
    const corrH = this.arenaH;

    // 1. Deep outer industrial void + recessed corridor wall fill
    const voidPadX = 1600;
    const voidPadY = 1400;
    this.outerVoidG
      .clear()
      .rect(minX - voidPadX, minY - voidPadY, corrW + voidPadX * 2, corrH + voidPadY * 2)
      .fill(0x04070d)
      .rect(minX, minY, corrW, corrH)
      .fill(THEME.shaftVoid);

    // 2. Horizontal-parallax rear factory wall girders (strictly clipped between minY..maxY)
    const pg = this.parallaxG.clear();
    const pLeft = minX - corrW * 0.45 - 600;
    const pRight = maxX + corrW * 0.45 + 600;
    const gridStep = PPM * 2;
    for (let x = Math.floor(pLeft / gridStep) * gridStep; x <= pRight; x += gridStep) {
      pg.moveTo(x, minY)
        .lineTo(x, maxY)
        .stroke({ width: 1, color: THEME.shaftSubGrid, alpha: 0.68 });
    }
    for (let y = minY + gridStep; y < maxY; y += gridStep) {
      pg.moveTo(pLeft, y)
        .lineTo(pRight, y)
        .stroke({ width: 1, color: THEME.shaftSubGrid, alpha: 0.58 });
    }

    // Horizontal rear structural steel I-beams + vertical bay columns with X-bracing
    const beam1Y = minY + corrH * 0.28;
    const beam2Y = minY + corrH * 0.72;
    for (const by of [beam1Y, beam2Y]) {
      pg.rect(pLeft, by - 14, pRight - pLeft, 28).fill({ color: THEME.girderDark, alpha: 0.85 });
      pg.moveTo(pLeft, by - 14)
        .lineTo(pRight, by - 14)
        .stroke({ width: 1.5, color: THEME.girderEdge, alpha: 0.55 });
      pg.moveTo(pLeft, by + 14)
        .lineTo(pRight, by + 14)
        .stroke({ width: 2, color: 0x020408, alpha: 0.8 });
    }

    const bayW = 10 * PPM;
    for (let x = Math.floor(pLeft / bayW) * bayW; x <= pRight; x += bayW) {
      pg.rect(x - 14, minY, 28, corrH).fill({ color: THEME.girderDark, alpha: 0.9 });
      pg.moveTo(x - 14, minY)
        .lineTo(x - 14, maxY)
        .moveTo(x + 14, minY)
        .lineTo(x + 14, maxY)
        .stroke({ width: 1.5, color: THEME.girderEdge, alpha: 0.52 });

      const nextX = x + bayW;
      pg.moveTo(x + 14, beam1Y + 14)
        .lineTo(nextX - 14, beam2Y - 14)
        .moveTo(nextX - 14, beam1Y + 14)
        .lineTo(x + 14, beam2Y - 14)
        .stroke({ width: 5, color: THEME.girderDark, alpha: 0.7 });
      pg.moveTo(x + 14, beam1Y + 14)
        .lineTo(nextX - 14, beam2Y - 14)
        .moveTo(nextX - 14, beam1Y + 14)
        .lineTo(x + 14, beam2Y - 14)
        .stroke({ width: 1, color: THEME.girderEdge, alpha: 0.3 });
    }

    // Subtle top/bottom ambient occlusion vignettes inside corridor
    const vigH = 110;
    for (let step = 0; step < 4; step++) {
      const h = vigH * (1 - step * 0.22);
      const a = 0.22 - step * 0.04;
      pg.rect(pLeft, minY, pRight - pLeft, h).fill({ color: 0x010205, alpha: a });
      pg.rect(pLeft, maxY - h, pRight - pLeft, h).fill({ color: 0x010205, alpha: a });
    }

    // 3. Overhead volumetric industrial bay spotlights
    const sg = this.spotlightG.clear();
    const lampCount = Math.max(4, Math.round((b.maxX - b.minX) / 12));
    for (let i = 0; i < lampCount; i++) {
      const lx = minX + ((i + 0.5) / lampCount) * corrW;
      sg.poly(
        [lx - 64, minY, lx + 64, minY, lx + 210, maxY, lx - 210, maxY],
        true,
      ).fill({ color: i % 2 === 0 ? 0x38bdf8 : 0xf59e0b, alpha: 0.032 });
    }

    // 4. World-locked horizontal distance stencils & 3-sector labels
    const stG = this.stencilG.clear();
    const oldChildren = this.stencilTexts.removeChildren();
    for (const ch of oldChildren) ch.destroy();

    const totalLenM = Math.max(1, Math.round(b.maxX - b.minX));
    const finishM = arena.finishLineX !== null ? Math.round(arena.finishLineX - b.minX) : totalLenM;
    const distStepM = totalLenM >= 80 ? 20 : 10;
    for (let distM = 0; distM < finishM - 6; distM += distStepM) {
      const wx = (b.minX + distM) * PPM;
      stG
        .moveTo(wx, minY + 10)
        .lineTo(wx, minY + 38)
        .moveTo(wx, maxY - 38)
        .lineTo(wx, maxY - 10)
        .stroke({ width: 1.5, color: THEME.cyan, alpha: 0.24 });

      const tickText = new Text({
        text: `${String(distM).padStart(2, '0')}m`,
        style: {
          fontFamily: 'JetBrains Mono, monospace',
          fontSize: 16,
          fontWeight: '700',
          fill: THEME.cyan,
        },
      });
      tickText.alpha = 0.28;
      tickText.anchor.set(0.5, 0);
      tickText.position.set(wx, maxY - 62);
      this.stencilTexts.addChild(tickText);
    }

    const bannerCenters = [0.24, 0.54, 0.83];
    const bannerLabels = [
      'SECTOR 01 // WAVE RHYTHM',
      'SECTOR 02 // BUMPER CHOKEPOINT',
      'SECTOR 03 // FINAL COLOSSUS',
    ];
    for (let i = 0; i < bannerLabels.length; i++) {
      const lbl = new Text({
        text: bannerLabels[i] as string,
        style: {
          fontFamily: 'Space Grotesk, Inter, sans-serif',
          fontSize: 28,
          fontWeight: '700',
          letterSpacing: 3.5,
          fill: THEME.textSecondary,
        },
      });
      lbl.anchor.set(0.5);
      lbl.alpha = 0.16;
      lbl.position.set(minX + corrW * (bannerCenters[i] ?? 0.5), minY + corrH * 0.62);
      this.stencilTexts.addChild(lbl);
    }

    // 5. Armored ceiling girder, steel sub-floor deck, and left/right end bulkheads
    const bg = this.bulkheadG.clear();
    const frameLeft = minX - BULKHEAD_W;
    const frameW = corrW + BULKHEAD_W * 2;

    // Ceiling armored bulkhead
    bg.rect(frameLeft, minY - BULKHEAD_W, frameW, BULKHEAD_W).fill(THEME.bulkheadPlate);
    bg.rect(frameLeft + 8, minY - BULKHEAD_W + 8, frameW - 16, BULKHEAD_W - 16).fill(THEME.bulkheadPanel);
    bg.rect(minX, minY - 6, corrW, 6).fill(THEME.bulkheadBevel);
    bg.moveTo(minX, minY - 2)
      .lineTo(maxX, minY - 2)
      .stroke({ width: 1.5, color: THEME.specularEdge, alpha: 0.72 });

    // Sub-floor steel bulkhead below conveyor deck
    bg.rect(frameLeft, maxY, frameW, BULKHEAD_W + 30).fill(THEME.bulkheadPlate);
    bg.rect(frameLeft + 8, maxY + 34, frameW - 16, BULKHEAD_W - 12).fill(THEME.bulkheadPanel);

    // Left & right armored end walls
    bg.rect(minX - BULKHEAD_W, minY - BULKHEAD_W, BULKHEAD_W, corrH + BULKHEAD_W * 2 + 30).fill(
      THEME.bulkheadPlate,
    );
    bg.rect(maxX, minY - BULKHEAD_W, BULKHEAD_W, corrH + BULKHEAD_W * 2 + 30).fill(
      THEME.bulkheadPlate,
    );
    bg.rect(minX - 6, minY, 6, corrH).fill(THEME.bulkheadBevel);
    bg.rect(maxX, minY, 6, corrH).fill(THEME.bulkheadBevel);
    bg.moveTo(minX - 2, minY)
      .lineTo(minX - 2, maxY)
      .moveTo(maxX + 2, minY)
      .lineTo(maxX + 2, maxY)
      .stroke({ width: 1.5, color: THEME.specularEdge, alpha: 0.8 });
  }

  /**
   * Pre-builds the animated horizontal conveyor belt track & repeating directional chevron strip
   * directly along the floor (`y = maxY .. maxY + 28`). Driven solely by transform offset in `updateConveyor`.
   */
  private buildConveyorStrip(arena: Arena): void {
    const base = this.conveyorBaseG.clear();
    const strip = this.conveyorStripG.clear();
    const mask = this.conveyorMaskG.clear();

    if (arena.conveyorSpeed <= 0) {
      this.conveyorContainer.visible = false;
      return;
    }

    const minX = this.arenaMinX;
    const maxX = this.arenaMaxX;
    const floorY = this.arenaMaxY;
    const w = maxX - minX;
    const beltH = 28;
    const pitch = this.conveyorPitchPx;

    // Stationary belt housing & glowing top rail
    base
      .rect(minX, floorY, w, beltH)
      .fill({ color: 0x0b1220, alpha: 0.98 })
      .stroke({ width: 2, color: THEME.bulkheadBevel, alpha: 0.9 });
    base
      .moveTo(minX, floorY + 1)
      .lineTo(maxX, floorY + 1)
      .stroke({ width: 2.2, color: THEME.cyan, alpha: 0.85 });
    base
      .moveTo(minX, floorY + beltH - 1)
      .lineTo(maxX, floorY + beltH - 1)
      .stroke({ width: 1.5, color: 0x1e293b, alpha: 0.95 });

    // Clipping mask strictly confined inside [minX, maxX]
    mask.rect(minX, floorY, w, beltH).fill(0xffffff);

    // Repeating directional chevron strip spanning [minX, maxX + 2 * pitch]
    const totalW = w + pitch * 2;
    const midY = floorY + beltH * 0.5;
    for (let x = minX; x <= minX + totalW; x += pitch) {
      // Twin forward chevron (`>>`)
      for (const dx of [0, 18]) {
        const cx = x + dx;
        strip
          .moveTo(cx, midY - 7)
          .lineTo(cx + 10, midY)
          .lineTo(cx, midY + 7)
          .stroke({ width: 2.6, color: THEME.cyan, alpha: 0.82 });
      }
      // Drive roller stud between chevron pairs
      strip
        .circle(x + 48, midY, 4.5)
        .fill({ color: 0x1e293b, alpha: 1 })
        .stroke({ width: 1.5, color: THEME.amber, alpha: 0.72 })
        .circle(x + 48, midY, 1.8)
        .fill({ color: 0xfde68a, alpha: 0.9 });
    }
    strip.position.set(0, 0);
  }
}
