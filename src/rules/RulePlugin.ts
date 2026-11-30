import { RisingLavaRule } from './RisingLavaRule';
import { InfectionRule } from './InfectionRule';
import { SizeGrowthRule } from './SizeGrowthRule';
import { SuddenDeathGateRule } from './SuddenDeathGateRule';
import type {
  HazardRenderState,
  RuleConfigEntry,
  RuleContext,
  RuleId,
  RulePlugin,
  RuleStackConfig,
  SuddenDeathGateRenderState,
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
    return this.isEnabled('rising-lava') || this.isEnabled('sudden-death-gate');
  }

  /** Apply live toggle/parameter changes without resetting the physics world. */
  syncConfig(config: RuleStackConfig): void {
    for (const plugin of this.plugins) {
      const next = config.find((c) => c.id === plugin.id);
      if (!next) {
        plugin.enabled = false;
        continue;
      }
      plugin.enabled = next.enabled;
      plugin.params = { ...next.params };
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
    let lavaY: number | null = null;
    let lavaStage = 0;
    let bannerText: string | null = null;
    let suddenDeathGate: SuddenDeathGateRenderState | null = null;

    for (const p of this.plugins) {
      const info = p.getHazardLevel?.();
      if (!info) continue;
      if (p.id === 'rising-lava') {
        lavaActive = info.active;
        lavaY = info.lavaY ?? null;
        lavaStage = info.stage;
        if (info.bannerText) bannerText = info.bannerText;
      } else if (p.id === 'sudden-death-gate' && info.suddenDeathGate) {
        suddenDeathGate = info.suddenDeathGate;
      }
    }

    return { lavaActive, lavaY, lavaStage, bannerText, suddenDeathGate };
  }
}
