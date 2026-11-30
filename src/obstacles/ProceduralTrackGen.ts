import { COLLISION_MASK } from '../engine/CollisionGroups';
import type {
  Arena,
  ArenaBuildParams,
  ArenaFactory,
  Bounds,
  KinematicObstacle,
  StaticObstacleShape,
  Vec2,
} from '../engine/types';
import { OBSTACLE_PRESETS, TRACK_CONSTANTS as P } from './ObstaclePresets';

type RigidBody = ReturnType<ArenaBuildParams['world']['createRigidBody']>;

interface SpinnerRuntime {
  readonly obstacle: KinematicObstacle;
  readonly body: RigidBody;
  readonly phase: number;
  readonly omega: number;
}

function rotate(x: number, y: number, a: number): Vec2 {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return { x: x * c - y * s, y: x * s + y * c };
}

function boxCorners(cx: number, cy: number, hw: number, hh: number, angle: number): Vec2[] {
  return [
    [-hw, -hh],
    [hw, -hh],
    [hw, hh],
    [-hw, hh],
  ].map(([lx, ly]) => {
    const p = rotate(lx as number, ly as number, angle);
    return { x: cx + p.x, y: cy + p.y };
  });
}

function circlePoly(cx: number, cy: number, radius: number, segments = 12): Vec2[] {
  const pts: Vec2[] = [];
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    pts.push({ x: cx + Math.cos(a) * radius, y: cy + Math.sin(a) * radius });
  }
  return pts;
}

/** Spawn grid sizing — must mirror EntityManager.spawnAll cell math. */
function spawnCell(radiusM: number): number {
  return Math.max(2 * radiusM * 1.3, 0.7);
}

interface TrackBuilder {
  readonly W: number;
  readonly s: number;
  readonly r: number;
  readonly statics: StaticObstacleShape[];
  readonly spinners: SpinnerRuntime[];
  addBox(
    kind: StaticObstacleShape['kind'],
    cx: number,
    cy: number,
    hw: number,
    hh: number,
    angle: number,
    restitution?: number,
  ): void;
  addSegment(
    kind: StaticObstacleShape['kind'],
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    restitution?: number,
  ): void;
  addPolygon(kind: StaticObstacleShape['kind'], pts: Vec2[], restitution?: number): void;
  addPeg(cx: number, cy: number, radius: number, restitution?: number): void;
  addSpinner(cx: number, cy: number, radius: number, omega: number, blades: number): void;
}

function createBuilder(params: ArenaBuildParams): TrackBuilder {
  const { world, rapier, rng } = params;
  const W = P.width;
  const s = params.spacingM;
  const r = params.creatureRadiusM;
  const statics: StaticObstacleShape[] = [];
  const spinners: SpinnerRuntime[] = [];
  let nextId = 0;

  const fixed = world.createRigidBody(rapier.RigidBodyDesc.fixed());

  const addBox: TrackBuilder['addBox'] = (
    kind,
    cx,
    cy,
    hw,
    hh,
    angle,
    restitution = P.staticRestitution,
  ) => {
    world.createCollider(
      rapier.ColliderDesc.cuboid(hw, hh)
        .setTranslation(cx, cy)
        .setRotation(angle)
        .setFriction(P.staticFriction)
        .setRestitution(restitution)
        .setCollisionGroups(COLLISION_MASK.WORLD_STATIC),
      fixed,
    );
    statics.push({ id: nextId++, kind, points: boxCorners(cx, cy, hw, hh, angle) });
  };

  const addSegment: TrackBuilder['addSegment'] = (kind, x1, y1, x2, y2, restitution) => {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.hypot(dx, dy);
    addBox(
      kind,
      (x1 + x2) / 2,
      (y1 + y2) / 2,
      len / 2,
      P.rampThickness / 2,
      Math.atan2(dy, dx),
      restitution,
    );
  };

  const addPolygon: TrackBuilder['addPolygon'] = (kind, pts, restitution = P.staticRestitution) => {
    const flat = new Float32Array(pts.flatMap((p) => [p.x, p.y]));
    const desc = rapier.ColliderDesc.convexHull(flat);
    if (!desc) throw new Error('ProceduralTrackGen: invalid convex polygon');
    world.createCollider(
      desc
        .setFriction(P.staticFriction)
        .setRestitution(restitution)
        .setCollisionGroups(COLLISION_MASK.WORLD_STATIC),
      fixed,
    );
    statics.push({ id: nextId++, kind, points: pts });
  };

  const addPeg: TrackBuilder['addPeg'] = (cx, cy, radius, restitution = P.pegRestitution) => {
    world.createCollider(
      rapier.ColliderDesc.ball(radius)
        .setTranslation(cx, cy)
        .setFriction(0.1)
        .setRestitution(restitution)
        .setCollisionGroups(COLLISION_MASK.WORLD_STATIC),
      fixed,
    );
    statics.push({ id: nextId++, kind: 'peg', points: circlePoly(cx, cy, radius, 12) });
  };

  const addSpinner: TrackBuilder['addSpinner'] = (cx, cy, radius, omega, blades) => {
    const phase = rng.range(0, Math.PI * 2);
    const body = world.createRigidBody(
      rapier.RigidBodyDesc.kinematicPositionBased().setTranslation(cx, cy).setRotation(phase),
    );
    const bladeHalfThick = 0.32;
    const localPolygons: Vec2[][] = [];
    for (let i = 0; i < blades; i++) {
      const a = (i * Math.PI) / blades;
      world.createCollider(
        rapier.ColliderDesc.cuboid(radius, bladeHalfThick)
          .setRotation(a)
          .setFriction(0.2)
          .setRestitution(0.45)
          .setCollisionGroups(COLLISION_MASK.WORLD_STATIC),
        body,
      );
      localPolygons.push(boxCorners(0, 0, radius, bladeHalfThick, a));
    }
    const hubR = 0.72;
    world.createCollider(
      rapier.ColliderDesc.ball(hubR).setCollisionGroups(COLLISION_MASK.WORLD_STATIC),
      body,
    );
    localPolygons.push(circlePoly(0, 0, hubR, 10));
    spinners.push({
      obstacle: {
        id: nextId++,
        kind: 'spinner',
        centerX: cx,
        centerY: cy,
        radius,
        localPolygons,
        angle: phase,
      },
      body,
      phase,
      omega,
    });
  };

  return { W, s, r, statics, spinners, addBox, addSegment, addPolygon, addPeg, addSpinner };
}

/** Preset 1: The Abyssal Plunge — multi-phase vertical tower tuned for 00:00 → 02:20 pacing. */
function buildAbyssalPlunge(b: TrackBuilder, startY: number): { endY: number; gateZoneY: number } {
  const { W, s } = b;
  const slopeTan = Math.tan(P.minRampSlope);
  const rampX = W * P.rampReach;
  const drop = rampX * slopeTan;
  const clear = 3.8 + 1.4 * s;
  let y = startY;

  // Phase 1: Steep top entry funnel (zero flat corner ledges) + Upper zig-zag cascade
  const funnelGapHalf = 4.0 + s * 0.9;
  b.addSegment('funnel', 0, y - 1.2, W / 2 - funnelGapHalf, y + P.funnelDrop);
  b.addSegment('funnel', W, y - 1.2, W / 2 + funnelGapHalf, y + P.funnelDrop);
  y += P.funnelDrop;

  for (let tier = 0; tier < 4; tier++) {
    y += clear;
    const fromLeft = tier % 2 === 0;
    if (fromLeft) {
      b.addSegment('ramp', 0, y, rampX, y + drop);
      const laneCx = (rampX + W) * 0.5;
      b.addSpinner(laneCx, y + drop + 1.4, P.spinnerRadius, P.spinnerSpeed, 3);
    } else {
      b.addSegment('ramp', W, y, W - rampX, y + drop);
      const laneCx = (W - rampX) * 0.5;
      b.addSpinner(laneCx, y + drop + 1.4, P.spinnerRadius, -P.spinnerSpeed, 3);
    }
    // Staggered bumper pegs above ramp to disperse pack without stalling
    const pegY = y - clear * 0.42;
    for (let k = 1; k <= 4; k++) {
      const px = (W / 5) * k + (tier % 2 === 0 ? 1.26 : -1.26);
      b.addPeg(px, pegY, 0.72);
    }
    y += drop + P.spinnerRadius + 1.4;
  }

  // Phase 2: Mid-Upper Collector V → Sudden Death Gate & Spinner Gate choke
  y += clear;
  const vGapHalf = 3.4 + s * 0.7;
  b.addSegment('funnel', 0, y, W / 2 - vGapHalf, y + 6);
  b.addSegment('funnel', W, y, W / 2 + vGapHalf, y + 6);
  y += 6;

  const gateZoneY = y + 3.8;
  y = gateZoneY + 4.2;

  // Phase 3: Mid-Course Splitter Wedge (0.06m apex micro-offset prevents dead-center stall) + Twin Gears
  const splitX = W / 2 + 0.06;
  b.addPolygon('splitter', [
    { x: splitX, y },
    { x: splitX + P.splitterHalfWidth, y: y + P.splitterHeight },
    { x: splitX - P.splitterHalfWidth, y: y + P.splitterHeight },
  ]);
  y += P.splitterHeight + 2.2 + P.twinSpinnerRadius;
  b.addSpinner(W * 0.24, y, P.twinSpinnerRadius, P.twinSpinnerSpeed, 3);
  b.addSpinner(W * 0.76, y, P.twinSpinnerRadius, -P.twinSpinnerSpeed, 3);
  y += P.twinSpinnerRadius + clear;

  // Phase 4: Lower Baffle Grid + Twin Zig-Zag Ramps
  for (let row = 0; row < 4; row++) {
    const cols = row % 2 === 0 ? 6 : 5;
    const stepX = (W - 8) / cols;
    const offsetX = row % 2 === 0 ? 4 + stepX * 0.5 : 4 + stepX;
    for (let c = 0; c < cols; c++) {
      b.addPeg(offsetX + c * stepX + (row % 2 === 0 ? 0.05 : -0.05), y, 0.78);
    }
    y += 4.2 + s * 0.7;
  }

  // Two final alternating ramps leading into central drop funnel
  for (let t = 0; t < 2; t++) {
    const fromLeft = t % 2 === 0;
    if (fromLeft) b.addSegment('ramp', 0, y, rampX, y + drop);
    else b.addSegment('ramp', W, y, W - rampX, y + drop);
    y += drop + clear;
  }

  // Final central drop funnel toward catch basin
  const dropGapHalf = 3.2 + s * 0.9;
  b.addSegment('funnel', 0, y, W / 2 - dropGapHalf, y + 6.5);
  b.addSegment('funnel', W, y, W / 2 + dropGapHalf, y + 6.5);
  y += 6.5 + 3.5;

  return { endY: y, gateZoneY };
}

/** Preset 2: Spinner Gauntlet — vertical cascade of counter-rotating gears & choke gates. */
function buildSpinnerGauntlet(b: TrackBuilder, startY: number): { endY: number; gateZoneY: number } {
  const { W, s } = b;
  let y = startY;

  // Steep top entry funnel (closes corner ledges)
  const gap = 4.2 + s * 0.8;
  b.addSegment('funnel', 0, y - 1.2, W / 2 - gap, y + 6.5);
  b.addSegment('funnel', W, y - 1.2, W / 2 + gap, y + 6.5);
  y += 6.5 + 4;

  let gateZoneY = y + 60;

  // 7 rows of counter-rotating gears with angled wall kickers
  for (let row = 0; row < 7; row++) {
    const even = row % 2 === 0;
    const rad = even ? 3.4 : 2.9;
    const spd = (even ? 1 : -1) * (1.5 + (row % 3) * 0.25);

    if (even) {
      b.addSpinner(W * 0.28, y, rad, spd, 3);
      b.addSpinner(W * 0.72, y, rad, -spd, 3);
      // Center bumper peg with micro-offset
      b.addPeg(W * 0.5 + (row % 4 === 0 ? 0.08 : -0.08), y - 1.2, 0.9);
    } else {
      b.addSpinner(W * 0.5, y, rad + 0.6, spd, 4);
      // Angled side kickers (steep slope — zero stall)
      b.addSegment('ramp', 0, y - 2.5, W * 0.22, y + 1.8);
      b.addSegment('ramp', W, y - 2.5, W * 0.78, y + 1.8);
    }

    if (row === 3) {
      // Mid-course choke funnel + gate zone
      y += rad + 4 + s * 0.6;
      const chokeGap = 3.6 + s * 0.7;
      b.addSegment('funnel', 0, y, W / 2 - chokeGap, y + 5.5);
      b.addSegment('funnel', W, y, W / 2 + chokeGap, y + 5.5);
      y += 5.5;
      gateZoneY = y + 3.6;
      y = gateZoneY + 5.5 + s * 0.6;
    } else {
      y += rad * 2 + 4.8 + s * 1.1;
    }
  }

  return { endY: y + 4, gateZoneY };
}

/** Preset 3: Pinball Drop — high-restitution peg grid, angled kickers & dual-lane funnels. */
function buildPinballDrop(b: TrackBuilder, startY: number): { endY: number; gateZoneY: number } {
  const { W, s } = b;
  let y = startY;

  // Steep top-corner spawn exit guides so zero orbs can camp at the top corners
  b.addSegment('funnel', 0, y - 1.2, 8.5, y + 4.2, P.pegRestitution);
  b.addSegment('funnel', W, y - 1.2, W - 8.5, y + 4.2, P.pegRestitution);

  // Top center splitter (0.06m micro-offset prevents dead-center stall) distributes into dual pinball fields
  const topSplitX = W / 2 + 0.06;
  b.addPolygon(
    'splitter',
    [
      { x: topSplitX, y: y + 1.2 },
      { x: topSplitX + 5.5, y: y + 5.7 },
      { x: topSplitX - 5.5, y: y + 5.7 },
    ],
    P.pegRestitution,
  );
  y += 9.5;

  const rowGap = 3.8 + s * 0.8;
  // Upper pinball peg field (7 staggered rows + angled side kickers)
  for (let row = 0; row < 7; row++) {
    const even = row % 2 === 0;
    const cols = even ? 7 : 6;
    const margin = 5;
    const stepX = (W - margin * 2) / (cols - 1);
    for (let c = 0; c < cols; c++) {
      const px = margin + c * stepX + (even ? 0 : stepX * 0.12 * (c % 2 === 0 ? 1 : -1));
      b.addPeg(px, y, 0.82, P.pegRestitution);
    }
    if (row === 2 || row === 5) {
      b.addSegment('ramp', 0, y - 1.5, 6.5, y + 2.0, P.pegRestitution);
      b.addSegment('ramp', W, y - 1.5, W - 6.5, y + 2.0, P.pegRestitution);
    }
    y += rowGap;
  }

  // Dual-lane collector funnel → Gate Zone
  const midGap = 3.5 + s * 0.8;
  b.addSegment('funnel', 0, y, W / 2 - midGap, y + 6, P.pegRestitution);
  b.addSegment('funnel', W, y, W / 2 + midGap, y + 6, P.pegRestitution);
  y += 6;
  const gateZoneY = y + 3.6;
  y = gateZoneY + 5;

  // Central kicker spinner + lower high-bounce peg field (7 rows)
  b.addSpinner(W * 0.5, y + 2, 3.2, 2.0, 3);
  y += 8.5;

  for (let row = 0; row < 7; row++) {
    const even = row % 2 === 0;
    const cols = even ? 6 : 7;
    const margin = 5;
    const stepX = (W - margin * 2) / (cols - 1);
    for (let c = 0; c < cols; c++) {
      b.addPeg(margin + c * stepX, y, 0.8, P.pegRestitution);
    }
    if (row === 3) {
      b.addPolygon('splitter', [
        { x: W * 0.3, y: y + 1.2 },
        { x: W * 0.3 + 3.4, y: y + 4.2 },
        { x: W * 0.3 - 3.4, y: y + 4.2 },
      ], P.pegRestitution);
      b.addPolygon('splitter', [
        { x: W * 0.7, y: y + 1.2 },
        { x: W * 0.7 + 3.4, y: y + 4.2 },
        { x: W * 0.7 - 3.4, y: y + 4.2 },
      ], P.pegRestitution);
      y += 3.5;
    }
    y += rowGap;
  }

  return { endY: y + 4, gateZoneY };
}

/**
 * Builds Rapier geometry for all 3 arena presets. All static colliders hang off one fixed body;
 * spinners are kinematic position-based bodies driven via setNextKinematicRotation.
 */
export const buildProceduralTrack: ArenaFactory = (params: ArenaBuildParams): Arena => {
  const b = createBuilder(params);
  const presetInfo = OBSTACLE_PRESETS.find((p) => p.id === params.presetId);
  const label = presetInfo?.label ?? 'The Abyssal Plunge';

  // ---- Spawn chamber (sized to fit `spawnCount` creatures cleanly) ----
  const cell = spawnCell(b.r);
  const spawnMinX = 2;
  const spawnMaxX = b.W - 2;
  const cols = Math.max(1, Math.floor((spawnMaxX - spawnMinX) / cell));
  const rows = Math.ceil(params.spawnCount / cols) + 1;
  const spawn: Bounds = { minX: spawnMinX, maxX: spawnMaxX, minY: 1, maxY: 1 + rows * cell + 0.01 };

  const startY = spawn.maxY + 1.5;
  let layout: { endY: number; gateZoneY: number };

  switch (params.presetId) {
    case 'spinner-gauntlet':
      layout = buildSpinnerGauntlet(b, startY);
      break;
    case 'pinball-drop':
      layout = buildPinballDrop(b, startY);
      break;
    case 'abyssal-plunge':
    default:
      layout = buildAbyssalPlunge(b, startY);
      break;
  }

  // ---- Closed catch basin (solid floor sized for full population) ----
  const footprint = 2 * b.r * (2 * b.r) * 1.5;
  const basinDepth = Math.max(12, Math.ceil((params.spawnCount * footprint) / b.W) + 6);
  const floorY = layout.endY + basinDepth;
  const wt = P.wallThickness;
  const floorHalfH = 1.5;
  b.addBox('basin', b.W / 2, floorY + floorHalfH, b.W / 2 + wt, floorHalfH, 0);

  // ---- Enclosure: ceiling + full-height side walls (nothing can escape) ----
  const topY = 0;
  const ceilingHalfH = 0.75;
  b.addBox('wall', b.W / 2, topY - ceilingHalfH, b.W / 2 + wt, ceilingHalfH, 0);
  const wallTop = topY - 2 * ceilingHalfH;
  const wallBottom = floorY + 2 * floorHalfH;
  const wallHalfH = (wallBottom - wallTop) / 2;
  const wallCy = (wallTop + wallBottom) / 2;
  b.addBox('wall', -wt / 2, wallCy, wt / 2, wallHalfH, 0);
  b.addBox('wall', b.W + wt / 2, wallCy, wt / 2, wallHalfH, 0);

  const kinematics = b.spinners.map((sp) => sp.obstacle);

  return {
    presetId: params.presetId,
    label,
    bounds: { minX: 0, minY: topY, maxX: b.W, maxY: floorY },
    spawn,
    gateZoneY: layout.gateZoneY,
    statics: b.statics,
    kinematics,
    preStep(nextSimTime: number): void {
      for (const sp of b.spinners) {
        const angle = sp.phase + sp.omega * nextSimTime;
        sp.body.setNextKinematicRotation(angle);
        sp.obstacle.angle = angle;
      }
    },
  };
};
