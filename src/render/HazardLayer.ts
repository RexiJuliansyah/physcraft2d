import {
  Container,
  Graphics,
  Mesh,
  MeshGeometry,
  Rectangle,
  Shader,
  Sprite,
  Texture,
  TilingSprite,
  UniformGroup,
  type Renderer,
} from 'pixi.js';
import {
  FIXED_DT,
  MAX_BLACK_HOLES,
  MAX_CLOSING_WALLS,
  MAX_LASER_BEAMS,
  MAX_LAVA_ZONES,
  MAX_SAWBLADES,
  MAX_SUDDEN_DEATH_GATES,
  MAX_WIND_ZONES,
  PIXELS_PER_METER,
} from '../engine/constants';
import type {
  Arena,
  BlackHoleObstacle,
  ClosingWallObstacle,
  LaserBeamObstacle,
  LavaDirection,
  LavaZoneObstacle,
  SawbladeObstacle,
  SimulationView,
  SuddenDeathGateObstacle,
  VisualThemeId,
  WindZoneObstacle,
} from '../engine/types';
import { THEME } from './theme';
import { scheduleAppearAlpha, schedulePhase } from '../engine/ObjectSchedule';
import type { ScheduledFields, SchedulePhase } from '../engine/ObjectSchedule';

const PPM = PIXELS_PER_METER;
const PARTICLE_POOL_SIZE = 160;
const EMBER_POOL_SIZE = 64;
const BH_DUST_POOL_SIZE = 20;
const BH_UNIT_RADIUS = 100;
const SAW_REF_RADIUS = 40;
const SAW_TOOTH_COUNT = 14;
const WIND_STREAKS_PER_ZONE = 8;
const WIND_BP_ARROWS_PER_ZONE = 4;
const WIND_NOZZLE_THICKNESS_PX = 24;
const CW_STRUTS_PER_WALL = 3;
const CW_BP_ARROWS_PER_WALL = 3;
const GF_STREAK_POOL_SIZE = 28;
const GF_BP_ARROW_POOL_SIZE = 16;
const GF_RAIL_WIDTH_PX = 52;
const PARTICLE_GRAVITY = 640; // px/s^2 visual gravity for splashes
const WAVE_MARGIN_PX = 28; // Vertical headroom above nominal lavaY for undulating crest
const UNDER_GLOW_HEIGHT_PX = 210;

interface SplashParticle {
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

interface EmberSpec {
  readonly sprite: Sprite;
  readonly xNorm: number; // 0..1 across shaft width
  readonly speedPx: number;
  readonly riseHeightPx: number;
  readonly phase: number;
  readonly swayAmpPx: number;
  readonly swayFreq: number;
  readonly baseScale: number;
}

interface BlackHoleDustSpec {
  readonly sprite: Sprite;
  readonly baseAngle: number;
  readonly orbitSpeed: number;
  readonly spiralSpeed: number;
  readonly phase: number;
  readonly baseScale: number;
  readonly colorSlot: 0 | 1 | 2;
}

interface GravityStreakSpec {
  readonly sprite: Sprite;
  readonly xNorm: number; // 0..1 across inner arena width
  readonly speedPx: number;
  readonly phase: number;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly colorSlot: 0 | 1;
}

interface GravityArrowSpec {
  readonly sprite: Sprite;
  readonly isLeft: boolean;
  readonly phase: number;
}

interface LaserBeamVisualSlot {
  readonly root: Container;
  readonly sciFiRoot: Container;
  readonly turret: Container;
  readonly lensGlow: Sprite;
  readonly sightline: Sprite;
  readonly beamOuter: Sprite;
  readonly beamMid: Sprite;
  readonly beamCore: Sprite;
  readonly scorchFlare: Sprite;
  readonly bpRoot: Container;
  readonly bpEmitter: Graphics;
  readonly bpSightline: TilingSprite;
  readonly bpBeam: Sprite;
  readonly bpCore: Sprite;
  readonly bpScorchRing: Graphics;
}

interface SawbladeVisualSlot {
  // 2.5D Sci-Fi rail & blade nodes
  readonly sciFiRailRoot: Container;
  readonly railTrack: Sprite;
  readonly railCapStart: Graphics;
  readonly railCapEnd: Graphics;
  readonly sciFiBladeRoot: Container;
  readonly shadowDisc: Graphics;
  readonly deployRing: Graphics;
  readonly bladeDisc: Graphics;
  // 2D Blueprint rail & blade nodes
  readonly bpRailRoot: Container;
  readonly bpRailTrack: TilingSprite;
  readonly bpCapStart: Graphics;
  readonly bpCapEnd: Graphics;
  readonly bpBladeRoot: Container;
  readonly bpDeployRing: Graphics;
  readonly bpBladeDisc: Graphics;
}

interface WindStreakSlot {
  readonly sprite: Sprite;
  readonly laneYNorm: number; // -0.5..+0.5 perpendicular offset fraction
  readonly phase: number; // 0..1 deterministic phase
  readonly speedMul: number;
  readonly scaleX: number;
}

interface WindZoneVisualSlot {
  // 2.5D Sci-Fi nodes
  readonly sciFiRoot: Container;
  readonly corridorSprite: Sprite;
  readonly nozzleGroup: Container;
  readonly nozzleBar: Sprite;
  readonly nozzleCapTop: Graphics;
  readonly nozzleCapBot: Graphics;
  readonly nozzleFan: Graphics;
  readonly nozzleGlow: Sprite;
  readonly streaks: readonly WindStreakSlot[];
  // 2D Blueprint nodes
  readonly bpRoot: Container;
  readonly bpTopEdge: TilingSprite;
  readonly bpBotEdge: TilingSprite;
  readonly bpTailEdge: TilingSprite;
  readonly bpNozzleGroup: Container;
  readonly bpNozzleBar: Sprite;
  readonly bpFan: Graphics;
  readonly bpArrows: readonly Sprite[];
}

interface ClosingWallStrutSlot {
  readonly rod: Sprite;
  readonly collar: Graphics;
  readonly anchor: Graphics;
}

interface ClosingWallVisualSlot {
  // 2.5D Sci-Fi bulkhead + trailing hydraulic struts + caution strip + spiked teeth
  readonly sciFiRoot: Container;
  readonly struts: readonly ClosingWallStrutSlot[];
  readonly slabTile: TilingSprite;
  readonly slabShadow: Sprite;
  readonly slabBackTrim: Sprite;
  readonly slabFrontTrim: Sprite;
  readonly cautionStrip: TilingSprite;
  readonly leadGlow: Sprite;
  readonly spikeTrim: TilingSprite;
  // 2D Blueprint schematic bulkhead + hatched fill + inward arrows
  readonly bpRoot: Container;
  readonly bpHatch: TilingSprite;
  readonly bpTopBorder: Sprite;
  readonly bpBotBorder: Sprite;
  readonly bpBackBorder: Sprite;
  readonly bpLeadEdge: Sprite;
  readonly bpSpikes: TilingSprite;
  readonly bpArrows: readonly Sprite[];
}

interface StageLavaZoneVisualSlot {
  readonly sciFiRoot: Container;
  readonly glowHalo: Sprite;
  readonly magmaTile: TilingSprite;
  readonly topRim: Sprite;
  readonly botRim: Sprite;
  readonly leftRim: Sprite;
  readonly rightRim: Sprite;
  readonly bpRoot: Container;
  readonly bpFill: Sprite;
  readonly bpTop: TilingSprite;
  readonly bpBot: TilingSprite;
  readonly bpLeft: TilingSprite;
  readonly bpRight: TilingSprite;
}

interface StageBlackHoleVisualSlot {
  readonly root: Container;
  readonly sciFiRoot: Container;
  readonly haloSprite: Sprite;
  readonly outerG: Graphics;
  readonly innerG: Graphics;
  readonly coreG: Graphics;
  readonly rimG: Graphics;
  readonly bpRoot: Container;
  readonly bpPullG: Graphics;
  readonly bpCoreFillG: Graphics;
  readonly bpCoreStrokeG: Graphics;
}

interface StageGateVisualSlot {
  readonly root: Container;
  readonly sciFiRoot: Container;
  readonly postLeft: Graphics;
  readonly postRight: Graphics;
  readonly thresholdLine: TilingSprite;
  readonly leftJawFill: Sprite;
  readonly leftJawStripe: TilingSprite;
  readonly leftJawTeeth: Sprite;
  readonly rightJawFill: Sprite;
  readonly rightJawStripe: TilingSprite;
  readonly rightJawTeeth: Sprite;
  readonly bpRoot: Container;
  readonly bpThreshold: TilingSprite;
  readonly bpLeftJaw: Sprite;
  readonly bpLeftEdge: Sprite;
  readonly bpRightJaw: Sprite;
  readonly bpRightEdge: Sprite;
}

const LAVA_VERTEX_GLSL = `
in vec2 aPosition;
in vec2 aUV;
out vec2 vUV;

uniform mat3 uProjectionMatrix;
uniform mat3 uWorldTransformMatrix;
uniform mat3 uTransformMatrix;

void main() {
  mat3 mvp = uProjectionMatrix * uWorldTransformMatrix * uTransformMatrix;
  gl_Position = vec4((mvp * vec3(aPosition, 1.0)).xy, 0.0, 1.0);
  vUV = aUV;
}
`;

// World-space procedural fBm magma shader supporting all 4 sweep directions with uniform crack scale
const LAVA_FRAGMENT_GLSL = `
precision highp float;

in vec2 vUV;
out vec4 finalColor;

uniform float uTime;
uniform float uStage;
uniform float uDirection; // 0 = bottom, 1 = left, 2 = right, 3 = top
uniform vec2 uOrigin;
uniform vec2 uSize;

float hash21(vec2 p) {
  p = fract(p * vec2(234.34, 435.345));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float fbm(vec2 p) {
  float v = 0.0;
  float amp = 0.55;
  v += amp * vnoise(p);
  p = p * 2.04 + vec2(13.7, -7.3);
  amp *= 0.5;
  v += amp * vnoise(p);
  p = p * 2.07 + vec2(-5.2, 19.1);
  amp *= 0.5;
  v += amp * vnoise(p);
  return v;
}

void main() {
  vec2 localPx = vUV * uSize;
  vec2 worldPx = localPx + uOrigin;

  float amp = 5.5 + uStage * 2.2;
  float isHoriz = step(0.5, uDirection) * step(uDirection, 2.5);
  float alongPx = mix(worldPx.x, worldPx.y, isHoriz);
  float waveOff =
    sin(alongPx * 0.013 + uTime * 4.4) * amp
    + sin(alongPx * 0.029 - uTime * 3.1) * (amp * 0.45);

  float depthPx;
  if (uDirection < 0.5) {
    // bottom: advances -Y (crest at top of quad)
    depthPx = localPx.y - (28.0 + waveOff);
  } else if (uDirection < 1.5) {
    // left: advances +X (crest at right edge of quad)
    depthPx = (uSize.x - 28.0 - waveOff) - localPx.x;
  } else if (uDirection < 2.5) {
    // right: advances -X (crest at left edge of quad)
    depthPx = localPx.x - (28.0 + waveOff);
  } else {
    // top: advances +Y (crest at bottom edge of quad)
    depthPx = (uSize.y - 28.0 - waveOff) - localPx.y;
  }

  float bodyMask = smoothstep(-2.5, 2.0, depthPx);

  // Thin glowing molten crest halo just ahead of the advancing surface
  float crestGlow = exp(-max(0.0, -depthPx) * 0.14) * smoothstep(24.0, -2.0, -depthPx) * 0.45;

  // Domain-warped procedural magma in uniform world-space pixels (zero stretching on 108m x 19m)
  vec2 uvWorld = worldPx * 0.0085;
  float warp = fbm(uvWorld * 1.15 + vec2(uTime * 0.14, -uTime * 0.22));
  float n = fbm(uvWorld * 1.65 + vec2(warp * 1.5 - uTime * 0.11, warp * 1.1 + uTime * 0.16));

  // Ridge/crack veins where molten magma breaks through dark cooling basalt crust
  float ridge = 1.0 - abs(n * 2.0 - 1.0);
  float veins = pow(clamp(ridge, 0.0, 1.0), 2.4);
  float hotCore = smoothstep(0.68, 0.95, veins + (uStage - 1.0) * 0.06);

  vec3 crustCol = vec3(0.11, 0.03, 0.02);
  vec3 deepMagma = vec3(0.56, 0.08, 0.04);
  vec3 brightLava = vec3(0.98, 0.42, 0.08);
  vec3 whiteHot = vec3(1.0, 0.94, 0.58);

  vec3 magma = mix(crustCol, deepMagma, smoothstep(0.18, 0.55, n));
  magma = mix(magma, brightLava, smoothstep(0.28, 0.78, veins));
  magma = mix(magma, whiteHot, hotCore * 0.85);

  // Incandescent superheated crest edge at top 0..22px of lava surface
  float surfaceBand = exp(-max(0.0, depthPx) * 0.095);
  magma = mix(magma, brightLava, surfaceBand * 0.65);
  magma = mix(magma, whiteHot, exp(-max(0.0, depthPx) * 0.24) * 0.92);

  // Subtle translucent visibility near front so obstacles peeking through stay readable
  float bodyAlpha = mix(0.76, 0.91, smoothstep(0.0, 180.0, max(0.0, depthPx)));
  vec3 glowCol = mix(brightLava, whiteHot, 0.35);

  float outAlpha = clamp(bodyMask * bodyAlpha + (1.0 - bodyMask) * crestGlow, 0.0, 1.0);
  vec3 outRgb = mix(glowCol, magma, bodyMask);

  // Premultiplied alpha output for PixiJS v8 default WebGL blend state
  finalColor = vec4(outRgb * outAlpha, outAlpha);
}
`;

interface LavaUniformValues {
  uTime: number;
  uStage: number;
  uDirection: number;
  uOrigin: Float32Array;
  uSize: Float32Array;
}

/**
 * Renders world-space hazards inside `worldContainer`:
 * - `underGlowContainer` (mounted BEHIND CreatureLayer — Guardrail #5): molten ambient uplighting
 * - `container` (mounted IN FRONT of CreatureLayer):
 *   - 2.5D armored Sudden Death Gate crushers (or crisp neon bars in `blueprintFlat`)
 *   - Custom PixiJS v8 GLSL molten magma shader mesh (world-space UVs, 60 Hz interpolated `uTime`)
 *   - 64 pooled deterministic rising heat embers
 *   - 160 pooled elimination splash particles
 */
export class HazardLayer {
  /** Mounted BEHIND CreatureLayer so ambient molten glow never washes out orbs (Guardrail #5). */
  readonly underGlowContainer = new Container();
  /** Mounted IN FRONT of CreatureLayer for lava surface, crushers, embers & splashes. */
  readonly container = new Container();

  private readonly gateG = new Graphics();
  private readonly bpLavaContainer = new Container();
  private readonly sawbladeContainer = new Container();
  private readonly sawRailContainer = new Container();
  private readonly sawBladeContainer = new Container();
  private readonly laserContainer = new Container();
  private readonly emberContainer = new Container();
  private readonly particleContainer = new Container();

  // Pre-allocated 2D Blueprint / fallback 4-direction lava nodes (zero per-frame .clear() or allocations)
  private bpLavaFill: Sprite | null = null;
  private bpLavaGlow: Sprite | null = null;
  private bpLavaFrontLine: TilingSprite | null = null;

  // Pre-allocated Circular Sawblade slots (MAX_SAWBLADES = 16, canonical 40px radius, zero per-frame redraws)
  private readonly sawSlots: SawbladeVisualSlot[] = [];
  private sawRailTex: Texture | null = null;

  // Pre-allocated Wind / Air Jet Zone container inside `underGlowContainer` (behind CreatureLayer)
  private readonly windZoneContainer = new Container();
  private readonly windSlots: WindZoneVisualSlot[] = [];
  private windCorridorTex: Texture | null = null;
  private windStreakTex: Texture | null = null;
  private windNozzleBarTex: Texture | null = null;

  // Pre-allocated Closing / Shrinking Walls pool (MAX_CLOSING_WALLS = 8, zero per-frame redraws)
  private readonly closingWallContainer = new Container();
  private readonly closingWallSlots: ClosingWallVisualSlot[] = [];
  private cwBulkheadTex: Texture | null = null;
  private cwHazardStripeTex: Texture | null = null;
  private cwSpikeTex: Texture | null = null;
  private cwStrutTex: Texture | null = null;
  private cwBpHatchTex: Texture | null = null;

  // Pre-allocated Industrial Laser Sweeper slots (2 rule emitters + MAX_LASER_BEAMS stage beams, zero per-frame redraws)
  private readonly laserSlots: LaserBeamVisualSlot[] = [];
  private laserBeamTex: Texture | null = null;
  private laserCoreTex: Texture | null = null;
  private laserDashTex: Texture | null = null;

  // Pre-allocated Stage-Placed Lava Zones, Black Holes & Sudden Death Gates pools (zero per-frame allocations)
  private readonly lavaZoneContainer = new Container();
  private readonly lavaZoneSlots: StageLavaZoneVisualSlot[] = [];
  private lzMagmaTex: Texture | null = null;
  // Per-slot GLSL fBm magma meshes (classic Rising Lava look); null on shader compile failure → tile texture fallback
  private readonly lzMagmaMeshes: Array<Mesh<MeshGeometry, Shader> | null> = [];
  private readonly lzMagmaUniforms: Array<UniformGroup | null> = [];
  private readonly stageBlackHoleContainer = new Container();
  private readonly stageBlackHoleSlots: StageBlackHoleVisualSlot[] = [];
  private readonly stageGateContainer = new Container();
  private readonly stageGateSlots: StageGateVisualSlot[] = [];

  // Pre-allocated Gravity Flip flux container inside `underGlowContainer` (strictly behind orbs & HUD)
  private readonly gravityFluxContainer = new Container();
  private readonly gfStreakContainer = new Container();
  private readonly gfBpArrowContainer = new Container();
  private gfRailLeftSprite: Sprite | null = null;
  private gfRailRightSprite: Sprite | null = null;
  private gfRailTex: Texture | null = null;
  private gfStreakTex: Texture | null = null;
  private gfArrowTex: Texture | null = null;
  private readonly gfStreaks: GravityStreakSpec[] = [];
  private readonly gfArrows: GravityArrowSpec[] = [];
  private arenaMinXPx = 0;
  private arenaMaxXPx = 1920;
  private arenaMinYPx = 0;
  private arenaMaxYPx = 4000;
  private isHorizontalArena = false;
  private hasArenaBounds = false;

  // Pre-allocated Black Hole container inside `underGlowContainer` (strictly behind CreatureLayer)
  private readonly blackHoleContainer = new Container();
  private readonly bhSciFiContainer = new Container();
  private readonly bhBlueprintContainer = new Container();
  private readonly bhDustContainer = new Container();
  private readonly bhOuterAccretionG = new Graphics();
  private readonly bhInnerAccretionG = new Graphics();
  private readonly bhCoreG = new Graphics();
  private readonly bhRimG = new Graphics();
  private readonly bhBpPullRingG = new Graphics();
  private readonly bhBpCoreFillG = new Graphics();
  private readonly bhBpCoreStrokeG = new Graphics();
  private bhHaloSprite: Sprite | null = null;
  private bhHaloTex: Texture | null = null;
  private readonly bhDust: BlackHoleDustSpec[] = [];

  private lavaMesh: Mesh<MeshGeometry, Shader> | null = null;
  private lavaUniformGroup: UniformGroup | null = null;
  private underGlowSprite: Sprite | null = null;
  private underGlowTex: Texture | null = null;
  private particleTex: Texture | null = null;

  private readonly particles: SplashParticle[] = [];
  private readonly embers: EmberSpec[] = [];
  private nextSlot = 0;
  private visualSeed = 1;
  private theme: VisualThemeId = 'industrial25d';
  private shaderReady = false;

  constructor() {
    this.gravityFluxContainer.visible = false;
    this.gravityFluxContainer.addChild(this.gfStreakContainer, this.gfBpArrowContainer);

    this.blackHoleContainer.visible = false;
    this.bhSciFiContainer.addChild(
      this.bhOuterAccretionG,
      this.bhInnerAccretionG,
      this.bhDustContainer,
      this.bhCoreG,
      this.bhRimG,
    );
    this.bhBlueprintContainer.addChild(
      this.bhBpPullRingG,
      this.bhBpCoreFillG,
      this.bhBpCoreStrokeG,
    );
    this.blackHoleContainer.addChild(this.bhSciFiContainer, this.bhBlueprintContainer);
    this.windZoneContainer.visible = false;
    this.stageBlackHoleContainer.visible = false;
    this.underGlowContainer.addChild(
      this.gravityFluxContainer,
      this.windZoneContainer,
      this.blackHoleContainer,
      this.stageBlackHoleContainer,
    );

    this.bpLavaContainer.visible = false;
    this.lavaZoneContainer.visible = false;
    this.stageGateContainer.visible = false;
    this.sawbladeContainer.visible = false;
    this.sawbladeContainer.addChild(this.sawRailContainer, this.sawBladeContainer);
    this.closingWallContainer.visible = false;
    this.laserContainer.visible = false;
    this.container.addChild(
      this.gateG,
      this.stageGateContainer,
      this.closingWallContainer,
      this.lavaZoneContainer,
      this.bpLavaContainer,
      this.sawbladeContainer,
      this.laserContainer,
      this.emberContainer,
      this.particleContainer,
    );
  }

  /** True when the custom PixiJS v8 GLSL lava shader compiled cleanly and is active. */
  get isLavaShaderActive(): boolean {
    return this.theme === 'industrial25d' && this.shaderReady && this.lavaMesh !== null;
  }

  setTheme(theme: VisualThemeId): void {
    this.theme = theme;
    if (theme === 'blueprintFlat') {
      if (this.lavaMesh) this.lavaMesh.visible = false;
      for (const m of this.lzMagmaMeshes) {
        if (m) m.visible = false;
      }
      if (this.underGlowSprite) this.underGlowSprite.visible = false;
      this.emberContainer.visible = false;
    }
  }

  init(renderer: Renderer): void {
    // 1. Pre-bake soft circular splash/ember particle texture
    const g = new Graphics()
      .circle(0, 0, 10)
      .fill({ color: 0xffffff, alpha: 0.35 })
      .circle(0, 0, 5.5)
      .fill({ color: 0xffffff, alpha: 1 });
    this.particleTex = renderer.generateTexture({
      target: g,
      frame: new Rectangle(-11, -11, 22, 22),
      antialias: true,
      resolution: 1,
    });
    g.destroy();

    // 2. Pre-bake vertical molten ambient under-glow gradient texture (Guardrail #5)
    const ug = new Graphics();
    const bands = 24;
    const bandH = UNDER_GLOW_HEIGHT_PX / bands;
    for (let i = 0; i < bands; i++) {
      const t = (i + 1) / bands; // 0 at top -> 1 at lava crest
      const alpha = t * t * 0.34;
      const col = t > 0.7 ? THEME.lava : THEME.lavaDeep;
      ug.rect(0, i * bandH, 32, bandH + 1).fill({ color: col, alpha });
    }
    this.underGlowTex = renderer.generateTexture({
      target: ug,
      frame: new Rectangle(0, 0, 32, UNDER_GLOW_HEIGHT_PX),
      antialias: false,
      resolution: 1,
    });
    ug.destroy();

    this.underGlowSprite = new Sprite(this.underGlowTex);
    this.underGlowSprite.anchor.set(0, 1);
    this.underGlowSprite.blendMode = 'add';
    this.underGlowSprite.visible = false;
    this.underGlowContainer.addChild(this.underGlowSprite);

    // 3. Build custom PixiJS v8 WebGL GLSL Molten Magma Mesh (4-direction uniform world-space UVs)
    try {
      const uniformGroup = new UniformGroup({
        uTime: { value: 0, type: 'f32' },
        uStage: { value: 1, type: 'f32' },
        uDirection: { value: 0, type: 'f32' },
        uOrigin: { value: new Float32Array([0, 0]), type: 'vec2<f32>' },
        uSize: { value: new Float32Array([1280, 600]), type: 'vec2<f32>' },
      });
      const shader = Shader.from({
        gl: {
          vertex: LAVA_VERTEX_GLSL,
          fragment: LAVA_FRAGMENT_GLSL,
        },
        resources: {
          lavaUniforms: uniformGroup,
        },
      });
      const geometry = new MeshGeometry({
        positions: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
        uvs: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
        indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
      });
      const mesh = new Mesh({ geometry, shader });
      mesh.visible = false;
      this.lavaUniformGroup = uniformGroup;
      this.lavaMesh = mesh;
      this.shaderReady = true;
      // Insert lavaMesh right behind embers & splash particles
      this.container.addChildAt(mesh, 2);
    } catch {
      this.shaderReady = false;
      this.lavaMesh = null;
      this.lavaUniformGroup = null;
    }

    // 4. Pre-allocate 160 splash particles
    for (let i = 0; i < PARTICLE_POOL_SIZE; i++) {
      const sprite = new Sprite(this.particleTex);
      sprite.anchor.set(0.5);
      sprite.blendMode = 'add';
      sprite.visible = false;
      this.particleContainer.addChild(sprite);
      this.particles.push({
        sprite,
        active: false,
        x: 0,
        y: 0,
        vx: 0,
        vy: 0,
        age: 0,
        life: 0.6,
        baseScale: 1,
      });
    }

    // 5. Pre-allocate 64 deterministic rising heat embers (zero Math.random())
    let emberHash = 0x517cc1b7;
    const nextHash01 = (): number => {
      emberHash = (Math.imul(emberHash, 1664525) + 1013904223) >>> 0;
      return emberHash / 4294967296;
    };
    for (let i = 0; i < EMBER_POOL_SIZE; i++) {
      const sprite = new Sprite(this.particleTex);
      sprite.anchor.set(0.5);
      sprite.blendMode = 'add';
      sprite.tint = i % 3 === 0 ? 0xfef08a : THEME.lava;
      sprite.visible = false;
      this.emberContainer.addChild(sprite);
      this.embers.push({
        sprite,
        xNorm: 0.03 + nextHash01() * 0.94,
        speedPx: 55 + nextHash01() * 115,
        riseHeightPx: 140 + nextHash01() * 240,
        phase: nextHash01(),
        swayAmpPx: 8 + nextHash01() * 18,
        swayFreq: 1.5 + nextHash01() * 2.5,
        baseScale: 0.22 + nextHash01() * 0.34,
      });
    }

    // 6. Pre-build static unit-radius Black Hole visuals & dust pool (Guardrail #4: zero per-frame redraws)
    this.initBlackHoleAssets(renderer);

    // 7. Pre-build static Gravity Flip rail strips, 28 upward flux streaks & 16 Blueprint arrows
    this.initGravityFlipAssets(renderer);

    // 8. Pre-build static Industrial Laser Sweeper textures, turrets & 2 beam slots (zero per-frame .clear())
    this.initLaserAssets(renderer);

    // 9. Pre-build fixed 16-slot Circular Sawblade pool at canonical 40px ref radius (Guardrail #1)
    this.initSawbladeAssets(renderer);

    // 10. Pre-build fixed 12-slot Wind / Air Jet Zone pool behind CreatureLayer (Guardrails #1 & #3)
    this.initWindZoneAssets(renderer);

    // 11. Pre-build fixed 8-slot Closing / Shrinking Walls pool (Guardrail #2: canonical depthPx x spanPx)
    this.initClosingWallAssets(renderer);

    // 12. Pre-build stage-placed Lava Zones (16), Black Holes (8) & Sudden Death Gates (4) pools
    this.initStageHazardPools(renderer);
  }

  /**
   * Guardrail #4: re-anchors pre-built Gravity Flip rail strips and shaft bounds whenever
   * `PixiRenderer` binds a scene or switches arena presets (zero per-frame `.clear()` or allocations).
   */
  setArena(arena: Arena): void {
    const b = arena.bounds;
    this.arenaMinXPx = b.minX * PPM;
    this.arenaMaxXPx = b.maxX * PPM;
    this.arenaMinYPx = b.minY * PPM;
    this.arenaMaxYPx = b.maxY * PPM;
    this.isHorizontalArena = arena.orientation === 'horizontal';
    this.hasArenaBounds = true;
    this.layoutGravityRails();
  }

  private layoutGravityRails(): void {
    const shaftW = Math.max(100, this.arenaMaxXPx - this.arenaMinXPx);
    const shaftH = Math.max(100, this.arenaMaxYPx - this.arenaMinYPx);
    if (this.isHorizontalArena) {
      // Horizontal corridor: glowing ceiling rail (fading downward) + floor rail (fading upward)
      if (this.gfRailLeftSprite) {
        this.gfRailLeftSprite.position.set(this.arenaMinXPx, this.arenaMinYPx);
        this.gfRailLeftSprite.rotation = -Math.PI * 0.5;
        this.gfRailLeftSprite.scale.set(-1, shaftW / 32);
      }
      if (this.gfRailRightSprite) {
        this.gfRailRightSprite.position.set(this.arenaMinXPx, this.arenaMaxYPx);
        this.gfRailRightSprite.rotation = -Math.PI * 0.5;
        this.gfRailRightSprite.scale.set(1, shaftW / 32);
      }
      return;
    }

    // Vertical shaft: left & right vertical bulkhead rails (inward-fading)
    if (this.gfRailLeftSprite) {
      this.gfRailLeftSprite.position.set(this.arenaMinXPx, this.arenaMinYPx);
      this.gfRailLeftSprite.rotation = 0;
      this.gfRailLeftSprite.scale.set(1, shaftH / 32);
    }
    if (this.gfRailRightSprite) {
      this.gfRailRightSprite.position.set(this.arenaMaxXPx, this.arenaMinYPx);
      this.gfRailRightSprite.rotation = 0;
      this.gfRailRightSprite.scale.set(-1, shaftH / 32);
    }
  }

  private initGravityFlipAssets(renderer: Renderer): void {
    // 7a. Pre-bake horizontal inward-fading side rail glow strip (52x32, bright at x=0 -> fades to 0 at x=52)
    const railG = new Graphics();
    const bands = 16;
    const bandW = GF_RAIL_WIDTH_PX / bands;
    for (let i = 0; i < bands; i++) {
      const t = 1 - i / bands; // 1 at wall edge -> 0 inward
      const alpha = t * t * 0.52;
      railG.rect(i * bandW, 0, bandW + 0.5, 32).fill({ color: 0xffffff, alpha });
    }
    // Crisp 3px inner edge LED rail accent
    railG.rect(0, 0, 3.5, 32).fill({ color: 0xffffff, alpha: 0.95 });
    this.gfRailTex = renderer.generateTexture({
      target: railG,
      frame: new Rectangle(0, 0, GF_RAIL_WIDTH_PX, 32),
      antialias: false,
      resolution: 1,
    });
    railG.destroy();

    this.gfRailLeftSprite = new Sprite(this.gfRailTex);
    this.gfRailLeftSprite.blendMode = 'add';
    this.gfRailRightSprite = new Sprite(this.gfRailTex);
    this.gfRailRightSprite.blendMode = 'add';
    this.gravityFluxContainer.addChildAt(this.gfRailLeftSprite, 0);
    this.gravityFluxContainer.addChildAt(this.gfRailRightSprite, 1);

    // 7b. Pre-bake glowing vertical anti-gravity energy flux streak texture (12x120)
    const streakG = new Graphics();
    streakG
      .roundRect(-5, -56, 10, 112, 5)
      .fill({ color: 0xffffff, alpha: 0.16 })
      .roundRect(-2.4, -48, 4.8, 96, 2.4)
      .fill({ color: 0xffffff, alpha: 0.55 })
      .roundRect(-1.1, -36, 2.2, 72, 1.1)
      .fill({ color: 0xffffff, alpha: 0.96 });
    this.gfStreakTex = renderer.generateTexture({
      target: streakG,
      frame: new Rectangle(-6, -58, 12, 116),
      antialias: true,
      resolution: 1,
    });
    streakG.destroy();

    let gfHash = 0x243f6a88;
    const nextGf01 = (): number => {
      gfHash = (Math.imul(gfHash, 1664525) + 1013904223) >>> 0;
      return gfHash / 4294967296;
    };

    for (let i = 0; i < GF_STREAK_POOL_SIZE; i++) {
      const sprite = new Sprite(this.gfStreakTex);
      sprite.anchor.set(0.5);
      sprite.blendMode = 'add';
      sprite.visible = false;
      this.gfStreakContainer.addChild(sprite);
      this.gfStreaks.push({
        sprite,
        xNorm: 0.04 + ((i + 0.5) / GF_STREAK_POOL_SIZE) * 0.92 + (nextGf01() - 0.5) * 0.025,
        speedPx: 300 + nextGf01() * 340,
        phase: nextGf01(),
        scaleX: 0.65 + nextGf01() * 0.7,
        scaleY: 0.7 + nextGf01() * 0.95,
        colorSlot: (i % 2) as 0 | 1,
      });
    }

    // 7c. Pre-bake 2D Blueprint crisp upward dashed vector arrow texture (24x88)
    const arrowG = new Graphics();
    // Upward chevron head
    arrowG
      .moveTo(-9, -24)
      .lineTo(0, -38)
      .lineTo(9, -24)
      .stroke({ width: 2.5, color: 0xffffff, alpha: 0.96 });
    // Dashed vertical stem
    arrowG
      .moveTo(0, -36)
      .lineTo(0, -14)
      .moveTo(0, -6)
      .lineTo(0, 12)
      .moveTo(0, 20)
      .lineTo(0, 36)
      .stroke({ width: 2, color: 0xffffff, alpha: 0.85 });
    this.gfArrowTex = renderer.generateTexture({
      target: arrowG,
      frame: new Rectangle(-12, -42, 24, 84),
      antialias: true,
      resolution: 1,
    });
    arrowG.destroy();

    const perSide = GF_BP_ARROW_POOL_SIZE / 2;
    for (let i = 0; i < GF_BP_ARROW_POOL_SIZE; i++) {
      const sprite = new Sprite(this.gfArrowTex);
      sprite.anchor.set(0.5);
      sprite.visible = false;
      this.gfBpArrowContainer.addChild(sprite);
      this.gfArrows.push({
        sprite,
        isLeft: i < perSide,
        phase: (i % perSide) / perSide,
      });
    }

    if (this.hasArenaBounds) {
      this.layoutGravityRails();
    }
  }

  private initLaserAssets(renderer: Renderer): void {
    // 8a. Pre-bake soft vertical-gradient horizontal beam texture (16x64) for additive glow layers
    const beamG = new Graphics();
    const bands = 24;
    const hTotal = 64;
    const bandH = hTotal / bands;
    for (let i = 0; i < bands; i++) {
      const norm = Math.abs((i + 0.5) / bands - 0.5) * 2; // 0 at center -> 1 at edge
      const falloff = Math.max(0, 1 - norm);
      const alpha = falloff * falloff * 0.92;
      beamG.rect(0, i * bandH, 16, bandH + 0.5).fill({ color: 0xffffff, alpha });
    }
    this.laserBeamTex = renderer.generateTexture({
      target: beamG,
      frame: new Rectangle(0, 0, 16, hTotal),
      antialias: false,
      resolution: 1,
    });
    beamG.destroy();

    // 8b. Pre-bake crisp solid white core bar texture (16x16)
    const coreG = new Graphics().rect(0, 0, 16, 16).fill({ color: 0xffffff, alpha: 1 });
    this.laserCoreTex = renderer.generateTexture({
      target: coreG,
      frame: new Rectangle(0, 0, 16, 16),
      antialias: false,
      resolution: 1,
    });
    coreG.destroy();

    // 8c. Pre-bake repeating dashed sightline texture (24x4) for 2D Blueprint TilingSprite (Guardrail #4)
    const dashG = new Graphics().rect(0, 0, 13, 4).fill({ color: 0xffffff, alpha: 1 });
    this.laserDashTex = renderer.generateTexture({
      target: dashG,
      frame: new Rectangle(0, 0, 24, 4),
      antialias: false,
      resolution: 1,
    });
    dashG.destroy();

    const pTex = this.particleTex ?? this.laserCoreTex;

    // 8d. Pre-allocate 2D Blueprint / shader-fallback 4-direction lava nodes (zero per-frame .clear())
    this.bpLavaFill = new Sprite(this.laserCoreTex);
    this.bpLavaFill.anchor.set(0, 0);
    this.bpLavaFill.tint = THEME.lavaDeep;
    this.bpLavaFill.alpha = 0.48;

    this.bpLavaGlow = new Sprite(this.laserBeamTex);
    this.bpLavaGlow.anchor.set(0, 0.5);
    this.bpLavaGlow.blendMode = 'add';
    this.bpLavaGlow.tint = THEME.lava;
    this.bpLavaGlow.alpha = 0.65;

    this.bpLavaFrontLine = new TilingSprite({
      texture: this.laserDashTex,
      width: 200,
      height: 4,
      anchor: { x: 0, y: 0.5 },
    });
    this.bpLavaFrontLine.tint = 0xfef08a;
    this.bpLavaFrontLine.alpha = 0.96;

    this.bpLavaContainer.addChild(this.bpLavaFill, this.bpLavaGlow, this.bpLavaFrontLine);

    const totalLaserSlots = 2 + MAX_LASER_BEAMS;
    for (let i = 0; i < totalLaserSlots; i++) {
      const root = new Container();
      root.visible = false;

      // ---- 2.5D Sci-Fi Laser Assembly ----
      const sciFiRoot = new Container();

      const sightline = new Sprite(this.laserBeamTex);
      sightline.anchor.set(0, 0.5);
      sightline.blendMode = 'add';
      sightline.visible = false;

      const beamOuter = new Sprite(this.laserBeamTex);
      beamOuter.anchor.set(0, 0.5);
      beamOuter.blendMode = 'add';
      beamOuter.visible = false;

      const beamMid = new Sprite(this.laserBeamTex);
      beamMid.anchor.set(0, 0.5);
      beamMid.blendMode = 'add';
      beamMid.visible = false;

      const beamCore = new Sprite(this.laserCoreTex);
      beamCore.anchor.set(0, 0.5);
      beamCore.blendMode = 'add';
      beamCore.visible = false;

      const scorchFlare = new Sprite(pTex);
      scorchFlare.anchor.set(0.5);
      scorchFlare.blendMode = 'add';
      scorchFlare.visible = false;

      const turret = new Container();
      const turretBody = new Graphics()
        // Drop shadow
        .roundRect(-14, -18, 34, 40, 6)
        .fill({ color: THEME.shadowColor, alpha: 0.65 })
        // Heavy dark armored steel mounting collar
        .roundRect(-16, -20, 28, 40, 6)
        .fill({ color: THEME.bulkheadPanel, alpha: 1 })
        .stroke({ width: 2, color: THEME.bulkheadBevel, alpha: 0.9 })
        // Emitter barrel housing
        .roundRect(4, -11, 20, 22, 4)
        .fill({ color: THEME.bulkheadPlate, alpha: 1 })
        .stroke({ width: 1.8, color: THEME.textSecondary, alpha: 0.85 })
        // Focusing aperture ring + rivets
        .rect(20, -8, 5, 16)
        .fill({ color: 0xfef2f2, alpha: 0.95 })
        .circle(-6, -11, 2.5)
        .circle(-6, 11, 2.5)
        .fill({ color: THEME.textSecondary, alpha: 0.75 });
      const lensGlow = new Sprite(pTex);
      lensGlow.anchor.set(0.5);
      lensGlow.blendMode = 'add';
      lensGlow.position.set(22, 0);
      turret.addChild(turretBody, lensGlow);

      sciFiRoot.addChild(sightline, beamOuter, beamMid, beamCore, scorchFlare, turret);

      // ---- 2D Blueprint Schematic Assembly ----
      const bpRoot = new Container();
      const bpSightline = new TilingSprite({
        texture: this.laserDashTex,
        width: 200,
        height: 3.5,
        anchor: { x: 0, y: 0.5 },
      });
      bpSightline.visible = false;

      const bpBeam = new Sprite(this.laserCoreTex);
      bpBeam.anchor.set(0, 0.5);
      bpBeam.visible = false;

      const bpCore = new Sprite(this.laserCoreTex);
      bpCore.anchor.set(0, 0.5);
      bpCore.visible = false;

      const bpScorchRing = new Graphics()
        .circle(0, 0, 12)
        .stroke({ width: 2.5, color: 0xffffff, alpha: 0.92 })
        .circle(0, 0, 4.5)
        .fill({ color: 0xffffff, alpha: 1 });
      bpScorchRing.visible = false;

      const bpEmitter = new Graphics()
        .roundRect(-12, -14, 24, 28, 4)
        .fill({ color: 0x160a12, alpha: 0.94 })
        .stroke({ width: 2.2, color: 0xffffff, alpha: 0.95 })
        .moveTo(12, -6)
        .lineTo(20, 0)
        .lineTo(12, 6)
        .stroke({ width: 2.2, color: 0xffffff, alpha: 0.95 });

      bpRoot.addChild(bpSightline, bpBeam, bpCore, bpScorchRing, bpEmitter);

      root.addChild(sciFiRoot, bpRoot);
      this.laserContainer.addChild(root);
      this.laserSlots.push({
        root,
        sciFiRoot,
        turret,
        lensGlow,
        sightline,
        beamOuter,
        beamMid,
        beamCore,
        scorchFlare,
        bpRoot,
        bpEmitter,
        bpSightline,
        bpBeam,
        bpCore,
        bpScorchRing,
      });
    }
  }

  /**
   * Guardrail #1: Pre-allocates `MAX_SAWBLADES = 16` sawblade assemblies once at canonical
   * `SAW_REF_RADIUS = 40px` with independent unscaled rail end-caps (zero per-frame `.clear()`).
   */
  private initSawbladeAssets(renderer: Renderer): void {
    // 9a. Pre-bake recessed steel patrol rail track segment (16x18, stretched along X to travelPx only)
    const railG = new Graphics()
      // Outer metallic flange shadow
      .rect(0, 0, 16, 18)
      .fill({ color: THEME.shadowColor, alpha: 0.72 })
      // Brushed dark-steel track housing
      .rect(0, 2, 16, 14)
      .fill({ color: THEME.bulkheadPanel, alpha: 0.96 })
      // Top & bottom beveled steel edges
      .rect(0, 2, 16, 2)
      .fill({ color: THEME.bulkheadBevel, alpha: 0.95 })
      .rect(0, 14, 16, 2)
      .fill({ color: 0x0a101b, alpha: 0.95 })
      // Recessed central slot channel
      .rect(0, 6, 16, 6)
      .fill({ color: 0x05080f, alpha: 0.98 })
      // Subtle glowing amber caution groove inside channel
      .rect(0, 8.2, 16, 1.6)
      .fill({ color: THEME.lava, alpha: 0.65 });
    this.sawRailTex = renderer.generateTexture({
      target: railG,
      frame: new Rectangle(0, 0, 16, 18),
      antialias: false,
      resolution: 1,
    });
    railG.destroy();

    const R = SAW_REF_RADIUS;
    const teeth = SAW_TOOTH_COUNT;
    const toothStep = (Math.PI * 2) / teeth;
    const toothPoly: number[] = [];
    const innerRimR = R * 0.78;
    const tipR = R;
    for (let t = 0; t < teeth; t++) {
      const aRoot = t * toothStep;
      const aMid = aRoot + toothStep * 0.34;
      const aTip = aRoot + toothStep * 0.76;
      const aBack = aRoot + toothStep * 0.88;
      toothPoly.push(
        Math.cos(aRoot) * innerRimR,
        Math.sin(aRoot) * innerRimR,
        Math.cos(aMid) * (innerRimR + (tipR - innerRimR) * 0.45),
        Math.sin(aMid) * (innerRimR + (tipR - innerRimR) * 0.45),
        Math.cos(aTip) * tipR,
        Math.sin(aTip) * tipR,
        Math.cos(aBack) * innerRimR,
        Math.sin(aBack) * innerRimR,
      );
    }

    const dashTex = this.laserDashTex ?? this.sawRailTex;

    for (let i = 0; i < MAX_SAWBLADES; i++) {
      // ---- 2.5D Sci-Fi Patrol Rail Assembly (Guardrail #1: independent unscaled end-caps) ----
      const sciFiRailRoot = new Container();
      sciFiRailRoot.visible = false;

      const railTrack = new Sprite(this.sawRailTex);
      railTrack.anchor.set(0, 0.5);

      const makeEndCap = (): Graphics =>
        new Graphics()
          .roundRect(-9, -12, 18, 24, 4)
          .fill({ color: THEME.shadowColor, alpha: 0.65 })
          .roundRect(-8, -11, 16, 22, 4)
          .fill({ color: THEME.bulkheadPlate, alpha: 1 })
          .stroke({ width: 1.8, color: THEME.bulkheadBevel, alpha: 0.95 })
          // Glowing amber caution cap stripe
          .roundRect(-4.5, -7, 9, 14, 2)
          .fill({ color: THEME.amber, alpha: 0.9 })
          .rect(-2, -7, 4, 14)
          .fill({ color: 0x111827, alpha: 0.85 });

      const railCapStart = makeEndCap();
      const railCapEnd = makeEndCap();
      sciFiRailRoot.addChild(railTrack, railCapStart, railCapEnd);

      // ---- 2.5D Sci-Fi Spinning Sawblade Assembly (canonical SAW_REF_RADIUS = 40px) ----
      const sciFiBladeRoot = new Container();
      sciFiBladeRoot.visible = false;

      const shadowDisc = new Graphics()
        .circle(0, 0, R * 1.02)
        .fill({ color: THEME.shadowColor, alpha: 0.56 });
      shadowDisc.position.set(6, 9);

      const deployRing = new Graphics()
        .circle(0, 0, R * 1.18)
        .stroke({ width: 4.5, color: THEME.amber, alpha: 0.92 })
        .circle(0, 0, R * 1.32)
        .stroke({ width: 2.0, color: THEME.lava, alpha: 0.55 });
      deployRing.blendMode = 'add';
      deployRing.visible = false;

      const bladeDisc = new Graphics()
        // 14 angled steel cutting teeth with heated crimson/amber outer glow stroke
        .poly(toothPoly, true)
        .fill({ color: 0x64748b, alpha: 1 })
        .stroke({ width: 2.2, color: THEME.lava, alpha: 0.95 })
        // Brushed steel inner bevel & superheated amber cutting edge ring
        .circle(0, 0, R * 0.78)
        .fill({ color: 0x334155, alpha: 1 })
        .stroke({ width: 2.4, color: 0xfef08a, alpha: 0.82 })
        // Machined gunmetal mid-body plate
        .circle(0, 0, R * 0.62)
        .fill({ color: 0x1e293b, alpha: 1 })
        .stroke({ width: 1.6, color: 0x94a3b8, alpha: 0.7 });

      // 4 radial heat-dissipation slots around mid-body
      for (let s = 0; s < 4; s++) {
        const a0 = (s * Math.PI) / 2 + 0.25;
        const a1 = a0 + 0.55;
        bladeDisc
          .arc(0, 0, R * 0.48, a0, a1)
          .stroke({ width: 4.2, color: 0x090d14, alpha: 0.9 });
      }

      // Central riveted hub cap + glowing orange center axle
      bladeDisc
        .circle(0, 0, R * 0.3)
        .fill({ color: 0x0f172a, alpha: 1 })
        .stroke({ width: 2.2, color: 0x94a3b8, alpha: 0.95 });
      for (let rIdx = 0; rIdx < 4; rIdx++) {
        const ra = (rIdx * Math.PI) / 2 + Math.PI * 0.25;
        bladeDisc
          .circle(Math.cos(ra) * R * 0.19, Math.sin(ra) * R * 0.19, 2.4)
          .fill({ color: 0xe2e8f0, alpha: 0.9 });
      }
      bladeDisc
        .circle(0, 0, R * 0.1)
        .fill({ color: THEME.lava, alpha: 1 })
        .circle(0, 0, R * 0.05)
        .fill({ color: 0xfef08a, alpha: 1 });

      sciFiBladeRoot.addChild(shadowDisc, deployRing, bladeDisc);

      // ---- 2D Blueprint Schematic Patrol Rail & Blade ----
      const bpRailRoot = new Container();
      bpRailRoot.visible = false;

      const bpRailTrack = new TilingSprite({
        texture: dashTex,
        width: 100,
        height: 3.5,
        anchor: { x: 0, y: 0.5 },
      });
      bpRailTrack.tint = THEME.lava;
      bpRailTrack.alpha = 0.82;

      const makeBpCap = (): Graphics =>
        new Graphics()
          .circle(0, 0, 5.5)
          .fill({ color: 0x0d1117, alpha: 0.95 })
          .stroke({ width: 2, color: THEME.lava, alpha: 0.95 });

      const bpCapStart = makeBpCap();
      const bpCapEnd = makeBpCap();
      bpRailRoot.addChild(bpRailTrack, bpCapStart, bpCapEnd);

      const bpBladeRoot = new Container();
      bpBladeRoot.visible = false;

      const bpDeployRing = new Graphics()
        .circle(0, 0, R * 1.18)
        .stroke({ width: 2.5, color: THEME.amber, alpha: 0.85 });
      bpDeployRing.visible = false;

      const bpBladeDisc = new Graphics()
        .poly(toothPoly, true)
        .fill({ color: 0x26120a, alpha: 0.72 })
        .stroke({ width: 2.4, color: THEME.lava, alpha: 0.98 })
        .circle(0, 0, R * 0.74)
        .stroke({ width: 1.5, color: THEME.amber, alpha: 0.75 })
        .circle(0, 0, R * 0.24)
        .fill({ color: 0x0d1117, alpha: 0.95 })
        .stroke({ width: 2, color: THEME.lava, alpha: 0.95 })
        .moveTo(-R * 0.46, 0)
        .lineTo(R * 0.46, 0)
        .moveTo(0, -R * 0.46)
        .lineTo(0, R * 0.46)
        .stroke({ width: 1.4, color: THEME.amber, alpha: 0.7 });

      bpBladeRoot.addChild(bpDeployRing, bpBladeDisc);

      this.sawRailContainer.addChild(sciFiRailRoot, bpRailRoot);
      this.sawBladeContainer.addChild(sciFiBladeRoot, bpBladeRoot);

      this.sawSlots.push({
        sciFiRailRoot,
        railTrack,
        railCapStart,
        railCapEnd,
        sciFiBladeRoot,
        shadowDisc,
        deployRing,
        bladeDisc,
        bpRailRoot,
        bpRailTrack,
        bpCapStart,
        bpCapEnd,
        bpBladeRoot,
        bpDeployRing,
        bpBladeDisc,
      });
    }
  }

  /**
   * Guardrails #1 & #3: Pre-allocates `MAX_WIND_ZONES = 12` turbine air-jet assemblies once
   * inside `underGlowContainer` (zero per-frame `.clear()`, fixed upstream nozzle thickness,
   * aspect-correct fan emblem, and 8 pure `visualSimTime`-driven wind streaks per zone).
   */
  private initWindZoneAssets(renderer: Renderer): void {
    // 10a. Pre-bake soft directional airflow corridor texture (64x64: bright near nozzle x=0 -> fades to tail x=64)
    const corrG = new Graphics();
    const cols = 16;
    const rows = 16;
    const cw = 64 / cols;
    const ch = 64 / rows;
    for (let cx = 0; cx < cols; cx++) {
      const tx = (cx + 0.5) / cols; // 0 at nozzle -> 1 at far tail
      const alongAlpha = (1 - tx * 0.72) * (1 - tx * 0.35);
      for (let cy = 0; cy < rows; cy++) {
        const ty = Math.abs((cy + 0.5) / rows - 0.5) * 2; // 0 at center -> 1 at edge
        const edgeFade = Math.max(0, 1 - ty * ty);
        const alpha = alongAlpha * edgeFade * 0.24;
        if (alpha > 0.004) {
          corrG
            .rect(cx * cw, cy * ch, cw + 0.5, ch + 0.5)
            .fill({ color: 0x38bdf8, alpha });
        }
      }
    }
    // Crisp glowing side boundary rails along top & bottom edges of corridor
    corrG
      .rect(0, 1, 64, 1.5)
      .fill({ color: 0x7dd3fc, alpha: 0.28 })
      .rect(0, 61.5, 64, 1.5)
      .fill({ color: 0x7dd3fc, alpha: 0.28 });
    this.windCorridorTex = renderer.generateTexture({
      target: corrG,
      frame: new Rectangle(0, 0, 64, 64),
      antialias: false,
      resolution: 1,
    });
    corrG.destroy();

    // 10b. Pre-bake sleek horizontal aerodynamic wind streak chevron texture (56x12)
    const stG = new Graphics()
      .roundRect(-26, -2.2, 46, 4.4, 2.2)
      .fill({ color: 0x38bdf8, alpha: 0.36 })
      .roundRect(-20, -1.1, 38, 2.2, 1.1)
      .fill({ color: 0xe0f2fe, alpha: 0.92 })
      .moveTo(14, -4.2)
      .lineTo(24, 0)
      .lineTo(14, 4.2)
      .stroke({ width: 1.8, color: 0xe0f2fe, alpha: 0.88 });
    this.windStreakTex = renderer.generateTexture({
      target: stG,
      frame: new Rectangle(-28, -6, 56, 12),
      antialias: true,
      resolution: 1,
    });
    stG.destroy();

    // 10c. Pre-bake fixed-thickness armored ducted turbine nozzle bar (24x16, stretched along Y only)
    const nozG = new Graphics()
      .rect(0, 0, WIND_NOZZLE_THICKNESS_PX, 16)
      .fill({ color: THEME.bulkheadPlate, alpha: 0.98 })
      .rect(0, 0, 4, 16)
      .fill({ color: THEME.bulkheadBevel, alpha: 0.95 })
      .rect(5, 0, 11, 16)
      .fill({ color: 0x0b1220, alpha: 0.98 })
      .rect(18, 0, 4, 16)
      .fill({ color: THEME.bulkheadPanel, alpha: 0.98 })
      // Glowing cyan intake lip along downstream nozzle mouth
      .rect(21.5, 0, 2.5, 16)
      .fill({ color: 0x38bdf8, alpha: 0.96 });
    this.windNozzleBarTex = renderer.generateTexture({
      target: nozG,
      frame: new Rectangle(0, 0, WIND_NOZZLE_THICKNESS_PX, 16),
      antialias: false,
      resolution: 1,
    });
    nozG.destroy();

    const dashTex = this.laserDashTex ?? this.windNozzleBarTex;
    const coreTex = this.laserCoreTex ?? this.windNozzleBarTex;
    const arrowTex = this.gfArrowTex ?? this.windStreakTex;

    const makeFanEmblem = (isBlueprint: boolean): Graphics => {
      const g = new Graphics();
      const fanR = 16;
      g.circle(0, 0, fanR)
        .fill({ color: isBlueprint ? 0x0d1117 : 0x091322, alpha: 0.95 })
        .stroke({ width: 2, color: 0x38bdf8, alpha: 0.95 });
      for (let b = 0; b < 6; b++) {
        const a = (b * Math.PI) / 3;
        g.moveTo(0, 0)
          .lineTo(Math.cos(a) * (fanR - 3), Math.sin(a) * (fanR - 3))
          .stroke({ width: isBlueprint ? 1.8 : 2.6, color: isBlueprint ? 0x38bdf8 : 0xbae6fd, alpha: 0.92 });
      }
      g.circle(0, 0, 4).fill({ color: 0xe0f2fe, alpha: 1 });
      return g;
    };

    const makeNozzleCap = (): Graphics =>
      new Graphics()
        .roundRect(-14, -6, 28, 12, 3)
        .fill({ color: THEME.bulkheadPanel, alpha: 1 })
        .stroke({ width: 1.6, color: THEME.bulkheadBevel, alpha: 0.95 })
        .circle(-5, 0, 1.8)
        .circle(5, 0, 1.8)
        .fill({ color: 0x7dd3fc, alpha: 0.85 });

    for (let i = 0; i < MAX_WIND_ZONES; i++) {
      // ---- 2.5D Sci-Fi Assembly ----
      const sciFiRoot = new Container();
      sciFiRoot.visible = false;

      const corridorSprite = new Sprite(this.windCorridorTex);
      corridorSprite.anchor.set(0.5);
      corridorSprite.blendMode = 'add';

      const streaks: WindStreakSlot[] = [];
      const streakGroup = new Container();
      for (let s = 0; s < WIND_STREAKS_PER_ZONE; s++) {
        const sprite = new Sprite(this.windStreakTex);
        sprite.anchor.set(0.5);
        sprite.blendMode = 'add';
        sprite.visible = false;
        streakGroup.addChild(sprite);
        // Evenly distributed lanes across [-0.42 .. +0.42] with staggered deterministic phases
        const laneYNorm = ((s + 0.5) / WIND_STREAKS_PER_ZONE - 0.5) * 0.84;
        const phase = ((s * 0.37 + i * 0.19) % 1 + 1) % 1;
        const speedMul = 0.88 + (s % 3) * 0.14;
        const scaleX = 0.85 + (s % 2) * 0.32;
        streaks.push({ sprite, laneYNorm, phase, speedMul, scaleX });
      }

      const nozzleGroup = new Container();
      const nozzleBar = new Sprite(this.windNozzleBarTex);
      nozzleBar.anchor.set(0.5);
      const nozzleCapTop = makeNozzleCap();
      const nozzleCapBot = makeNozzleCap();
      const nozzleFan = makeFanEmblem(false);
      const nozzleGlow = new Sprite(this.laserBeamTex ?? coreTex);
      nozzleGlow.anchor.set(0.5);
      nozzleGlow.rotation = Math.PI * 0.5;
      nozzleGlow.blendMode = 'add';
      nozzleGlow.tint = 0x38bdf8;
      nozzleGlow.position.set(WIND_NOZZLE_THICKNESS_PX * 0.5 + 4, 0);
      nozzleGroup.addChild(nozzleGlow, nozzleBar, nozzleCapTop, nozzleCapBot, nozzleFan);

      sciFiRoot.addChild(corridorSprite, streakGroup, nozzleGroup);

      // ---- 2D Blueprint Assembly ----
      const bpRoot = new Container();
      bpRoot.visible = false;

      const bpTopEdge = new TilingSprite({
        texture: dashTex,
        width: 100,
        height: 3,
        anchor: { x: 0.5, y: 0.5 },
      });
      bpTopEdge.tint = 0x38bdf8;
      const bpBotEdge = new TilingSprite({
        texture: dashTex,
        width: 100,
        height: 3,
        anchor: { x: 0.5, y: 0.5 },
      });
      bpBotEdge.tint = 0x38bdf8;
      const bpTailEdge = new TilingSprite({
        texture: dashTex,
        width: 100,
        height: 3,
        anchor: { x: 0.5, y: 0.5 },
      });
      bpTailEdge.rotation = Math.PI * 0.5;
      bpTailEdge.tint = 0x38bdf8;

      const bpArrows: Sprite[] = [];
      for (let a = 0; a < WIND_BP_ARROWS_PER_ZONE; a++) {
        const sp = new Sprite(arrowTex);
        sp.anchor.set(0.5);
        sp.rotation = Math.PI * 0.5; // chevron points along +X flow axis
        sp.tint = 0x38bdf8;
        sp.visible = false;
        bpRoot.addChild(sp);
        bpArrows.push(sp);
      }

      const bpNozzleGroup = new Container();
      const bpNozzleBar = new Sprite(coreTex);
      bpNozzleBar.anchor.set(0.5);
      bpNozzleBar.width = 14;
      bpNozzleBar.tint = 0x38bdf8;
      bpNozzleBar.alpha = 0.88;
      const bpFan = makeFanEmblem(true);
      bpNozzleGroup.addChild(bpNozzleBar, bpFan);

      bpRoot.addChild(bpTopEdge, bpBotEdge, bpTailEdge, bpNozzleGroup);

      this.windZoneContainer.addChild(sciFiRoot, bpRoot);
      this.windSlots.push({
        sciFiRoot,
        corridorSprite,
        nozzleGroup,
        nozzleBar,
        nozzleCapTop,
        nozzleCapBot,
        nozzleFan,
        nozzleGlow,
        streaks,
        bpRoot,
        bpTopEdge,
        bpBotEdge,
        bpTailEdge,
        bpNozzleGroup,
        bpNozzleBar,
        bpFan,
        bpArrows,
      });
    }
  }

  /**
   * Guardrail #2: Pre-allocates `MAX_CLOSING_WALLS = 8` armored bulkhead assemblies once using
   * canonical local coordinates (`+X` = inward advance `depthPx`, `Y` = transverse `spanPx`) with
   * tiling non-stretching bulkhead plates, caution strips, crimson spiked teeth & hydraulic struts.
   */
  private initClosingWallAssets(renderer: Renderer): void {
    // 11a. Armored dark gunmetal riveted bulkhead tile (64x64)
    const blkG = new Graphics()
      .rect(0, 0, 64, 64)
      .fill({ color: THEME.bulkheadPlate, alpha: 0.98 })
      .rect(3, 3, 58, 58)
      .fill({ color: THEME.bulkheadPanel, alpha: 0.96 })
      .stroke({ width: 1.5, color: THEME.bulkheadBevel, alpha: 0.55 })
      // Subtle recessed truss cross-seam
      .moveTo(4, 32)
      .lineTo(60, 32)
      .stroke({ width: 1.5, color: THEME.girderDark, alpha: 0.75 })
      .circle(10, 10, 2.2)
      .circle(54, 10, 2.2)
      .circle(10, 54, 2.2)
      .circle(54, 54, 2.2)
      .fill({ color: THEME.bulkheadBevel, alpha: 0.85 });
    this.cwBulkheadTex = renderer.generateTexture({
      target: blkG,
      frame: new Rectangle(0, 0, 64, 64),
      antialias: false,
      resolution: 1,
    });
    blkG.destroy();

    // 11b. Diagonal yellow/black industrial caution stripe strip (16x32, tiled along Y spanPx)
    const hazG = new Graphics()
      .rect(0, 0, 16, 32)
      .fill({ color: 0x111827, alpha: 1 });
    for (let y = -16; y <= 32; y += 16) {
      hazG
        .poly([0, y, 16, y + 10, 16, y + 18, 0, y + 8])
        .fill({ color: 0xfacc15, alpha: 0.96 });
    }
    this.cwHazardStripeTex = renderer.generateTexture({
      target: hazG,
      frame: new Rectangle(0, 0, 16, 32),
      antialias: true,
      resolution: 1,
    });
    hazG.destroy();

    // 11c. Energized crimson metallic saw-tooth spikes (18x28, pointing along +X, tiled along Y)
    const spkG = new Graphics()
      // Crimson emitter base rail
      .rect(0, 0, 4, 28)
      .fill({ color: 0xbe123c, alpha: 0.98 })
      // Outer crimson glow tooth
      .poly([3, 1, 17.5, 14, 3, 27])
      .fill({ color: 0xe11d48, alpha: 0.96 })
      // Bright white-rose energized cutting bevel
      .poly([4, 6, 15, 14, 4, 22])
      .fill({ color: 0xfda4af, alpha: 0.92 })
      .moveTo(4, 14)
      .lineTo(17, 14)
      .stroke({ width: 1.6, color: 0xffffff, alpha: 0.9 });
    this.cwSpikeTex = renderer.generateTexture({
      target: spkG,
      frame: new Rectangle(0, 0, 18, 28),
      antialias: true,
      resolution: 1,
    });
    spkG.destroy();

    // 11d. Chrome hydraulic piston rod segment (32x18, stretched along X to travelPx)
    const strG = new Graphics()
      .rect(0, 0, 32, 18)
      .fill({ color: 0x334155, alpha: 0.98 })
      .rect(0, 2, 32, 14)
      .fill({ color: 0x64748b, alpha: 0.98 })
      .rect(0, 4, 32, 5)
      .fill({ color: 0xcbd5e1, alpha: 0.95 })
      .rect(0, 14, 32, 3)
      .fill({ color: 0x1e293b, alpha: 0.98 });
    this.cwStrutTex = renderer.generateTexture({
      target: strG,
      frame: new Rectangle(0, 0, 32, 18),
      antialias: false,
      resolution: 1,
    });
    strG.destroy();

    // 11e. 2D Blueprint diagonal hatch tile (24x24)
    const bpHG = new Graphics()
      .moveTo(-4, 24)
      .lineTo(24, -4)
      .moveTo(8, 28)
      .lineTo(28, 8)
      .moveTo(-4, 12)
      .lineTo(12, -4)
      .stroke({ width: 1.6, color: 0xffffff, alpha: 0.85 });
    this.cwBpHatchTex = renderer.generateTexture({
      target: bpHG,
      frame: new Rectangle(0, 0, 24, 24),
      antialias: true,
      resolution: 1,
    });
    bpHG.destroy();

    const coreTex = this.laserCoreTex ?? this.cwStrutTex;
    const glowTex = this.laserBeamTex ?? coreTex;
    const arrowTex = this.gfArrowTex ?? coreTex;

    const makeCollar = (): Graphics =>
      new Graphics()
        .roundRect(-12, -16, 16, 32, 3)
        .fill({ color: THEME.bulkheadPanel, alpha: 1 })
        .stroke({ width: 1.8, color: THEME.bulkheadBevel, alpha: 0.95 })
        .rect(-6, -12, 4, 24)
        .fill({ color: 0x94a3b8, alpha: 0.75 });

    const makeAnchor = (): Graphics =>
      new Graphics()
        .roundRect(-6, -20, 14, 40, 3)
        .fill({ color: THEME.bulkheadPlate, alpha: 1 })
        .stroke({ width: 1.8, color: 0x64748b, alpha: 0.9 })
        .circle(1, -12, 2.2)
        .circle(1, 12, 2.2)
        .fill({ color: 0xf43f5e, alpha: 0.85 });

    for (let i = 0; i < MAX_CLOSING_WALLS; i++) {
      // ---- 2.5D Sci-Fi Assembly ----
      const sciFiRoot = new Container();
      sciFiRoot.visible = false;

      const struts: ClosingWallStrutSlot[] = [];
      for (let s = 0; s < CW_STRUTS_PER_WALL; s++) {
        const rod = new Sprite(this.cwStrutTex);
        rod.anchor.set(1, 0.5); // extends backward (-X) from slab rear edge
        rod.visible = false;
        const collar = makeCollar();
        collar.visible = false;
        const anchor = makeAnchor();
        anchor.visible = false;
        sciFiRoot.addChild(rod, anchor, collar);
        struts.push({ rod, collar, anchor });
      }

      const slabShadow = new Sprite(coreTex);
      slabShadow.anchor.set(0.5);
      slabShadow.tint = THEME.shadowColor;
      slabShadow.alpha = 0.52;

      const slabTile = new TilingSprite({
        texture: this.cwBulkheadTex,
        width: 96,
        height: 400,
        anchor: { x: 0.5, y: 0.5 },
      });

      const slabBackTrim = new Sprite(coreTex);
      slabBackTrim.anchor.set(0.5);
      slabBackTrim.tint = THEME.bulkheadBevel;

      const slabFrontTrim = new Sprite(coreTex);
      slabFrontTrim.anchor.set(0.5);
      slabFrontTrim.tint = 0xe11d48;

      const cautionStrip = new TilingSprite({
        texture: this.cwHazardStripeTex,
        width: 16,
        height: 400,
        anchor: { x: 0.5, y: 0.5 },
      });

      const leadGlow = new Sprite(glowTex);
      leadGlow.anchor.set(0.5);
      leadGlow.rotation = Math.PI * 0.5;
      leadGlow.blendMode = 'add';

      const spikeTrim = new TilingSprite({
        texture: this.cwSpikeTex,
        width: 18,
        height: 400,
        anchor: { x: 0.5, y: 0.5 },
      });
      spikeTrim.visible = false;

      sciFiRoot.addChild(
        slabShadow,
        slabTile,
        slabBackTrim,
        cautionStrip,
        slabFrontTrim,
        leadGlow,
        spikeTrim,
      );

      // ---- 2D Blueprint Assembly ----
      const bpRoot = new Container();
      bpRoot.visible = false;

      const bpHatch = new TilingSprite({
        texture: this.cwBpHatchTex,
        width: 96,
        height: 400,
        anchor: { x: 0.5, y: 0.5 },
      });
      bpHatch.alpha = 0.26;

      const bpTopBorder = new Sprite(coreTex);
      bpTopBorder.anchor.set(0.5);
      const bpBotBorder = new Sprite(coreTex);
      bpBotBorder.anchor.set(0.5);
      const bpBackBorder = new Sprite(coreTex);
      bpBackBorder.anchor.set(0.5);
      const bpLeadEdge = new Sprite(coreTex);
      bpLeadEdge.anchor.set(0.5);

      const bpSpikes = new TilingSprite({
        texture: this.cwSpikeTex,
        width: 18,
        height: 400,
        anchor: { x: 0.5, y: 0.5 },
      });
      bpSpikes.visible = false;

      const bpArrows: Sprite[] = [];
      for (let a = 0; a < CW_BP_ARROWS_PER_WALL; a++) {
        const sp = new Sprite(arrowTex);
        sp.anchor.set(0.5);
        sp.rotation = Math.PI * 0.5; // points along +X inward advance
        sp.visible = false;
        bpRoot.addChild(sp);
        bpArrows.push(sp);
      }

      bpRoot.addChild(bpHatch, bpTopBorder, bpBotBorder, bpBackBorder, bpLeadEdge, bpSpikes);
      this.closingWallContainer.addChild(sciFiRoot, bpRoot);

      this.closingWallSlots.push({
        sciFiRoot,
        struts,
        slabTile,
        slabShadow,
        slabBackTrim,
        slabFrontTrim,
        cautionStrip,
        leadGlow,
        spikeTrim,
        bpRoot,
        bpHatch,
        bpTopBorder,
        bpBotBorder,
        bpBackBorder,
        bpLeadEdge,
        bpSpikes,
        bpArrows,
      });
    }
  }

  private initBlackHoleAssets(renderer: Renderer): void {
    const R = BH_UNIT_RADIUS;

    // 6a. Pre-bake soft radial gravitational lens halo texture (radius = 100px)
    const haloG = new Graphics();
    const haloSteps = 22;
    for (let i = haloSteps; i >= 1; i--) {
      const frac = i / haloSteps; // 1.0 outer -> near 0 inner
      const radius = frac * R;
      const alpha = (1 - frac) * (1 - frac) * 0.14;
      haloG.circle(0, 0, radius).fill({ color: 0xffffff, alpha });
    }
    // Faint gravitational lens outer boundary ring
    haloG.circle(0, 0, R - 1.5).stroke({ width: 1.8, color: 0xffffff, alpha: 0.24 });
    this.bhHaloTex = renderer.generateTexture({
      target: haloG,
      frame: new Rectangle(-R - 2, -R - 2, (R + 2) * 2, (R + 2) * 2),
      antialias: true,
      resolution: 1,
    });
    haloG.destroy();

    this.bhHaloSprite = new Sprite(this.bhHaloTex);
    this.bhHaloSprite.anchor.set(0.5);
    this.bhHaloSprite.blendMode = 'add';
    this.bhSciFiContainer.addChildAt(this.bhHaloSprite, 0);

    // 6b. Unit-radius outer accretion arcs (white -> tinted per mode, rotated via transform)
    const outerG = this.bhOuterAccretionG.clear();
    const outerArcs: readonly (readonly [number, number, number, number, number])[] = [
      [R * 0.96, 0.0, 1.35, 3.2, 0.42],
      [R * 0.96, 2.2, 3.65, 3.2, 0.38],
      [R * 0.96, 4.4, 5.7, 2.6, 0.32],
      [R * 0.72, 0.7, 2.55, 2.8, 0.56],
      [R * 0.72, 3.8, 5.55, 2.8, 0.52],
    ];
    for (const [rad, a0, a1, width, alpha] of outerArcs) {
      outerG.arc(0, 0, rad, a0, a1).stroke({ width, color: 0xffffff, alpha });
    }
    this.bhOuterAccretionG.blendMode = 'add';

    // 6c. Unit-radius inner high-energy accretion arcs
    const innerG = this.bhInnerAccretionG.clear();
    const innerArcs: readonly (readonly [number, number, number, number, number])[] = [
      [R * 0.95, 0.15, 1.95, 4.0, 0.68],
      [R * 0.95, 3.25, 5.1, 4.0, 0.65],
      [R * 0.74, 1.5, 3.4, 3.2, 0.8],
      [R * 0.74, 4.6, 6.05, 3.0, 0.72],
    ];
    for (const [rad, a0, a1, width, alpha] of innerArcs) {
      innerG.arc(0, 0, rad, a0, a1).stroke({ width, color: 0xffffff, alpha });
    }
    this.bhInnerAccretionG.blendMode = 'add';

    // 6d. Unit-radius dark singularity void core (0x03020a)
    this.bhCoreG
      .clear()
      .circle(0, 0, R)
      .fill({ color: 0x03020a, alpha: 0.98 })
      .circle(0, 0, R * 0.78)
      .fill({ color: 0x010105, alpha: 1 });

    // 6e. Unit-radius pulsing event-horizon rim (white -> tinted per mode)
    this.bhRimG
      .clear()
      .circle(0, 0, R * 1.12)
      .stroke({ width: 10, color: 0xffffff, alpha: 0.28 })
      .circle(0, 0, R * 1.02)
      .stroke({ width: 4.5, color: 0xffffff, alpha: 0.94 });
    this.bhRimG.blendMode = 'add';

    // 6f. 2D Blueprint unit-radius dashed pull ring + crisp core & crosshair reticle
    const dashCount = 36;
    const step = (Math.PI * 2) / dashCount;
    const bpPull = this.bhBpPullRingG.clear();
    for (let i = 0; i < dashCount; i++) {
      const a0 = i * step;
      const a1 = a0 + step * 0.56;
      bpPull.arc(0, 0, R, a0, a1).stroke({ width: 2.2, color: 0xffffff, alpha: 0.78 });
    }

    this.bhBpCoreFillG.clear().circle(0, 0, R).fill({ color: 0x03020a, alpha: 0.86 });
    this.bhBpCoreStrokeG
      .clear()
      .circle(0, 0, R)
      .stroke({ width: 3.5, color: 0xffffff, alpha: 0.96 })
      .moveTo(-R * 1.55, 0)
      .lineTo(-R * 0.45, 0)
      .moveTo(R * 0.45, 0)
      .lineTo(R * 1.55, 0)
      .moveTo(0, -R * 1.55)
      .lineTo(0, -R * 0.45)
      .moveTo(0, R * 0.45)
      .lineTo(0, R * 1.55)
      .stroke({ width: 2.4, color: 0xffffff, alpha: 0.82 });

    // 6g. 20 pooled deterministic orbiting/inward-spiraling dust sprites (zero Math.random())
    if (this.particleTex) {
      let bhHash = 0x9e3779b9;
      const nextBh01 = (): number => {
        bhHash = (Math.imul(bhHash, 1664525) + 1013904223) >>> 0;
        return bhHash / 4294967296;
      };
      for (let i = 0; i < BH_DUST_POOL_SIZE; i++) {
        const sprite = new Sprite(this.particleTex);
        sprite.anchor.set(0.5);
        sprite.blendMode = 'add';
        sprite.visible = false;
        this.bhDustContainer.addChild(sprite);
        this.bhDust.push({
          sprite,
          baseAngle: (i / BH_DUST_POOL_SIZE) * Math.PI * 2 + nextBh01() * 0.35,
          orbitSpeed: 1.2 + nextBh01() * 1.6,
          spiralSpeed: 0.24 + nextBh01() * 0.26,
          phase: nextBh01(),
          baseScale: 0.28 + nextBh01() * 0.42,
          colorSlot: (i % 3) as 0 | 1 | 2,
        });
      }
    }
  }

  private initStageHazardPools(renderer: Renderer): void {
    const coreTex = this.laserCoreTex ?? Texture.WHITE;
    const beamTex = this.laserBeamTex ?? coreTex;
    const dashTex = this.laserDashTex ?? coreTex;
    const stripeTex = this.cwHazardStripeTex ?? dashTex;
    const haloTex = this.bhHaloTex ?? beamTex;

    // 12a. Pre-bake tileable 128x128 molten magma crust + crack veins texture for stage Lava Zones
    const mg = new Graphics()
      .rect(0, 0, 128, 128)
      .fill({ color: 0x3b0b08, alpha: 0.96 });
    const veins: readonly (readonly [number, number, number, number, number, number])[] = [
      [0, 18, 44, 42, 92, 22],
      [92, 22, 128, 18, 128, 18],
      [16, 0, 38, 64, 18, 128],
      [82, 0, 66, 56, 98, 128],
      [0, 86, 54, 72, 128, 86],
      [38, 44, 68, 54, 96, 82],
    ];
    for (const [x0, y0, cx, cy, x1, y1] of veins) {
      mg.moveTo(x0, y0)
        .quadraticCurveTo(cx, cy, x1, y1)
        .stroke({ width: 9, color: 0x9a1c0b, alpha: 0.72 });
      mg.moveTo(x0, y0)
        .quadraticCurveTo(cx, cy, x1, y1)
        .stroke({ width: 4.5, color: THEME.lava, alpha: 0.92 });
      mg.moveTo(x0, y0)
        .quadraticCurveTo(cx, cy, x1, y1)
        .stroke({ width: 1.8, color: 0xfef08a, alpha: 0.95 });
    }
    this.lzMagmaTex = renderer.generateTexture({
      target: mg,
      frame: new Rectangle(0, 0, 128, 128),
      antialias: true,
      resolution: 1,
    });
    mg.destroy();

    let zoneShaderOk = true;
    for (let i = 0; i < MAX_LAVA_ZONES; i++) {
      const sciFiRoot = new Container();
      sciFiRoot.visible = false;

      const glowHalo = new Sprite(beamTex);
      glowHalo.anchor.set(0.5);
      glowHalo.blendMode = 'add';
      glowHalo.tint = THEME.lava;

      const magmaTile = new TilingSprite({
        texture: this.lzMagmaTex,
        width: 200,
        height: 80,
        anchor: { x: 0.5, y: 0.5 },
      });

      const makeRim = (): Sprite => {
        const s = new Sprite(coreTex);
        s.anchor.set(0.5);
        s.blendMode = 'add';
        return s;
      };
      const topRim = makeRim();
      const botRim = makeRim();
      const leftRim = makeRim();
      const rightRim = makeRim();

      // Per-slot GLSL fBm magma mesh (same world-space procedural shader as the Rising Lava rule).
      // Kept behind the rim sprites; falls back to `magmaTile` when the shader cannot compile.
      let magmaMesh: Mesh<MeshGeometry, Shader> | null = null;
      let magmaUniforms: UniformGroup | null = null;
      if (zoneShaderOk) {
        try {
          const uniformGroup = new UniformGroup({
            uTime: { value: 0, type: 'f32' },
            uStage: { value: 1, type: 'f32' },
            uDirection: { value: 0, type: 'f32' },
            uOrigin: { value: new Float32Array([0, 0]), type: 'vec2<f32>' },
            uSize: { value: new Float32Array([200, 80]), type: 'vec2<f32>' },
          });
          const shader = Shader.from({
            gl: {
              vertex: LAVA_VERTEX_GLSL,
              fragment: LAVA_FRAGMENT_GLSL,
            },
            resources: {
              lavaUniforms: uniformGroup,
            },
          });
          const geometry = new MeshGeometry({
            positions: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
            uvs: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
            indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
          });
          magmaMesh = new Mesh({ geometry, shader });
          magmaMesh.visible = false;
          magmaUniforms = uniformGroup;
        } catch {
          magmaMesh = null;
          magmaUniforms = null;
          zoneShaderOk = false;
        }
      }
      if (magmaMesh) {
        sciFiRoot.addChild(glowHalo, magmaTile, magmaMesh, topRim, botRim, leftRim, rightRim);
      } else {
        sciFiRoot.addChild(glowHalo, magmaTile, topRim, botRim, leftRim, rightRim);
      }

      const bpRoot = new Container();
      bpRoot.visible = false;
      const bpFill = new Sprite(coreTex);
      bpFill.anchor.set(0.5);
      bpFill.tint = THEME.lavaDeep;
      bpFill.alpha = 0.48;

      const makeBpEdge = (): TilingSprite =>
        new TilingSprite({
          texture: dashTex,
          width: 100,
          height: 3.5,
          anchor: { x: 0.5, y: 0.5 },
        });
      const bpTop = makeBpEdge();
      const bpBot = makeBpEdge();
      const bpLeft = makeBpEdge();
      bpLeft.rotation = Math.PI * 0.5;
      const bpRight = makeBpEdge();
      bpRight.rotation = Math.PI * 0.5;

      bpRoot.addChild(bpFill, bpTop, bpBot, bpLeft, bpRight);
      this.lavaZoneContainer.addChild(sciFiRoot, bpRoot);

      this.lavaZoneSlots.push({
        sciFiRoot,
        glowHalo,
        magmaTile,
        topRim,
        botRim,
        leftRim,
        rightRim,
        bpRoot,
        bpFill,
        bpTop,
        bpBot,
        bpLeft,
        bpRight,
      });
      this.lzMagmaMeshes.push(magmaMesh);
      this.lzMagmaUniforms.push(magmaUniforms);
    }

    // 12b. Pre-allocate MAX_BLACK_HOLES = 8 unit-radius singularity visual slots
    const R = BH_UNIT_RADIUS;
    const dashCount = 32;
    const step = (Math.PI * 2) / dashCount;
    for (let i = 0; i < MAX_BLACK_HOLES; i++) {
      const root = new Container();
      root.visible = false;

      const sciFiRoot = new Container();
      const haloSprite = new Sprite(haloTex);
      haloSprite.anchor.set(0.5);
      haloSprite.blendMode = 'add';

      const outerG = new Graphics()
        .arc(0, 0, R * 0.96, 0.0, 1.35)
        .stroke({ width: 3.2, color: 0xffffff, alpha: 0.42 })
        .arc(0, 0, R * 0.96, 2.2, 3.65)
        .stroke({ width: 3.2, color: 0xffffff, alpha: 0.38 })
        .arc(0, 0, R * 0.72, 0.7, 2.55)
        .stroke({ width: 2.8, color: 0xffffff, alpha: 0.54 })
        .arc(0, 0, R * 0.72, 3.8, 5.55)
        .stroke({ width: 2.8, color: 0xffffff, alpha: 0.5 });
      outerG.blendMode = 'add';

      const innerG = new Graphics()
        .arc(0, 0, R * 0.95, 0.15, 1.95)
        .stroke({ width: 4.0, color: 0xffffff, alpha: 0.68 })
        .arc(0, 0, R * 0.95, 3.25, 5.1)
        .stroke({ width: 4.0, color: 0xffffff, alpha: 0.65 })
        .arc(0, 0, R * 0.74, 1.5, 3.4)
        .stroke({ width: 3.2, color: 0xffffff, alpha: 0.8 });
      innerG.blendMode = 'add';

      const coreG = new Graphics()
        .circle(0, 0, R)
        .fill({ color: 0x03020a, alpha: 0.98 })
        .circle(0, 0, R * 0.78)
        .fill({ color: 0x010105, alpha: 1 });

      const rimG = new Graphics()
        .circle(0, 0, R * 1.12)
        .stroke({ width: 10, color: 0xffffff, alpha: 0.28 })
        .circle(0, 0, R * 1.02)
        .stroke({ width: 4.5, color: 0xffffff, alpha: 0.94 });
      rimG.blendMode = 'add';

      sciFiRoot.addChild(haloSprite, outerG, innerG, coreG, rimG);

      const bpRoot = new Container();
      const bpPullG = new Graphics();
      for (let d = 0; d < dashCount; d++) {
        const a0 = d * step;
        bpPullG.arc(0, 0, R, a0, a0 + step * 0.56).stroke({ width: 2.2, color: 0xffffff, alpha: 0.78 });
      }
      const bpCoreFillG = new Graphics().circle(0, 0, R).fill({ color: 0x03020a, alpha: 0.86 });
      const bpCoreStrokeG = new Graphics()
        .circle(0, 0, R)
        .stroke({ width: 3.5, color: 0xffffff, alpha: 0.96 })
        .moveTo(-R * 1.5, 0)
        .lineTo(-R * 0.45, 0)
        .moveTo(R * 0.45, 0)
        .lineTo(R * 1.5, 0)
        .moveTo(0, -R * 1.5)
        .lineTo(0, -R * 0.45)
        .moveTo(0, R * 0.45)
        .lineTo(0, R * 1.5)
        .stroke({ width: 2.2, color: 0xffffff, alpha: 0.82 });
      bpRoot.addChild(bpPullG, bpCoreFillG, bpCoreStrokeG);

      root.addChild(sciFiRoot, bpRoot);
      this.stageBlackHoleContainer.addChild(root);
      this.stageBlackHoleSlots.push({
        root,
        sciFiRoot,
        haloSprite,
        outerG,
        innerG,
        coreG,
        rimG,
        bpRoot,
        bpPullG,
        bpCoreFillG,
        bpCoreStrokeG,
      });
    }

    // 12c. Pre-allocate MAX_SUDDEN_DEATH_GATES = 4 oriented armored gate barriers
    const makeGatePost = (): Graphics =>
      new Graphics()
        .roundRect(-8, -14, 16, 28, 4)
        .fill({ color: THEME.bulkheadPanel, alpha: 1 })
        .stroke({ width: 2, color: THEME.crimson, alpha: 0.95 })
        .circle(0, 0, 3.5)
        .fill({ color: 0xfda4af, alpha: 0.95 });

    for (let i = 0; i < MAX_SUDDEN_DEATH_GATES; i++) {
      const root = new Container();
      root.visible = false;

      const sciFiRoot = new Container();
      const thresholdLine = new TilingSprite({
        texture: dashTex,
        width: 200,
        height: 4,
        anchor: { x: 0.5, y: 0.5 },
      });
      thresholdLine.tint = THEME.crimson;

      const leftJawFill = new Sprite(coreTex);
      leftJawFill.anchor.set(0.5);
      leftJawFill.tint = 0x240b15;

      const leftJawStripe = new TilingSprite({
        texture: stripeTex,
        width: 60,
        height: 36,
        anchor: { x: 0.5, y: 0.5 },
      });
      leftJawStripe.alpha = 0.72;

      const leftJawTeeth = new Sprite(coreTex);
      leftJawTeeth.anchor.set(0.5);
      leftJawTeeth.tint = 0xfda4af;

      const rightJawFill = new Sprite(coreTex);
      rightJawFill.anchor.set(0.5);
      rightJawFill.tint = 0x240b15;

      const rightJawStripe = new TilingSprite({
        texture: stripeTex,
        width: 60,
        height: 36,
        anchor: { x: 0.5, y: 0.5 },
      });
      rightJawStripe.alpha = 0.72;

      const rightJawTeeth = new Sprite(coreTex);
      rightJawTeeth.anchor.set(0.5);
      rightJawTeeth.tint = 0xfda4af;

      const postLeft = makeGatePost();
      const postRight = makeGatePost();

      sciFiRoot.addChild(
        thresholdLine,
        leftJawFill,
        leftJawStripe,
        leftJawTeeth,
        rightJawFill,
        rightJawStripe,
        rightJawTeeth,
        postLeft,
        postRight,
      );

      const bpRoot = new Container();
      const bpThreshold = new TilingSprite({
        texture: dashTex,
        width: 200,
        height: 3.5,
        anchor: { x: 0.5, y: 0.5 },
      });
      bpThreshold.tint = THEME.crimson;

      const bpLeftJaw = new Sprite(coreTex);
      bpLeftJaw.anchor.set(0.5);
      bpLeftJaw.tint = 0x2b101d;
      bpLeftJaw.alpha = 0.92;

      const bpLeftEdge = new Sprite(coreTex);
      bpLeftEdge.anchor.set(0.5);
      bpLeftEdge.tint = THEME.crimson;

      const bpRightJaw = new Sprite(coreTex);
      bpRightJaw.anchor.set(0.5);
      bpRightJaw.tint = 0x2b101d;
      bpRightJaw.alpha = 0.92;

      const bpRightEdge = new Sprite(coreTex);
      bpRightEdge.anchor.set(0.5);
      bpRightEdge.tint = THEME.crimson;

      bpRoot.addChild(bpThreshold, bpLeftJaw, bpLeftEdge, bpRightJaw, bpRightEdge);
      root.addChild(sciFiRoot, bpRoot);
      this.stageGateContainer.addChild(root);

      this.stageGateSlots.push({
        root,
        sciFiRoot,
        postLeft,
        postRight,
        thresholdLine,
        leftJawFill,
        leftJawStripe,
        leftJawTeeth,
        rightJawFill,
        rightJawStripe,
        rightJawTeeth,
        bpRoot,
        bpThreshold,
        bpLeftJaw,
        bpLeftEdge,
        bpRightJaw,
        bpRightEdge,
      });
    }
  }

  reset(): void {
    for (const p of this.particles) {
      p.active = false;
      p.sprite.visible = false;
    }
    this.nextSlot = 0;
    this.visualSeed = 1;
    if (this.lavaMesh) this.lavaMesh.visible = false;
    if (this.underGlowSprite) this.underGlowSprite.visible = false;
    this.gravityFluxContainer.visible = false;
    this.windZoneContainer.visible = false;
    for (let i = 0; i < this.windSlots.length; i++) {
      const slot = this.windSlots[i] as WindZoneVisualSlot;
      slot.sciFiRoot.visible = false;
      slot.bpRoot.visible = false;
    }
    this.blackHoleContainer.visible = false;
    this.sawbladeContainer.visible = false;
    for (let i = 0; i < this.sawSlots.length; i++) {
      const slot = this.sawSlots[i] as SawbladeVisualSlot;
      slot.sciFiRailRoot.visible = false;
      slot.sciFiBladeRoot.visible = false;
      slot.bpRailRoot.visible = false;
      slot.bpBladeRoot.visible = false;
    }
    this.closingWallContainer.visible = false;
    for (let i = 0; i < this.closingWallSlots.length; i++) {
      const slot = this.closingWallSlots[i] as ClosingWallVisualSlot;
      slot.sciFiRoot.visible = false;
      slot.bpRoot.visible = false;
    }
    this.laserContainer.visible = false;
    this.lavaZoneContainer.visible = false;
    for (let i = 0; i < this.lavaZoneSlots.length; i++) {
      const slot = this.lavaZoneSlots[i] as StageLavaZoneVisualSlot;
      slot.sciFiRoot.visible = false;
      slot.bpRoot.visible = false;
    }
    this.stageBlackHoleContainer.visible = false;
    for (let i = 0; i < this.stageBlackHoleSlots.length; i++) {
      const slot = this.stageBlackHoleSlots[i] as StageBlackHoleVisualSlot;
      slot.root.visible = false;
    }
    this.stageGateContainer.visible = false;
    for (let i = 0; i < this.stageGateSlots.length; i++) {
      const slot = this.stageGateSlots[i] as StageGateVisualSlot;
      slot.root.visible = false;
    }
    this.bpLavaContainer.visible = false;
    this.emberContainer.visible = false;
    this.gateG.clear();
  }

  /** Spawn pooled splash/spark droplets at world meters `(worldX, worldY)` oriented along `lavaDirection`. */
  spawnSplash(
    worldX: number,
    worldY: number,
    colorHex: number,
    reason: string,
    lavaDirection: LavaDirection = 'bottom',
  ): void {
    if (this.particles.length === 0) return;
    const px = worldX * PPM;
    const py = worldY * PPM;
    const burst = reason === 'Lava' ? 12 : reason === 'blackHole' ? 11 : 9;
    const splashColor =
      reason === 'Lava'
        ? THEME.lava
        : reason === 'blackHole'
          ? THEME.violet
          : reason === 'laser'
            ? THEME.crimson
            : colorHex;

    for (let i = 0; i < burst; i++) {
      const p = this.particles[this.nextSlot] as SplashParticle;
      this.nextSlot = (this.nextSlot + 1) % PARTICLE_POOL_SIZE;

      const r1 = this.nextVisualRand();
      const r2 = this.nextVisualRand();
      const r3 = this.nextVisualRand();

      let angle: number;
      if (reason === 'Lava') {
        if (lavaDirection === 'top') {
          angle = Math.PI * (0.15 + r1 * 0.7); // spray downward (+Y)
        } else if (lavaDirection === 'left') {
          angle = (r1 - 0.5) * Math.PI * 0.7; // spray rightward (+X)
        } else if (lavaDirection === 'right') {
          angle = Math.PI + (r1 - 0.5) * Math.PI * 0.7; // spray leftward (-X)
        } else {
          angle = -Math.PI * (0.15 + r1 * 0.7); // spray upward (-Y)
        }
      } else {
        angle = -Math.PI * (0.15 + r1 * 0.7);
      }

      const speed = 130 + r2 * 260;
      p.active = true;
      p.x = px + (r3 - 0.5) * 18;
      p.y = py + (reason === 'Lava' && (lavaDirection === 'left' || lavaDirection === 'right') ? (r1 - 0.5) * 18 : 0);
      p.vx = Math.cos(angle) * speed;
      p.vy = Math.sin(angle) * speed;
      p.age = 0;
      p.life = 0.35 + r3 * 0.4;
      p.baseScale = 0.55 + r2 * 0.75;
      p.sprite.tint = i % 3 === 0 ? colorHex : splashColor;
      p.sprite.position.set(p.x, p.y);
      p.sprite.scale.set(p.baseScale);
      p.sprite.alpha = 1;
      p.sprite.visible = true;
    }
  }

  /** Edit-mode override: scheduled objects always render fully visible & selectable on canvas. */
  private editorScheduleOverride = false;

  setEditorScheduleOverride(on: boolean): void {
    this.editorScheduleOverride = on;
  }

  private schedPhaseOf(o: ScheduledFields | undefined | null, visualSimTime: number): SchedulePhase {
    return this.editorScheduleOverride ? 'active' : schedulePhase(o, visualSimTime);
  }

  /** Ghost telegraph pulse / pop-in fade factor for a scheduled slot (1 when fully active). */
  private scheduleGhostAlpha(
    sched: SchedulePhase,
    o: ScheduledFields | undefined,
    visualSimTime: number,
  ): number {
    if (sched === 'telegraph') {
      return 0.18 + 0.2 * (0.5 + 0.5 * Math.sin(visualSimTime * 5.5));
    }
    if (sched === 'appearing') return scheduleAppearAlpha(o, visualSimTime);
    return 1;
  }

  sync(view: SimulationView, alpha = 1, dtRenderSec = FIXED_DT): void {
    const h = view.hazards;
    const b = view.arena.bounds;
    const is25d = this.theme === 'industrial25d';

    // Guardrail #3: interpolated visual simTime keeps shader & embers smooth at 60 FPS in 0.25x Slow-Mo
    const visualSimTime = Math.max(0, view.simTime - (1 - alpha) * FIXED_DT);

    // Ensure arena rail bounds & orientation stay anchored if arena changed (Guardrail #4)
    const minXPx = b.minX * PPM;
    const maxXPx = b.maxX * PPM;
    const minYPx = b.minY * PPM;
    const maxYPx = b.maxY * PPM;
    const horizNow = view.arena.orientation === 'horizontal';
    if (
      !this.hasArenaBounds ||
      horizNow !== this.isHorizontalArena ||
      Math.abs(minXPx - this.arenaMinXPx) > 0.5 ||
      Math.abs(maxXPx - this.arenaMaxXPx) > 0.5 ||
      Math.abs(minYPx - this.arenaMinYPx) > 0.5 ||
      Math.abs(maxYPx - this.arenaMaxYPx) > 0.5
    ) {
      this.setArena(view.arena);
    }

    // -1. Gravity Flip anti-gravity flux & warning rails (Guardrail #4 & #5: zero per-frame redraws, instant hide on normal/scrub)
    this.syncGravityFlip(h.gravityFlip, visualSimTime, is25d);

    // -0.5. Wind / Air Jet Zones (behind CreatureLayer; Guardrails #1 & #3: mounted nozzle during pulse troughs, pure visualSimTime)
    this.syncWindZones(view.windZones, visualSimTime, is25d);

    // 0. Black Hole Gravity Well (Guardrail #4: transform/tint/alpha only; Guardrail #5: instant hide on toggle-off)
    const bh = h.blackHole;
    if (!bh || !bh.active || bh.intensity <= 1e-4) {
      this.blackHoleContainer.visible = false;
    } else {
      this.blackHoleContainer.visible = true;
      this.blackHoleContainer.position.set(bh.x * PPM, bh.y * PPM);

      const intensity = bh.intensity;
      const pullPx = Math.max(24, bh.pullRadius * PPM) * (0.65 + 0.35 * intensity);
      const corePx = Math.max(8, bh.coreRadius * PPM) * (0.35 + 0.65 * intensity);
      const isEventHorizon = bh.mode === 'eventHorizon';
      const pulse = 0.5 + 0.5 * Math.sin(visualSimTime * (isEventHorizon ? 6.4 : 4.2));

      if (is25d) {
        this.bhSciFiContainer.visible = true;
        this.bhBlueprintContainer.visible = false;

        const rimColor = isEventHorizon ? THEME.lava : THEME.cyan;
        const innerColor = isEventHorizon ? THEME.crimson : 0xc084fc;
        const outerColor = isEventHorizon ? 0xe11d48 : THEME.violet;
        const haloColor = isEventHorizon ? 0xf43f5e : 0x7c3aed;

        if (this.bhHaloSprite) {
          this.bhHaloSprite.scale.set(pullPx / BH_UNIT_RADIUS);
          this.bhHaloSprite.tint = haloColor;
          this.bhHaloSprite.alpha = (0.65 + 0.2 * pulse) * intensity;
        }

        const outerScale = Math.max(corePx * 1.85, pullPx * 0.62) / BH_UNIT_RADIUS;
        this.bhOuterAccretionG.scale.set(outerScale);
        this.bhOuterAccretionG.rotation = visualSimTime * (isEventHorizon ? 1.45 : 1.05);
        this.bhOuterAccretionG.tint = outerColor;
        this.bhOuterAccretionG.alpha = (0.68 + 0.18 * pulse) * intensity;

        const innerScale = Math.max(corePx * 2.1, pullPx * 0.32) / BH_UNIT_RADIUS;
        this.bhInnerAccretionG.scale.set(innerScale);
        this.bhInnerAccretionG.rotation = visualSimTime * (isEventHorizon ? 3.2 : 2.35);
        this.bhInnerAccretionG.tint = innerColor;
        this.bhInnerAccretionG.alpha = (0.76 + 0.2 * pulse) * intensity;

        this.bhCoreG.scale.set(corePx / BH_UNIT_RADIUS);
        this.bhCoreG.alpha = intensity;

        this.bhRimG.scale.set((corePx * (1 + pulse * 0.09)) / BH_UNIT_RADIUS);
        this.bhRimG.tint = rimColor;
        this.bhRimG.alpha = (0.78 + 0.22 * pulse) * intensity;

        // 20 pooled deterministic inward-spiraling dust particles (pure simTime trig)
        const d0 = isEventHorizon ? 0xfda4af : 0x67e8f9;
        const d1 = isEventHorizon ? THEME.lava : 0xc084fc;
        const d2 = isEventHorizon ? THEME.crimson : THEME.violet;
        const radialSpan = Math.max(12, pullPx - corePx * 1.08);
        for (const dust of this.bhDust) {
          const cycle = (dust.phase + visualSimTime * dust.spiralSpeed) % 1;
          const rNorm = 1 - cycle; // spirals inward from pullRadius -> coreRadius
          const distPx = corePx * 1.08 + rNorm * rNorm * radialSpan;
          // Angular velocity accelerates smoothly as particle spirals closer to the core
          const angle =
            dust.baseAngle + visualSimTime * dust.orbitSpeed + cycle * cycle * 2.4;
          const fade = Math.sin(cycle * Math.PI);
          dust.sprite.visible = true;
          dust.sprite.position.set(Math.cos(angle) * distPx, Math.sin(angle) * distPx);
          dust.sprite.scale.set(dust.baseScale * (0.45 + 0.65 * rNorm));
          dust.sprite.tint = dust.colorSlot === 0 ? d0 : dust.colorSlot === 1 ? d1 : d2;
          dust.sprite.alpha = fade * 0.82 * intensity;
        }
      } else {
        this.bhSciFiContainer.visible = false;
        this.bhBlueprintContainer.visible = true;

        const bpColor = isEventHorizon ? THEME.crimson : THEME.violet;
        const bpCoreColor = isEventHorizon ? THEME.lava : THEME.cyan;

        this.bhBpPullRingG.scale.set(pullPx / BH_UNIT_RADIUS);
        this.bhBpPullRingG.rotation = visualSimTime * 0.18;
        this.bhBpPullRingG.tint = bpColor;
        this.bhBpPullRingG.alpha = 0.72 * intensity;

        this.bhBpCoreFillG.scale.set(corePx / BH_UNIT_RADIUS);
        this.bhBpCoreFillG.alpha = intensity;

        this.bhBpCoreStrokeG.scale.set(corePx / BH_UNIT_RADIUS);
        this.bhBpCoreStrokeG.tint = bpCoreColor;
        this.bhBpCoreStrokeG.alpha = 0.95 * intensity;
      }
    }

    // 1. Sudden Death Gate closing crusher walls / jaws (Guardrail #1: explicit arena.orientation check, never h >= w)
    const gg = this.gateG.clear();
    if (h.suddenDeathGate?.active) {
      const { leftWall, rightWall } = h.suddenDeathGate;
      const isHorizGate = view.arena.orientation === 'horizontal';
      for (let wIdx = 0; wIdx < 2; wIdx++) {
        const wall = wIdx === 0 ? leftWall : rightWall;
        const x = wall.x * PPM;
        const y = wall.y * PPM;
        const w = wall.width * PPM;
        const hh = wall.height * PPM;

        if (is25d) {
          // Drop shadow + armored crusher block + hazard warning stripes + laser edge
          gg.rect(x + 8, y + 10, w, hh).fill({ color: THEME.shadowColor, alpha: 0.62 });
          gg.rect(x, y, w, hh)
            .fill({ color: 0x1c0d16, alpha: 0.98 })
            .stroke({ width: 2.5, color: THEME.crimson, alpha: 0.98 });

          if (isHorizGate) {
            // Vertical ceiling/floor crusher jaws on horizontal corridors
            const stripeCount = Math.max(2, Math.floor(hh / 28));
            for (let s = 0; s < stripeCount; s++) {
              const sy = y + s * 28 + 6;
              const sh = Math.min(12, y + hh - sy - 4);
              if (sh > 2) {
                gg.rect(x + 6, sy, Math.max(2, w - 12), sh).fill({ color: 0x4c1026, alpha: 0.72 });
              }
            }
            // Glowing crimson teeth strictly along inner Y leading edge (bottom of top jaw, top of bottom jaw)
            const innerY = wIdx === 0 ? y + hh - 4 : y;
            gg.rect(x, innerY, w, 4).fill({ color: 0xfda4af, alpha: 0.95 });
          } else {
            // Horizontal left/right crusher walls on vertical shafts
            const stripeCount = Math.max(2, Math.floor(w / 28));
            for (let s = 0; s < stripeCount; s++) {
              const sx = x + s * 28 + 6;
              const sw = Math.min(12, x + w - sx - 4);
              if (sw > 2) {
                gg.rect(sx, y + 6, sw, hh - 12).fill({ color: 0x4c1026, alpha: 0.72 });
              }
            }
            // Glowing crimson crusher teeth strictly along inner X leading edge
            const innerX = wIdx === 0 ? x + w - 4 : x;
            gg.rect(innerX, y, 4, hh).fill({ color: 0xfda4af, alpha: 0.95 });
          }
        } else {
          gg.rect(x, y, w, hh).stroke({ width: 10, color: THEME.crimson, alpha: 0.16 });
          gg.rect(x, y, w, hh)
            .fill({ color: 0x2b101d, alpha: 0.94 })
            .stroke({ width: 3, color: THEME.crimson, alpha: 1 });
        }
      }
    }

    // 2. Multi-Direction Rising Lava (4-direction GLSL Shader in `industrial25d`, zero-alloc Sprite+TilingSprite in `blueprintFlat`)
    const lavaFront = h.lavaFront ?? h.lavaY;
    if (h.lavaActive && lavaFront !== null) {
      const dir = h.lavaDirection;
      const frontPx = lavaFront * PPM;
      const leftPx = is25d ? b.minX * PPM : (b.minX - 1) * PPM;
      const rightPx = is25d ? b.maxX * PPM : (b.maxX + 1) * PPM;
      const topBoundPx = is25d ? b.minY * PPM : (b.minY - 1) * PPM;
      const bottomBoundPx = is25d ? b.maxY * PPM : (b.maxY + 1) * PPM;
      const widthPx = Math.max(10, rightPx - leftPx);
      const heightPx = Math.max(10, bottomBoundPx - topBoundPx);
      const padOuterPx = 8 * PPM;

      if (is25d && this.shaderReady && this.lavaMesh && this.lavaUniformGroup) {
        this.bpLavaContainer.visible = false;
        let meshX: number;
        let meshY: number;
        let meshW: number;
        let meshH: number;
        let dirCode: number;

        if (dir === 'bottom') {
          dirCode = 0;
          meshX = leftPx;
          meshY = frontPx - WAVE_MARGIN_PX;
          meshW = widthPx;
          meshH = Math.max(64, bottomBoundPx + padOuterPx - meshY);
        } else if (dir === 'left') {
          dirCode = 1;
          meshX = leftPx - padOuterPx;
          meshY = topBoundPx;
          meshW = Math.max(64, frontPx + WAVE_MARGIN_PX - meshX);
          meshH = heightPx;
        } else if (dir === 'right') {
          dirCode = 2;
          meshX = frontPx - WAVE_MARGIN_PX;
          meshY = topBoundPx;
          meshW = Math.max(64, rightPx + padOuterPx - meshX);
          meshH = heightPx;
        } else {
          // 'top'
          dirCode = 3;
          meshX = leftPx;
          meshY = topBoundPx - padOuterPx;
          meshW = widthPx;
          meshH = Math.max(64, frontPx + WAVE_MARGIN_PX - meshY);
        }

        this.lavaMesh.visible = true;
        this.lavaMesh.position.set(meshX, meshY);
        this.lavaMesh.scale.set(meshW, meshH);

        const u = this.lavaUniformGroup.uniforms as unknown as LavaUniformValues;
        u.uTime = visualSimTime;
        u.uStage = h.lavaStage;
        u.uDirection = dirCode;
        u.uOrigin[0] = meshX;
        u.uOrigin[1] = meshY;
        u.uSize[0] = meshW;
        u.uSize[1] = meshH;

        // Ambient molten under-glow behind creatures oriented outward along active direction
        if (this.underGlowSprite) {
          this.underGlowSprite.visible = true;
          this.underGlowSprite.alpha = 0.72 + 0.18 * Math.sin(visualSimTime * 3.8);
          if (dir === 'bottom') {
            this.underGlowSprite.rotation = 0;
            this.underGlowSprite.position.set(leftPx, frontPx + 16);
            this.underGlowSprite.width = widthPx;
            this.underGlowSprite.height = UNDER_GLOW_HEIGHT_PX;
          } else if (dir === 'top') {
            this.underGlowSprite.rotation = Math.PI;
            this.underGlowSprite.position.set(rightPx, frontPx - 16);
            this.underGlowSprite.width = widthPx;
            this.underGlowSprite.height = UNDER_GLOW_HEIGHT_PX;
          } else if (dir === 'left') {
            this.underGlowSprite.rotation = Math.PI * 0.5;
            this.underGlowSprite.position.set(frontPx - 16, topBoundPx);
            this.underGlowSprite.width = heightPx;
            this.underGlowSprite.height = UNDER_GLOW_HEIGHT_PX;
          } else {
            // 'right'
            this.underGlowSprite.rotation = -Math.PI * 0.5;
            this.underGlowSprite.position.set(frontPx + 16, bottomBoundPx);
            this.underGlowSprite.width = heightPx;
            this.underGlowSprite.height = UNDER_GLOW_HEIGHT_PX;
          }
        }

        // Guardrail #3: 64 pooled deterministic embers emitted cleanly along active front edge
        this.emberContainer.visible = true;
        for (const em of this.embers) {
          const cycle = (em.phase + (visualSimTime * em.speedPx) / em.riseHeightPx) % 1;
          const sway =
            Math.sin(visualSimTime * em.swayFreq + em.phase * 12.56) * em.swayAmpPx;
          let ex: number;
          let ey: number;
          if (dir === 'bottom') {
            ex = leftPx + em.xNorm * widthPx + sway;
            ey = frontPx - cycle * em.riseHeightPx;
          } else if (dir === 'top') {
            ex = leftPx + em.xNorm * widthPx + sway;
            ey = frontPx + cycle * em.riseHeightPx;
          } else if (dir === 'left') {
            ex = frontPx + cycle * em.riseHeightPx;
            ey = topBoundPx + em.xNorm * heightPx + sway;
          } else {
            // 'right'
            ex = frontPx - cycle * em.riseHeightPx;
            ey = topBoundPx + em.xNorm * heightPx + sway;
          }
          const fade = Math.sin(cycle * Math.PI);
          em.sprite.visible = true;
          em.sprite.position.set(ex, ey);
          em.sprite.alpha = fade * 0.78;
          em.sprite.scale.set(em.baseScale * (0.65 + 0.35 * (1 - cycle)));
        }
      } else {
        // 2D Blueprint (or shader fallback): zero per-frame .clear(), pre-allocated fill + dashed front
        if (this.lavaMesh) this.lavaMesh.visible = false;
        if (this.underGlowSprite) this.underGlowSprite.visible = false;
        this.emberContainer.visible = false;
        this.syncBlueprintLava(
          dir,
          frontPx,
          leftPx,
          rightPx,
          topBoundPx,
          bottomBoundPx,
          visualSimTime,
        );
      }
    } else {
      if (this.lavaMesh) this.lavaMesh.visible = false;
      if (this.underGlowSprite) this.underGlowSprite.visible = false;
      this.bpLavaContainer.visible = false;
      this.emberContainer.visible = false;
    }

    // 2.15. Closing / Shrinking Walls (Guardrail #2: canonical depthPx x spanPx, unstretched struts & spikes)
    this.syncClosingWalls(view.closingWalls, alpha, visualSimTime, is25d);

    // 2.2. Stage-Placed Black Holes, Sudden Death Gates & Lava Zones (zero per-frame allocations)
    this.syncStageBlackHoles(view.blackHoles ?? [], visualSimTime, is25d);
    this.syncStageGates(view.suddenDeathGates ?? [], visualSimTime, is25d);
    this.syncStageLavaZones(view.lavaZones ?? [], visualSimTime, is25d);

    // 2.25. Circular Sawblades (Guardrails #1 & #5: canonical 40px ref scale, unstretched caps, instant hide)
    this.syncSawblades(view.sawblades, alpha, visualSimTime, is25d);

    // 2.5. Industrial Laser Sweeper beams & turrets (rule + stage-placed beams; zero redraws)
    this.syncLaserSweeper(h.laserSweeper, view.laserBeams ?? [], visualSimTime, is25d);

    // 3. Step pooled splash particles
    const dt = Math.min(0.05, Math.max(0.004, dtRenderSec));
    for (const p of this.particles) {
      if (!p.active) continue;
      p.age += dt;
      if (p.age >= p.life) {
        p.active = false;
        p.sprite.visible = false;
        continue;
      }
      p.vy += PARTICLE_GRAVITY * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      const remain = 1 - p.age / p.life;
      p.sprite.position.set(p.x, p.y);
      p.sprite.alpha = remain;
      p.sprite.scale.set(p.baseScale * (0.35 + 0.65 * remain));
    }
  }

  destroy(): void {
    this.underGlowContainer.destroy({ children: true });
    this.container.destroy({ children: true });
    if (this.lavaMesh) {
      this.lavaMesh = null;
      this.lavaUniformGroup = null;
    }
    this.lzMagmaMeshes.length = 0;
    this.lzMagmaUniforms.length = 0;
    if (this.underGlowTex) {
      this.underGlowTex.destroy(true);
      this.underGlowTex = null;
    }
    if (this.bhHaloTex) {
      this.bhHaloTex.destroy(true);
      this.bhHaloTex = null;
    }
    if (this.gfRailTex) {
      this.gfRailTex.destroy(true);
      this.gfRailTex = null;
    }
    if (this.gfStreakTex) {
      this.gfStreakTex.destroy(true);
      this.gfStreakTex = null;
    }
    if (this.gfArrowTex) {
      this.gfArrowTex.destroy(true);
      this.gfArrowTex = null;
    }
    if (this.laserBeamTex) {
      this.laserBeamTex.destroy(true);
      this.laserBeamTex = null;
    }
    if (this.laserCoreTex) {
      this.laserCoreTex.destroy(true);
      this.laserCoreTex = null;
    }
    if (this.laserDashTex) {
      this.laserDashTex.destroy(true);
      this.laserDashTex = null;
    }
    if (this.sawRailTex) {
      this.sawRailTex.destroy(true);
      this.sawRailTex = null;
    }
    if (this.windCorridorTex) {
      this.windCorridorTex.destroy(true);
      this.windCorridorTex = null;
    }
    if (this.windStreakTex) {
      this.windStreakTex.destroy(true);
      this.windStreakTex = null;
    }
    if (this.windNozzleBarTex) {
      this.windNozzleBarTex.destroy(true);
      this.windNozzleBarTex = null;
    }
    if (this.cwBulkheadTex) {
      this.cwBulkheadTex.destroy(true);
      this.cwBulkheadTex = null;
    }
    if (this.cwHazardStripeTex) {
      this.cwHazardStripeTex.destroy(true);
      this.cwHazardStripeTex = null;
    }
    if (this.cwSpikeTex) {
      this.cwSpikeTex.destroy(true);
      this.cwSpikeTex = null;
    }
    if (this.cwStrutTex) {
      this.cwStrutTex.destroy(true);
      this.cwStrutTex = null;
    }
    if (this.cwBpHatchTex) {
      this.cwBpHatchTex.destroy(true);
      this.cwBpHatchTex = null;
    }
    if (this.lzMagmaTex) {
      this.lzMagmaTex.destroy(true);
      this.lzMagmaTex = null;
    }
    if (this.particleTex) {
      this.particleTex.destroy(true);
      this.particleTex = null;
    }
  }

  private syncGravityFlip(
    gf: SimulationView['hazards']['gravityFlip'],
    visualSimTime: number,
    is25d: boolean,
  ): void {
    // Guardrail #5: immediately hide on inactive, normal phase, or scrubbing backward out of warning/flipped
    if (!gf || !gf.active || gf.phase === 'normal') {
      this.gravityFluxContainer.visible = false;
      return;
    }

    this.gravityFluxContainer.visible = true;
    const shaftW = Math.max(20, this.arenaMaxXPx - this.arenaMinXPx);
    const shaftH = Math.max(100, this.arenaMaxYPx - this.arenaMinYPx);
    const isFlipped = gf.phase === 'flipped';

    if (!isFlipped) {
      // Warning phase: pulsing cyan/amber bulkhead rail strips (subtle urgency)
      const pulse = 0.5 + 0.5 * Math.sin(visualSimTime * 11.5);
      const railTint = pulse > 0.55 ? THEME.amber : THEME.cyan;
      const railAlpha = 0.3 + 0.52 * pulse;
      if (this.gfRailLeftSprite) {
        this.gfRailLeftSprite.tint = railTint;
        this.gfRailLeftSprite.alpha = railAlpha;
      }
      if (this.gfRailRightSprite) {
        this.gfRailRightSprite.tint = railTint;
        this.gfRailRightSprite.alpha = railAlpha;
      }

      this.gfStreakContainer.visible = false;
      this.gfBpArrowContainer.visible = !is25d;
      if (!is25d) {
        const arrowCount = this.gfArrows.length;
        for (let i = 0; i < arrowCount; i++) {
          const a = this.gfArrows[i] as GravityArrowSpec;
          const ax = this.isHorizontalArena
            ? this.arenaMinXPx + ((i + 0.5) / arrowCount) * shaftW
            : a.isLeft
              ? this.arenaMinXPx + 26
              : this.arenaMaxXPx - 26;
          const ay = this.isHorizontalArena
            ? this.arenaMinYPx + (0.28 + (i % 3) * 0.22) * shaftH
            : this.arenaMinYPx + a.phase * shaftH;
          a.sprite.visible = true;
          a.sprite.rotation = 0;
          a.sprite.position.set(ax, ay);
          a.sprite.tint = THEME.amber;
          a.sprite.alpha = 0.25 + 0.45 * pulse;
        }
      }
      return;
    }

    // Flipped phase: bright cyan/teal rails + directional energy flux streaks / Blueprint arrows (Guardrail #4)
    const flipPulse = 0.5 + 0.5 * Math.sin(visualSimTime * 6.5);
    const railAlpha = (is25d ? 0.55 : 0.34) + 0.28 * flipPulse;
    const lateralX =
      Math.abs(gf.effectiveGravityX) > 0.5 ? (gf.effectiveGravityX < 0 ? -1 : 1) : 0;
    const activeRailTint = lateralX !== 0 ? 0x38bdf8 : THEME.cyan;
    if (this.gfRailLeftSprite) {
      this.gfRailLeftSprite.tint = activeRailTint;
      this.gfRailLeftSprite.alpha = railAlpha;
    }
    if (this.gfRailRightSprite) {
      this.gfRailRightSprite.tint = activeRailTint;
      this.gfRailRightSprite.alpha = railAlpha;
    }

    if (is25d) {
      this.gfStreakContainer.visible = true;
      this.gfBpArrowContainer.visible = false;

      if (lateralX !== 0) {
        // Horizontal Left/Right gravity shift: wrap strictly inside [arenaMinXPx + pad, arenaMaxXPx - pad]
        const padX = Math.min(48, shaftW * 0.1);
        const spanX = Math.max(40, shaftW - padX * 2);
        const streakLenMul = this.isHorizontalArena ? 0.95 : 0.72;
        for (const s of this.gfStreaks) {
          const raw = (s.phase + (visualSimTime * s.speedPx) / spanX) % 1;
          const cycle = raw < 0 ? raw + 1 : raw;
          const sx =
            lateralX > 0
              ? this.arenaMinXPx + padX + cycle * spanX
              : this.arenaMaxXPx - padX - cycle * spanX;
          const sy = this.arenaMinYPx + s.xNorm * shaftH;
          const edgeFade = Math.sin(cycle * Math.PI);
          s.sprite.visible = true;
          s.sprite.rotation = Math.PI * 0.5;
          s.sprite.position.set(sx, sy);
          s.sprite.scale.set(s.scaleX, s.scaleY * streakLenMul);
          s.sprite.tint = s.colorSlot === 0 ? 0x38bdf8 : THEME.cyan;
          s.sprite.alpha = (0.3 + 0.54 * edgeFade) * (0.85 + 0.15 * flipPulse);
        }
      } else {
        const streakHeightMul = this.isHorizontalArena ? 0.72 : 1.0;
        for (const s of this.gfStreaks) {
          const raw = (s.phase + (visualSimTime * s.speedPx) / shaftH) % 1;
          const cycle = raw < 0 ? raw + 1 : raw;
          const sy = this.arenaMaxYPx - cycle * shaftH;
          const sx = this.arenaMinXPx + s.xNorm * shaftW;
          const edgeFade = Math.sin(cycle * Math.PI);
          s.sprite.visible = true;
          s.sprite.rotation = 0;
          s.sprite.position.set(sx, sy);
          s.sprite.scale.set(s.scaleX, s.scaleY * streakHeightMul);
          s.sprite.tint = s.colorSlot === 0 ? THEME.cyan : 0x2dd4bf;
          s.sprite.alpha = (0.28 + 0.52 * edgeFade) * (0.85 + 0.15 * flipPulse);
        }
      }
    } else {
      this.gfStreakContainer.visible = false;
      this.gfBpArrowContainer.visible = true;

      const arrowSpeedPx = 220;
      const arrowCount = this.gfArrows.length;
      if (lateralX !== 0) {
        const padX = Math.min(48, shaftW * 0.1);
        const spanX = Math.max(40, shaftW - padX * 2);
        const rot = lateralX > 0 ? Math.PI * 0.5 : -Math.PI * 0.5;
        for (let i = 0; i < arrowCount; i++) {
          const a = this.gfArrows[i] as GravityArrowSpec;
          const raw = (a.phase + (visualSimTime * arrowSpeedPx) / spanX) % 1;
          const cycle = raw < 0 ? raw + 1 : raw;
          const ax =
            lateralX > 0
              ? this.arenaMinXPx + padX + cycle * spanX
              : this.arenaMaxXPx - padX - cycle * spanX;
          const ay = this.arenaMinYPx + ((i + 0.5) / arrowCount) * shaftH;
          const edgeFade = Math.sin(cycle * Math.PI);
          a.sprite.visible = true;
          a.sprite.rotation = rot;
          a.sprite.position.set(ax, ay);
          a.sprite.tint = 0x38bdf8;
          a.sprite.alpha = 0.35 + 0.6 * edgeFade;
        }
      } else {
        for (let i = 0; i < arrowCount; i++) {
          const a = this.gfArrows[i] as GravityArrowSpec;
          const raw = (a.phase + (visualSimTime * arrowSpeedPx) / shaftH) % 1;
          const cycle = raw < 0 ? raw + 1 : raw;
          const ax = this.isHorizontalArena
            ? this.arenaMinXPx + ((i + 0.5) / arrowCount) * shaftW
            : a.isLeft
              ? this.arenaMinXPx + 26
              : this.arenaMaxXPx - 26;
          const ay = this.arenaMaxYPx - cycle * shaftH;
          const edgeFade = Math.sin(cycle * Math.PI);
          a.sprite.visible = true;
          a.sprite.rotation = 0;
          a.sprite.position.set(ax, ay);
          a.sprite.tint = THEME.cyan;
          a.sprite.alpha = 0.35 + 0.6 * edgeFade;
        }
      }
    }
  }

  private syncWindZones(
    windZones: readonly WindZoneObstacle[],
    visualSimTime: number,
    is25d: boolean,
  ): void {
    const count = Math.min(this.windSlots.length, windZones.length);
    if (count === 0) {
      this.windZoneContainer.visible = false;
      return;
    }

    let anyVisible = false;

    for (let i = 0; i < this.windSlots.length; i++) {
      const slot = this.windSlots[i] as WindZoneVisualSlot;
      const z = i < count ? windZones[i] : undefined;
      const sched = z ? this.schedPhaseOf(z, visualSimTime) : 'inactive';

      // Guardrail #1: hide completely when absent / scheduled-inactive / not yet deployed,
      // EXCEPT during the schedule telegraph window (subtle pulsing ghost before appearing)
      if (!z || sched === 'inactive' || sched === 'gone' || (!z.deployed && sched !== 'telegraph')) {
        slot.sciFiRoot.visible = false;
        slot.bpRoot.visible = false;
        continue;
      }

      anyVisible = true;
      const cxPx = z.x * PPM;
      const cyPx = z.y * PPM;
      const widthPx = Math.max(36, z.width * PPM);
      const heightPx = Math.max(28, z.height * PPM);
      const halfWPx = widthPx * 0.5;
      const halfHPx = heightPx * 0.5;
      const intensity = z.intensity;
      const isBlowing = intensity > 0.01;
      const fanScale = Math.min(1.0, Math.max(0.45, heightPx / 88));
      const baseFlowSpeedPx = 310 + z.accel * 10;

      if (is25d) {
        slot.bpRoot.visible = false;
        slot.sciFiRoot.visible = true;
        slot.sciFiRoot.position.set(cxPx, cyPx);
        slot.sciFiRoot.rotation = z.angle;

        // Guardrail #3: fixed upstream X-thickness nozzle, independent caps & aspect-correct fan
        slot.nozzleGroup.position.set(-halfWPx, 0);
        slot.nozzleGroup.alpha = isBlowing ? 0.72 + 0.28 * intensity : 0.48;
        slot.nozzleBar.width = WIND_NOZZLE_THICKNESS_PX;
        slot.nozzleBar.height = heightPx;
        slot.nozzleCapTop.position.set(0, -halfHPx);
        slot.nozzleCapBot.position.set(0, halfHPx);
        slot.nozzleFan.scale.set(fanScale);
        // Pure visualSimTime rotation (zero stateful delta accumulators)
        slot.nozzleFan.rotation = isBlowing ? visualSimTime * 12.0 : visualSimTime * 1.4;
        slot.nozzleFan.alpha = isBlowing ? 0.96 : 0.45;

        if (isBlowing) {
          slot.nozzleGlow.visible = true;
          slot.nozzleGlow.width = heightPx * 0.94;
          slot.nozzleGlow.height = 24;
          slot.nozzleGlow.alpha = (0.35 + 0.45 * intensity) * (0.9 + 0.1 * Math.sin(visualSimTime * 18));

          slot.corridorSprite.visible = true;
          slot.corridorSprite.width = widthPx;
          slot.corridorSprite.height = heightPx;
          slot.corridorSprite.alpha = (0.45 + 0.55 * intensity) * (0.94 + 0.06 * Math.sin(visualSimTime * 9 + i));

          const flowLen = Math.max(24, widthPx - 24);
          for (let s = 0; s < slot.streaks.length; s++) {
            const st = slot.streaks[s] as WindStreakSlot;
            const raw = (st.phase + (visualSimTime * baseFlowSpeedPx * st.speedMul) / flowLen) % 1;
            const cycle = raw < 0 ? raw + 1 : raw;
            const fade = Math.sin(cycle * Math.PI);
            st.sprite.visible = true;
            st.sprite.position.set(-halfWPx + 14 + cycle * flowLen, st.laneYNorm * heightPx);
            st.sprite.scale.set(st.scaleX * (0.7 + 0.4 * intensity), 0.75 + 0.25 * intensity);
            st.sprite.alpha = fade * (0.35 + 0.62 * intensity);
          }
        } else {
          slot.nozzleGlow.visible = false;
          slot.corridorSprite.visible = false;
          for (let s = 0; s < slot.streaks.length; s++) {
            const st = slot.streaks[s] as WindStreakSlot;
            st.sprite.visible = false;
          }
        }
      } else {
        slot.sciFiRoot.visible = false;
        slot.bpRoot.visible = true;
        slot.bpRoot.position.set(cxPx, cyPx);
        slot.bpRoot.rotation = z.angle;

        slot.bpNozzleGroup.position.set(-halfWPx, 0);
        slot.bpNozzleGroup.alpha = isBlowing ? 0.95 : 0.45;
        slot.bpNozzleBar.height = heightPx;
        slot.bpFan.scale.set(fanScale);
        slot.bpFan.rotation = isBlowing ? visualSimTime * 10.0 : visualSimTime * 1.2;

        if (isBlowing) {
          slot.bpTopEdge.visible = true;
          slot.bpTopEdge.position.set(0, -halfHPx);
          slot.bpTopEdge.width = widthPx;
          slot.bpTopEdge.tilePosition.x = visualSimTime * 110;
          slot.bpTopEdge.alpha = 0.4 + 0.52 * intensity;

          slot.bpBotEdge.visible = true;
          slot.bpBotEdge.position.set(0, halfHPx);
          slot.bpBotEdge.width = widthPx;
          slot.bpBotEdge.tilePosition.x = visualSimTime * 110;
          slot.bpBotEdge.alpha = 0.4 + 0.52 * intensity;

          slot.bpTailEdge.visible = true;
          slot.bpTailEdge.position.set(halfWPx, 0);
          slot.bpTailEdge.width = heightPx;
          slot.bpTailEdge.alpha = 0.25 + 0.45 * intensity;

          const arrowSpan = Math.max(24, widthPx - 36);
          const arrowScale = Math.min(0.85, Math.max(0.42, heightPx / 120));
          for (let a = 0; a < slot.bpArrows.length; a++) {
            const sp = slot.bpArrows[a] as Sprite;
            const raw = (a / slot.bpArrows.length + (visualSimTime * 220) / arrowSpan) % 1;
            const cycle = raw < 0 ? raw + 1 : raw;
            const fade = Math.sin(cycle * Math.PI);
            const laneY = ((a % 2 === 0 ? -0.22 : 0.22) * heightPx);
            sp.visible = true;
            sp.position.set(-halfWPx + 20 + cycle * arrowSpan, laneY);
            sp.scale.set(arrowScale);
            sp.alpha = fade * (0.35 + 0.6 * intensity);
          }
        } else {
          slot.bpTopEdge.visible = false;
          slot.bpBotEdge.visible = false;
          slot.bpTailEdge.visible = false;
          for (let a = 0; a < slot.bpArrows.length; a++) {
            const sp = slot.bpArrows[a] as Sprite;
            sp.visible = false;
          }
        }
      }

      // Schedule telegraph / pop-in modulation (whole slot ghosted; 1 when fully active)
      const schedAlpha = this.scheduleGhostAlpha(sched, z, visualSimTime);
      slot.sciFiRoot.alpha = slot.sciFiRoot.visible ? schedAlpha : 0;
      slot.bpRoot.alpha = slot.bpRoot.visible ? schedAlpha : 0;
    }

    this.windZoneContainer.visible = anyVisible;
  }

  private syncSawblades(
    sawblades: readonly SawbladeObstacle[],
    alpha: number,
    visualSimTime: number,
    is25d: boolean,
  ): void {
    const count = Math.min(this.sawSlots.length, sawblades.length);
    if (count === 0) {
      this.sawbladeContainer.visible = false;
      return;
    }

    let anyVisible = false;
    const pulse = 0.5 + 0.5 * Math.sin(visualSimTime * 16.0);

    for (let i = 0; i < this.sawSlots.length; i++) {
      const slot = this.sawSlots[i] as SawbladeVisualSlot;
      const saw = i < count ? sawblades[i] : undefined;

      // Guardrail #5: immediately hide inactive or shrunk pool slots — EXCEPT the schedule
      // telegraph window, which renders a subtle pulsing blade ghost at the mount point
      if (!saw || saw.state === 'inactive') {
        const sched = saw ? this.schedPhaseOf(saw, visualSimTime) : 'inactive';
        if (saw && sched === 'telegraph') {
          const ghost = this.scheduleGhostAlpha(sched, saw, visualSimTime);
          const radiusPx = Math.max(8, saw.radius * PPM);
          const ghostScale = radiusPx / SAW_REF_RADIUS;
          slot.sciFiRailRoot.visible = false;
          slot.bpRailRoot.visible = false;
          slot.bpBladeRoot.visible = false;
          slot.bpDeployRing.visible = false;
          slot.deployRing.visible = false;
          slot.sciFiBladeRoot.visible = is25d;
          slot.bpBladeRoot.visible = !is25d;
          if (is25d) {
            slot.sciFiBladeRoot.position.set(saw.originX * PPM, saw.originY * PPM);
            slot.shadowDisc.scale.set(ghostScale);
            slot.bladeDisc.scale.set(ghostScale);
            slot.bladeDisc.rotation = 0;
            slot.bladeDisc.alpha = ghost;
          } else {
            slot.bpBladeRoot.position.set(saw.originX * PPM, saw.originY * PPM);
            slot.bpBladeDisc.scale.set(ghostScale);
            slot.bpBladeDisc.rotation = 0;
            slot.bpBladeDisc.alpha = ghost;
          }
          anyVisible = true;
          continue;
        }
        slot.sciFiRailRoot.visible = false;
        slot.sciFiBladeRoot.visible = false;
        slot.bpRailRoot.visible = false;
        slot.bpBladeRoot.visible = false;
        continue;
      }

      anyVisible = true;
      const isDeploying = saw.state === 'deploying';
      const hasRail = saw.travel > 0.01 && Math.abs(saw.patrolSpeed) > 1e-4;
      const travelPx = hasRail ? saw.travel * PPM : 0;
      const railAngle = hasRail ? Math.atan2(saw.axisY, saw.axisX) : 0;
      const oxPx = saw.originX * PPM;
      const oyPx = saw.originY * PPM;

      // Smooth alpha interpolation for 0.25x Auto Slow-Mo and 60 FPS WebCodecs export
      const rx = (saw.prevX + (saw.x - saw.prevX) * alpha) * PPM;
      const ry = (saw.prevY + (saw.y - saw.prevY) * alpha) * PPM;
      const rot = saw.prevAngle + (saw.angle - saw.prevAngle) * alpha;

      const radiusPx = Math.max(8, saw.radius * PPM);
      const baseScale = radiusPx / SAW_REF_RADIUS;
      const deployScale = isDeploying ? 0.84 + 0.14 * pulse : 1.0;
      const discScale = baseScale * deployScale;

      if (is25d) {
        slot.bpRailRoot.visible = false;
        slot.bpBladeRoot.visible = false;

        if (hasRail) {
          slot.sciFiRailRoot.visible = true;
          slot.sciFiRailRoot.position.set(oxPx, oyPx);
          slot.sciFiRailRoot.rotation = railAngle;
          slot.sciFiRailRoot.alpha = isDeploying ? 0.65 + 0.25 * pulse : 1.0;
          // Guardrail #1: stretch middle rail segment only; end-caps stay unscaled at 0 and travelPx
          slot.railTrack.width = travelPx;
          slot.railCapStart.position.set(0, 0);
          slot.railCapEnd.position.set(travelPx, 0);
        } else {
          slot.sciFiRailRoot.visible = false;
        }

        slot.sciFiBladeRoot.visible = true;
        slot.sciFiBladeRoot.position.set(rx, ry);
        slot.shadowDisc.scale.set(discScale);
        slot.bladeDisc.scale.set(discScale);
        slot.bladeDisc.rotation = rot;
        slot.bladeDisc.alpha = isDeploying ? 0.72 + 0.24 * pulse : 1.0;

        if (isDeploying) {
          slot.deployRing.visible = true;
          slot.deployRing.scale.set(baseScale * (0.95 + 0.16 * pulse));
          slot.deployRing.alpha = 0.45 + 0.5 * pulse;
        } else {
          slot.deployRing.visible = false;
        }
      } else {
        slot.sciFiRailRoot.visible = false;
        slot.sciFiBladeRoot.visible = false;

        if (hasRail) {
          slot.bpRailRoot.visible = true;
          slot.bpRailRoot.position.set(oxPx, oyPx);
          slot.bpRailRoot.rotation = railAngle;
          slot.bpRailRoot.alpha = isDeploying ? 0.55 + 0.35 * pulse : 0.95;
          slot.bpRailTrack.width = travelPx;
          slot.bpCapStart.position.set(0, 0);
          slot.bpCapEnd.position.set(travelPx, 0);
        } else {
          slot.bpRailRoot.visible = false;
        }

        slot.bpBladeRoot.visible = true;
        slot.bpBladeRoot.position.set(rx, ry);
        slot.bpBladeDisc.scale.set(discScale);
        slot.bpBladeDisc.rotation = rot;
        slot.bpBladeDisc.alpha = isDeploying ? 0.68 + 0.28 * pulse : 1.0;

        if (isDeploying) {
          slot.bpDeployRing.visible = true;
          slot.bpDeployRing.scale.set(baseScale * (0.96 + 0.14 * pulse));
          slot.bpDeployRing.alpha = 0.5 + 0.45 * pulse;
        } else {
          slot.bpDeployRing.visible = false;
        }
      }
    }

    this.sawbladeContainer.visible = anyVisible;
  }

  private syncLaserSweeper(
    ls: SimulationView['hazards']['laserSweeper'],
    stageBeams: readonly LaserBeamObstacle[],
    visualSimTime: number,
    is25d: boolean,
  ): void {
    const ruleBeams = ls && ls.active && ls.phase !== 'idle' ? ls.beams : [];
    const totalCount = Math.min(this.laserSlots.length, ruleBeams.length + stageBeams.length);
    if (totalCount === 0) {
      this.laserContainer.visible = false;
      for (let i = 0; i < this.laserSlots.length; i++) {
        const slot = this.laserSlots[i];
        if (slot) slot.root.visible = false;
      }
      return;
    }

    this.laserContainer.visible = true;
    const rulePhase = ls?.phase ?? 'idle';
    const ruleProgress = ls?.phaseProgress ?? 0;
    const ruleIsDeflect = ls?.mode === 'deflect';
    const ruleDiamPx = Math.max(6, (ls?.beamHalfWidth ?? 0.16) * 2 * PPM);
    const fireShimmer = 0.92 + 0.08 * Math.sin(visualSimTime * 58);

    for (let i = 0; i < this.laserSlots.length; i++) {
      const slot = this.laserSlots[i] as LaserBeamVisualSlot;
      if (i >= totalCount) {
        slot.root.visible = false;
        continue;
      }

      const isRuleBeam = i < ruleBeams.length;
      let ox: number;
      let oy: number;
      let ex: number;
      let ey: number;
      let angle: number;
      let phase: 'idle' | 'charging' | 'firing';
      let phaseProgress: number;
      let isDeflect: boolean;
      let beamDiamPx: number;

      if (isRuleBeam) {
        const b = ruleBeams[i];
        if (!b) {
          slot.root.visible = false;
          continue;
        }
        ox = b.originX * PPM;
        oy = b.originY * PPM;
        ex = b.endX * PPM;
        ey = b.endY * PPM;
        angle = b.angle;
        phase = rulePhase;
        phaseProgress = ruleProgress;
        isDeflect = ruleIsDeflect;
        beamDiamPx = ruleDiamPx;
      } else {
        const sb = stageBeams[i - ruleBeams.length];
        if (!sb) {
          slot.root.visible = false;
          continue;
        }
        const sbSched = this.schedPhaseOf(sb, visualSimTime);
        if (sbSched === 'inactive' || sbSched === 'gone') {
          slot.root.visible = false;
          continue;
        }
        ox = sb.originX * PPM;
        oy = sb.originY * PPM;
        ex = sb.endX * PPM;
        ey = sb.endY * PPM;
        angle = sb.currentAngle;
        phase = sb.phase;
        phaseProgress = sb.phase === 'charging' ? 0.65 : sb.phase === 'firing' ? 1 : 0.15;
        isDeflect = false;
        beamDiamPx = 12;
      }

      const isFiring = phase === 'firing';
      const isIdle = phase === 'idle';
      const primaryColor = isDeflect ? THEME.amber : 0xef4444;
      const secondaryColor = isDeflect ? 0xfde047 : 0xf97316;
      const chargePulse = 0.5 + 0.5 * Math.sin(visualSimTime * (12 + phaseProgress * 22));
      const lenPx = Math.max(4, Math.hypot(ex - ox, ey - oy));

      slot.root.visible = true;
      slot.root.alpha = this.scheduleGhostAlpha(
        this.schedPhaseOf(isRuleBeam ? undefined : stageBeams[i - ruleBeams.length], visualSimTime),
        isRuleBeam ? undefined : stageBeams[i - ruleBeams.length],
        visualSimTime,
      );

      if (is25d) {
        slot.sciFiRoot.visible = true;
        slot.bpRoot.visible = false;

        slot.turret.position.set(ox, oy);
        slot.turret.rotation = angle;
        slot.lensGlow.tint = isFiring ? 0xffffff : primaryColor;
        slot.lensGlow.scale.set(
          isFiring ? 2.1 * fireShimmer : isIdle ? 0.55 : 0.8 + phaseProgress * 1.1 + chargePulse * 0.35,
        );
        slot.lensGlow.alpha = isFiring ? 0.95 : isIdle ? 0.35 : 0.45 + 0.5 * chargePulse;

        if (!isFiring) {
          slot.sightline.visible = !isIdle;
          if (!isIdle) {
            slot.sightline.position.set(ox, oy);
            slot.sightline.rotation = angle;
            slot.sightline.width = lenPx;
            slot.sightline.height = 5 + phaseProgress * 7;
            slot.sightline.tint = primaryColor;
            slot.sightline.alpha = 0.28 + phaseProgress * 0.42 + chargePulse * 0.25;
          }

          slot.beamOuter.visible = false;
          slot.beamMid.visible = false;
          slot.beamCore.visible = false;

          slot.scorchFlare.visible = !isIdle;
          if (!isIdle) {
            slot.scorchFlare.position.set(ex, ey);
            slot.scorchFlare.tint = primaryColor;
            slot.scorchFlare.scale.set(0.65 + chargePulse * 0.55);
            slot.scorchFlare.alpha = 0.45 + 0.45 * chargePulse;
          }
        } else {
          slot.sightline.visible = false;

          slot.beamOuter.visible = true;
          slot.beamOuter.position.set(ox, oy);
          slot.beamOuter.rotation = angle;
          slot.beamOuter.width = lenPx;
          slot.beamOuter.height = beamDiamPx * 3.1 * fireShimmer;
          slot.beamOuter.tint = primaryColor;
          slot.beamOuter.alpha = 0.68;

          slot.beamMid.visible = true;
          slot.beamMid.position.set(ox, oy);
          slot.beamMid.rotation = angle;
          slot.beamMid.width = lenPx;
          slot.beamMid.height = beamDiamPx * 1.55 * fireShimmer;
          slot.beamMid.tint = secondaryColor;
          slot.beamMid.alpha = 0.86;

          slot.beamCore.visible = true;
          slot.beamCore.position.set(ox, oy);
          slot.beamCore.rotation = angle;
          slot.beamCore.width = lenPx;
          slot.beamCore.height = Math.max(3.5, beamDiamPx * 0.52);
          slot.beamCore.tint = 0xffffff;
          slot.beamCore.alpha = 0.98;

          slot.scorchFlare.visible = true;
          slot.scorchFlare.position.set(ex, ey);
          slot.scorchFlare.tint = secondaryColor;
          slot.scorchFlare.scale.set(2.2 + 0.6 * Math.sin(visualSimTime * 42 + i));
          slot.scorchFlare.alpha = 0.94;
        }
      } else {
        slot.sciFiRoot.visible = false;
        slot.bpRoot.visible = true;

        slot.bpEmitter.position.set(ox, oy);
        slot.bpEmitter.rotation = angle;
        slot.bpEmitter.tint = primaryColor;

        if (!isFiring) {
          slot.bpSightline.visible = !isIdle;
          if (!isIdle) {
            slot.bpSightline.position.set(ox, oy);
            slot.bpSightline.rotation = angle;
            slot.bpSightline.width = lenPx;
            slot.bpSightline.height = 3.5;
            slot.bpSightline.tilePosition.x = visualSimTime * 90;
            slot.bpSightline.tint = primaryColor;
            slot.bpSightline.alpha = 0.45 + 0.5 * chargePulse;
          }

          slot.bpBeam.visible = false;
          slot.bpCore.visible = false;
          slot.bpScorchRing.visible = !isIdle;
          if (!isIdle) {
            slot.bpScorchRing.position.set(ex, ey);
            slot.bpScorchRing.tint = primaryColor;
            slot.bpScorchRing.scale.set(0.55 + 0.25 * chargePulse);
            slot.bpScorchRing.alpha = 0.65;
          }
        } else {
          slot.bpSightline.visible = false;

          slot.bpBeam.visible = true;
          slot.bpBeam.position.set(ox, oy);
          slot.bpBeam.rotation = angle;
          slot.bpBeam.width = lenPx;
          slot.bpBeam.height = Math.max(5, beamDiamPx);
          slot.bpBeam.tint = primaryColor;
          slot.bpBeam.alpha = 0.92;

          slot.bpCore.visible = true;
          slot.bpCore.position.set(ox, oy);
          slot.bpCore.rotation = angle;
          slot.bpCore.width = lenPx;
          slot.bpCore.height = Math.max(2, beamDiamPx * 0.34);
          slot.bpCore.tint = 0xffffff;
          slot.bpCore.alpha = 0.98;

          slot.bpScorchRing.visible = true;
          slot.bpScorchRing.position.set(ex, ey);
          slot.bpScorchRing.tint = primaryColor;
          slot.bpScorchRing.scale.set(1.0 + 0.22 * Math.sin(visualSimTime * 36));
          slot.bpScorchRing.alpha = 0.95;
        }
      }
    }
  }

  private syncStageBlackHoles(
    holes: readonly BlackHoleObstacle[],
    visualSimTime: number,
    is25d: boolean,
  ): void {
    const count = Math.min(this.stageBlackHoleSlots.length, holes.length);
    if (count === 0) {
      this.stageBlackHoleContainer.visible = false;
      for (let i = 0; i < this.stageBlackHoleSlots.length; i++) {
        const s = this.stageBlackHoleSlots[i];
        if (s) s.root.visible = false;
      }
      return;
    }

    this.stageBlackHoleContainer.visible = true;
    for (let i = 0; i < this.stageBlackHoleSlots.length; i++) {
      const slot = this.stageBlackHoleSlots[i] as StageBlackHoleVisualSlot;
      const bh = i < count ? holes[i] : undefined;
      if (!bh) {
        slot.root.visible = false;
        continue;
      }
      const bhSched = this.schedPhaseOf(bh, visualSimTime);
      if (bhSched === 'inactive' || bhSched === 'gone') {
        slot.root.visible = false;
        continue;
      }

      slot.root.visible = true;
      slot.root.alpha = this.scheduleGhostAlpha(bhSched, bh, visualSimTime);
      slot.root.position.set(bh.centerX * PPM, bh.centerY * PPM);
      const intensity = bh.active ? Math.max(0.3, bh.intensity) : 0.28;
      const pullPx = Math.max(24, bh.pullRadius * PPM);
      const corePx = Math.max(8, bh.killRadius * PPM);
      const pulse = 0.5 + 0.5 * Math.sin(visualSimTime * 5.8 + i);

      if (is25d) {
        slot.sciFiRoot.visible = true;
        slot.bpRoot.visible = false;

        slot.haloSprite.scale.set(pullPx / BH_UNIT_RADIUS);
        slot.haloSprite.tint = 0xf43f5e;
        slot.haloSprite.alpha = (0.55 + 0.2 * pulse) * intensity;

        slot.outerG.scale.set(Math.max(corePx * 1.85, pullPx * 0.62) / BH_UNIT_RADIUS);
        slot.outerG.rotation = visualSimTime * 1.35 + i;
        slot.outerG.tint = 0xe11d48;
        slot.outerG.alpha = (0.65 + 0.2 * pulse) * intensity;

        slot.innerG.scale.set(Math.max(corePx * 2.1, pullPx * 0.34) / BH_UNIT_RADIUS);
        slot.innerG.rotation = -visualSimTime * 2.8 + i;
        slot.innerG.tint = THEME.lava;
        slot.innerG.alpha = (0.75 + 0.2 * pulse) * intensity;

        slot.coreG.scale.set(corePx / BH_UNIT_RADIUS);
        slot.coreG.alpha = Math.max(0.55, intensity);

        slot.rimG.scale.set((corePx * (1 + pulse * 0.08)) / BH_UNIT_RADIUS);
        slot.rimG.tint = THEME.lava;
        slot.rimG.alpha = (0.78 + 0.22 * pulse) * intensity;
      } else {
        slot.sciFiRoot.visible = false;
        slot.bpRoot.visible = true;

        slot.bpPullG.scale.set(pullPx / BH_UNIT_RADIUS);
        slot.bpPullG.rotation = visualSimTime * 0.2;
        slot.bpPullG.tint = THEME.crimson;
        slot.bpPullG.alpha = 0.72 * intensity;

        slot.bpCoreFillG.scale.set(corePx / BH_UNIT_RADIUS);
        slot.bpCoreFillG.alpha = Math.max(0.5, intensity);

        slot.bpCoreStrokeG.scale.set(corePx / BH_UNIT_RADIUS);
        slot.bpCoreStrokeG.tint = THEME.lava;
        slot.bpCoreStrokeG.alpha = 0.95 * intensity;
      }
    }
  }

  private syncStageLavaZones(
    zones: readonly LavaZoneObstacle[],
    visualSimTime: number,
    is25d: boolean,
  ): void {
    const count = Math.min(this.lavaZoneSlots.length, zones.length);
    if (count === 0) {
      this.lavaZoneContainer.visible = false;
      for (let i = 0; i < this.lavaZoneSlots.length; i++) {
        const s = this.lavaZoneSlots[i];
        if (s) {
          s.sciFiRoot.visible = false;
          s.bpRoot.visible = false;
        }
      }
      return;
    }

    this.lavaZoneContainer.visible = true;
    for (let i = 0; i < this.lavaZoneSlots.length; i++) {
      const slot = this.lavaZoneSlots[i] as StageLavaZoneVisualSlot;
      const z = i < count ? zones[i] : undefined;
      if (!z) {
        slot.sciFiRoot.visible = false;
        slot.bpRoot.visible = false;
        continue;
      }
      const zSched = this.schedPhaseOf(z, visualSimTime);
      if (zSched === 'inactive' || zSched === 'gone') {
        slot.sciFiRoot.visible = false;
        slot.bpRoot.visible = false;
        continue;
      }

      const cxPx = ((z.curMinX + z.curMaxX) * 0.5) * PPM;
      const cyPx = ((z.curMinY + z.curMaxY) * 0.5) * PPM;
      const wPx = Math.max(16, (z.curMaxX - z.curMinX) * PPM);
      const hPx = Math.max(16, (z.curMaxY - z.curMinY) * PPM);
      const halfW = wPx * 0.5;
      const halfH = hPx * 0.5;
      const pulse = 0.5 + 0.5 * Math.sin(visualSimTime * 5.2 + i);
      const baseAlpha =
        (z.active ? 1.0 : 0.34) * this.scheduleGhostAlpha(zSched, z, visualSimTime);
      const isRisingUp = z.mode === 'rising' && z.direction === 'up';
      const isRisingRight = z.mode === 'rising' && z.direction === 'right';
      // The magma shader insets its visible crest by WAVE_MARGIN_PX from the quad's advancing
      // edge, so the quad must extend that far past the lethal AABB edge for the rendered
      // surface to coincide with the collider (instead of floating ~0.7 m inside it).
      const crestRight = z.direction === 'right';

      if (is25d) {
        slot.sciFiRoot.visible = true;
        slot.bpRoot.visible = false;
        slot.sciFiRoot.position.set(cxPx, cyPx);
        slot.sciFiRoot.alpha = baseAlpha;

        slot.glowHalo.width = wPx + 28;
        slot.glowHalo.height = hPx + 28;
        slot.glowHalo.alpha = 0.26 + 0.14 * pulse;

        const magmaMesh = this.lzMagmaMeshes[i];
        const magmaUniforms = this.lzMagmaUniforms[i];
        if (magmaMesh && magmaUniforms) {
          // Classic GLSL fBm magma surface (same procedural look as the Rising Lava rule);
          // crest band leads along the zone's advancing edge (top for 'up', right for 'right').
          // Extend the quad by WAVE_MARGIN_PX past that edge so the shader's surface inset
          // lands exactly on the lethal AABB boundary.
          slot.magmaTile.visible = false;
          magmaMesh.visible = true;
          if (crestRight) {
            magmaMesh.position.set(-halfW, -halfH);
            magmaMesh.scale.set(wPx + WAVE_MARGIN_PX, hPx);
          } else {
            magmaMesh.position.set(-halfW, -halfH - WAVE_MARGIN_PX);
            magmaMesh.scale.set(wPx, hPx + WAVE_MARGIN_PX);
          }
          const u = magmaUniforms.uniforms as unknown as LavaUniformValues;
          u.uTime = visualSimTime;
          u.uStage = z.mode === 'rising' ? 1.5 : 1.0;
          u.uDirection = crestRight ? 1 : 0;
          u.uOrigin[0] = cxPx + magmaMesh.position.x;
          u.uOrigin[1] = cyPx + magmaMesh.position.y;
          u.uSize[0] = magmaMesh.scale.x;
          u.uSize[1] = magmaMesh.scale.y;
        } else {
          // Shader fallback: tileable baked magma crust texture
          slot.magmaTile.visible = true;
          slot.magmaTile.width = wPx;
          slot.magmaTile.height = hPx;
          slot.magmaTile.tilePosition.x = visualSimTime * 14 + i * 24;
          slot.magmaTile.tilePosition.y = -visualSimTime * 22;
          slot.magmaTile.alpha = 0.88;
        }

        slot.topRim.position.set(0, -halfH);
        slot.topRim.width = wPx;
        slot.topRim.height = isRisingUp ? 5 : 3;
        slot.topRim.tint = isRisingUp ? 0xfef08a : THEME.lava;
        slot.topRim.alpha = isRisingUp ? 0.96 : 0.72;

        slot.botRim.position.set(0, halfH);
        slot.botRim.width = wPx;
        slot.botRim.height = 3;
        slot.botRim.tint = THEME.lava;
        slot.botRim.alpha = 0.65;

        slot.leftRim.position.set(-halfW, 0);
        slot.leftRim.width = 3;
        slot.leftRim.height = hPx;
        slot.leftRim.tint = THEME.lava;
        slot.leftRim.alpha = 0.65;

        slot.rightRim.position.set(halfW, 0);
        slot.rightRim.width = isRisingRight ? 5 : 3;
        slot.rightRim.height = hPx;
        slot.rightRim.tint = isRisingRight ? 0xfef08a : THEME.lava;
        slot.rightRim.alpha = isRisingRight ? 0.96 : 0.72;
      } else {
        slot.sciFiRoot.visible = false;
        slot.bpRoot.visible = true;
        slot.bpRoot.position.set(cxPx, cyPx);
        slot.bpRoot.alpha = baseAlpha;

        slot.bpFill.width = wPx;
        slot.bpFill.height = hPx;

        slot.bpTop.position.set(0, -halfH);
        slot.bpTop.width = wPx;
        slot.bpTop.tint = isRisingUp ? 0xfef08a : THEME.lava;
        slot.bpTop.tilePosition.x = visualSimTime * 55;

        slot.bpBot.position.set(0, halfH);
        slot.bpBot.width = wPx;
        slot.bpBot.tint = THEME.lava;

        slot.bpLeft.position.set(-halfW, 0);
        slot.bpLeft.width = hPx;
        slot.bpLeft.tint = THEME.lava;

        slot.bpRight.position.set(halfW, 0);
        slot.bpRight.width = hPx;
        slot.bpRight.tint = isRisingRight ? 0xfef08a : THEME.lava;
        slot.bpRight.tilePosition.x = visualSimTime * 55;
      }
    }
  }

  private syncStageGates(
    gates: readonly SuddenDeathGateObstacle[],
    visualSimTime: number,
    is25d: boolean,
  ): void {
    const count = Math.min(this.stageGateSlots.length, gates.length);
    if (count === 0) {
      this.stageGateContainer.visible = false;
      for (let i = 0; i < this.stageGateSlots.length; i++) {
        const s = this.stageGateSlots[i];
        if (s) s.root.visible = false;
      }
      return;
    }

    this.stageGateContainer.visible = true;
    for (let i = 0; i < this.stageGateSlots.length; i++) {
      const slot = this.stageGateSlots[i] as StageGateVisualSlot;
      const g = i < count ? gates[i] : undefined;
      if (!g) {
        slot.root.visible = false;
        continue;
      }
      const gSched = this.schedPhaseOf(g, visualSimTime);
      if (gSched === 'inactive' || gSched === 'gone') {
        slot.root.visible = false;
        continue;
      }

      slot.root.visible = true;
      slot.root.alpha = this.scheduleGhostAlpha(gSched, g, visualSimTime);
      slot.root.position.set(g.x * PPM, g.y * PPM);
      slot.root.rotation = g.angle;

      const spanPx = Math.max(32, g.width * PPM);
      const thickPx = Math.max(14, g.height * PPM);
      const halfSpan = spanPx * 0.5;
      const jawLenPx = Math.max(0, halfSpan * g.progress);
      const hasJaws = jawLenPx > 2;
      const pulse = 0.5 + 0.5 * Math.sin(visualSimTime * (g.active ? 12 : 4));

      if (is25d) {
        slot.sciFiRoot.visible = true;
        slot.bpRoot.visible = false;

        slot.postLeft.position.set(-halfSpan, 0);
        slot.postRight.position.set(halfSpan, 0);

        slot.thresholdLine.width = spanPx;
        slot.thresholdLine.tilePosition.x = visualSimTime * 45;
        slot.thresholdLine.alpha = g.progress >= 0.99 ? 0.15 : 0.35 + 0.35 * pulse;

        if (hasJaws) {
          const leftCx = -halfSpan + jawLenPx * 0.5;
          const rightCx = halfSpan - jawLenPx * 0.5;

          slot.leftJawFill.visible = true;
          slot.leftJawFill.position.set(leftCx, 0);
          slot.leftJawFill.width = jawLenPx;
          slot.leftJawFill.height = thickPx;

          slot.leftJawStripe.visible = true;
          slot.leftJawStripe.position.set(leftCx, 0);
          slot.leftJawStripe.width = Math.max(4, jawLenPx - 6);
          slot.leftJawStripe.height = Math.max(6, thickPx - 6);

          slot.leftJawTeeth.visible = true;
          slot.leftJawTeeth.position.set(-halfSpan + jawLenPx - 2, 0);
          slot.leftJawTeeth.width = 4;
          slot.leftJawTeeth.height = thickPx;

          slot.rightJawFill.visible = true;
          slot.rightJawFill.position.set(rightCx, 0);
          slot.rightJawFill.width = jawLenPx;
          slot.rightJawFill.height = thickPx;

          slot.rightJawStripe.visible = true;
          slot.rightJawStripe.position.set(rightCx, 0);
          slot.rightJawStripe.width = Math.max(4, jawLenPx - 6);
          slot.rightJawStripe.height = Math.max(6, thickPx - 6);

          slot.rightJawTeeth.visible = true;
          slot.rightJawTeeth.position.set(halfSpan - jawLenPx + 2, 0);
          slot.rightJawTeeth.width = 4;
          slot.rightJawTeeth.height = thickPx;
        } else {
          slot.leftJawFill.visible = false;
          slot.leftJawStripe.visible = false;
          slot.leftJawTeeth.visible = false;
          slot.rightJawFill.visible = false;
          slot.rightJawStripe.visible = false;
          slot.rightJawTeeth.visible = false;
        }
      } else {
        slot.sciFiRoot.visible = false;
        slot.bpRoot.visible = true;

        slot.bpThreshold.width = spanPx;
        slot.bpThreshold.tilePosition.x = visualSimTime * 45;
        slot.bpThreshold.alpha = 0.4 + 0.35 * pulse;

        if (hasJaws) {
          const leftCx = -halfSpan + jawLenPx * 0.5;
          const rightCx = halfSpan - jawLenPx * 0.5;

          slot.bpLeftJaw.visible = true;
          slot.bpLeftJaw.position.set(leftCx, 0);
          slot.bpLeftJaw.width = jawLenPx;
          slot.bpLeftJaw.height = thickPx;

          slot.bpLeftEdge.visible = true;
          slot.bpLeftEdge.position.set(-halfSpan + jawLenPx, 0);
          slot.bpLeftEdge.width = 3.5;
          slot.bpLeftEdge.height = thickPx;

          slot.bpRightJaw.visible = true;
          slot.bpRightJaw.position.set(rightCx, 0);
          slot.bpRightJaw.width = jawLenPx;
          slot.bpRightJaw.height = thickPx;

          slot.bpRightEdge.visible = true;
          slot.bpRightEdge.position.set(halfSpan - jawLenPx, 0);
          slot.bpRightEdge.width = 3.5;
          slot.bpRightEdge.height = thickPx;
        } else {
          slot.bpLeftJaw.visible = false;
          slot.bpLeftEdge.visible = false;
          slot.bpRightJaw.visible = false;
          slot.bpRightEdge.visible = false;
        }
      }
    }
  }

  private syncBlueprintLava(
    dir: LavaDirection,
    frontPx: number,
    leftPx: number,
    rightPx: number,
    topPx: number,
    bottomPx: number,
    visualSimTime: number,
  ): void {
    if (!this.bpLavaFill || !this.bpLavaGlow || !this.bpLavaFrontLine) {
      this.bpLavaContainer.visible = false;
      return;
    }
    this.bpLavaContainer.visible = true;
    const widthPx = Math.max(10, rightPx - leftPx);
    const heightPx = Math.max(10, bottomPx - topPx);
    const padPx = 6 * PPM;
    const pulse = 0.52 + 0.16 * Math.sin(visualSimTime * 5.2);

    if (dir === 'bottom') {
      const h = Math.max(8, bottomPx + padPx - frontPx);
      this.bpLavaFill.position.set(leftPx, frontPx);
      this.bpLavaFill.width = widthPx;
      this.bpLavaFill.height = h;

      this.bpLavaGlow.rotation = 0;
      this.bpLavaGlow.position.set(leftPx, frontPx);
      this.bpLavaGlow.width = widthPx;
      this.bpLavaGlow.height = 36;
      this.bpLavaGlow.alpha = pulse;

      this.bpLavaFrontLine.rotation = 0;
      this.bpLavaFrontLine.position.set(leftPx, frontPx);
      this.bpLavaFrontLine.width = widthPx;
      this.bpLavaFrontLine.tilePosition.x = visualSimTime * 65;
    } else if (dir === 'top') {
      const y0 = topPx - padPx;
      const h = Math.max(8, frontPx - y0);
      this.bpLavaFill.position.set(leftPx, y0);
      this.bpLavaFill.width = widthPx;
      this.bpLavaFill.height = h;

      this.bpLavaGlow.rotation = 0;
      this.bpLavaGlow.position.set(leftPx, frontPx);
      this.bpLavaGlow.width = widthPx;
      this.bpLavaGlow.height = 36;
      this.bpLavaGlow.alpha = pulse;

      this.bpLavaFrontLine.rotation = 0;
      this.bpLavaFrontLine.position.set(leftPx, frontPx);
      this.bpLavaFrontLine.width = widthPx;
      this.bpLavaFrontLine.tilePosition.x = -visualSimTime * 65;
    } else if (dir === 'left') {
      const x0 = leftPx - padPx;
      const w = Math.max(8, frontPx - x0);
      this.bpLavaFill.position.set(x0, topPx);
      this.bpLavaFill.width = w;
      this.bpLavaFill.height = heightPx;

      this.bpLavaGlow.rotation = Math.PI * 0.5;
      this.bpLavaGlow.position.set(frontPx, topPx);
      this.bpLavaGlow.width = heightPx;
      this.bpLavaGlow.height = 36;
      this.bpLavaGlow.alpha = pulse;

      this.bpLavaFrontLine.rotation = Math.PI * 0.5;
      this.bpLavaFrontLine.position.set(frontPx, topPx);
      this.bpLavaFrontLine.width = heightPx;
      this.bpLavaFrontLine.tilePosition.x = visualSimTime * 65;
    } else {
      // 'right'
      const w = Math.max(8, rightPx + padPx - frontPx);
      this.bpLavaFill.position.set(frontPx, topPx);
      this.bpLavaFill.width = w;
      this.bpLavaFill.height = heightPx;

      this.bpLavaGlow.rotation = Math.PI * 0.5;
      this.bpLavaGlow.position.set(frontPx, topPx);
      this.bpLavaGlow.width = heightPx;
      this.bpLavaGlow.height = 36;
      this.bpLavaGlow.alpha = pulse;

      this.bpLavaFrontLine.rotation = Math.PI * 0.5;
      this.bpLavaFrontLine.position.set(frontPx, topPx);
      this.bpLavaFrontLine.width = heightPx;
      this.bpLavaFrontLine.tilePosition.x = -visualSimTime * 65;
    }
  }

  /**
   * Guardrail #2: Synchronizes up to `MAX_CLOSING_WALLS = 8` armored bulkhead assemblies using
   * canonical local `(depthPx, spanPx)` mapping (`+X` = inward advance), non-stretching hydraulic
   * drive struts spanning `travelPx`, leading caution strip, and optional crimson spiked teeth.
   */
  private syncClosingWalls(
    walls: readonly ClosingWallObstacle[],
    alpha: number,
    visualSimTime: number,
    is25d: boolean,
  ): void {
    if (walls.length === 0 || this.closingWallSlots.length === 0) {
      this.closingWallContainer.visible = false;
      for (let i = 0; i < this.closingWallSlots.length; i++) {
        const slot = this.closingWallSlots[i] as ClosingWallVisualSlot;
        slot.sciFiRoot.visible = false;
        slot.bpRoot.visible = false;
      }
      return;
    }

    let anyVisible = false;
    const count = Math.min(walls.length, this.closingWallSlots.length);

    for (let i = 0; i < this.closingWallSlots.length; i++) {
      const slot = this.closingWallSlots[i] as ClosingWallVisualSlot;
      const w = i < count ? walls[i] : undefined;
      // Schedule-inactive parks state='inactive'; the closing wall's own 'warning' state
      // (pre-onset window) already provides its deployment telegraph, so plain hiding suffices
      if (!w || w.state === 'inactive') {
        slot.sciFiRoot.visible = false;
        slot.bpRoot.visible = false;
        continue;
      }

      anyVisible = true;
      // Guardrail #2: explicit canonical local (depthPx, spanPx) mapping for 0°/90°/180°/-90° walls
      const isHorizAdvance = Math.abs(w.axisX) > 0.5;
      const depthPx = Math.max(8, (isHorizAdvance ? w.width : w.height) * PPM);
      const spanPx = Math.max(16, (isHorizAdvance ? w.height : w.width) * PPM);
      const halfDepth = depthPx * 0.5;
      const halfSpan = spanPx * 0.5;
      const rot = Math.atan2(w.axisY, w.axisX);

      const wx = (w.prevX + (w.x - w.prevX) * alpha) * PPM;
      const wy = (w.prevY + (w.y - w.prevY) * alpha) * PPM;
      const travelPx = Math.max(0, (w.prevTravel + (w.travel - w.prevTravel) * alpha) * PPM);

      const isWarning = w.state === 'warning';
      const isClosing = w.state === 'closing';
      const pulse = 0.5 + 0.5 * Math.sin(visualSimTime * (isWarning ? 14 : isClosing ? 8 : 3.5));
      const accentColor = w.lethalOnTouch ? 0xe11d48 : isWarning ? THEME.amber : 0xf43f5e;

      if (is25d) {
        slot.sciFiRoot.visible = true;
        slot.bpRoot.visible = false;
        slot.sciFiRoot.position.set(wx, wy);
        slot.sciFiRoot.rotation = rot;

        // Trailing non-stretching hydraulic drive struts behind -halfDepth
        const showStruts = travelPx > 2;
        const singleStrut = spanPx < 160;
        for (let s = 0; s < slot.struts.length; s++) {
          const st = slot.struts[s] as ClosingWallStrutSlot;
          if (!showStruts || (singleStrut && s !== 1)) {
            st.rod.visible = false;
            st.collar.visible = false;
            st.anchor.visible = false;
            continue;
          }
          const yNorm = s === 0 ? -0.3 : s === 1 ? 0 : 0.3;
          const sy = yNorm * spanPx;
          st.rod.visible = true;
          st.rod.position.set(-halfDepth, sy);
          st.rod.width = travelPx;
          st.rod.height = 18;
          st.collar.visible = true;
          st.collar.position.set(-halfDepth, sy);
          st.anchor.visible = true;
          st.anchor.position.set(-halfDepth - travelPx, sy);
        }

        // Drop shadow + tiled armored gunmetal slab
        slot.slabShadow.position.set(6, 6);
        slot.slabShadow.width = depthPx + 6;
        slot.slabShadow.height = spanPx + 6;

        slot.slabTile.position.set(0, 0);
        slot.slabTile.width = depthPx;
        slot.slabTile.height = spanPx;

        slot.slabBackTrim.position.set(-halfDepth + 2, 0);
        slot.slabBackTrim.width = 4;
        slot.slabBackTrim.height = spanPx;

        // Leading yellow/black hazard caution strip anchored right inside +halfDepth
        const stripW = Math.min(16, depthPx * 0.4);
        slot.cautionStrip.position.set(halfDepth - stripW * 0.5, 0);
        slot.cautionStrip.width = stripW;
        slot.cautionStrip.height = spanPx;
        slot.cautionStrip.tilePosition.y = isClosing ? visualSimTime * 28 : 0;
        slot.cautionStrip.alpha = isWarning ? 0.55 + 0.45 * pulse : 0.94;

        slot.slabFrontTrim.position.set(halfDepth - 1.5, 0);
        slot.slabFrontTrim.width = 3.5;
        slot.slabFrontTrim.height = spanPx;
        slot.slabFrontTrim.tint = accentColor;

        // Leading additive glow edge
        slot.leadGlow.position.set(halfDepth + 4, 0);
        slot.leadGlow.width = spanPx;
        slot.leadGlow.height = w.lethalOnTouch ? 26 + 8 * pulse : 18 + 6 * pulse;
        slot.leadGlow.tint = accentColor;
        slot.leadGlow.alpha = isWarning
          ? 0.35 + 0.45 * pulse
          : w.lethalOnTouch
            ? 0.65 + 0.25 * pulse
            : 0.42 + 0.22 * pulse;

        // Optional energized crimson saw-tooth spiked trim strictly at +halfDepth
        if (w.lethalOnTouch) {
          slot.spikeTrim.visible = true;
          slot.spikeTrim.position.set(halfDepth + 9, 0);
          slot.spikeTrim.width = 18;
          slot.spikeTrim.height = spanPx;
          slot.spikeTrim.tilePosition.y = isClosing ? visualSimTime * 18 : 0;
          slot.spikeTrim.alpha = isWarning ? 0.55 + 0.45 * pulse : 0.98;
        } else {
          slot.spikeTrim.visible = false;
        }
      } else {
        slot.sciFiRoot.visible = false;
        slot.bpRoot.visible = true;
        slot.bpRoot.position.set(wx, wy);
        slot.bpRoot.rotation = rot;

        slot.bpHatch.position.set(0, 0);
        slot.bpHatch.width = depthPx;
        slot.bpHatch.height = spanPx;
        slot.bpHatch.tint = accentColor;
        slot.bpHatch.alpha = isWarning ? 0.16 + 0.16 * pulse : 0.28;

        slot.bpTopBorder.position.set(0, -halfSpan);
        slot.bpTopBorder.width = depthPx;
        slot.bpTopBorder.height = 2;
        slot.bpTopBorder.tint = accentColor;

        slot.bpBotBorder.position.set(0, halfSpan);
        slot.bpBotBorder.width = depthPx;
        slot.bpBotBorder.height = 2;
        slot.bpBotBorder.tint = accentColor;

        slot.bpBackBorder.position.set(-halfDepth, 0);
        slot.bpBackBorder.width = 2;
        slot.bpBackBorder.height = spanPx;
        slot.bpBackBorder.tint = accentColor;

        slot.bpLeadEdge.position.set(halfDepth, 0);
        slot.bpLeadEdge.width = w.lethalOnTouch ? 4.5 : 3.5;
        slot.bpLeadEdge.height = spanPx;
        slot.bpLeadEdge.tint = accentColor;
        slot.bpLeadEdge.alpha = isWarning ? 0.5 + 0.5 * pulse : 0.98;

        if (w.lethalOnTouch) {
          slot.bpSpikes.visible = true;
          slot.bpSpikes.position.set(halfDepth + 8, 0);
          slot.bpSpikes.width = 16;
          slot.bpSpikes.height = spanPx;
          slot.bpSpikes.alpha = isWarning ? 0.55 + 0.45 * pulse : 0.92;
        } else {
          slot.bpSpikes.visible = false;
        }

        const arrowOffsetX = Math.max(0, halfDepth - 22) + (isClosing ? ((visualSimTime * 22) % 10) : 0);
        for (let a = 0; a < slot.bpArrows.length; a++) {
          const arrow = slot.bpArrows[a] as Sprite;
          const yNorm = a === 0 ? -0.28 : a === 1 ? 0 : 0.28;
          arrow.visible = true;
          arrow.position.set(arrowOffsetX, yNorm * spanPx);
          arrow.tint = accentColor;
          arrow.alpha = isWarning ? 0.4 + 0.55 * pulse : 0.85;
          arrow.scale.set(0.75);
        }
      }
    }

    this.closingWallContainer.visible = anyVisible;
  }

  private nextVisualRand(): number {
    this.visualSeed = (Math.imul(this.visualSeed, 1664525) + 1013904223) >>> 0;
    return this.visualSeed / 4294967296;
  }
}
