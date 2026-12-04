import {
  Container,
  Graphics,
  Rectangle,
  Sprite,
  Text,
  type Renderer,
  type Texture,
} from 'pixi.js';
import { PIXELS_PER_METER, getPistonLocalDims } from '../engine/constants';
import { hasSchedule, scheduleAppearAlpha, schedulePhase } from '../engine/ObjectSchedule';
import type { ScheduledFields } from '../engine/ObjectSchedule';
import type {
  Arena,
  BoostPadObstacle,
  ConveyorBeltObstacle,
  PistonObstacle,
  SimulationView,
  StageFinishGate,
  StaticObstacleShape,
  Vec2,
  VisualThemeId,
} from '../engine/types';
import { OBSTACLE_COLORS, THEME } from './theme';

const PPM = PIXELS_PER_METER;
const SHADOW_DX = 8;
const SHADOW_DY = 12;
const EXTRUDE_DY = 10;
const PISTON_ROD_UNIT_LEN = 100;
const BELT_CHEVRON_PITCH = 36;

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

interface BoostPadVisual {
  readonly padId: number;
  readonly root: Container;
  readonly widthPx: number;
  readonly chevrons: readonly Graphics[];
  readonly flashG: Graphics;
  readonly sched: ScheduledFields | undefined;
  flashAlpha: number;
}

interface ConveyorBeltVisual {
  readonly root: Container;
  readonly stripG: Graphics;
  readonly speedMps: number;
  readonly sched: ScheduledFields | undefined;
}

interface PistonVisual {
  readonly pistonId: number;
  readonly colliderHandle: number;
  readonly crushesOrbs: boolean;
  readonly anchorX: number; // housing face X (world px)
  readonly anchorY: number; // housing face Y (world px)
  readonly axisX: number;
  readonly axisY: number;
  readonly backHalfPx: number;
  readonly halfWPx: number;
  readonly halfHPx: number;
  readonly housingShadow: Container;
  readonly housing: Container;
  readonly rodShadow: Graphics;
  readonly rod: Graphics;
  readonly ramShadow: Container;
  readonly ramHead: Container;
  readonly ramFlash: Graphics;
  readonly slamWarnG: Graphics | null;
  readonly anvilG: Graphics | null;
  readonly anvilFlashG: Graphics | null;
  currentX: number; // world px
  currentY: number; // world px
  flashAlpha: number;
  anvilFlashAlpha: number;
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
 * Unscheduled statics stay baked in the shared `staticG` layer (dense-arena draw-call safe);
 * scheduled statics get individual pooled per-shape nodes so they can hide / telegraph / pop-in.
 */
export class ObstacleLayer {
  readonly container = new Container();

  private readonly shadowG = new Graphics();
  private readonly staticG = new Graphics();
  private readonly additiveG = new Graphics();
  private readonly scheduledStaticContainer = new Container();
  private readonly pegHaloContainer = new Container();
  private readonly conveyorBeltContainer = new Container();
  private readonly boostPadContainer = new Container();
  private readonly finishGateContainer = new Container();
  private readonly pistonContainer = new Container();
  private readonly spinnerContainer = new Container();

  private spinnerNodes: SpinnerVisual[] = [];
  private pistonNodes: PistonVisual[] = [];
  private boostPadNodes: BoostPadVisual[] = [];
  private conveyorBeltNodes: ConveyorBeltVisual[] = [];
  private scheduledStaticNodes: { readonly shape: ScheduledFields; readonly root: Container }[] = [];
  private finishGateRoots: { readonly gate: ScheduledFields; readonly root: Container }[] = [];
  private readonly pistonByCollider = new Map<number, PistonVisual>();
  private readonly pistonById = new Map<number, PistonVisual>();
  private readonly boostPadById = new Map<number, BoostPadVisual>();
  private finishBeacons: Graphics[] = [];
  private pegNodes: PegFlashNode[] = [];
  private haloTex: Texture | null = null;
  private theme: VisualThemeId = 'industrial25d';
  private lastArena: Arena | null = null;
  /** Edit-mode override: scheduled objects always render fully visible & selectable on canvas. */
  private editorScheduleOverride = false;

  setEditorScheduleOverride(on: boolean): void {
    this.editorScheduleOverride = on;
  }

  constructor() {
    this.additiveG.blendMode = 'add';
    this.container.addChild(
      this.shadowG,
      this.staticG,
      this.scheduledStaticContainer,
      this.additiveG,
      this.pegHaloContainer,
      this.conveyorBeltContainer,
      this.boostPadContainer,
      this.finishGateContainer,
      this.pistonContainer,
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

  /**
   * Deterministic per-object schedule visual: hides inactive/gone objects, pulses a subtle
   * ghost during the telegraph window, and ramps a smooth pop-in fade right after appearing.
   */
  private applyScheduleVisual(
    target: Container,
    o: ScheduledFields | undefined | null,
    visualSimTime: number,
  ): void {
    if (this.editorScheduleOverride) {
      target.visible = true;
      target.alpha = 1;
      return;
    }
    const phase = schedulePhase(o, visualSimTime);
    if (phase === 'inactive' || phase === 'gone') {
      target.visible = false;
      target.alpha = 0;
      return;
    }
    target.visible = true;
    if (phase === 'telegraph') {
      target.alpha = 0.16 + 0.16 * (0.5 + 0.5 * Math.sin(visualSimTime * 5.5));
    } else if (phase === 'appearing') {
      target.alpha = scheduleAppearAlpha(o, visualSimTime);
    } else {
      target.alpha = 1;
    }
  }

  resetFlashes(): void {
    for (const peg of this.pegNodes) {
      peg.flashAlpha = 0;
      peg.halo.alpha = 0.28;
      peg.halo.scale.set(peg.baseScale);
    }
    for (const ps of this.pistonNodes) {
      ps.flashAlpha = 0;
      ps.ramFlash.alpha = 0;
      ps.anvilFlashAlpha = 0;
      if (ps.anvilFlashG) ps.anvilFlashG.alpha = 0;
      if (ps.slamWarnG) ps.slamWarnG.alpha = 0;
    }
    for (const bp of this.boostPadNodes) {
      bp.flashAlpha = 0;
      bp.flashG.alpha = 0;
    }
  }

  /** Flashes a Boost Pad's additive flare overlay when an orb launches off it. */
  triggerBoostPadFlash(padId: number): void {
    const vis = this.boostPadById.get(padId);
    if (!vis) return;
    vis.flashAlpha = 1;
    vis.flashG.alpha = 0.92;
  }

  /** Flashes the recessed steel floor anvil plate & press head when a vertical crusher slams bottom. */
  triggerAnvilFlash(pistonId: number): void {
    const vis = this.pistonById.get(pistonId);
    if (!vis) return;
    vis.anvilFlashAlpha = 1;
    if (vis.anvilFlashG) vis.anvilFlashG.alpha = 0.95;
    if (this.theme === 'industrial25d') {
      vis.flashAlpha = Math.max(vis.flashAlpha, 0.72);
      vis.ramFlash.alpha = vis.flashAlpha * 0.78;
    }
  }

  /**
   * Deterministic bumper & kinetic piston hit-flash triggered on high-impulse orb collisions.
   * Guardrail #4: resolves piston hits reliably by Rapier collider handle first, with proximity fallback.
   */
  triggerBumperFlash(
    worldX: number,
    worldY: number,
    colliderA?: number,
    colliderB?: number,
  ): void {
    if (this.theme !== 'industrial25d') return;

    // 1. Direct collider-handle lookup for Kinetic Pistons
    const directPiston =
      (colliderA !== undefined ? this.pistonByCollider.get(colliderA) : undefined) ??
      (colliderB !== undefined ? this.pistonByCollider.get(colliderB) : undefined);
    if (directPiston) {
      directPiston.flashAlpha = 1;
      directPiston.ramFlash.alpha = 0.78;
    } else if (this.pistonNodes.length > 0) {
      const px = worldX * PPM;
      const py = worldY * PPM;
      for (const ps of this.pistonNodes) {
        if (
          Math.abs(px - ps.currentX) <= ps.halfWPx + 28 &&
          Math.abs(py - ps.currentY) <= ps.halfHPx + 28
        ) {
          ps.flashAlpha = 1;
          ps.ramFlash.alpha = 0.78;
          break;
        }
      }
    }

    // 2. Bumper peg proximity lookup
    if (this.pegNodes.length === 0) return;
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

  sync(
    view: SimulationView,
    dtRenderSec = 1 / 60,
    alpha = 1,
    visualSimTime = view.simTime,
  ): void {
    const ks = view.arena.kinematics;
    for (let i = 0; i < this.spinnerNodes.length; i++) {
      const sp = this.spinnerNodes[i];
      const k = ks[i];
      if (sp && k) {
        sp.rotor.rotation = k.angle;
        sp.shadow.rotation = k.angle;
        this.applyScheduleVisual(sp.rotor, k, visualSimTime);
        this.applyScheduleVisual(sp.shadow, k, visualSimTime);
      }
    }

    // Guardrail #3 & #4: smooth prev/curr slow-mo interpolation & directional rod scaling (zero redraws)
    const pistons = view.arena.pistons;
    for (let i = 0; i < this.pistonNodes.length; i++) {
      const vis = this.pistonNodes[i];
      const ps = pistons[i];
      if (!vis || !ps) continue;
      const rx = (ps.prevX + (ps.x - ps.prevX) * alpha) * PPM;
      const ry = (ps.prevY + (ps.y - ps.prevY) * alpha) * PPM;
      vis.currentX = rx;
      vis.currentY = ry;
      vis.ramHead.position.set(rx, ry);
      vis.ramShadow.position.set(rx + SHADOW_DX, ry + SHADOW_DY);

      const projDist = (rx - vis.anchorX) * vis.axisX + (ry - vis.anchorY) * vis.axisY;
      const rodLenPx = Math.max(4, projDist - vis.backHalfPx + 6);
      const rodScaleX = rodLenPx / PISTON_ROD_UNIT_LEN;
      vis.rod.scale.x = rodScaleX;
      vis.rodShadow.scale.x = rodScaleX;

      // Deterministic schedule visual: hidden while inactive, ghost pulse, pop-in fade
      const schedPhase = this.editorScheduleOverride
        ? ('active' as const)
        : schedulePhase(ps, visualSimTime);
      if (schedPhase === 'inactive' || schedPhase === 'gone') {
        vis.housingShadow.visible = false;
        vis.housing.visible = false;
        vis.rodShadow.visible = false;
        vis.rod.visible = false;
        vis.ramShadow.visible = false;
        vis.ramHead.visible = false;
        if (vis.anvilG) vis.anvilG.visible = false;
        if (vis.slamWarnG) vis.slamWarnG.alpha = 0;
      } else {
        vis.housingShadow.visible = true;
        vis.housing.visible = true;
        vis.rodShadow.visible = true;
        vis.rod.visible = true;
        vis.ramShadow.visible = true;
        vis.ramHead.visible = true;
        if (vis.anvilG) vis.anvilG.visible = true;
        let schedAlpha = 1;
        if (schedPhase === 'telegraph') {
          schedAlpha = 0.16 + 0.16 * (0.5 + 0.5 * Math.sin(visualSimTime * 5.5));
        } else if (schedPhase === 'appearing') {
          schedAlpha = scheduleAppearAlpha(ps, visualSimTime);
        }
        vis.housingShadow.alpha = schedAlpha;
        vis.housing.alpha = schedAlpha;
        vis.rodShadow.alpha = schedAlpha;
        vis.rod.alpha = schedAlpha;
        vis.ramShadow.alpha = schedAlpha;
        vis.ramHead.alpha = schedAlpha;
        if (vis.anvilG) vis.anvilG.alpha = schedAlpha;
      }

      // Deterministic slam telegraph & active crush glow strip (driven purely by phase01 — works while scrubbing!)
      if (vis.slamWarnG) {
        if (ps.phase01 >= 0.48 && ps.phase01 < 0.62) {
          // Poised telegraph pulse right before slamming down
          const p = (ps.phase01 - 0.48) / 0.14;
          vis.slamWarnG.alpha = 0.35 + 0.55 * (0.5 + 0.5 * Math.sin(p * Math.PI * 4));
        } else if (ps.phase01 >= 0.62 && ps.phase01 < 0.88) {
          vis.slamWarnG.alpha = 0.95;
        } else {
          vis.slamWarnG.alpha = 0;
        }
      }
    }

    // Deterministic Boost Pad scrolling chevrons driven purely from visualSimTime (zero allocations)
    for (let i = 0; i < this.boostPadNodes.length; i++) {
      const bp = this.boostPadNodes[i] as BoostPadVisual;
      this.applyScheduleVisual(bp.root, bp.sched, visualSimTime);
      if (!bp.root.visible) continue;
      const travelSpan = Math.max(24, bp.widthPx - 28);
      const halfSpan = travelSpan * 0.5;
      const chevs = bp.chevrons;
      const nChev = chevs.length;
      for (let c = 0; c < nChev; c++) {
        const ch = chevs[c] as Graphics;
        const raw = (visualSimTime * 1.9 + c / nChev) % 1;
        const u = raw < 0 ? raw + 1 : raw;
        ch.x = -halfSpan + u * travelSpan;
        ch.alpha = 0.22 + 0.78 * Math.sin(u * Math.PI);
      }
    }

    // Deterministic placeable Conveyor Belt chevron scrolling driven by visualSimTime (zero allocations)
    for (let i = 0; i < this.conveyorBeltNodes.length; i++) {
      const cb = this.conveyorBeltNodes[i] as ConveyorBeltVisual;
      this.applyScheduleVisual(cb.root, cb.sched, visualSimTime);
      if (!cb.root.visible) continue;
      if (Math.abs(cb.speedMps) > 1e-4) {
        const raw = (visualSimTime * cb.speedMps * PPM) % BELT_CHEVRON_PITCH;
        const offset = raw < 0 ? raw + BELT_CHEVRON_PITCH : raw;
        cb.stripG.x = offset - BELT_CHEVRON_PITCH;
      }
    }

    // Scheduled per-shape static nodes + scheduled finish gates (ghost telegraph / pop-in / hide)
    for (const node of this.scheduledStaticNodes) {
      this.applyScheduleVisual(node.root, node.shape, visualSimTime);
    }
    for (const fgNode of this.finishGateRoots) {
      this.applyScheduleVisual(fgNode.root, fgNode.gate, visualSimTime);
    }

    // Subtle deterministic pulse on FINISH GATE laser thresholds (zero allocations)
    if (this.finishBeacons.length > 0) {
      const pulseAlpha = 0.55 + 0.25 * Math.sin(visualSimTime * 5.2);
      for (let i = 0; i < this.finishBeacons.length; i++) {
        (this.finishBeacons[i] as Graphics).alpha = pulseAlpha;
      }
    }

    const decay = dtRenderSec > 0 ? Math.min(0.25, Math.max(0.004, dtRenderSec) * 4.5) : 0;
    if (decay > 0) {
      for (const bp of this.boostPadNodes) {
        if (bp.flashAlpha > 0) {
          bp.flashAlpha = Math.max(0, bp.flashAlpha - decay * 1.2);
          bp.flashG.alpha = bp.flashAlpha * 0.92;
        }
      }
      for (const ps of this.pistonNodes) {
        if (ps.anvilFlashAlpha > 0) {
          ps.anvilFlashAlpha = Math.max(0, ps.anvilFlashAlpha - decay * 0.9);
          if (ps.anvilFlashG) ps.anvilFlashG.alpha = ps.anvilFlashAlpha * 0.95;
        }
        if (this.theme === 'industrial25d' && ps.flashAlpha > 0) {
          ps.flashAlpha = Math.max(0, ps.flashAlpha - decay);
          ps.ramFlash.alpha = ps.flashAlpha * 0.78;
        }
      }
      if (this.theme === 'industrial25d') {
        for (const peg of this.pegNodes) {
          if (peg.flashAlpha > 0) {
            peg.flashAlpha = Math.max(0, peg.flashAlpha - decay);
            peg.halo.alpha = 0.28 + peg.flashAlpha * 0.65;
            peg.halo.scale.set(peg.baseScale * (1 + peg.flashAlpha * 0.42));
          }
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
    for (const ps of this.pistonNodes) {
      ps.housingShadow.destroy({ children: true });
      ps.housing.destroy({ children: true });
      ps.rodShadow.destroy();
      ps.rod.destroy();
      ps.ramShadow.destroy({ children: true });
      ps.ramHead.destroy({ children: true });
      ps.anvilG?.destroy();
      ps.anvilFlashG?.destroy();
    }
    this.pistonNodes = [];
    this.pistonByCollider.clear();
    this.pistonById.clear();
    for (const peg of this.pegNodes) {
      peg.halo.destroy();
    }
    this.pegNodes = [];
    for (const cb of this.conveyorBeltNodes) {
      cb.root.destroy({ children: true });
    }
    this.conveyorBeltNodes = [];
    for (const node of this.scheduledStaticNodes) {
      node.root.destroy({ children: true });
    }
    this.scheduledStaticNodes = [];
    this.finishGateRoots = [];
    for (const bp of this.boostPadNodes) {
      bp.root.destroy({ children: true });
    }
    this.boostPadNodes = [];
    this.boostPadById.clear();
    const oldGate = this.finishGateContainer.removeChildren();
    for (const ch of oldGate) ch.destroy({ children: true });
    this.finishBeacons = [];
  }

  private buildFlat(arena: Arena): void {
    this.shadowG.clear();
    this.additiveG.clear();
    const g = this.staticG.clear();

    for (const shape of arena.statics) {
      // On conveyor arenas, let BackdropLayer's animated conveyor belt occupy the floor surface
      if (arena.conveyorSpeed > 0 && shape.kind === 'basin') continue;
      if (hasSchedule(shape)) {
        this.buildScheduledStaticFlat(shape);
        continue;
      }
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

    for (const p of arena.pistons) {
      this.buildPistonFlat(p, g);
    }

    for (const cb of arena.conveyorBelts) {
      this.buildConveyorBeltFlat(cb);
    }

    for (const bp of arena.boostPads) {
      this.buildBoostPadFlat(bp);
    }

    if (arena.finishLineX !== null) {
      this.buildFinishGate(arena, false);
    }
    for (const fg of arena.finishGates) {
      this.buildOrientedFinishGate(fg, false);
    }
  }

  /** Builds an individual pooled node for a scheduled static (2D Blueprint theme). */
  private buildScheduledStaticFlat(shape: StaticObstacleShape): void {
    const root = new Container();
    const g = new Graphics();
    const color = OBSTACLE_COLORS[shape.kind];
    const pts = shape.points.flatMap((p) => [p.x * PPM, p.y * PPM]);
    g.poly(pts, true).stroke({ width: 10, color, alpha: 0.12 });
    g.poly(pts, true).fill({ color: THEME.bgCard, alpha: 0.92 }).stroke({ width: 3, color, alpha: 0.95 });
    root.addChild(g);
    this.scheduledStaticContainer.addChild(root);
    this.scheduledStaticNodes.push({ shape, root });
  }

  /** Builds an individual pooled node for a scheduled static (2.5D Sci-Fi theme). */
  private buildScheduledStatic25D(arena: Arena, shape: StaticObstacleShape): void {
    const root = new Container();
    const sh = new Graphics();
    const g = new Graphics();
    const add = new Graphics();
    add.blendMode = 'add';
    root.addChild(sh, g, add);
    if (shape.kind === 'peg') {
      this.drawPeg25D(shape, sh, g, root);
    } else if (shape.kind === 'splitter') {
      this.drawSplitter25D(shape, sh, g, add);
    } else if (this.isOverheadGantryBeam(arena, shape)) {
      this.drawOverheadGantry25D(arena, shape, sh, g, add);
    } else {
      this.drawStructural25D(shape, sh, g, add);
    }
    this.scheduledStaticContainer.addChild(root);
    this.scheduledStaticNodes.push({ shape, root });
  }

  private buildIndustrial25D(arena: Arena): void {
    const sh = this.shadowG.clear();
    const g = this.staticG.clear();
    const add = this.additiveG.clear();

    for (const shape of arena.statics) {
      // On conveyor arenas, let BackdropLayer's animated conveyor belt & floor anvils show cleanly
      if (arena.conveyorSpeed > 0 && shape.kind === 'basin') continue;
      if (hasSchedule(shape)) {
        this.buildScheduledStatic25D(arena, shape);
        continue;
      }
      if (shape.kind === 'peg') {
        this.drawPeg25D(shape, sh, g);
      } else if (shape.kind === 'splitter') {
        this.drawSplitter25D(shape, sh, g, add);
      } else if (this.isOverheadGantryBeam(arena, shape)) {
        this.drawOverheadGantry25D(arena, shape, sh, g, add);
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

    // Kinetic Hydraulic Pistons (2.5D Industrial Sci-Fi)
    for (const p of arena.pistons) {
      this.buildPiston25D(p);
    }

    // Placeable Conveyor Belts (2.5D Industrial Sci-Fi)
    for (const cb of arena.conveyorBelts) {
      this.buildConveyorBelt25D(cb);
    }

    // Directional Boost Pads (2.5D Industrial Sci-Fi)
    for (const bp of arena.boostPads) {
      this.buildBoostPad25D(bp);
    }

    if (arena.finishLineX !== null) {
      this.buildFinishGate(arena, true);
    }
    for (const fg of arena.finishGates) {
      this.buildOrientedFinishGate(fg, true);
    }
  }

  /**
   * Pre-builds 2D Blueprint schematic piston using shared `getPistonLocalDims()` (Guardrail #2).
   * Works cleanly for vertical, horizontal, upward, downward, and diagonal axes with zero stretching.
   */
  private buildPistonFlat(p: PistonObstacle, staticG: Graphics): void {
    const color = OBSTACLE_COLORS.piston;
    const dims = getPistonLocalDims(p);
    const depthPx = dims.depth * PPM;
    const spanPx = dims.span * PPM;
    const halfDepth = depthPx * 0.5;
    const halfSpan = spanPx * 0.5;
    const axisAngle = dims.angle;
    const travelPx = p.travel * PPM;
    const crushOn = p.crushEnabled ?? p.crushesOrbs;
    const isLegacyVerticalDown =
      Math.abs(p.axisX) < 1e-6 && p.axisY > 0.999999 && p.anvilPos == null;

    const anchorX = isLegacyVerticalDown
      ? p.originX * PPM
      : p.originX * PPM - p.axisX * (halfDepth + 10);
    const anchorY = isLegacyVerticalDown
      ? Math.max(0, p.originY * PPM - halfDepth - 18)
      : p.originY * PPM - p.axisY * (halfDepth + 10);

    // 1. Static dashed stroke-range track guide along thrust axis
    const trackLen = isLegacyVerticalDown
      ? Math.max(20, p.anvilY * PPM - anchorY)
      : travelPx + halfDepth * 2 + 10;
    const dashLen = 14;
    const gapLen = 10;
    for (let d = 0; d < trackLen; d += dashLen + gapLen) {
      const d1 = Math.min(trackLen, d + dashLen);
      staticG
        .moveTo(anchorX + p.axisX * d, anchorY + p.axisY * d)
        .lineTo(anchorX + p.axisX * d1, anchorY + p.axisY * d1)
        .stroke({ width: 2, color, alpha: 0.36 });
    }

    // End-stop tick mark when non-legacy
    if (!isLegacyVerticalDown) {
      const endX = p.originX * PPM + p.axisX * (travelPx + halfDepth);
      const endY = p.originY * PPM + p.axisY * (travelPx + halfDepth);
      const perpX = -p.axisY;
      const perpY = p.axisX;
      staticG
        .moveTo(endX - perpX * halfSpan * 0.85, endY - perpY * halfSpan * 0.85)
        .lineTo(endX + perpX * halfSpan * 0.85, endY + perpY * halfSpan * 0.85)
        .stroke({ width: 2, color, alpha: 0.55 });
    }

    // Rotated mounting collar anchored at (anchorX, anchorY) (zero stretching at any angle)
    const housingShadow = new Container();
    housingShadow.visible = false;
    const housing = new Container();
    const housingG = new Graphics();
    const collarDepth = 22;
    const collarSpan = spanPx * 0.72;
    housingG
      .rect(-collarDepth, -collarSpan * 0.5, collarDepth, collarSpan)
      .fill({ color: THEME.bgCard, alpha: 0.95 })
      .stroke({ width: 2, color: THEME.cyan, alpha: 0.75 });
    housing.addChild(housingG);
    housing.position.set(anchorX, anchorY);
    housing.rotation = axisAngle;

    // Recessed steel anvil plate + slam flash overlay for crushing presses
    let anvilG: Graphics | null = null;
    let anvilFlashG: Graphics | null = null;
    if (crushOn) {
      const anvilPos =
        p.anvilPos !== undefined && p.anvilPos !== null && Number.isFinite(p.anvilPos)
          ? p.anvilPos
          : isLegacyVerticalDown
            ? p.anvilY
            : null;
      if (anvilPos !== null) {
        const originProj = p.originX * p.axisX + p.originY * p.axisY;
        const deltaM = anvilPos - originProj;
        const axPx = (p.originX + p.axisX * deltaM) * PPM;
        const ayPx = (p.originY + p.axisY * deltaM) * PPM;
        const anvilSpan = spanPx + 12;
        anvilG = new Graphics();
        anvilG
          .rect(0, -anvilSpan * 0.5, 18, anvilSpan)
          .fill({ color: 0x0f172a, alpha: 0.98 })
          .stroke({ width: 2, color, alpha: 0.9 });
        anvilG.position.set(axPx, ayPx);
        anvilG.rotation = axisAngle;

        anvilFlashG = new Graphics();
        anvilFlashG
          .rect(-6, -anvilSpan * 0.5 - 4, 22, anvilSpan + 8)
          .fill({ color: THEME.amber, alpha: 0.55 })
          .stroke({ width: 3, color: 0xfef08a, alpha: 0.95 });
        anvilFlashG.position.set(axPx, ayPx);
        anvilFlashG.rotation = axisAngle;
        anvilFlashG.blendMode = 'add';
        anvilFlashG.alpha = 0;
      }
    }

    // 2. Telescoping rod oriented by axisAngle (unit length = 100px along +X)
    const rodShadow = new Graphics();
    rodShadow.visible = false;
    const rod = new Graphics();
    const rodThick = Math.max(12, Math.min(28, Math.min(depthPx, spanPx) * 0.24));
    rod
      .rect(0, -rodThick * 0.5, PISTON_ROD_UNIT_LEN, rodThick)
      .fill({ color: THEME.bgCard, alpha: 0.95 })
      .stroke({ width: 2, color: THEME.cyan, alpha: 0.85 })
      .moveTo(0, 0)
      .lineTo(PISTON_ROD_UNIT_LEN, 0)
      .stroke({ width: 1.2, color, alpha: 0.65 });
    rod.position.set(anchorX, anchorY);
    rod.rotation = axisAngle;

    // 3. Moving schematic ram head rotated strictly by axisAngle (local +X = leading strike face)
    const ramShadow = new Container();
    ramShadow.visible = false;
    const ramHead = new Container();
    const headG = new Graphics();
    headG.rect(-halfDepth, -halfSpan, depthPx, spanPx).stroke({ width: 8, color, alpha: 0.14 });
    headG
      .rect(-halfDepth, -halfSpan, depthPx, spanPx)
      .fill({ color: THEME.bgCard, alpha: 0.96 })
      .stroke({ width: 3, color, alpha: 0.98 });
    headG
      .moveTo(-halfDepth + 6, -halfSpan + 6)
      .lineTo(halfDepth - 6, halfSpan - 6)
      .moveTo(halfDepth - 6, -halfSpan + 6)
      .lineTo(-halfDepth + 6, halfSpan - 6)
      .stroke({ width: 1.4, color, alpha: 0.35 });
    // Leading +X strike edge bar
    headG.rect(halfDepth - 6, -halfSpan + 2, 6, spanPx - 4).fill({ color: 0xfef08a, alpha: 0.94 });

    let slamWarnG: Graphics | null = null;
    if (crushOn) {
      slamWarnG = new Graphics();
      slamWarnG
        .rect(halfDepth - 10, -halfSpan - 2, 12, spanPx + 4)
        .fill({ color: THEME.crimson, alpha: 0.65 })
        .stroke({ width: 2, color: THEME.amber, alpha: 0.95 });
      slamWarnG.blendMode = 'add';
      slamWarnG.alpha = 0;
    }

    const ramFlash = new Graphics();
    ramFlash.alpha = 0;
    if (slamWarnG) ramHead.addChild(headG, slamWarnG, ramFlash);
    else ramHead.addChild(headG, ramFlash);

    const initX = p.x * PPM;
    const initY = p.y * PPM;
    ramHead.position.set(initX, initY);
    ramHead.rotation = axisAngle;
    ramShadow.rotation = axisAngle;
    const initProj = (initX - anchorX) * p.axisX + (initY - anchorY) * p.axisY;
    rod.scale.x = Math.max(4, initProj - halfDepth + 6) / PISTON_ROD_UNIT_LEN;

    this.pistonContainer.addChild(housingShadow, rodShadow, rod, housing, ramShadow, ramHead);
    if (anvilG) this.pistonContainer.addChild(anvilG);
    if (anvilFlashG) this.pistonContainer.addChild(anvilFlashG);
    const vis: PistonVisual = {
      pistonId: p.id,
      colliderHandle: p.colliderHandle,
      crushesOrbs: crushOn,
      anchorX,
      anchorY,
      axisX: p.axisX,
      axisY: p.axisY,
      backHalfPx: halfDepth,
      halfWPx: Math.max(halfDepth, halfSpan),
      halfHPx: Math.max(halfDepth, halfSpan),
      housingShadow,
      housing,
      rodShadow,
      rod,
      ramShadow,
      ramHead,
      ramFlash,
      slamWarnG,
      anvilG,
      anvilFlashG,
      currentX: initX,
      currentY: initY,
      flashAlpha: 0,
      anvilFlashAlpha: 0,
    };
    this.pistonNodes.push(vis);
    this.pistonByCollider.set(p.colliderHandle, vis);
    this.pistonById.set(p.id, vis);
  }

  /**
   * Pre-builds 2.5D Industrial Sci-Fi piston using shared `getPistonLocalDims()` (Guardrail #2).
   * Mounting housing, chrome shaft, and caution-striped ram head rotate cleanly to any `(axisX, axisY)`
   * with zero stretching and the caution face strictly on local `+X`.
   */
  private buildPiston25D(p: PistonObstacle): void {
    const color = OBSTACLE_COLORS.piston;
    const dims = getPistonLocalDims(p);
    const depthPx = dims.depth * PPM;
    const spanPx = dims.span * PPM;
    const halfDepth = depthPx * 0.5;
    const halfSpan = spanPx * 0.5;
    const axisAngle = dims.angle;
    const crushOn = p.crushEnabled ?? p.crushesOrbs;
    const isLegacyVerticalDown =
      Math.abs(p.axisX) < 1e-6 && p.axisY > 0.999999 && p.anvilPos == null;

    const anchorX = isLegacyVerticalDown
      ? p.originX * PPM
      : p.originX * PPM - p.axisX * (halfDepth + 10);
    const anchorY = isLegacyVerticalDown
      ? Math.max(0, p.originY * PPM - halfDepth - 18)
      : p.originY * PPM - p.axisY * (halfDepth + 10);

    // 1. Stationary recessed armored housing mount (rotated cleanly to axisAngle, zero stretch)
    const housingDepth = isLegacyVerticalDown ? 44 : 30;
    const housingSpan = isLegacyVerticalDown ? spanPx * 0.84 : spanPx * 1.1;
    const housingX0 = isLegacyVerticalDown ? -housingDepth + 8 : -housingDepth + 4;
    const housingY0 = -housingSpan * 0.5;

    const housingShadow = new Container();
    const hShG = new Graphics();
    hShG.rect(housingX0, housingY0, housingDepth, housingSpan).fill({
      color: THEME.shadowColor,
      alpha: 0.62,
    });
    housingShadow.addChild(hShG);
    housingShadow.position.set(anchorX + SHADOW_DX, anchorY + SHADOW_DY);
    housingShadow.rotation = axisAngle;

    const housing = new Container();
    const hG = new Graphics();
    hG.rect(housingX0, housingY0, housingDepth, housingSpan)
      .fill({ color: THEME.bulkheadPlate, alpha: 1 })
      .stroke({ width: 2, color: THEME.bulkheadBevel, alpha: 0.95 })
      .rect(housingX0 + 6, housingY0 + 8, Math.max(6, housingDepth - 12), Math.max(6, housingSpan - 16))
      .fill({ color: 0x0b111e, alpha: 0.96 });
    const midHx = housingX0 + housingDepth * 0.5;
    hG.circle(midHx, housingY0 + 14, 2.8)
      .fill({ color: 0x94a3b8, alpha: 0.9 })
      .circle(midHx, housingY0 + housingSpan - 14, 2.8)
      .fill({ color: 0x94a3b8, alpha: 0.9 })
      .circle(midHx, 0, 4.6)
      .fill({ color, alpha: 0.96 });
    housing.addChild(hG);
    housing.position.set(anchorX, anchorY);
    housing.rotation = axisAngle;

    // Recessed glowing steel anvil plate for crushing presses (supports arbitrary axis anvilPos)
    let anvilG: Graphics | null = null;
    let anvilFlashG: Graphics | null = null;
    if (crushOn) {
      const anvilPos =
        p.anvilPos !== undefined && p.anvilPos !== null && Number.isFinite(p.anvilPos)
          ? p.anvilPos
          : isLegacyVerticalDown
            ? p.anvilY
            : null;
      if (anvilPos !== null) {
        const originProj = p.originX * p.axisX + p.originY * p.axisY;
        const deltaM = anvilPos - originProj;
        const axPx = (p.originX + p.axisX * deltaM) * PPM;
        const ayPx = (p.originY + p.axisY * deltaM) * PPM;
        const anvilSpan = spanPx + 16;
        const anvilDepth = 26;

        anvilG = new Graphics();
        anvilG
          .rect(0, -anvilSpan * 0.5, anvilDepth, anvilSpan)
          .fill({ color: 0x111827, alpha: 1 })
          .stroke({ width: 2.2, color: THEME.bulkheadBevel, alpha: 0.95 })
          .rect(4, -anvilSpan * 0.5 + 6, anvilDepth - 10, anvilSpan - 12)
          .fill({ color: 0x1e293b, alpha: 0.95 })
          .moveTo(2, -anvilSpan * 0.5 + 4)
          .lineTo(2, anvilSpan * 0.5 - 4)
          .stroke({ width: 3.2, color: THEME.amber, alpha: 0.92 })
          .circle(anvilDepth * 0.55, -anvilSpan * 0.5 + 12, 2.4)
          .fill({ color: 0x94a3b8, alpha: 0.9 })
          .circle(anvilDepth * 0.55, anvilSpan * 0.5 - 12, 2.4)
          .fill({ color: 0x94a3b8, alpha: 0.9 });
        anvilG.position.set(axPx, ayPx);
        anvilG.rotation = axisAngle;

        anvilFlashG = new Graphics();
        anvilFlashG
          .roundRect(-10, -anvilSpan * 0.5 - 8, anvilDepth + 14, anvilSpan + 16, 4)
          .fill({ color: THEME.lava, alpha: 0.55 })
          .stroke({ width: 4, color: 0xfef08a, alpha: 0.98 });
        anvilFlashG.position.set(axPx, ayPx);
        anvilFlashG.rotation = axisAngle;
        anvilFlashG.blendMode = 'add';
        anvilFlashG.alpha = 0;
      }
    }

    // 2. Telescoping gunmetal/chrome hydraulic rod oriented via axisAngle
    const rodThick = Math.max(18, Math.min(44, spanPx * 0.34));
    const rodShadow = new Graphics();
    rodShadow
      .rect(0, -rodThick * 0.5, PISTON_ROD_UNIT_LEN, rodThick)
      .fill({ color: THEME.shadowColor, alpha: 0.52 });
    rodShadow.position.set(anchorX + SHADOW_DX, anchorY + SHADOW_DY);
    rodShadow.rotation = axisAngle;

    const rod = new Graphics();
    rod
      .rect(0, -rodThick * 0.5, PISTON_ROD_UNIT_LEN, rodThick)
      .fill({ color: 0x334155, alpha: 1 })
      .stroke({ width: 1.5, color: 0x0f172a, alpha: 0.95 })
      .rect(0, -rodThick * 0.34, PISTON_ROD_UNIT_LEN, rodThick * 0.68)
      .fill({ color: 0x64748b, alpha: 0.95 })
      .rect(0, -rodThick * 0.28, PISTON_ROD_UNIT_LEN, rodThick * 0.22)
      .fill({ color: 0xe2e8f0, alpha: 0.88 })
      .rect(0, rodThick * 0.16, PISTON_ROD_UNIT_LEN, rodThick * 0.16)
      .fill({ color: 0x1e293b, alpha: 0.88 });
    rod.position.set(anchorX, anchorY);
    rod.rotation = axisAngle;

    // 3. Moving 2.5D extruded beveled steel ram head rotated strictly by axisAngle
    //    Local +X (+halfDepth) is ALWAYS the leading strike/crush face!
    const ramShadow = new Container();
    const shG = new Graphics();
    shG.roundRect(-halfDepth, -halfSpan, depthPx, spanPx, 4).fill({
      color: THEME.shadowColor,
      alpha: 0.64,
    });
    ramShadow.addChild(shG);

    const ramHead = new Container();
    const headG = new Graphics();

    // Subtle extruded depth lip along back/side edge
    headG
      .roundRect(-halfDepth - 3, -halfSpan + 4, depthPx + 3, spanPx, 4)
      .fill({ color: THEME.extrudeDepth, alpha: 0.96 })
      .stroke({ width: 1.4, color: THEME.bulkheadBevel, alpha: 0.72 });

    // Armored steel head chassis
    headG
      .roundRect(-halfDepth, -halfSpan, depthPx, spanPx, 4)
      .fill({ color: 0x1e293b, alpha: 0.99 })
      .stroke({ width: 2.2, color: THEME.bulkheadBevel, alpha: 0.96 });

    headG
      .rect(-halfDepth + 8, -halfSpan + 8, Math.max(8, depthPx - 16), Math.max(8, spanPx - 16))
      .fill({ color: 0x0f172a, alpha: 0.92 })
      .stroke({ width: 1.2, color: 0x334155, alpha: 0.8 });

    // Yellow/black industrial caution stripe band strictly on leading +X face
    const stripeZoneW = Math.min(34, Math.max(14, depthPx * 0.3));
    const szLeft = halfDepth - stripeZoneW - 8;
    const szTop = -halfSpan + 6;
    const szH = Math.max(8, spanPx - 12);
    headG.rect(szLeft, szTop, stripeZoneW, szH).fill({ color: 0x090d14, alpha: 1 });
    const stripePitch = 18;
    for (let sy = 0; sy < szH; sy += stripePitch) {
      const y0 = szTop + sy;
      const y1 = Math.min(szTop + szH, y0 + 9);
      const tilt = Math.min(9, szTop + szH - y0);
      headG
        .poly(
          [
            szLeft,
            y0,
            szLeft + stripeZoneW,
            Math.min(szTop + szH, y0 + tilt),
            szLeft + stripeZoneW,
            Math.min(szTop + szH, y1 + tilt),
            szLeft,
            y1,
          ],
          true,
        )
        .fill({ color, alpha: 0.96 });
    }
    headG.rect(szLeft, szTop, stripeZoneW, szH).stroke({ width: 1.2, color: 0x475569, alpha: 0.85 });

    // Back steel bevel highlight + gleaming leading +X striking steel plate
    headG
      .moveTo(-halfDepth + 2, -halfSpan + 4)
      .lineTo(-halfDepth + 2, halfSpan - 4)
      .stroke({ width: 2.2, color: THEME.specularEdge, alpha: 0.82 });
    headG.rect(halfDepth - 6, -halfSpan + 2, 6, spanPx - 4).fill({ color: 0xfde68a, alpha: 0.96 });

    // Rear mounting bolts
    const boltX = -halfDepth + 16;
    headG
      .circle(boltX, -halfSpan + 16, 2.6)
      .fill({ color: 0x94a3b8, alpha: 0.9 })
      .circle(boltX, halfSpan - 16, 2.6)
      .fill({ color: 0x94a3b8, alpha: 0.9 });

    let slamWarnG: Graphics | null = null;
    if (crushOn) {
      slamWarnG = new Graphics();
      slamWarnG
        .rect(halfDepth - 12, -halfSpan - 2, 14, spanPx + 4)
        .fill({ color: THEME.crimson, alpha: 0.72 })
        .stroke({ width: 2.5, color: 0xfef08a, alpha: 0.96 });
      slamWarnG.blendMode = 'add';
      slamWarnG.alpha = 0;
    }

    const ramFlash = new Graphics();
    ramFlash
      .roundRect(-halfDepth - 2, -halfSpan - 2, depthPx + 4, spanPx + 4, 5)
      .fill({ color, alpha: 0.35 })
      .stroke({ width: 4, color: 0xfef08a, alpha: 0.98 });
    ramFlash.blendMode = 'add';
    ramFlash.alpha = 0;

    if (slamWarnG) ramHead.addChild(headG, slamWarnG, ramFlash);
    else ramHead.addChild(headG, ramFlash);

    const initX = p.x * PPM;
    const initY = p.y * PPM;
    ramHead.position.set(initX, initY);
    ramHead.rotation = axisAngle;
    ramShadow.position.set(initX + SHADOW_DX, initY + SHADOW_DY);
    ramShadow.rotation = axisAngle;
    const initProj = (initX - anchorX) * p.axisX + (initY - anchorY) * p.axisY;
    const initScaleX = Math.max(4, initProj - halfDepth + 6) / PISTON_ROD_UNIT_LEN;
    rod.scale.x = initScaleX;
    rodShadow.scale.x = initScaleX;

    this.pistonContainer.addChild(housingShadow, rodShadow, rod, housing, ramShadow, ramHead);
    if (anvilG) this.pistonContainer.addChild(anvilG);
    if (anvilFlashG) this.pistonContainer.addChild(anvilFlashG);
    const vis: PistonVisual = {
      pistonId: p.id,
      colliderHandle: p.colliderHandle,
      crushesOrbs: crushOn,
      anchorX,
      anchorY,
      axisX: p.axisX,
      axisY: p.axisY,
      backHalfPx: halfDepth,
      halfWPx: Math.max(halfDepth, halfSpan),
      halfHPx: Math.max(halfDepth, halfSpan),
      housingShadow,
      housing,
      rodShadow,
      rod,
      ramShadow,
      ramHead,
      ramFlash,
      slamWarnG,
      anvilG,
      anvilFlashG,
      currentX: initX,
      currentY: initY,
      flashAlpha: 0,
      anvilFlashAlpha: 0,
    };
    this.pistonNodes.push(vis);
    this.pistonByCollider.set(p.colliderHandle, vis);
    this.pistonById.set(p.id, vis);
  }

  /**
   * Pre-builds a placeable 2D Blueprint Conveyor Belt (Guardrail #1: reverses chevron orientation
   * when `belt.speed < 0` so `<<<` arrows visually point left while scrolling left).
   */
  private buildConveyorBeltFlat(belt: ConveyorBeltObstacle): void {
    const color = OBSTACLE_COLORS.conveyorBelt;
    const wPx = belt.width * PPM;
    const hPx = belt.height * PPM;
    const halfW = wPx * 0.5;
    const halfH = hPx * 0.5;
    const rollerR = Math.max(8, halfH * 0.82);
    const dirSign = belt.speed < 0 ? -1 : 1;

    const root = new Container();
    root.position.set(belt.x * PPM, belt.y * PPM);
    root.rotation = belt.angle;

    const baseG = new Graphics();
    baseG
      .roundRect(-halfW, -halfH, wPx, hPx, rollerR)
      .fill({ color: THEME.bgCard, alpha: 0.94 })
      .stroke({ width: 2.5, color, alpha: 0.96 });

    const stripW = Math.max(12, wPx - rollerR * 2 - 4);
    const stripH = Math.max(10, hPx - 8);
    const halfStripW = stripW * 0.5;
    const chevHalfH = Math.max(4, stripH * 0.34);

    const maskG = new Graphics();
    maskG.rect(-halfStripW, -stripH * 0.5, stripW, stripH).fill({ color: 0xffffff, alpha: 1 });

    const stripG = new Graphics();
    const startX = -halfStripW - BELT_CHEVRON_PITCH;
    const endX = halfStripW + BELT_CHEVRON_PITCH * 2;
    for (let x = startX; x <= endX; x += BELT_CHEVRON_PITCH) {
      // Dashed shaft + directional arrowhead pointing along dirSign (+X or -X)
      stripG
        .moveTo(x - dirSign * 9, 0)
        .lineTo(x + dirSign * 4, 0)
        .stroke({ width: 2, color, alpha: 0.72 })
        .moveTo(x - dirSign * 1, -chevHalfH)
        .lineTo(x + dirSign * 7, 0)
        .lineTo(x - dirSign * 1, chevHalfH)
        .stroke({ width: 2.4, color, alpha: 0.96 });
    }
    stripG.mask = maskG;

    const rollerG = new Graphics();
    const rx = Math.max(0, halfW - rollerR);
    rollerG
      .circle(-rx, 0, rollerR * 0.72)
      .fill({ color: THEME.bgArena, alpha: 0.98 })
      .stroke({ width: 2, color, alpha: 0.95 })
      .circle(-rx, 0, 3)
      .fill({ color: 0xa5f3fc, alpha: 0.95 })
      .circle(rx, 0, rollerR * 0.72)
      .fill({ color: THEME.bgArena, alpha: 0.98 })
      .stroke({ width: 2, color, alpha: 0.95 })
      .circle(rx, 0, 3)
      .fill({ color: 0xa5f3fc, alpha: 0.95 });

    root.addChild(baseG, stripG, maskG, rollerG);
    this.conveyorBeltContainer.addChild(root);
    this.conveyorBeltNodes.push({ root, stripG, speedMps: belt.speed, sched: belt });
  }

  /**
   * Pre-builds a placeable 2.5D Industrial Sci-Fi Conveyor Belt: dark steel chassis,
   * glowing top deck rail, circular end rollers, and masked scrolling cyan vector chevrons
   * (Guardrail #1: mirrors chevron arrows `<<<` when `belt.speed < 0` with matching scroll sign).
   */
  private buildConveyorBelt25D(belt: ConveyorBeltObstacle): void {
    const color = OBSTACLE_COLORS.conveyorBelt;
    const wPx = belt.width * PPM;
    const hPx = belt.height * PPM;
    const halfW = wPx * 0.5;
    const halfH = hPx * 0.5;
    const rollerR = Math.max(9, halfH * 0.88);
    const dirSign = belt.speed < 0 ? -1 : 1;

    const root = new Container();
    root.position.set(belt.x * PPM, belt.y * PPM);
    root.rotation = belt.angle;

    const shadowG = new Graphics();
    shadowG
      .roundRect(-halfW + 6, -halfH + 9, wPx, hPx + 4, rollerR)
      .fill({ color: THEME.shadowColor, alpha: 0.58 });

    const chassisG = new Graphics();
    // Extruded steel under-skirt
    chassisG
      .roundRect(-halfW, -halfH + 6, wPx, hPx, rollerR)
      .fill({ color: THEME.extrudeDepth, alpha: 0.98 })
      .stroke({ width: 1.5, color: THEME.bulkheadBevel, alpha: 0.7 });
    // Armored gunmetal belt housing
    chassisG
      .roundRect(-halfW, -halfH, wPx, hPx, rollerR)
      .fill({ color: 0x111827, alpha: 0.99 })
      .stroke({ width: 2.2, color: THEME.bulkheadBevel, alpha: 0.95 });

    const stripW = Math.max(12, wPx - rollerR * 2 - 2);
    const stripH = Math.max(10, hPx - 10);
    const halfStripW = stripW * 0.5;
    const chevHalfH = Math.max(4, stripH * 0.36);

    // Recessed dark belt track bed
    chassisG
      .rect(-halfStripW, -stripH * 0.5, stripW, stripH)
      .fill({ color: 0x090f1c, alpha: 0.96 });

    const maskG = new Graphics();
    maskG.rect(-halfStripW, -stripH * 0.5, stripW, stripH).fill({ color: 0xffffff, alpha: 1 });

    const stripG = new Graphics();
    const startX = -halfStripW - BELT_CHEVRON_PITCH;
    const endX = halfStripW + BELT_CHEVRON_PITCH * 2;
    for (let x = startX; x <= endX; x += BELT_CHEVRON_PITCH) {
      // Industrial rubber slat seam + double glowing cyan chevrons pointing along dirSign
      stripG
        .moveTo(x - dirSign * 14, -stripH * 0.48)
        .lineTo(x - dirSign * 14, stripH * 0.48)
        .stroke({ width: 1.8, color: 0x1e293b, alpha: 0.9 })
        .moveTo(x - dirSign * 6, -chevHalfH)
        .lineTo(x + dirSign * 3, 0)
        .lineTo(x - dirSign * 6, chevHalfH)
        .stroke({ width: 3.2, color, alpha: 0.94 })
        .moveTo(x + dirSign * 3, -chevHalfH * 0.82)
        .lineTo(x + dirSign * 11, 0)
        .lineTo(x + dirSign * 3, chevHalfH * 0.82)
        .stroke({ width: 2.2, color: 0xa5f3fc, alpha: 0.72 });
    }
    stripG.mask = maskG;

    // Top-deck specular cyan drive rail + circular steel end rollers
    const trimG = new Graphics();
    trimG
      .moveTo(-halfW + rollerR, -halfH + 2)
      .lineTo(halfW - rollerR, -halfH + 2)
      .stroke({ width: 2.6, color: THEME.specularEdge, alpha: 0.95 })
      .moveTo(-halfW + rollerR, halfH - 2)
      .lineTo(halfW - rollerR, halfH - 2)
      .stroke({ width: 1.8, color: 0x334155, alpha: 0.9 });

    const rx = Math.max(0, halfW - rollerR);
    for (const cx of [-rx, rx]) {
      trimG
        .circle(cx, 0, rollerR * 0.82)
        .fill({ color: 0x1e293b, alpha: 1 })
        .stroke({ width: 2.2, color: THEME.bulkheadBevel, alpha: 0.96 })
        .circle(cx, 0, rollerR * 0.45)
        .fill({ color: 0x0f172a, alpha: 1 })
        .stroke({ width: 1.8, color, alpha: 0.92 })
        .circle(cx, 0, 3)
        .fill({ color: 0xa5f3fc, alpha: 0.96 });
    }

    root.addChild(shadowG, chassisG, stripG, maskG, trimG);
    this.conveyorBeltContainer.addChild(root);
    this.conveyorBeltNodes.push({ root, stripG, speedMps: belt.speed, sched: belt });
  }

  /** Pre-builds 2D Blueprint schematic Boost Pad: oriented dashed sensor box & 3 scrolling chevron arrows. */
  private buildBoostPadFlat(pad: BoostPadObstacle): void {
    const color = OBSTACLE_COLORS.boostPad;
    const wPx = pad.width * PPM;
    const hPx = pad.height * PPM;
    const halfW = wPx * 0.5;
    const halfH = hPx * 0.5;

    const root = new Container();
    root.position.set(pad.x * PPM, pad.y * PPM);
    root.rotation = pad.angle; // Guardrail #1: strictly aligned with atan2(dirY, dirX)

    const baseG = new Graphics();
    baseG.roundRect(-halfW, -halfH, wPx, hPx, 6).fill({ color: THEME.bgCard, alpha: 0.55 });

    // Dashed rectangular perimeter around sensor box
    const dash = 12;
    const gap = 8;
    for (let x = -halfW; x < halfW; x += dash + gap) {
      const x1 = Math.min(halfW, x + dash);
      baseG
        .moveTo(x, -halfH)
        .lineTo(x1, -halfH)
        .moveTo(x, halfH)
        .lineTo(x1, halfH)
        .stroke({ width: 2, color, alpha: 0.9 });
    }
    for (let y = -halfH; y < halfH; y += dash + gap) {
      const y1 = Math.min(halfH, y + dash);
      baseG
        .moveTo(-halfW, y)
        .lineTo(-halfW, y1)
        .moveTo(halfW, y)
        .lineTo(halfW, y1)
        .stroke({ width: 2, color, alpha: 0.9 });
    }

    // 3 pre-allocated scrolling directional chevrons along +X
    const chevrons: Graphics[] = [];
    const chevH = Math.min(18, halfH * 0.55);
    const chevW = Math.min(14, chevH * 0.85);
    for (let i = 0; i < 3; i++) {
      const ch = new Graphics();
      ch.moveTo(-chevW * 0.5, -chevH)
        .lineTo(chevW * 0.5, 0)
        .lineTo(-chevW * 0.5, chevH)
        .stroke({ width: 2.6, color: THEME.cyan, alpha: 0.95 });
      chevrons.push(ch);
    }

    const flashG = new Graphics();
    flashG
      .roundRect(-halfW - 2, -halfH - 2, wPx + 4, hPx + 4, 7)
      .fill({ color: THEME.cyan, alpha: 0.35 })
      .stroke({ width: 3, color: 0x6ee7b7, alpha: 0.98 });
    flashG.blendMode = 'add';
    flashG.alpha = 0;

    root.addChild(baseG, ...chevrons, flashG);
    this.boostPadContainer.addChild(root);

    const vis: BoostPadVisual = {
      padId: pad.id,
      root,
      widthPx: wPx,
      chevrons,
      flashG,
      sched: pad,
      flashAlpha: 0,
    };
    this.boostPadNodes.push(vis);
    this.boostPadById.set(pad.id, vis);
  }

  /** Pre-builds 2.5D Industrial Sci-Fi Boost Pad: beveled metallic emitter, glowing rails & 3 scrolling neon chevrons. */
  private buildBoostPad25D(pad: BoostPadObstacle): void {
    const color = OBSTACLE_COLORS.boostPad;
    const wPx = pad.width * PPM;
    const hPx = pad.height * PPM;
    const halfW = wPx * 0.5;
    const halfH = hPx * 0.5;

    const root = new Container();
    root.position.set(pad.x * PPM, pad.y * PPM);
    root.rotation = pad.angle; // Guardrail #1: strictly aligned with atan2(dirY, dirX)

    const baseG = new Graphics();
    // Subtle drop shadow + beveled outer housing
    baseG
      .roundRect(-halfW + 4, -halfH + 6, wPx, hPx, 7)
      .fill({ color: THEME.shadowColor, alpha: 0.55 });
    baseG
      .roundRect(-halfW, -halfH, wPx, hPx, 7)
      .fill({ color: 0x0b1322, alpha: 0.94 })
      .stroke({ width: 2.2, color: THEME.bulkheadBevel, alpha: 0.92 });
    // Recessed inner emitter trough
    baseG
      .roundRect(-halfW + 6, -halfH + 8, wPx - 12, hPx - 16, 4)
      .fill({ color: 0x06141b, alpha: 0.95 })
      .stroke({ width: 1.2, color: color, alpha: 0.45 });

    // Glowing cyan/emerald neon side rails along top & bottom edges
    baseG
      .roundRect(-halfW + 4, -halfH + 2, wPx - 8, 4.5, 2)
      .fill({ color, alpha: 0.92 })
      .roundRect(-halfW + 4, halfH - 6.5, wPx - 8, 4.5, 2)
      .fill({ color, alpha: 0.92 });
    // Specular core highlight inside rails + corner mounting rivets
    baseG
      .moveTo(-halfW + 8, -halfH + 4)
      .lineTo(halfW - 8, -halfH + 4)
      .moveTo(-halfW + 8, halfH - 4)
      .lineTo(halfW - 8, halfH - 4)
      .stroke({ width: 1.4, color: THEME.specularEdge, alpha: 0.85 });
    for (const rx of [-halfW + 10, halfW - 10]) {
      for (const ry of [-halfH + 12, halfH - 12]) {
        baseG.circle(rx, ry, 2).fill({ color: 0x94a3b8, alpha: 0.85 });
      }
    }

    // 3 pre-allocated scrolling neon chevron graphics (animated via .x/.alpha in sync() from visualSimTime)
    const chevrons: Graphics[] = [];
    const chevH = Math.min(20, halfH * 0.58);
    const chevW = Math.min(16, chevH * 0.85);
    for (let i = 0; i < 3; i++) {
      const ch = new Graphics();
      // Soft outer glow + bright cyan/emerald chevron core pointing along +X
      ch.moveTo(-chevW * 0.5, -chevH)
        .lineTo(chevW * 0.5, 0)
        .lineTo(-chevW * 0.5, chevH)
        .stroke({ width: 7, color, alpha: 0.32 })
        .moveTo(-chevW * 0.5, -chevH)
        .lineTo(chevW * 0.5, 0)
        .lineTo(-chevW * 0.5, chevH)
        .stroke({ width: 3.2, color: THEME.cyan, alpha: 0.98 })
        .moveTo(-chevW * 0.4, -chevH * 0.72)
        .lineTo(chevW * 0.36, 0)
        .lineTo(-chevW * 0.4, chevH * 0.72)
        .stroke({ width: 1.4, color: 0xffffff, alpha: 0.85 });
      ch.blendMode = 'add';
      chevrons.push(ch);
    }

    // Additive flare overlay triggered on boostPadHit
    const flashG = new Graphics();
    flashG
      .roundRect(-halfW - 4, -halfH - 4, wPx + 8, hPx + 8, 9)
      .fill({ color: THEME.cyan, alpha: 0.42 })
      .stroke({ width: 4, color: 0xa7f3d0, alpha: 0.98 });
    flashG.blendMode = 'add';
    flashG.alpha = 0;

    root.addChild(baseG, ...chevrons, flashG);
    this.boostPadContainer.addChild(root);

    const vis: BoostPadVisual = {
      padId: pad.id,
      root,
      widthPx: wPx,
      chevrons,
      flashG,
      sched: pad,
      flashAlpha: 0,
    };
    this.boostPadNodes.push(vis);
    this.boostPadById.set(pad.id, vis);
  }

  /** Pre-builds the glowing horizontal FINISH GATE threshold at `arena.finishLineX`. */
  private buildFinishGate(arena: Arena, is25D: boolean): void {
    if (arena.finishLineX === null) return;
    const fx = arena.finishLineX * PPM;
    const topY = arena.bounds.minY * PPM;
    const botY = arena.bounds.maxY * PPM;
    const gateH = botY - topY;
    const accent = 0x10b981; // Emerald victory threshold

    const g = new Graphics();

    // Checkered threshold band along the vertical line
    const cell = 16;
    for (let y = topY + 48; y < botY; y += cell) {
      const idx = Math.floor((y - topY) / cell);
      g.rect(fx - 8, y, 8, Math.min(cell, botY - y)).fill({
        color: idx % 2 === 0 ? 0xf8fafc : 0x0f172a,
        alpha: is25D ? 0.34 : 0.42,
      });
      g.rect(fx, y, 8, Math.min(cell, botY - y)).fill({
        color: idx % 2 === 0 ? 0x0f172a : 0xf8fafc,
        alpha: is25D ? 0.34 : 0.42,
      });
    }

    // Overhead industrial FINISH header arch + floor threshold emitter pad
    g.roundRect(fx - 58, topY + 6, 116, 34, 6)
      .fill({ color: 0x090f1c, alpha: 0.96 })
      .stroke({ width: 2.2, color: accent, alpha: 0.95 });
    g.rect(fx - 18, botY, 36, 22)
      .fill({ color: 0x090f1c, alpha: 0.98 })
      .stroke({ width: 2, color: accent, alpha: 0.95 });

    // Pulsing additive emerald/cyan laser beam (modulated via .alpha in sync())
    const beacon = new Graphics();
    beacon
      .rect(fx - 10, topY + 40, 20, gateH - 40)
      .fill({ color: accent, alpha: 0.2 })
      .moveTo(fx, topY + 40)
      .lineTo(fx, botY)
      .stroke({ width: 3.5, color: 0x6ee7b7, alpha: 0.95 });
    beacon.blendMode = 'add';
    this.finishBeacons.push(beacon);

    const label = new Text({
      text: 'FINISH',
      style: {
        fontFamily: 'Space Grotesk, Inter, sans-serif',
        fontSize: 18,
        fontWeight: '700',
        letterSpacing: 3,
        fill: 0x6ee7b7,
      },
    });
    label.anchor.set(0.5);
    label.position.set(fx, topY + 23);

    this.finishGateContainer.addChild(g, beacon, label);
  }

  /** Pre-builds an oriented multi-instance `StageFinishGate` emerald threshold with pulsing laser & FINISH tag. */
  private buildOrientedFinishGate(gate: StageFinishGate, is25D: boolean): void {
    const wPx = gate.width * PPM;
    const hPx = gate.height * PPM;
    const halfW = wPx * 0.5;
    const halfH = hPx * 0.5;
    const accent = 0x10b981;

    const root = new Container();
    root.position.set(gate.x * PPM, gate.y * PPM);
    root.rotation = gate.angle;

    const g = new Graphics();
    g.roundRect(-halfW, -halfH, wPx, hPx, 6)
      .fill({ color: 0x052e23, alpha: is25D ? 0.34 : 0.28 })
      .stroke({ width: 2.5, color: accent, alpha: 0.94 });

    // Checkered threshold strip along gate centerline
    const cell = 14;
    if (wPx >= hPx) {
      for (let x = -halfW + 4; x < halfW - 4; x += cell) {
        const idx = Math.floor((x + halfW) / cell);
        const cw = Math.min(cell, halfW - 4 - x);
        g.rect(x, -6, cw, 6).fill({
          color: idx % 2 === 0 ? 0xf8fafc : 0x0f172a,
          alpha: 0.42,
        });
        g.rect(x, 0, cw, 6).fill({
          color: idx % 2 === 0 ? 0x0f172a : 0xf8fafc,
          alpha: 0.42,
        });
      }
    } else {
      for (let y = -halfH + 4; y < halfH - 4; y += cell) {
        const idx = Math.floor((y + halfH) / cell);
        const ch = Math.min(cell, halfH - 4 - y);
        g.rect(-6, y, 6, ch).fill({
          color: idx % 2 === 0 ? 0xf8fafc : 0x0f172a,
          alpha: 0.42,
        });
        g.rect(0, y, 6, ch).fill({
          color: idx % 2 === 0 ? 0x0f172a : 0xf8fafc,
          alpha: 0.42,
        });
      }
    }

    const beacon = new Graphics();
    beacon
      .roundRect(-halfW + 2, -halfH + 2, Math.max(4, wPx - 4), Math.max(4, hPx - 4), 5)
      .fill({ color: accent, alpha: 0.22 })
      .stroke({ width: 3.5, color: 0x6ee7b7, alpha: 0.95 });
    beacon.blendMode = 'add';
    this.finishBeacons.push(beacon);

    const badge = new Graphics();
    const labelText = gate.label ?? 'FINISH';
    const badgeW = Math.max(84, labelText.length * 13 + 22);
    badge
      .roundRect(-badgeW * 0.5, -14, badgeW, 28, 5)
      .fill({ color: 0x090f1c, alpha: 0.94 })
      .stroke({ width: 2, color: accent, alpha: 0.95 });

    const label = new Text({
      text: labelText,
      style: {
        fontFamily: 'Space Grotesk, Inter, sans-serif',
        fontSize: 15,
        fontWeight: '700',
        letterSpacing: 2.5,
        fill: 0x6ee7b7,
      },
    });
    label.anchor.set(0.5);

    // Keep tag upright relative to screen even on rotated gates
    const badgeWrap = new Container();
    badgeWrap.rotation = -gate.angle;
    badgeWrap.addChild(badge, label);

    root.addChild(g, beacon, badgeWrap);
    this.finishGateContainer.addChild(root);
    this.finishGateRoots.push({ gate, root });
  }

  /** Detects the wide overhead hydraulic press gantry beam on horizontal press arenas. */
  private isOverheadGantryBeam(arena: Arena, shape: StaticObstacleShape): boolean {
    if (arena.orientation !== 'horizontal' || shape.kind !== 'wall' || shape.points.length < 4) {
      return false;
    }
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const pt of shape.points) {
      if (pt.x < minX) minX = pt.x;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.y > maxY) maxY = pt.y;
    }
    const w = maxX - minX;
    const h = maxY - minY;
    return w > 24 && h >= 2.5 && minY <= arena.bounds.minY + 0.5;
  }

  /**
   * Renders the solid overhead press mounting beam in `2.5D Sci-Fi` as segmented beveled
   * industrial steel girder plates with subtle rivets, plate seams, diagonal truss ribs,
   * an armored lower I-beam flange, and recessed bottom hydraulic mounting brackets.
   * Pre-built once per arena build — zero per-frame redraws or allocations.
   */
  private drawOverheadGantry25D(
    arena: Arena,
    shape: StaticObstacleShape,
    sh: Graphics,
    g: Graphics,
    add: Graphics,
  ): void {
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const pt of shape.points) {
      if (pt.x < minX) minX = pt.x;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.y > maxY) maxY = pt.y;
    }
    const x0 = minX * PPM;
    const y0 = minY * PPM;
    const w = (maxX - minX) * PPM;
    const h = (maxY - minY) * PPM;
    const yBot = y0 + h;

    // 1. Deep drop shadow cast onto rear corridor wall
    sh.rect(x0 + SHADOW_DX, y0 + SHADOW_DY, w, h + 6).fill({
      color: THEME.shadowColor,
      alpha: 0.65,
    });

    // 2. Main armored gunmetal girder backing + recessed inner web channel
    g.rect(x0, y0, w, h)
      .fill({ color: 0x111827, alpha: 0.99 })
      .stroke({ width: 2.2, color: THEME.bulkheadBevel, alpha: 0.92 });

    const flangeH = 18;
    const webTop = y0 + flangeH;
    const webH = Math.max(24, h - flangeH * 2);
    g.rect(x0 + 4, webTop, w - 8, webH).fill({ color: 0x0b1220, alpha: 0.96 });

    // 3. Segmented beveled steel girder plates (~6m = 240px per plate) with rivets, seams & truss relief
    const segW = 6 * PPM;
    for (let sx = x0; sx < x0 + w; sx += segW) {
      const sw = Math.min(segW, x0 + w - sx);
      if (sw < 32) continue;

      // Plate beveled panel inset
      const px = sx + 6;
      const py = webTop + 6;
      const pw = sw - 12;
      const ph = webH - 12;
      g.rect(px, py, pw, ph)
        .fill({ color: THEME.bulkheadPlate, alpha: 0.92 })
        .stroke({ width: 1.5, color: THEME.bulkheadBevel, alpha: 0.72 });

      // Inner recessed chamfered cavity
      if (pw > 36 && ph > 24) {
        g.rect(px + 10, py + 10, pw - 20, ph - 20)
          .fill({ color: 0x0d1526, alpha: 0.95 })
          .stroke({ width: 1.2, color: 0x334155, alpha: 0.65 });

        // Subtle diagonal X-brace web truss relief inside plate cavity
        g.moveTo(px + 12, py + 12)
          .lineTo(px + pw - 12, py + ph - 12)
          .moveTo(px + pw - 12, py + 12)
          .lineTo(px + 12, py + ph - 12)
          .stroke({ width: 2.2, color: 0x1e293b, alpha: 0.85 });
      }

      // Corner & mid steel rivets
      const inset = 6;
      const rxL = px + inset;
      const rxR = px + pw - inset;
      const ryT = py + inset;
      const ryB = py + ph - inset;
      g.circle(rxL, ryT, 2.3)
        .fill({ color: 0x94a3b8, alpha: 0.85 })
        .circle(rxR, ryT, 2.3)
        .fill({ color: 0x94a3b8, alpha: 0.85 })
        .circle(rxL, ryB, 2.3)
        .fill({ color: 0x94a3b8, alpha: 0.85 })
        .circle(rxR, ryB, 2.3)
        .fill({ color: 0x94a3b8, alpha: 0.85 });
      if (pw > 120) {
        const rxM = px + pw * 0.5;
        g.circle(rxM, ryT, 2.1)
          .fill({ color: 0x64748b, alpha: 0.8 })
          .circle(rxM, ryB, 2.1)
          .fill({ color: 0x64748b, alpha: 0.8 });
      }

      // Vertical plate seam groove between segments
      if (sx > x0) {
        g.moveTo(sx, y0 + 2)
          .lineTo(sx, yBot - 2)
          .stroke({ width: 2.2, color: 0x04070d, alpha: 0.95 })
          .moveTo(sx + 2, y0 + 2)
          .lineTo(sx + 2, yBot - 2)
          .stroke({ width: 1.1, color: THEME.bulkheadBevel, alpha: 0.5 });
      }
    }

    // 4. Heavy upper & lower steel I-beam flanges + crisp cyan industrial edge highlight
    g.rect(x0, y0, w, flangeH)
      .fill({ color: THEME.bulkheadPanel, alpha: 0.98 })
      .stroke({ width: 1.5, color: THEME.bulkheadBevel, alpha: 0.85 });
    g.rect(x0, yBot - flangeH, w, flangeH)
      .fill({ color: THEME.bulkheadPanel, alpha: 0.98 })
      .stroke({ width: 1.8, color: THEME.bulkheadBevel, alpha: 0.95 });
    g.moveTo(x0 + 2, yBot - flangeH + 2)
      .lineTo(x0 + w - 2, yBot - flangeH + 2)
      .stroke({ width: 1.6, color: THEME.specularEdge, alpha: 0.7 });
    add
      .moveTo(x0 + 2, yBot - 1)
      .lineTo(x0 + w - 2, yBot - 1)
      .stroke({ width: 2.2, color: THEME.cyan, alpha: 0.32 });

    // 5. Heavy bottom hydraulic mounting gusset brackets aligned directly over each press
    for (const p of arena.pistons) {
      if (!p.crushesOrbs) continue;
      const cx = p.originX * PPM;
      if (cx < x0 || cx > x0 + w) continue;
      const bracketW = p.width * PPM * 0.92;
      const bx = cx - bracketW * 0.5;
      const by = yBot - flangeH - 12;
      // Stepped gusset collar + amber status indicator bar
      g.rect(bx, by, bracketW, flangeH + 14)
        .fill({ color: 0x1e293b, alpha: 1 })
        .stroke({ width: 2, color: THEME.bulkheadBevel, alpha: 0.95 })
        .rect(bx + 8, by + 5, bracketW - 16, 6)
        .fill({ color: 0x090d14, alpha: 0.95 })
        .rect(cx - 18, by + 6, 36, 4)
        .fill({ color: THEME.amber, alpha: 0.88 });
      // Gusset corner bolts
      g.circle(bx + 10, yBot - 6, 2.5)
        .fill({ color: 0x94a3b8, alpha: 0.92 })
        .circle(bx + bracketW - 10, yBot - 6, 2.5)
        .fill({ color: 0x94a3b8, alpha: 0.92 });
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

  private drawPeg25D(shape: StaticObstacleShape, sh: Graphics, g: Graphics, haloTarget?: Container): void {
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
      (haloTarget ?? this.pegHaloContainer).addChild(halo);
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
