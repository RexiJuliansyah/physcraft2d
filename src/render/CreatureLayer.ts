import { Container, Graphics, Rectangle, Sprite, type Renderer, type Texture } from 'pixi.js';
import type { SimulationView, VisualThemeId } from '../engine/types';
import { FIXED_DT, MAX_ENTITIES, PIXELS_PER_METER } from '../engine/constants';
import { THEME } from './theme';

const PPM = PIXELS_PER_METER;
/** Textures are baked at this radius and scaled per creature (crisp up to 48px radius at 1080p). */
const TEX_R = 32;

interface CreatureSlot {
  readonly root: Container;
  readonly shadow: Sprite;
  readonly glow: Sprite;
  readonly infectionRing: Sprite;
  readonly wingL: Sprite;
  readonly wingR: Sprite;
  readonly body: Sprite;
  readonly shine: Sprite;
  readonly eyes: Container;
  readonly scleraL: Sprite;
  readonly scleraR: Sprite;
  readonly pupilL: Sprite;
  readonly pupilR: Sprite;
  // Separate world-space appendage sprites rendered behind orbs
  readonly leg0: Sprite;
  readonly leg1: Sprite;
  readonly wheel: Sprite;
}

interface BakedTextures {
  readonly orbFlat: Texture;
  readonly orb25d: Texture;
  readonly shadow: Texture;
  readonly glow: Texture;
  readonly infectionRing: Texture;
  readonly shine: Texture;
  readonly sclera: Texture;
  readonly pupil: Texture;
  readonly legCapsule: Texture;
  readonly miniWheel: Texture;
  readonly wing: Texture;
}

/** Eye geometry in TEX_R units. */
const EYE_DX = 0.36 * TEX_R;
const EYE_Y = -0.1 * TEX_R;
const SCLERA_R = 0.3 * TEX_R;
const PUPIL_R = 0.15 * TEX_R;
const PUPIL_MAX_OFFSET = 0.12 * TEX_R;

/**
 * Pooled neon creature visuals: 500 pre-allocated slots, shared pre-baked textures,
 * zero per-frame allocations. Supports dynamic radius growth, pulsing violet infection aura,
 * panic eye widening near hazards, and procedural appendages (Legged Marbles, Mini Wheel, Wings).
 */
export class CreatureLayer {
  readonly container = new Container();
  private readonly appendageContainer = new Container();
  private readonly orbContainer = new Container();
  private readonly slots: CreatureSlot[] = [];
  private textures: BakedTextures | null = null;
  private eyesEnabled = true;
  private theme: VisualThemeId = 'industrial25d';

  constructor() {
    this.container.addChild(this.appendageContainer, this.orbContainer);
  }

  init(renderer: Renderer): void {
    this.textures = bakeTextures(renderer);
    const t = this.textures;
    const is25d = this.theme === 'industrial25d';
    for (let i = 0; i < MAX_ENTITIES; i++) {
      const root = new Container();

      const shadow = new Sprite(t.shadow);
      shadow.anchor.set(0.5);
      shadow.position.set(0.2 * TEX_R, 0.28 * TEX_R);
      shadow.alpha = 0.58;
      shadow.visible = is25d;

      const glow = new Sprite(t.glow);
      glow.anchor.set(0.5);
      glow.blendMode = 'add';
      glow.alpha = 0.55;

      const infectionRing = new Sprite(t.infectionRing);
      infectionRing.anchor.set(0.5);
      infectionRing.tint = THEME.violet;
      infectionRing.blendMode = 'add';
      infectionRing.visible = false;

      const wingL = new Sprite(t.wing);
      wingL.anchor.set(1.0, 0.5);
      wingL.position.set(-0.78 * TEX_R, -0.05 * TEX_R);
      wingL.visible = false;

      const wingR = new Sprite(t.wing);
      wingR.anchor.set(1.0, 0.5);
      wingR.scale.x = -1;
      wingR.position.set(0.78 * TEX_R, -0.05 * TEX_R);
      wingR.visible = false;

      const body = new Sprite(is25d ? t.orb25d : t.orbFlat);
      body.anchor.set(0.5);

      const shine = new Sprite(t.shine);
      shine.anchor.set(0.5);
      shine.position.set(-0.28 * TEX_R, -0.34 * TEX_R);

      const eyes = new Container();
      const scleraL = new Sprite(t.sclera);
      const scleraR = new Sprite(t.sclera);
      const pupilL = new Sprite(t.pupil);
      const pupilR = new Sprite(t.pupil);
      for (const s of [scleraL, scleraR, pupilL, pupilR]) s.anchor.set(0.5);
      scleraL.position.set(-EYE_DX, EYE_Y);
      scleraR.position.set(EYE_DX, EYE_Y);
      pupilL.position.set(-EYE_DX, EYE_Y);
      pupilR.position.set(EYE_DX, EYE_Y);
      eyes.addChild(scleraL, scleraR, pupilL, pupilR);

      root.addChild(shadow, glow, infectionRing, wingL, wingR, body, shine, eyes);
      root.visible = false;
      this.orbContainer.addChild(root);

      const leg0 = new Sprite(t.legCapsule);
      const leg1 = new Sprite(t.legCapsule);
      const wheel = new Sprite(t.miniWheel);
      for (const s of [leg0, leg1, wheel]) {
        s.anchor.set(0.5);
        s.visible = false;
        this.appendageContainer.addChild(s);
      }

      this.slots.push({
        root,
        shadow,
        glow,
        infectionRing,
        wingL,
        wingR,
        body,
        shine,
        eyes,
        scleraL,
        scleraR,
        pupilL,
        pupilR,
        leg0,
        leg1,
        wheel,
      });
    }
  }

  setTheme(theme: VisualThemeId): void {
    if (this.theme === theme) return;
    this.theme = theme;
    if (!this.textures) return;
    const is25d = theme === 'industrial25d';
    const nextOrbTex = is25d ? this.textures.orb25d : this.textures.orbFlat;
    for (const s of this.slots) {
      s.body.texture = nextOrbTex;
      s.shadow.visible = is25d;
    }
  }

  setEyesEnabled(enabled: boolean): void {
    this.eyesEnabled = enabled;
    for (const s of this.slots) s.eyes.visible = enabled;
  }

  /** Assign tints for a fresh run. */
  build(view: SimulationView): void {
    const ents = view.entities;
    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[i] as CreatureSlot;
      const e = ents[i];
      if (!e) {
        slot.root.visible = false;
        slot.leg0.visible = false;
        slot.leg1.visible = false;
        slot.wheel.visible = false;
        continue;
      }
      slot.body.tint = e.colorHex;
      slot.glow.tint = e.colorHex;
      slot.leg0.tint = e.colorHex;
      slot.leg1.tint = e.colorHex;
      slot.wheel.tint = e.colorHex;
      slot.wingL.tint = e.colorHex;
      slot.wingR.tint = e.colorHex;
      slot.wingL.visible = e.hasWings;
      slot.wingR.visible = e.hasWings;
      slot.infectionRing.visible = e.infected;
      slot.eyes.visible = this.eyesEnabled;
      slot.root.visible = e.alive;
      slot.leg0.visible = false;
      slot.leg1.visible = false;
      slot.wheel.visible = false;
    }
  }

  sync(view: SimulationView, alpha: number): void {
    const ents = view.entities;
    const n = Math.min(ents.length, this.slots.length);
    // Smooth 60 FPS visual time during 0.25x Auto Slow-Mo
    const t = Math.max(0, view.simTime - (1 - alpha) * FIXED_DT);

    for (let i = 0; i < n; i++) {
      const e = ents[i];
      const slot = this.slots[i];
      if (!e || !slot) continue;
      if (!e.alive) {
        slot.root.visible = false;
        slot.leg0.visible = false;
        slot.leg1.visible = false;
        slot.wheel.visible = false;
        continue;
      }

      slot.root.visible = true;
      const x = (e.prevX + (e.x - e.prevX) * alpha) * PPM;
      const y = (e.prevY + (e.y - e.prevY) * alpha) * PPM;
      const orbScale = (e.radius * PPM) / TEX_R;
      slot.root.position.set(x, y);
      slot.root.scale.set(orbScale);

      // Pulsing violet infection aura
      slot.infectionRing.visible = e.infected;
      if (e.infected) {
        const pulse = 0.5 + 0.5 * Math.sin(t * 8 + e.phaseOffset);
        slot.infectionRing.alpha = 0.55 + 0.45 * pulse;
        slot.infectionRing.scale.set(0.95 + 0.1 * pulse);
        slot.glow.tint = THEME.violet;
      } else {
        slot.glow.tint = e.colorHex;
      }

      // Animated neon wings (pure visual flap driven deterministically by simTime)
      if (e.hasWings) {
        slot.wingL.visible = true;
        slot.wingR.visible = true;
        const flap = Math.sin(t * 16 + e.phaseOffset) * 0.48;
        slot.wingL.rotation = flap;
        slot.wingR.rotation = -flap;
      } else {
        slot.wingL.visible = false;
        slot.wingR.visible = false;
      }

      // Sync physics-driven appendages (Legged Marbles + Mini Wheel)
      let showedLeg0 = false;
      let showedLeg1 = false;
      let showedWheel = false;
      for (const part of e.appendageParts) {
        const px = (part.prevX + (part.x - part.prevX) * alpha) * PPM;
        const py = (part.prevY + (part.y - part.prevY) * alpha) * PPM;
        const pAngle = part.prevAngle + (part.angle - part.prevAngle) * alpha;
        if (part.kind === 'leg') {
          const sp = part.legIndex === 0 ? slot.leg0 : slot.leg1;
          sp.visible = true;
          sp.position.set(px, py);
          sp.rotation = pAngle;
          sp.scale.set((part.radius * PPM) / 8, ((part.halfHeight + part.radius) * PPM) / 18);
          if (part.legIndex === 0) showedLeg0 = true;
          else showedLeg1 = true;
        } else {
          slot.wheel.visible = true;
          slot.wheel.position.set(px, py);
          slot.wheel.rotation = pAngle;
          slot.wheel.scale.set((part.radius * PPM) / 16);
          showedWheel = true;
        }
      }
      if (!showedLeg0) slot.leg0.visible = false;
      if (!showedLeg1) slot.leg1.visible = false;
      if (!showedWheel) slot.wheel.visible = false;

      // Directional eye tracking + panic eye widening near hazards
      if (this.eyesEnabled) {
        const sp = e.speed;
        let ox = 0;
        let oy = 0;
        if (sp > 0.05) {
          const k = Math.min(1, sp / 6) * PUPIL_MAX_OFFSET;
          ox = (e.vx / sp) * k;
          oy = (e.vy / sp) * k;
        }
        const scleraScale = e.isPanicking ? 1.22 : 1.0;
        const pupilScale = e.isPanicking ? 0.72 : 1.0;
        slot.scleraL.scale.set(scleraScale);
        slot.scleraR.scale.set(scleraScale);
        slot.pupilL.scale.set(pupilScale);
        slot.pupilR.scale.set(pupilScale);
        slot.pupilL.position.set(-EYE_DX + ox, EYE_Y + oy);
        slot.pupilR.position.set(EYE_DX + ox, EYE_Y + oy);
      }
    }

    for (let i = n; i < this.slots.length; i++) {
      const slot = this.slots[i];
      if (!slot) continue;
      if (slot.root.visible) slot.root.visible = false;
      if (slot.leg0.visible) slot.leg0.visible = false;
      if (slot.leg1.visible) slot.leg1.visible = false;
      if (slot.wheel.visible) slot.wheel.visible = false;
    }
  }

  destroy(): void {
    this.container.destroy({ children: true });
    if (this.textures) {
      const {
        orbFlat,
        orb25d,
        shadow,
        glow,
        infectionRing,
        shine,
        sclera,
        pupil,
        legCapsule,
        miniWheel,
        wing,
      } = this.textures;
      for (const tex of [
        orbFlat,
        orb25d,
        shadow,
        glow,
        infectionRing,
        shine,
        sclera,
        pupil,
        legCapsule,
        miniWheel,
        wing,
      ]) {
        tex.destroy(true);
      }
      this.textures = null;
    }
  }
}

function bakeTextures(renderer: Renderer): BakedTextures {
  const bake = (g: Graphics, w: number, h: number, ox = -w * 0.5, oy = -h * 0.5): Texture => {
    const tex = renderer.generateTexture({
      target: g,
      frame: new Rectangle(ox, oy, w, h),
      antialias: true,
      resolution: 1,
    });
    g.destroy();
    return tex;
  };

  const orbFlat = new Graphics()
    .circle(0, 0, TEX_R)
    .fill({ color: 0xffffff, alpha: 1 })
    .circle(0, 0, TEX_R - 2)
    .stroke({ width: 4, color: 0xbfc7d5, alpha: 0.55 });

  // 3D Shaded Specular Sphere: darker lower-right hemisphere + mid-tone core + crisp rim light
  const orb25d = new Graphics()
    .circle(0, 0, TEX_R)
    .fill({ color: 0x7a889e, alpha: 1 }) // Shaded lower-right base
    .circle(-TEX_R * 0.08, -TEX_R * 0.09, TEX_R * 0.91)
    .fill({ color: 0xcbd5e1, alpha: 0.85 }) // Mid-tone transition
    .circle(-TEX_R * 0.14, -TEX_R * 0.16, TEX_R * 0.78)
    .fill({ color: 0xf8fafc, alpha: 0.92 }) // Lit upper-left sphere dome
    .circle(-TEX_R * 0.22, -TEX_R * 0.24, TEX_R * 0.45)
    .fill({ color: 0xffffff, alpha: 0.55 }) // Hot upper-left diffuse highlight
    .circle(0, 0, TEX_R - 1.5)
    .stroke({ width: 3, color: 0xffffff, alpha: 0.65 }); // Crisp rim bevel

  // Soft 2.5D orb drop shadow
  const shadow = new Graphics();
  for (let i = 5; i >= 1; i--) {
    shadow.circle(0, 0, TEX_R * (0.72 + i * 0.08)).fill({ color: THEME.shadowColor, alpha: 0.16 });
  }

  const glow = new Graphics();
  const rings = 14;
  for (let i = rings; i >= 1; i--) {
    const rr = TEX_R + (TEX_R * 0.9 * i) / rings;
    glow.circle(0, 0, rr).fill({ color: 0xffffff, alpha: 0.05 });
  }

  const infectionRing = new Graphics()
    .circle(0, 0, TEX_R * 1.28)
    .stroke({ width: 5, color: 0xffffff, alpha: 0.92 })
    .circle(0, 0, TEX_R * 1.44)
    .stroke({ width: 3, color: 0xffffff, alpha: 0.4 });

  // Curved top-left specular highlight + crisp pinpoint catchlight
  const shine = new Graphics()
    .ellipse(0, 0, TEX_R * 0.3, TEX_R * 0.15)
    .fill({ color: 0xffffff, alpha: 0.52 })
    .circle(-TEX_R * 0.08, -TEX_R * 0.03, TEX_R * 0.09)
    .fill({ color: 0xffffff, alpha: 0.78 });
  const sclera = new Graphics()
    .circle(0, 0, SCLERA_R)
    .fill(THEME.sclera)
    .stroke({ width: 1.5, color: THEME.pupil, alpha: 0.6 });
  const pupil = new Graphics().circle(0, 0, PUPIL_R).fill(THEME.pupil);

  // 3D metallic capsule leg texture (16x36 centered at 0,0)
  const legCapsule = new Graphics()
    .roundRect(-7, -17, 14, 34, 7)
    .fill({ color: 0x94a3b8, alpha: 0.96 })
    .roundRect(-6, -15, 9, 30, 5)
    .fill({ color: 0xf1f5f9, alpha: 0.85 })
    .stroke({ width: 2, color: 0xffffff, alpha: 0.95 });

  // Spoked mini wheel texture (radius 16 centered at 0,0)
  const miniWheel = new Graphics()
    .circle(0, 0, 15)
    .fill({ color: 0x0f172a, alpha: 0.96 })
    .stroke({ width: 3.5, color: 0xffffff, alpha: 1 })
    .moveTo(-13, 0)
    .lineTo(13, 0)
    .moveTo(0, -13)
    .lineTo(0, 13)
    .stroke({ width: 2.5, color: 0xe2e8f0, alpha: 0.9 })
    .circle(0, 0, 4.5)
    .fill(0xffffff);

  // Neon wing texture (anchored on right edge at x=0, extending left to -28)
  const wing = new Graphics()
    .poly([0, 0, -24, -14, -28, -2, -16, 10, 0, 5], true)
    .fill({ color: 0xffffff, alpha: 0.45 })
    .stroke({ width: 2.5, color: 0xffffff, alpha: 0.95 });

  return {
    orbFlat: bake(orbFlat, (TEX_R + 2) * 2, (TEX_R + 2) * 2),
    orb25d: bake(orb25d, (TEX_R + 2) * 2, (TEX_R + 2) * 2),
    shadow: bake(shadow, TEX_R * 2.5, TEX_R * 2.5),
    glow: bake(glow, TEX_R * 4, TEX_R * 4),
    infectionRing: bake(infectionRing, TEX_R * 3.3, TEX_R * 3.3),
    shine: bake(shine, TEX_R * 0.8, TEX_R * 0.6),
    sclera: bake(sclera, (SCLERA_R + 2) * 2, (SCLERA_R + 2) * 2),
    pupil: bake(pupil, (PUPIL_R + 1) * 2, (PUPIL_R + 1) * 2),
    legCapsule: bake(legCapsule, 20, 40),
    miniWheel: bake(miniWheel, 38, 38),
    wing: bake(wing, 34, 30, -32, -16),
  };
}
