import {
  Container,
  Graphics,
  Mesh,
  MeshGeometry,
  Rectangle,
  Shader,
  Sprite,
  UniformGroup,
  type Renderer,
  type Texture,
} from 'pixi.js';
import { FIXED_DT, PIXELS_PER_METER } from '../engine/constants';
import type { SimulationView, VisualThemeId } from '../engine/types';
import { THEME } from './theme';

const PPM = PIXELS_PER_METER;
const PARTICLE_POOL_SIZE = 160;
const EMBER_POOL_SIZE = 64;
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

// World-space procedural fBm magma shader (Guardrail #1: constant crack scale as lava climbs)
const LAVA_FRAGMENT_GLSL = `
precision highp float;

in vec2 vUV;
out vec4 finalColor;

uniform float uTime;
uniform float uStage;
uniform float uLavaTopY;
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
  vec2 worldPx = vec2(localPx.x, localPx.y + uLavaTopY);

  float amp = 5.5 + uStage * 2.2;
  float waveY = 28.0
    + sin(worldPx.x * 0.013 + uTime * 4.4) * amp
    + sin(worldPx.x * 0.029 - uTime * 3.1) * (amp * 0.45);

  float depthPx = localPx.y - waveY;
  float bodyMask = smoothstep(-2.5, 2.0, depthPx);

  // Thin glowing molten crest halo just above the surface
  float crestGlow = exp(-max(0.0, -depthPx) * 0.14) * smoothstep(24.0, -2.0, -depthPx) * 0.45;

  // Domain-warped procedural magma in constant world-space pixels (zero vertical stretching)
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

  // Subtle translucent visibility near top so obstacles peeking through stay readable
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
  uLavaTopY: number;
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
  private readonly lavaFallbackG = new Graphics();
  private readonly emberContainer = new Container();
  private readonly particleContainer = new Container();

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
    this.container.addChild(
      this.gateG,
      this.lavaFallbackG,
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
    this.underGlowSprite.blendMode = 'add';
    this.underGlowSprite.visible = false;
    this.underGlowContainer.addChild(this.underGlowSprite);

    // 3. Build custom PixiJS v8 WebGL GLSL Molten Magma Mesh (with graceful fallback)
    try {
      const uniformGroup = new UniformGroup({
        uTime: { value: 0, type: 'f32' },
        uStage: { value: 1, type: 'f32' },
        uLavaTopY: { value: 0, type: 'f32' },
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
    this.emberContainer.visible = false;
    this.lavaFallbackG.clear();
    this.gateG.clear();
  }

  /** Spawn pooled splash/spark droplets at world meters `(worldX, worldY)`. */
  spawnSplash(worldX: number, worldY: number, colorHex: number, reason: string): void {
    if (this.particles.length === 0) return;
    const px = worldX * PPM;
    const py = worldY * PPM;
    const burst = reason === 'Lava' ? 12 : 9;
    const splashColor = reason === 'Lava' ? THEME.lava : colorHex;

    for (let i = 0; i < burst; i++) {
      const p = this.particles[this.nextSlot] as SplashParticle;
      this.nextSlot = (this.nextSlot + 1) % PARTICLE_POOL_SIZE;

      const r1 = this.nextVisualRand();
      const r2 = this.nextVisualRand();
      const r3 = this.nextVisualRand();

      const angle = -Math.PI * (0.15 + r1 * 0.7);
      const speed = 130 + r2 * 260;
      p.active = true;
      p.x = px + (r3 - 0.5) * 18;
      p.y = py;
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

  sync(view: SimulationView, alpha = 1, dtRenderSec = FIXED_DT): void {
    const h = view.hazards;
    const b = view.arena.bounds;
    const is25d = this.theme === 'industrial25d';

    // Guardrail #3: interpolated visual simTime keeps shader & embers smooth at 60 FPS in 0.25x Slow-Mo
    const visualSimTime = Math.max(0, view.simTime - (1 - alpha) * FIXED_DT);

    // 1. Sudden Death Gate closing crusher walls
    const gg = this.gateG.clear();
    if (h.suddenDeathGate?.active) {
      const { leftWall, rightWall } = h.suddenDeathGate;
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
          // Inner armored stripes
          const stripeCount = Math.max(2, Math.floor(w / 28));
          for (let s = 0; s < stripeCount; s++) {
            const sx = x + s * 28 + 6;
            const sw = Math.min(12, x + w - sx - 4);
            if (sw > 2) {
              gg.rect(sx, y + 6, sw, hh - 12).fill({ color: 0x4c1026, alpha: 0.72 });
            }
          }
          // Glowing crimson crusher teeth on inner leading edge
          const innerX = wIdx === 0 ? x + w - 4 : x;
          gg.rect(innerX, y, 4, hh).fill({ color: 0xfda4af, alpha: 0.95 });
        } else {
          gg.rect(x, y, w, hh).stroke({ width: 10, color: THEME.crimson, alpha: 0.16 });
          gg.rect(x, y, w, hh)
            .fill({ color: 0x2b101d, alpha: 0.94 })
            .stroke({ width: 3, color: THEME.crimson, alpha: 1 });
        }
      }
    }

    // 2. Rising Lava (GLSL Shader in `industrial25d`, Graphics wave in `blueprintFlat` or fallback)
    const lg = this.lavaFallbackG.clear();
    if (h.lavaActive && h.lavaY !== null) {
      const topPx = h.lavaY * PPM;
      const bottomPx = (b.maxY + 8) * PPM;
      const leftPx = is25d ? b.minX * PPM : (b.minX - 2) * PPM;
      const rightPx = is25d ? b.maxX * PPM : (b.maxX + 2) * PPM;
      const widthPx = Math.max(10, rightPx - leftPx);

      if (is25d && this.shaderReady && this.lavaMesh && this.lavaUniformGroup) {
        const meshTopY = topPx - WAVE_MARGIN_PX;
        const meshHeight = Math.max(64, bottomPx - meshTopY);
        this.lavaMesh.visible = true;
        this.lavaMesh.position.set(leftPx, meshTopY);
        this.lavaMesh.scale.set(widthPx, meshHeight);

        const u = this.lavaUniformGroup.uniforms as unknown as LavaUniformValues;
        u.uTime = visualSimTime;
        u.uStage = h.lavaStage;
        u.uLavaTopY = meshTopY;
        u.uSize[0] = widthPx;
        u.uSize[1] = meshHeight;

        // Ambient molten under-glow behind creatures (Guardrail #5)
        if (this.underGlowSprite) {
          this.underGlowSprite.visible = true;
          this.underGlowSprite.position.set(leftPx, topPx - UNDER_GLOW_HEIGHT_PX + 16);
          this.underGlowSprite.width = widthPx;
          this.underGlowSprite.height = UNDER_GLOW_HEIGHT_PX;
          this.underGlowSprite.alpha = 0.72 + 0.18 * Math.sin(visualSimTime * 3.8);
        }

        // Deterministic rising heat embers (zero allocations)
        this.emberContainer.visible = true;
        for (const em of this.embers) {
          const cycle = (em.phase + (visualSimTime * em.speedPx) / em.riseHeightPx) % 1;
          const ey = topPx - cycle * em.riseHeightPx;
          const ex =
            leftPx +
            em.xNorm * widthPx +
            Math.sin(visualSimTime * em.swayFreq + em.phase * 12.56) * em.swayAmpPx;
          const fade = Math.sin(cycle * Math.PI);
          em.sprite.visible = true;
          em.sprite.position.set(ex, ey);
          em.sprite.alpha = fade * 0.78;
          em.sprite.scale.set(em.baseScale * (0.65 + 0.35 * (1 - cycle)));
        }
      } else {
        // BlueprintFlat (or fallback if shader failed)
        if (this.lavaMesh) this.lavaMesh.visible = false;
        if (this.underGlowSprite) this.underGlowSprite.visible = false;
        this.emberContainer.visible = false;
        this.drawClassicLavaGraphics(lg, leftPx, rightPx, topPx, bottomPx, visualSimTime, h.lavaStage);
      }
    } else {
      if (this.lavaMesh) this.lavaMesh.visible = false;
      if (this.underGlowSprite) this.underGlowSprite.visible = false;
      this.emberContainer.visible = false;
    }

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
    if (this.underGlowTex) {
      this.underGlowTex.destroy(true);
      this.underGlowTex = null;
    }
    if (this.particleTex) {
      this.particleTex.destroy(true);
      this.particleTex = null;
    }
  }

  private drawClassicLavaGraphics(
    lg: Graphics,
    leftPx: number,
    rightPx: number,
    topPx: number,
    bottomPx: number,
    t: number,
    lavaStage: number,
  ): void {
    const widthPx = rightPx - leftPx;
    const amp = 6 + lavaStage * 2.5;
    const pulse = 0.16 + 0.06 * Math.sin(t * 4.5);

    lg.rect(leftPx, topPx - 44, widthPx, 44).fill({ color: THEME.lava, alpha: pulse });

    const segments = 32;
    const stepX = widthPx / segments;
    lg.moveTo(leftPx, bottomPx);
    for (let i = 0; i <= segments; i++) {
      const wx = leftPx + i * stepX;
      const wy =
        topPx +
        Math.sin(wx * 0.014 + t * 5.2) * amp +
        Math.sin(wx * 0.031 - t * 3.7) * (amp * 0.45);
      lg.lineTo(wx, wy);
    }
    lg.lineTo(rightPx, bottomPx)
      .closePath()
      .fill({ color: THEME.lavaDeep, alpha: 0.58 });

    for (let i = 0; i <= segments; i++) {
      const wx = leftPx + i * stepX;
      const wy =
        topPx +
        Math.sin(wx * 0.014 + t * 5.2) * amp +
        Math.sin(wx * 0.031 - t * 3.7) * (amp * 0.45);
      if (i === 0) lg.moveTo(wx, wy);
      else lg.lineTo(wx, wy);
    }
    lg.stroke({ width: 12, color: THEME.lava, alpha: 0.42 });

    for (let i = 0; i <= segments; i++) {
      const wx = leftPx + i * stepX;
      const wy =
        topPx +
        Math.sin(wx * 0.014 + t * 5.2) * amp +
        Math.sin(wx * 0.031 - t * 3.7) * (amp * 0.45);
      if (i === 0) lg.moveTo(wx, wy);
      else lg.lineTo(wx, wy);
    }
    lg.stroke({ width: 4, color: 0xfef08a, alpha: 0.96 });
  }

  private nextVisualRand(): number {
    this.visualSeed = (Math.imul(this.visualSeed, 1664525) + 1013904223) >>> 0;
    return this.visualSeed / 4294967296;
  }
}
