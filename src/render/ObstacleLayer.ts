import {
  Container,
  Graphics,
  Rectangle,
  Sprite,
  type Renderer,
  type Texture,
} from 'pixi.js';
import { PIXELS_PER_METER } from '../engine/constants';
import type { Arena, SimulationView, StaticObstacleShape, Vec2, VisualThemeId } from '../engine/types';
import { OBSTACLE_COLORS, THEME } from './theme';

const PPM = PIXELS_PER_METER;
const SHADOW_DX = 8;
const SHADOW_DY = 12;
const EXTRUDE_DY = 10;

interface PegFlashNode {
  readonly xM: number;
  readonly yM: number;
  readonly baseScale: number;
  readonly halo: Sprite;
  flashAlpha: number;
}

interface SpinnerVisual {
  readonly shadow: Container;
  readonly rotor: Container;
}

function polygonCenterAndRadius(points: readonly Vec2[]): { cx: number; cy: number; r: number } {
  let sx = 0;
  let sy = 0;
  for (const p of points) {
    sx += p.x;
    sy += p.y;
  }
  const n = Math.max(1, points.length);
  const cx = sx / n;
  const cy = sy / n;
  let maxDistSq = 0;
  for (const p of points) {
    const dx = p.x - cx;
    const dy = p.y - cy;
    const d2 = dx * dx + dy * dy;
    if (d2 > maxDistSq) maxDistSq = d2;
  }
  return { cx, cy, r: Math.sqrt(maxDistSq) };
}

/** Finds the top-most edge of a convex polygon (lowest average Y) for top specular beveling. */
function findTopEdge(points: readonly Vec2[]): [Vec2, Vec2] | null {
  if (points.length < 2) return null;
  let bestA = points[0] as Vec2;
  let bestB = points[1] as Vec2;
  let bestAvgY = Number.POSITIVE_INFINITY;
  for (let i = 0; i < points.length; i++) {
    const a = points[i] as Vec2;
    const b = points[(i + 1) % points.length] as Vec2;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len < 0.2) continue;
    const avgY = (a.y + b.y) * 0.5;
    if (avgY < bestAvgY) {
      bestAvgY = avgY;
      bestA = a;
      bestB = b;
    }
  }
  return [bestA, bestB];
}

/**
 * Renders static obstacles & rotating kinematic spinners with dual-theme support:
 * - `industrial25d`: offset drop shadows, extruded gunmetal trusses, top specular bevels,
 *   additive crimson splitter edges, multi-ring 3D bumpers with deterministic hit-flash,
 *   and industrial turbine spinners.
 * - `blueprintFlat`: crisp neon wireframes on dark fills.
 *
 * All static geometry is built once per arena load/theme switch (zero per-frame rebuilds).
 */
export class ObstacleLayer {
  readonly container = new Container();

  private readonly shadowG = new Graphics();
  private readonly staticG = new Graphics();
  private readonly additiveG = new Graphics();
  private readonly pegHaloContainer = new Container();
  private readonly spinnerContainer = new Container();

  private spinnerNodes: SpinnerVisual[] = [];
  private pegNodes: PegFlashNode[] = [];
  private haloTex: Texture | null = null;
  private theme: VisualThemeId = 'industrial25d';
  private lastArena: Arena | null = null;

  constructor() {
    this.additiveG.blendMode = 'add';
    this.container.addChild(
      this.shadowG,
      this.staticG,
      this.additiveG,
      this.pegHaloContainer,
      this.spinnerContainer,
    );
  }

  init(renderer: Renderer): void {
    const g = new Graphics();
    const rings = 12;
    for (let i = rings; i >= 1; i--) {
      const r = (44 * i) / rings;
      g.circle(0, 0, r).fill({ color: 0xffffff, alpha: 0.065 });
    }
    this.haloTex = renderer.generateTexture({
      target: g,
      frame: new Rectangle(-46, -46, 92, 92),
      antialias: true,
      resolution: 1,
    });
    g.destroy();
  }

  setTheme(theme: VisualThemeId): void {
    if (this.theme === theme) return;
    this.theme = theme;
    if (this.lastArena) {
      this.build(this.lastArena);
    }
  }

  resetFlashes(): void {
    for (const peg of this.pegNodes) {
      peg.flashAlpha = 0;
      peg.halo.alpha = 0.28;
      peg.halo.scale.set(peg.baseScale);
    }
  }

  /** Deterministic bumper hit-flash triggered on high-impulse orb collisions. */
  triggerBumperFlash(worldX: number, worldY: number): void {
    if (this.theme !== 'industrial25d' || this.pegNodes.length === 0) return;
    let best: PegFlashNode | null = null;
    let bestDistSq = 2.4 * 2.4;
    for (const peg of this.pegNodes) {
      const dx = peg.xM - worldX;
      const dy = peg.yM - worldY;
      const d2 = dx * dx + dy * dy;
      if (d2 < bestDistSq) {
        bestDistSq = d2;
        best = peg;
      }
    }
    if (best) {
      best.flashAlpha = 1;
    }
  }

  build(arena: Arena): void {
    this.lastArena = arena;
    this.clearDynamicNodes();

    if (this.theme === 'blueprintFlat') {
      this.buildFlat(arena);
    } else {
      this.buildIndustrial25D(arena);
    }
  }

  sync(view: SimulationView, dtRenderSec = 1 / 60): void {
    const ks = view.arena.kinematics;
    for (let i = 0; i < this.spinnerNodes.length; i++) {
      const sp = this.spinnerNodes[i];
      const k = ks[i];
      if (sp && k) {
        sp.rotor.rotation = k.angle;
        sp.shadow.rotation = k.angle;
      }
    }

    if (this.theme === 'industrial25d' && this.pegNodes.length > 0) {
      const decay = Math.min(0.25, Math.max(0.004, dtRenderSec) * 4.5);
      for (const peg of this.pegNodes) {
        if (peg.flashAlpha > 0) {
          peg.flashAlpha = Math.max(0, peg.flashAlpha - decay);
          peg.halo.alpha = 0.28 + peg.flashAlpha * 0.65;
          peg.halo.scale.set(peg.baseScale * (1 + peg.flashAlpha * 0.42));
        }
      }
    }
  }

  destroy(): void {
    this.clearDynamicNodes();
    this.container.destroy({ children: true });
    if (this.haloTex) {
      this.haloTex.destroy(true);
      this.haloTex = null;
    }
  }

  private clearDynamicNodes(): void {
    for (const sp of this.spinnerNodes) {
      sp.shadow.destroy({ children: true });
      sp.rotor.destroy({ children: true });
    }
    this.spinnerNodes = [];
    for (const peg of this.pegNodes) {
      peg.halo.destroy();
    }
    this.pegNodes = [];
  }

  private buildFlat(arena: Arena): void {
    this.shadowG.clear();
    this.additiveG.clear();
    const g = this.staticG.clear();

    for (const shape of arena.statics) {
      const color = OBSTACLE_COLORS[shape.kind];
      const pts = shape.points.flatMap((p) => [p.x * PPM, p.y * PPM]);
      g.poly(pts, true).stroke({ width: 10, color, alpha: 0.12 });
      g.poly(pts, true).fill({ color: THEME.bgCard, alpha: 0.92 }).stroke({ width: 3, color, alpha: 0.95 });
    }

    for (const k of arena.kinematics) {
      const shadow = new Container();
      shadow.visible = false;
      const rotor = new Container();
      const sg = new Graphics();
      const color = OBSTACLE_COLORS.spinner;
      sg.circle(0, 0, k.radius * PPM).stroke({ width: 2, color, alpha: 0.18 });
      for (const poly of k.localPolygons) {
        const pts = poly.flatMap((p) => [p.x * PPM, p.y * PPM]);
        sg.poly(pts, true).stroke({ width: 10, color, alpha: 0.14 });
        sg.poly(pts, true).fill({ color: THEME.bgCard, alpha: 0.95 }).stroke({ width: 3, color, alpha: 1 });
      }
      rotor.addChild(sg);
      rotor.position.set(k.centerX * PPM, k.centerY * PPM);
      rotor.rotation = k.angle;
      this.spinnerContainer.addChild(shadow, rotor);
      this.spinnerNodes.push({ shadow, rotor });
    }
  }

  private buildIndustrial25D(arena: Arena): void {
    const sh = this.shadowG.clear();
    const g = this.staticG.clear();
    const add = this.additiveG.clear();

    for (const shape of arena.statics) {
      if (shape.kind === 'peg') {
        this.drawPeg25D(shape, sh, g);
      } else if (shape.kind === 'splitter') {
        this.drawSplitter25D(shape, sh, g, add);
      } else {
        this.drawStructural25D(shape, sh, g, add);
      }
    }

    // Industrial Turbine Spinners
    for (const k of arena.kinematics) {
      const color = OBSTACLE_COLORS.spinner;
      const shadow = new Container();
      const shG = new Graphics();
      for (const poly of k.localPolygons) {
        const pts = poly.flatMap((p) => [p.x * PPM, p.y * PPM]);
        shG.poly(pts, true).fill({ color: THEME.shadowColor, alpha: 0.56 });
      }
      shG.circle(0, 0, 18).fill({ color: THEME.shadowColor, alpha: 0.6 });
      shadow.addChild(shG);
      shadow.position.set(k.centerX * PPM + SHADOW_DX, k.centerY * PPM + SHADOW_DY);
      shadow.rotation = k.angle;

      const rotor = new Container();
      const sg = new Graphics();
      // Subtle swept turbine safety track
      sg.circle(0, 0, k.radius * PPM).stroke({ width: 1.5, color, alpha: 0.14 });

      for (const poly of k.localPolygons) {
        const pts = poly.flatMap((p) => [p.x * PPM, p.y * PPM]);
        // Extruded dark steel blade backing
        sg.poly(pts, true).fill({ color: 0x1c1917, alpha: 0.98 }).stroke({ width: 2.5, color, alpha: 0.95 });
        // Bright molten specular rim along blade center line
        if (poly.length >= 4) {
          const p0 = poly[0] as Vec2;
          const p1 = poly[1] as Vec2;
          const p2 = poly[2] as Vec2;
          const p3 = poly[3] as Vec2;
          const ax = ((p0.x + p3.x) * 0.5) * PPM;
          const ay = ((p0.y + p3.y) * 0.5) * PPM;
          const bx = ((p1.x + p2.x) * 0.5) * PPM;
          const by = ((p1.y + p2.y) * 0.5) * PPM;
          sg.moveTo(ax, ay).lineTo(bx, by).stroke({ width: 2, color: 0xfde68a, alpha: 0.55 });
        }
      }

      // Bolted industrial turbine hub
      sg.circle(0, 0, 18)
        .fill({ color: 0x111827, alpha: 1 })
        .stroke({ width: 2.5, color: THEME.bulkheadBevel, alpha: 0.95 })
        .circle(0, 0, 10)
        .fill({ color, alpha: 0.92 })
        .circle(0, 0, 4.5)
        .fill({ color: 0xfef08a, alpha: 0.98 });

      for (let bIdx = 0; bIdx < 6; bIdx++) {
        const a = (bIdx * Math.PI) / 3;
        sg.circle(Math.cos(a) * 14, Math.sin(a) * 14, 1.5).fill({ color: 0x94a3b8, alpha: 0.85 });
      }

      if (this.haloTex) {
        const hubHalo = new Sprite(this.haloTex);
        hubHalo.anchor.set(0.5);
        hubHalo.tint = color;
        hubHalo.blendMode = 'add';
        hubHalo.alpha = 0.42;
        hubHalo.scale.set(1.1);
        rotor.addChild(hubHalo);
      }

      rotor.addChild(sg);
      rotor.position.set(k.centerX * PPM, k.centerY * PPM);
      rotor.rotation = k.angle;

      this.spinnerContainer.addChild(shadow, rotor);
      this.spinnerNodes.push({ shadow, rotor });
    }
  }

  private drawStructural25D(
    shape: StaticObstacleShape,
    sh: Graphics,
    g: Graphics,
    add: Graphics,
  ): void {
    const color = OBSTACLE_COLORS[shape.kind];
    const pts = shape.points.flatMap((p) => [p.x * PPM, p.y * PPM]);
    const shadowPts = shape.points.flatMap((p) => [p.x * PPM + SHADOW_DX, p.y * PPM + SHADOW_DY]);
    const extrudePts = shape.points.flatMap((p) => [p.x * PPM, p.y * PPM + EXTRUDE_DY]);

    // 1. Drop shadow onto rear shaft
    sh.poly(shadowPts, true).fill({ color: THEME.shadowColor, alpha: 0.58 });

    // 2. Extruded lower steel skirt + diagonal truss cross-bracing for ramps/funnels/basins
    if (shape.kind === 'ramp' || shape.kind === 'funnel' || shape.kind === 'basin') {
      g.poly(extrudePts, true)
        .fill({ color: THEME.extrudeDepth, alpha: 0.98 })
        .stroke({ width: 1.5, color: THEME.bulkheadBevel, alpha: 0.65 });

      const topEdge = findTopEdge(shape.points);
      if (topEdge) {
        const [a, b] = topEdge;
        const ax = a.x * PPM;
        const ay = a.y * PPM;
        const bx = b.x * PPM;
        const by = b.y * PPM;
        const lenPx = Math.hypot(bx - ax, by - ay);
        const trusses = Math.min(18, Math.max(3, Math.floor(lenPx / 34)));
        for (let i = 0; i < trusses; i++) {
          const t0 = i / trusses;
          const t1 = (i + 1) / trusses;
          const x0 = ax + (bx - ax) * t0;
          const y0 = ay + (by - ay) * t0 + 6;
          const x1 = ax + (bx - ax) * t1;
          const y1 = ay + (by - ay) * t1 + EXTRUDE_DY + 6;
          g.moveTo(x0, y0)
            .lineTo(x1, y1)
            .stroke({ width: 1.5, color: THEME.extrudeTruss, alpha: 0.85 });
        }
      }
    }

    // 3. Gunmetal metallic face plate
    const fillHex = shape.kind === 'basin' ? 0x13221c : 0x152033;
    g.poly(pts, true)
      .fill({ color: fillHex, alpha: 0.96 })
      .stroke({ width: 2.2, color, alpha: 0.92 });

    // 4. Bright top rolling-surface specular bevel + LED end-caps
    if (shape.kind !== 'wall') {
      const topEdge = findTopEdge(shape.points);
      if (topEdge) {
        const [a, b] = topEdge;
        const ax = a.x * PPM;
        const ay = a.y * PPM;
        const bx = b.x * PPM;
        const by = b.y * PPM;
        const specColor = shape.kind === 'basin' ? 0xd9f99d : THEME.specularEdge;
        g.moveTo(ax, ay).lineTo(bx, by).stroke({ width: 2.5, color: specColor, alpha: 0.95 });
        add.moveTo(ax, ay).lineTo(bx, by).stroke({ width: 7, color, alpha: 0.24 });

        // Glowing LED end-cap rivets
        g.circle(ax, ay + 4, 3.2).fill({ color: specColor, alpha: 0.95 });
        g.circle(bx, by + 4, 3.2).fill({ color: specColor, alpha: 0.95 });
      }
    }
  }

  private drawSplitter25D(
    shape: StaticObstacleShape,
    sh: Graphics,
    g: Graphics,
    add: Graphics,
  ): void {
    const color = OBSTACLE_COLORS.splitter;
    const pts = shape.points.flatMap((p) => [p.x * PPM, p.y * PPM]);
    const shadowPts = shape.points.flatMap((p) => [p.x * PPM + SHADOW_DX, p.y * PPM + SHADOW_DY]);
    const extrudePts = shape.points.flatMap((p) => [p.x * PPM, p.y * PPM + EXTRUDE_DY]);

    sh.poly(shadowPts, true).fill({ color: THEME.shadowColor, alpha: 0.62 });
    g.poly(extrudePts, true)
      .fill({ color: 0x180912, alpha: 0.98 })
      .stroke({ width: 1.5, color: 0x4c1d32, alpha: 0.75 });
    g.poly(pts, true)
      .fill({ color: 0x24101c, alpha: 0.96 })
      .stroke({ width: 2.8, color, alpha: 0.98 });

    // Inner structural frame ribs pointing to prism centroid
    const { cx, cy } = polygonCenterAndRadius(shape.points);
    for (const p of shape.points) {
      g.moveTo(p.x * PPM, p.y * PPM)
        .lineTo(cx * PPM, cy * PPM)
        .stroke({ width: 1.5, color: 0x9f1239, alpha: 0.65 });
    }
    g.circle(cx * PPM, cy * PPM, 5).fill({ color: 0xfda4af, alpha: 0.9 });

    // Additive crimson edge glow
    add.poly(pts, true).stroke({ width: 10, color, alpha: 0.28 });
  }

  private drawPeg25D(shape: StaticObstacleShape, sh: Graphics, g: Graphics): void {
    const { cx, cy, r } = polygonCenterAndRadius(shape.points);
    const px = cx * PPM;
    const py = cy * PPM;
    const rPx = Math.max(10, r * PPM);
    const color = OBSTACLE_COLORS.peg;

    // 1. Offset drop shadow
    sh.circle(px + SHADOW_DX * 0.75, py + SHADOW_DY * 0.75, rPx + 2).fill({
      color: THEME.shadowColor,
      alpha: 0.6,
    });

    // 2. Dark outer steel bumper housing + beveled trim
    g.circle(px, py, rPx)
      .fill({ color: 0x111827, alpha: 1 })
      .stroke({ width: 2.5, color: THEME.bulkheadBevel, alpha: 0.95 });

    // 3. Glowing violet/cyan energy core rings + top-left specular highlight
    g.circle(px, py, rPx * 0.74)
      .fill({ color: 0x1e1b4b, alpha: 0.95 })
      .stroke({ width: 2.5, color, alpha: 0.98 })
      .circle(px, py, rPx * 0.38)
      .fill({ color: THEME.cyan, alpha: 0.92 })
      .circle(px - rPx * 0.2, py - rPx * 0.22, Math.max(2, rPx * 0.16))
      .fill({ color: 0xffffff, alpha: 0.85 });

    // 4. Pre-allocated additive halo Sprite for deterministic collision hit-flashes
    if (this.haloTex) {
      const halo = new Sprite(this.haloTex);
      halo.anchor.set(0.5);
      halo.position.set(px, py);
      halo.tint = color;
      halo.blendMode = 'add';
      const baseScale = (rPx * 1.65) / 44;
      halo.scale.set(baseScale);
      halo.alpha = 0.28;
      this.pegHaloContainer.addChild(halo);
      this.pegNodes.push({
        xM: cx,
        yM: cy,
        baseScale,
        halo,
        flashAlpha: 0,
      });
    }
  }
}
