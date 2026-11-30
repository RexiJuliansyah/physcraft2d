import type { EventBus } from './EventBus';
import type { RuleStackConfig, TimelineEvent } from './types';

interface MilestoneBlueprint {
  readonly id: string;
  readonly timeSec: number;
  readonly label: string;
  readonly category: TimelineEvent['category'];
  readonly stage: number;
  readonly banner: string | null;
  readonly triggerSlowMo: boolean;
}

/**
 * Deterministic scheduled event timeline (`00:00 Spawn` → `02:20 Showdown`).
 * Pure TS — zero DOM/wall-clock dependencies.
 */
export class TimelineScheduler {
  private events: TimelineEvent[] = [];
  private blueprints: MilestoneBlueprint[] = [];

  reset(rules: RuleStackConfig): void {
    const lavaRule = rules.find((r) => r.id === 'rising-lava');
    const gateRule = rules.find((r) => r.id === 'sudden-death-gate');
    const lavaOnset = lavaRule?.enabled ? (lavaRule.params['onsetTime'] ?? 25) : 25;
    const gateTrigger = gateRule?.enabled ? (gateRule.params['triggerTime'] ?? 55) : 55;

    const list: MilestoneBlueprint[] = [
      {
        id: 'spawn',
        timeSec: 0,
        label: 'Spawn',
        category: 'spawn',
        stage: 0,
        banner: null,
        triggerSlowMo: false,
      },
      {
        id: 'lava-onset',
        timeSec: lavaOnset,
        label: 'Lava Onset',
        category: 'hazard',
        stage: 1,
        banner: 'LEVEL HAZARD: RISING LAVA (STAGE 1)',
        triggerSlowMo: false,
      },
      {
        id: 'spinner-gate',
        timeSec: gateTrigger,
        label: 'Spinner Gate',
        category: 'gate',
        stage: 2,
        banner: 'GATE PHASE: SPINNER & CRUSHER ACTIVE',
        triggerSlowMo: false,
      },
      {
        id: 'splitter',
        timeSec: 80,
        label: 'Splitter',
        category: 'gate',
        stage: 2,
        banner: null,
        triggerSlowMo: false,
      },
      {
        id: 'hazard-max',
        timeSec: 105,
        label: 'Hazard Max',
        category: 'hazard',
        stage: 3,
        banner: 'LEVEL HAZARD: RISING LAVA (STAGE 3)',
        triggerSlowMo: true,
      },
      {
        id: 'showdown',
        timeSec: 140,
        label: 'Showdown',
        category: 'showdown',
        stage: 4,
        banner: 'FINAL SHOWDOWN!',
        triggerSlowMo: true,
      },
    ];
    this.blueprints = list.sort((a, b) => a.timeSec - b.timeSec);

    this.events = this.blueprints.map((bp) => ({
      id: bp.id,
      timeSec: bp.timeSec,
      label: bp.label,
      category: bp.category,
      triggered: bp.timeSec <= 0,
    }));
  }

  evaluate(simTime: number, emit: EventBus['emit']): void {
    for (let i = 0; i < this.events.length; i++) {
      const ev = this.events[i];
      const bp = this.blueprints[i];
      if (!ev || !bp || ev.triggered) continue;
      if (simTime >= ev.timeSec - 1e-6) {
        ev.triggered = true;
        if (bp.banner !== null) {
          emit('stageChanged', {
            stage: bp.stage,
            label: bp.banner,
            triggerSlowMo: bp.triggerSlowMo,
          });
        }
      }
    }
  }

  getEvents(): readonly TimelineEvent[] {
    return this.events;
  }

  /** Returns a shallow clone safe for telemetry snapshots. */
  cloneEvents(): TimelineEvent[] {
    return this.events.map((e) => ({ ...e }));
  }

  /** Returns the next untriggered milestone strictly ahead of `simTime`. */
  getNextPendingEvent(simTime: number): TimelineEvent | null {
    for (const ev of this.events) {
      if (!ev.triggered && ev.timeSec > simTime + 1e-4) return ev;
    }
    return null;
  }
}
