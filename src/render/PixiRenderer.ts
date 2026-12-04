import { Application, Container } from 'pixi.js';
import type { AutoDirectorCamera } from '../camera/AutoDirectorCamera';
import {
  DEFAULT_BRANDING_CONFIG,
  FIXED_DT,
  PIXELS_PER_METER,
  sanitizeBrandingConfig,
} from '../engine/constants';
import type {
  AspectRatio,
  BgImageConfig,
  BrandingConfig,
  SimulationView,
  VisualThemeId,
} from '../engine/types';
import { ASPECT_RESOLUTION, THEME } from './theme';
import { BackdropLayer } from './BackdropLayer';
import { ObstacleLayer } from './ObstacleLayer';
import { TrailPool } from './TrailPool';
import { CreatureLayer } from './CreatureLayer';
import { SparkPool } from './SparkPool';
import { HazardLayer } from './HazardLayer';
import { HudOverlayLayer } from './HudOverlayLayer';
import { TestDropLayer } from './TestDropLayer';
import {
  ScreenShakeController,
  computeEliminationShakeTrauma,
  computeMilestoneShakeTrauma,
  type ShakeCategory,
} from './ScreenShake';

export interface RenderFx {
  visualTheme: VisualThemeId;
  eyeExpressions: boolean;
  showRanksAndNames: boolean;
  killFeedOverlay: boolean;
  neonMotionTrails: boolean;
  screenShake: boolean;
}

export interface EditorCameraState {
  readonly enabled: boolean;
  readonly panX: number; // world pixels centered in canvas
  readonly panY: number; // world pixels centered in canvas
  readonly zoom: number; // internal canvas px per world px
}

/**
 * Guardrail #1: CSS-pixel world-meter → canvas-box projection transform matching
 * `canvas.clientWidth × canvas.clientHeight` 1:1 across 16:9, 9:16, resize & high-DPI.
 */
export interface WorldToScreenTransform {
  /** CSS pixels per world meter. */
  readonly scale: number;
  /** CSS pixel X position of world origin `(0m, 0m)` inside the `<canvas>` box. */
  readonly offsetX: number;
  /** CSS pixel Y position of world origin `(0m, 0m)` inside the `<canvas>` box. */
  readonly offsetY: number;
  /** Current `<canvas>` CSS width in pixels. */
  readonly width: number;
  /** Current `<canvas>` CSS height in pixels. */
  readonly height: number;
  /** Internal backing PixiJS canvas width. */
  readonly canvasWidth: number;
  /** Internal backing PixiJS canvas height. */
  readonly canvasHeight: number;
}

/**
 * PixiJS v8 renderer. Ticker is disabled — StudioController (and later WebCodecsExporter)
 * drives `renderFrame()` synchronously.
 *
 * app.stage
 * ├── worldContainer (AutoDirectorCamera transform + damped Screen Shake offset)
 * │   ├── backgroundGrid
 * │   ├── obstacleLayer
 * │   ├── trailLayer (TrailPool — additive pooled velocity ribbons)
 * │   ├── creatureLayer (pooled orbs, appendages, reactive/panic eyes, pulsing infection aura)
 * │   └── hazardLayer (animated lava waves, sudden death gate, pooled splash droplets)
 * └── hudContainer  (In-Canvas HUD — NEVER shakes or zooms)
 *     └── hudOverlayLayer
 */
export class PixiRenderer {
  readonly app = new Application();
  readonly worldContainer = new Container();
  readonly hudContainer = new Container();

  private readonly backdrop = new BackdropLayer();
  private readonly obstacles = new ObstacleLayer();
  private readonly trails = new TrailPool();
  private readonly creatures = new CreatureLayer();
  private readonly sparks = new SparkPool();
  private readonly hazards = new HazardLayer();
  private readonly hud = new HudOverlayLayer();
  private readonly testDrop = new TestDropLayer();

  private initialized = false;
  private disposed = false;
  private scene: SimulationView | null = null;
  private camera: AutoDirectorCamera | null = null;
  private aspect: AspectRatio = '16:9';
  private fx: RenderFx = {
    visualTheme: 'industrial25d',
    eyeExpressions: true,
    showRanksAndNames: true,
    killFeedOverlay: true,
    neonMotionTrails: true,
    screenShake: true,
  };
  private branding: BrandingConfig = { ...DEFAULT_BRANDING_CONFIG };
  private editorCamera: EditorCameraState | null = null;
  private exploreCamera: EditorCameraState | null = null;
  private editorPreviewView: SimulationView | null = null;
  private editorModeActive = false;
  private exportCleanMode = false;

  // Peak-clamped, cooldown-gated micro screen shake (applied ONLY to worldContainer, never hudContainer)
  private readonly shake = new ScreenShakeController();

  async init(
    host: HTMLElement,
    aspect: AspectRatio,
    isStale?: () => boolean,
  ): Promise<boolean> {
    this.aspect = aspect;
    const res = ASPECT_RESOLUTION[aspect];
    await this.app.init({
      width: res.width,
      height: res.height,
      backgroundColor: THEME.bgArena,
      antialias: true,
      preference: 'webgl',
      autoStart: false,
      sharedTicker: false,
      resolution: 1,
      autoDensity: false,
      preserveDrawingBuffer: false,
    });
    this.initialized = true;
    if (this.disposed || isStale?.()) {
      this.disposed = true;
      this.destroyNow();
      return false;
    }
    this.app.ticker.stop();

    const canvas = this.app.canvas;
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.display = 'block';
    host.replaceChildren(canvas);

    // Guardrail #5: molten under-glow sits behind CreatureLayer so orbs stay at peak contrast
    this.worldContainer.addChild(
      this.backdrop.container,
      this.obstacles.container,
      this.hazards.underGlowContainer,
      this.trails.container,
      this.creatures.container,
      this.sparks.container,
      this.hazards.container,
      this.testDrop.container,
    );
    this.hudContainer.addChild(this.hud.container);
    this.app.stage.addChild(
      this.backdrop.viewportCoverContainer,
      this.worldContainer,
      this.hudContainer,
    );

    this.obstacles.init(this.app.renderer);
    this.trails.init(this.app.renderer);
    this.creatures.init(this.app.renderer);
    this.sparks.init(this.app.renderer);
    this.hazards.init(this.app.renderer);
    this.backdrop.resizeViewport(res.width, res.height);
    this.hud.resize(res.width, res.height);
    this.syncThemeDataset();
    return true;
  }

  get isLavaShaderActive(): boolean {
    return this.hazards.isLavaShaderActive;
  }

  get canvas(): HTMLCanvasElement {
    return this.app.canvas;
  }

  get width(): number {
    return this.app.renderer.width;
  }

  get height(): number {
    return this.app.renderer.height;
  }

  get isHudVisible(): boolean {
    return this.hudContainer.visible;
  }

  /** Bind a fresh simulation run (after engine reset). Always restores HUD & creatures cleanly. */
  setScene(scene: SimulationView, camera: AutoDirectorCamera): void {
    this.exitEditorScene();
    this.testDrop.clear();
    this.exploreCamera = null;
    this.scene = scene;
    this.camera = camera;
    this.shake.reset();
    this.backdrop.build(scene.arena);
    this.obstacles.build(scene.arena);
    this.obstacles.resetFlashes();
    this.trails.clear();
    this.creatures.build(scene);
    this.sparks.clear();
    this.hazards.reset();
    this.hazards.setArena(scene.arena);
    this.hud.reset();
    camera.reset(scene, this.width, this.height);
    this.backdrop.sync(camera);
    this.applyCamera();
  }

  /**
   * Mounts a zero-WASM tick-0 `SimulationView` for Stage Editor preview.
   * Reuses the exact `2.5D Sci-Fi` / `2D Blueprint` layers while hiding simulation HUD & orbs.
   */
  setEditorScene(previewView: SimulationView): void {
    if (!this.initialized || this.disposed) return;
    this.editorModeActive = true;
    this.editorPreviewView = previewView;
    this.testDrop.clear();
    this.hudContainer.visible = false;
    this.creatures.container.visible = false;
    this.trails.container.visible = false;
    this.sparks.container.visible = false;
    this.shake.reset();

    // Edit mode: scheduled objects always render fully visible & selectable on canvas
    this.obstacles.setEditorScheduleOverride(true);
    this.hazards.setEditorScheduleOverride(true);

    this.backdrop.build(previewView.arena);
    this.obstacles.build(previewView.arena);
    this.obstacles.resetFlashes();
    this.hazards.reset();
    this.hazards.setArena(previewView.arena);

    this.renderEditorFrame(previewView);
  }

  /** Updates the SIMULATE Free Explore Camera override (strictly Layer 3, cleared on export/reset). */
  setExploreCamera(state: EditorCameraState | null): void {
    this.exploreCamera = state && state.enabled ? { ...state } : null;
    if (!this.initialized || this.disposed || this.editorModeActive) return;
    this.applyCamera();
    if (this.exploreCamera) {
      this.backdrop.sync({ x: this.exploreCamera.panX, y: this.exploreCamera.panY });
    } else if (this.camera) {
      this.backdrop.sync(this.camera);
    }
  }

  /** Updates the explicit Editor Camera override and re-renders if editor mode is active. */
  setEditorCamera(state: EditorCameraState | null): void {
    this.editorCamera = state && state.enabled ? { ...state } : null;
    if (!this.initialized || this.disposed) return;
    this.applyCamera();
    if (this.editorCamera) {
      this.backdrop.sync({ x: this.editorCamera.panX, y: this.editorCamera.panY });
    } else if (this.camera) {
      this.backdrop.sync(this.camera);
    }
    if (this.editorModeActive && this.editorPreviewView) {
      this.renderEditorFrame(this.editorPreviewView);
    }
  }

  /** Synchronous static frame draw for Stage Editor preview (zero physics/HUD churn). */
  renderEditorFrame(previewView: SimulationView): void {
    if (!this.initialized || this.disposed) return;
    this.editorPreviewView = previewView;
    this.applyCamera();
    if (this.editorCamera?.enabled) {
      this.backdrop.sync({ x: this.editorCamera.panX, y: this.editorCamera.panY });
    }
    this.backdrop.updateConveyor(0);
    this.obstacles.sync(previewView, 0, 1, 0);
    this.hazards.sync(previewView, 1, 0);
    this.app.renderer.render(this.app.stage);
  }

  /** Draws isolated Stage-Editor Test Drop marbles (world meters) above the editor scene. */
  syncTestDropMarbles(
    marbles: readonly { readonly id: number; readonly x: number; readonly y: number; readonly radius: number }[],
  ): void {
    this.testDrop.sync(marbles);
  }

  /** Clears the Test Drop marble layer without touching the editor scene. */
  clearTestDropMarbles(): void {
    this.testDrop.clear();
  }

  /** Exits Stage Editor mode cleanly, restoring HUD, creatures, trails, and sparks. */
  exitEditorScene(): void {
    this.editorModeActive = false;
    this.editorPreviewView = null;
    this.editorCamera = null;
    this.testDrop.clear();
    this.obstacles.setEditorScheduleOverride(false);
    this.hazards.setEditorScheduleOverride(false);
    this.hudContainer.visible = true;
    this.creatures.container.visible = true;
    this.trails.container.visible = true;
    this.sparks.container.visible = true;
  }

  /**
   * Guardrail #1: Returns exact CSS-pixel world-meter -> `<canvas>` transform so
   * `StageEditorOverlay` aligns sub-pixel 1:1 across 16:9, 9:16, resize, and high-DPI.
   */
  getWorldToScreenTransform(): WorldToScreenTransform {
    const canvasWidth = this.initialized && !this.disposed ? this.width : 1920;
    const canvasHeight = this.initialized && !this.disposed ? this.height : 1080;
    const cssW =
      this.initialized && !this.disposed && this.app.canvas.clientWidth > 0
        ? this.app.canvas.clientWidth
        : canvasWidth;
    const cssH =
      this.initialized && !this.disposed && this.app.canvas.clientHeight > 0
        ? this.app.canvas.clientHeight
        : canvasHeight;
    const cssRatioX = cssW / Math.max(1, canvasWidth);
    const cssRatioY = cssH / Math.max(1, canvasHeight);

    const activeOverride = this.editorCamera?.enabled
      ? this.editorCamera
      : this.exploreCamera?.enabled
        ? this.exploreCamera
        : null;
    if (activeOverride) {
      const z = activeOverride.zoom;
      return {
        scale: PIXELS_PER_METER * z * cssRatioX,
        offsetX: (canvasWidth * 0.5 - activeOverride.panX * z) * cssRatioX,
        offsetY: (canvasHeight * 0.5 - activeOverride.panY * z) * cssRatioY,
        width: cssW,
        height: cssH,
        canvasWidth,
        canvasHeight,
      };
    }

    const cam = this.camera;
    const zoom = cam?.zoom ?? 1;
    const cx = cam?.x ?? 0;
    const cy = cam?.y ?? 0;
    const optY = cam ? cam.getOpticalCenterY(canvasWidth, canvasHeight) : canvasHeight * 0.5;
    return {
      scale: PIXELS_PER_METER * zoom * cssRatioX,
      offsetX: (canvasWidth * 0.5 - cx * zoom) * cssRatioX,
      offsetY: (optY - cy * zoom) * cssRatioY,
      width: cssW,
      height: cssH,
      canvasWidth,
      canvasHeight,
    };
  }

  setAspect(aspect: AspectRatio): void {
    if (!this.initialized || this.disposed || aspect === this.aspect) return;
    this.aspect = aspect;
    const res = ASPECT_RESOLUTION[aspect];
    this.app.renderer.resize(res.width, res.height, 1);
    this.backdrop.resizeViewport(res.width, res.height);
    this.hud.resize(res.width, res.height);
    if (this.editorModeActive && this.editorPreviewView) {
      this.renderEditorFrame(this.editorPreviewView);
    } else if (this.scene && this.camera) {
      this.camera.fit(this.scene, res.width, res.height, true);
      this.backdrop.sync(this.camera);
      this.applyCamera();
    }
  }

  /**
   * Prepares the single WebGL2 canvas for deterministic offline export.
   * Guardrail #1: explicitly enforces `resolution = 1` so backing store === exact profile pixels.
   * Guardrail #2: clears all stale live-preview visual state (HUD, trails, splashes, shake) before Frame 0.
   * When `options.cleanExport` is true, hides `hudContainer` and skips all HUD syncing/toasts for pure footage.
   */
  beginExportSession(
    width: number,
    height: number,
    exportScene: SimulationView,
    exportCamera: AutoDirectorCamera,
    options?: { readonly cleanExport?: boolean },
  ): void {
    if (!this.initialized || this.disposed) return;
    this.app.renderer.resize(width, height, 1);
    this.backdrop.resizeViewport(width, height);
    this.hud.resize(width, height);
    this.setScene(exportScene, exportCamera);
    this.hud.setBranding(this.branding);
    this.exportCleanMode = Boolean(options?.cleanExport);
    this.hudContainer.visible = !this.exportCleanMode;
  }

  /** Restores preview resolution, aspect ratio, and live simulation visuals after export or cancel. */
  endExportSession(
    previewAspect: AspectRatio,
    liveScene: SimulationView,
    liveCamera: AutoDirectorCamera,
  ): void {
    if (!this.initialized || this.disposed) return;
    this.exportCleanMode = false;
    this.hudContainer.visible = !this.editorModeActive;
    this.aspect = previewAspect;
    const res = ASPECT_RESOLUTION[previewAspect];
    this.app.renderer.resize(res.width, res.height, 1);
    this.backdrop.resizeViewport(res.width, res.height);
    this.hud.resize(res.width, res.height);

    this.scene = liveScene;
    this.camera = liveCamera;
    this.shake.reset();
    this.backdrop.build(liveScene.arena);
    this.obstacles.build(liveScene.arena);
    this.obstacles.resetFlashes();
    this.trails.clear();
    this.creatures.build(liveScene);
    this.sparks.clear();
    this.hazards.reset();
    this.hazards.setArena(liveScene.arena);
    this.hud.reset();
    this.hud.setBranding(this.branding);
    liveCamera.fit(liveScene, res.width, res.height, false);
    this.backdrop.sync(liveCamera);
    this.applyCamera();
  }

  setBranding(branding: BrandingConfig): void {
    this.branding = sanitizeBrandingConfig(branding);
    this.hud.setBranding(this.branding);
  }

  setBgImageConfig(config: BgImageConfig): void {
    this.backdrop.setBgImageConfig(config);
  }

  setCustomBackground(bitmap: ImageBitmap | null): void {
    this.backdrop.setCustomBackground(bitmap);
    this.syncThemeDataset();
  }

  setFx(fx: RenderFx): void {
    this.fx = { ...fx };
    this.backdrop.setTheme(fx.visualTheme);
    this.obstacles.setTheme(fx.visualTheme);
    this.creatures.setTheme(fx.visualTheme);
    this.sparks.setTheme(fx.visualTheme);
    this.hazards.setTheme(fx.visualTheme);
    this.creatures.setEyesEnabled(fx.eyeExpressions);
    this.trails.setEnabled(fx.neonMotionTrails);
    this.shake.setEnabled(fx.screenShake);
    this.syncThemeDataset();
    if (this.editorModeActive && this.editorPreviewView) {
      this.renderEditorFrame(this.editorPreviewView);
    }
  }

  /** Deterministic metallic impact sparks + bumper/piston hit-flash on high-impulse collisions. */
  notifyCollisionImpact(
    worldX: number,
    worldY: number,
    impulse: number,
    tickSalt: number,
    colliderA?: number,
    colliderB?: number,
  ): void {
    this.obstacles.triggerBumperFlash(worldX, worldY, colliderA, colliderB);
    this.sparks.spawnImpact(worldX, worldY, impulse, tickSalt);
  }

  /** Deterministic electric slingshot spark burst + micro-shake when Black Hole launches an orb. */
  notifyBlackHoleSlingshot(worldX: number, worldY: number, speed: number, tickSalt: number): void {
    this.sparks.spawnSlingshotBurst(worldX, worldY, speed, tickSalt);
    this.triggerShake(0.14, 'collision');
  }

  /** Deterministic floor anvil flash, metallic edge spark puffs & subtle micro-shake on vertical press slam. */
  notifyPistonSlam(
    pistonId: number,
    worldX: number,
    worldY: number,
    widthM: number,
    tickSalt: number,
  ): void {
    this.obstacles.triggerAnvilFlash(pistonId);
    this.sparks.spawnAnvilImpact(worldX, worldY, widthM, tickSalt);
    this.triggerShake(0.2, 'collision');
  }

  /** Deterministic Boost Pad flare pulse + directional cyan/emerald thruster sparks. */
  notifyBoostPadHit(
    padId: number,
    worldX: number,
    worldY: number,
    dirX: number,
    dirY: number,
    tickSalt: number,
  ): void {
    this.obstacles.triggerBoostPadFlash(padId);
    this.sparks.emitBoostBurst(worldX, worldY, dirX, dirY, tickSalt);
  }

  /** Deterministic amber/crimson plasma ricochet burst + micro-shake on Laser Sweeper deflection. */
  notifyLaserDeflect(
    worldX: number,
    worldY: number,
    nx: number,
    ny: number,
    colorHex: number,
    tickSalt: number,
  ): void {
    this.sparks.emitLaserDeflect(worldX, worldY, nx, ny, colorHex, tickSalt);
    this.triggerShake(0.14, 'collision');
  }

  /** Deterministic ice-blue/white aerodynamic puff when an orb catches a Wind / Air Jet gust. */
  notifyWindGustHit(
    worldX: number,
    worldY: number,
    dirX: number,
    dirY: number,
    tickSalt: number,
  ): void {
    this.sparks.emitWindPuff(worldX, worldY, dirX, dirY, tickSalt);
  }

  /** Peak-clamped screen-space trauma trigger (0..1) applied only to `worldContainer`. */
  triggerShake(targetTrauma: number, category: ShakeCategory = 'milestone'): void {
    this.shake.trigger(targetTrauma, category);
  }

  notifyElimination(
    entityId: number,
    name: string,
    colorHex: number,
    reason: string,
    worldX: number,
    worldY: number,
    simTime: number,
    spawnVisualFx = true,
    aliveCount = 100,
  ): void {
    this.trails.clearEntity(entityId);
    if (!this.exportCleanMode) {
      this.hud.pushElimination(name, colorHex, reason, simTime);
    }
    if (spawnVisualFx) {
      const lavaDir = this.scene?.hazards.lavaDirection ?? 'bottom';
      if (reason === 'crushed') {
        this.sparks.spawnCrushSplat(worldX, worldY, colorHex, Math.round(simTime * 60));
        this.hazards.spawnSplash(worldX, worldY, colorHex, reason, lavaDir);
        this.triggerShake(Math.max(0.28, computeEliminationShakeTrauma(aliveCount)), 'elimination');
      } else if (reason === 'laser') {
        this.sparks.emitLaserVaporize(worldX, worldY, colorHex, Math.round(simTime * 60));
        this.hazards.spawnSplash(worldX, worldY, colorHex, reason, lavaDir);
        this.triggerShake(Math.max(0.24, computeEliminationShakeTrauma(aliveCount)), 'elimination');
      } else if (reason === 'sawblade') {
        // Guardrail #4: clean sawblade shred sparks + micro-shake only (no magma splash)
        this.sparks.emitSawSlice(worldX, worldY, colorHex, Math.round(simTime * 60));
        this.triggerShake(Math.max(0.22, computeEliminationShakeTrauma(aliveCount)), 'elimination');
      } else if (reason === 'closingWall' || reason === 'closingWallSpiked') {
        // Guardrail #4: clean closing wall crush/impale sparks + micro-shake (no magma splash)
        this.sparks.emitClosingWallCrush(
          worldX,
          worldY,
          colorHex,
          reason === 'closingWallSpiked',
          Math.round(simTime * 60),
        );
        this.triggerShake(Math.max(0.24, computeEliminationShakeTrauma(aliveCount)), 'elimination');
      } else {
        this.hazards.spawnSplash(worldX, worldY, colorHex, reason, lavaDir);
        this.triggerShake(computeEliminationShakeTrauma(aliveCount), 'elimination');
      }
    }
  }

  notifyStageBanner(
    label: string,
    simTime: number,
    isHeavyEscalation = false,
    allowShake = true,
  ): void {
    if (!this.exportCleanMode) {
      this.hud.pushStageBanner(label, simTime);
    }
    if (allowShake) {
      this.triggerShake(
        computeMilestoneShakeTrauma(isHeavyEscalation ? 'heavyStage' : 'stage'),
        'milestone',
      );
    }
  }

  /** Clears transient visual FX (trails, sparks, splashes, shake, kill-feed/banners) on scrub/handoff. */
  clearTransientFx(): void {
    this.shake.reset();
    this.obstacles.resetFlashes();
    this.trails.clear();
    this.sparks.clear();
    this.hazards.reset();
    this.hud.reset();
  }

  /**
   * Renders a read-only `ScrubCache` `SimulationView` snapshot through the exact same
   * scene-graph layers without mutating `this.scene` or leaving trail/shake artifacts.
   */
  renderPreviewView(previewView: SimulationView): void {
    if (!this.initialized || this.disposed) return;
    const camera = this.camera;
    if (camera) {
      this.applyCamera();
      this.backdrop.sync(
        this.exploreCamera?.enabled
          ? { x: this.exploreCamera.panX, y: this.exploreCamera.panY }
          : camera,
      );
      this.backdrop.updateConveyor(previewView.simTime);
      this.obstacles.sync(previewView, 0, 1, previewView.simTime);
      this.creatures.sync(previewView, 1);
      this.sparks.sync(0);
      this.hazards.sync(previewView, 1, 0);
      this.hud.sync(
        previewView,
        {
          offsetX: this.worldContainer.x,
          offsetY: this.worldContainer.y,
          scale: this.worldContainer.scale.x,
        },
        1,
        this.fx,
      );
    }
    this.app.renderer.render(this.app.stage);
  }

  /** Synchronous draw (safe to capture `app.canvas` in the same JS turn). */
  renderFrame(alpha: number, dtRenderSec = FIXED_DT, advanceCamera = true): void {
    if (!this.initialized || this.disposed) return;
    const scene = this.scene;
    const camera = this.camera;
    if (scene && camera) {
      if (advanceCamera) {
        // Guardrail #5: fixed 60 Hz camera spring stepping with visualSimTime alpha parity
        camera.update(scene, this.width, this.height, FIXED_DT, alpha);
      }
      const visualSimTime = Math.max(0, scene.simTime + (alpha - 1) * FIXED_DT);
      this.shake.step(dtRenderSec, this.width, this.height);
      this.applyCamera();
      this.backdrop.sync(
        this.exploreCamera?.enabled
          ? { x: this.exploreCamera.panX, y: this.exploreCamera.panY }
          : camera,
      );
      this.backdrop.updateConveyor(visualSimTime);
      this.obstacles.sync(scene, dtRenderSec, alpha, visualSimTime);
      this.trails.sync(scene, alpha);
      this.creatures.sync(scene, alpha);
      this.sparks.sync(dtRenderSec);
      this.hazards.sync(scene, alpha, dtRenderSec);
      if (!this.exportCleanMode) {
        this.hud.sync(
          scene,
          {
            offsetX: this.worldContainer.x,
            offsetY: this.worldContainer.y,
            scale: this.worldContainer.scale.x,
          },
          alpha,
          this.fx,
        );
      }
    }
    this.app.renderer.render(this.app.stage);
  }

  destroy(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.initialized) this.destroyNow();
  }

  private destroyNow(): void {
    this.backdrop.destroy();
    this.obstacles.destroy();
    this.trails.destroy();
    this.creatures.destroy();
    this.sparks.destroy();
    this.hazards.destroy();
    this.hud.destroy();
    this.app.destroy({ removeView: true }, { children: true, texture: true });
  }

  private syncThemeDataset(): void {
    if (!this.initialized || this.disposed) return;
    this.app.canvas.dataset['visualTheme'] = this.fx.visualTheme;
    this.app.canvas.dataset['lavaShader'] = this.hazards.isLavaShaderActive ? 'active' : 'fallback';
    this.app.canvas.dataset['bgImage'] = this.backdrop.hasCustomBackground ? 'loaded' : 'none';
  }

  private applyCamera(): void {
    const activeOverride = this.editorCamera?.enabled
      ? this.editorCamera
      : this.exploreCamera?.enabled
        ? this.exploreCamera
        : null;
    if (activeOverride) {
      const { panX, panY, zoom } = activeOverride;
      this.worldContainer.scale.set(zoom);
      this.worldContainer.position.set(
        this.width * 0.5 - panX * zoom,
        this.height * 0.5 - panY * zoom,
      );
      return;
    }
    const cam = this.camera;
    if (!cam) return;
    const opticalCenterY = cam.getOpticalCenterY(this.width, this.height);
    this.worldContainer.scale.set(cam.zoom);
    // Screen-space pixel offset + 9:16 optical center bias (1:1 with cam.worldToScreen); hudContainer stays (0, 0).
    this.worldContainer.position.set(
      this.width * 0.5 - cam.x * cam.zoom + this.shake.x,
      opticalCenterY - cam.y * cam.zoom + this.shake.y,
    );
  }
}
