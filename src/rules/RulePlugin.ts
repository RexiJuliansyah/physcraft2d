import { RisingLavaRule } from './RisingLavaRule';
import { InfectionRule } from './InfectionRule';
import { SizeGrowthRule } from './SizeGrowthRule';
import { SuddenDeathGateRule } from './SuddenDeathGateRule';
import { BlackHoleRule } from './BlackHoleRule';
import { GravityFlipRule } from './GravityFlipRule';
import { LaserSweeperRule } from './LaserSweeperRule';
import { SawbladesRule } from './SawbladesRule';
import { WindZonesRule } from './WindZonesRule';
import { ClosingWallsRule } from './ClosingWallsRule';
import {
  decodeBlackHoleMode,
  decodeClosingWallMode,
  decodeClosingWallsParams,
  decodeLaserSweeperMode,
} from '../engine/constants';
import type {
  BlackHoleViewState,
  ClosingWallObstacle,
  GravityFlipViewState,
  HazardRenderState,
  LaserSweeperViewState,
  LavaDirection,
  RapierWorld,
  RuleConfigEntry,
  RuleContext,
  RuleId,
  RulePlugin,
  RuleStackConfig,
  SawbladeObstacle,
  SuddenDeathGateRenderState,
  WindZoneObstacle,
} from '../engine/types';

export function createRulePlugin(entry: RuleConfigEntry): RulePlugin {
  switch (entry.id) {
    case 'rising-lava':
      return new RisingLavaRule(entry.enabled, entry.params);
    case 'infection':
      return new InfectionRule(entry.enabled, entry.params);
    case 'size-growth':
      return new SizeGrowthRule(entry.enabled, entry.params);
    case 'sudden-death-gate':
      return new SuddenDeathGateRule(entry.enabled, entry.params);
    case 'blackHole':
      return new BlackHoleRule(entry.enabled, entry.params);
    case 'gravityFlip':
      return new GravityFlipRule(entry.enabled, entry.params);
    case 'laserSweeper':
      return new LaserSweeperRule(entry.enabled, entry.params);
    case 'sawblades':
      return new SawbladesRule(entry.enabled, entry.params);
    case 'windZones':
      return new WindZonesRule(entry.enabled, entry.params);
    case 'closingWalls':
      return new ClosingWallsRule(entry.enabled, entry.params);
  }
}

/**
 * Manages the active ordered RulePlugin stack inside SimulationEngine.
 */
export class RuleRegistry {
  private plugins: RulePlugin[] = [];

  load(config: RuleStackConfig): void {
    this.plugins = config.map((entry) => createRulePlugin(entry));
  }

  isEnabled(id: RuleId): boolean {
    const p = this.plugins.find((r) => r.id === id);
    return p?.enabled ?? false;
  }

  hasEliminationRule(): boolean {
    if (
      this.isEnabled('rising-lava') ||
      this.isEnabled('sudden-death-gate') ||
      this.isEnabled('sawblades')
    ) {
      return true;
    }
    const bh = this.plugins.find((r) => r.id === 'blackHole');
    if (bh?.enabled && decodeBlackHoleMode(bh.params['mode']) === 'eventHorizon') {
      return true;
    }
    const ls = this.plugins.find((r) => r.id === 'laserSweeper');
    if (ls?.enabled && decodeLaserSweeperMode(ls.params['mode']) === 'eliminate') {
      return true;
    }
    const cw = this.plugins.find((r) => r.id === 'closingWalls');
    if (cw?.enabled) {
      const cwParams = decodeClosingWallsParams(cw.params);
      if (decodeClosingWallMode(cwParams.mode) === 'spiked' || cwParams.minGapRatio <= 0.15) {
        return true;
      }
    }
    return false;
  }

  /** Apply live toggle/parameter changes without resetting the physics world. */
  syncConfig(config: RuleStackConfig, ctx?: RuleContext): void {
    for (const plugin of this.plugins) {
      const next = config.find((c) => c.id === plugin.id);
      if (!next) {
        plugin.enabled = false;
        if (ctx) plugin.onConfigSync?.(ctx);
        continue;
      }
      plugin.enabled = next.enabled;
      plugin.params = { ...next.params };
      if (ctx) plugin.onConfigSync?.(ctx);
    }
  }

  /** Guardrail #3: immediately synchronizes Rapier world gravity with baseGravity + GravityFlipRule. */
  syncWorldGravity(world: RapierWorld | null, simTime: number, baseGravity: number): void {
    const gf = this.plugins.find((p): p is GravityFlipRule => p instanceof GravityFlipRule);
    if (gf) {
      gf.syncLiveGravity(world, simTime, baseGravity);
    } else if (world) {
      world.gravity = { x: 0, y: baseGravity };
    }
  }

  onInit(ctx: RuleContext): void {
    for (const p of this.plugins) p.onInit?.(ctx);
  }

  onPreStep(ctx: RuleContext): void {
    for (const p of this.plugins) p.onPreStep?.(ctx);
  }

  onCollision(ctx: RuleContext, aHandle: number, bHandle: number, impulse: number): void {
    for (const p of this.plugins) p.onCollision?.(ctx, aHandle, bHandle, impulse);
  }

  onContactForce(
    ctx: RuleContext,
    aHandle: number,
    bHandle: number,
    forceMagnitude: number,
  ): void {
    for (const p of this.plugins) p.onContactForce?.(ctx, aHandle, bHandle, forceMagnitude);
  }

  onPostStep(ctx: RuleContext): void {
    for (const p of this.plugins) p.onPostStep?.(ctx);
  }

  getHazardState(): HazardRenderState {
    let lavaActive = false;
    let lavaDirection: LavaDirection = 'bottom';
    let lavaFront: number | null = null;
    let lavaY: number | null = null;
    let lavaStage = 0;
    let bannerText: string | null = null;
    let suddenDeathGate: SuddenDeathGateRenderState | null = null;
    let blackHole: BlackHoleViewState | null = null;
    let gravityFlip: GravityFlipViewState | null = null;
    let laserSweeper: LaserSweeperViewState | null = null;
    let sawblades: readonly SawbladeObstacle[] | undefined;
    let windZones: readonly WindZoneObstacle[] | undefined;
    let closingWalls: readonly ClosingWallObstacle[] | undefined;

    for (const p of this.plugins) {
      const info = p.getHazardLevel?.();
      if (!info) continue;
      if (p.id === 'rising-lava') {
        lavaActive = info.active;
        lavaDirection = info.lavaDirection ?? 'bottom';
        lavaFront = info.lavaFront ?? info.lavaY ?? null;
        lavaY = info.lavaY ?? null;
        lavaStage = info.stage;
        if (info.bannerText) bannerText = info.bannerText;
      } else if (p.id === 'sudden-death-gate' && info.suddenDeathGate) {
        suddenDeathGate = info.suddenDeathGate;
      } else if (p.id === 'blackHole') {
        blackHole = info.blackHole ?? null;
      } else if (p.id === 'gravityFlip') {
        gravityFlip = info.gravityFlip ?? null;
      } else if (p.id === 'laserSweeper') {
        laserSweeper = info.laserSweeper ?? null;
      } else if (p.id === 'sawblades') {
        sawblades = info.sawblades;
      } else if (p.id === 'windZones') {
        windZones = info.windZones;
      } else if (p.id === 'closingWalls') {
        closingWalls = info.closingWalls;
      }
    }

    return {
      lavaActive,
      lavaDirection,
      lavaFront,
      lavaY,
      lavaStage,
      bannerText,
      suddenDeathGate,
      blackHole,
      gravityFlip,
      laserSweeper,
      ...(sawblades && sawblades.length > 0 ? { sawblades } : {}),
      ...(windZones && windZones.length > 0 ? { windZones } : {}),
      ...(closingWalls && closingWalls.length > 0 ? { closingWalls } : {}),
    };
  }
}
