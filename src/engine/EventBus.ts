import type {
  ClosingWallMode,
  GravityFlipPhase,
  GravityShiftDirection,
  LaserSweeperPhase,
} from './types';

/**
 * Strongly-typed synchronous pub/sub for discrete simulation occurrences.
 */
export interface SimEventMap {
  collision: {
    x: number;
    y: number;
    impulse: number;
    radius?: number;
    entityA?: number;
    entityB?: number;
    colliderA?: number;
    colliderB?: number;
  };
  eliminated: { entityId: number; name: string; colorHex: number; reason: string; x: number; y: number; tick: number };
  infected: { sourceId: number; targetId: number; x: number; y: number };
  sizeChanged: { entityId: number; newRadius: number };
  blackHoleSlingshot: { entityId: number; x: number; y: number; speed: number; colorHex: number };
  gravityFlipPhaseChanged: {
    phase: GravityFlipPhase;
    prevPhase: GravityFlipPhase;
    countdownSec: number;
    effectiveGravityX: number;
    effectiveGravityY: number;
    shiftDir: GravityShiftDirection;
  };
  pistonSlam: { pistonId: number; x: number; y: number; width: number };
  boostPadHit: {
    padId: number;
    entityId: number;
    x: number;
    y: number;
    dirX: number;
    dirY: number;
  };
  laserPhaseChanged: {
    phase: LaserSweeperPhase;
    prevPhase: LaserSweeperPhase;
  };
  laserDeflect: {
    entityId: number;
    x: number;
    y: number;
    nx: number;
    ny: number;
    colorHex: number;
  };
  sawbladeDeploy: { readonly count: number };
  windGustHit: {
    readonly zoneId: number;
    readonly entityId: number;
    readonly x: number;
    readonly y: number;
    readonly dirX: number;
    readonly dirY: number;
  };
  closingWallsEngaged: { readonly count: number; readonly mode: ClosingWallMode };
  stageChanged: { stage: number; label: string; triggerSlowMo: boolean };
  winnerFound: { entityId: number; name: string; colorHex: number; simTime: number; seed: number };
}

type Listener<T> = (payload: T) => void;

export class EventBus<M extends object = SimEventMap> {
  private readonly listeners = new Map<keyof M, Set<Listener<never>>>();

  on<K extends keyof M>(type: K, fn: Listener<M[K]>): () => void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    const listener = fn as unknown as Listener<never>;
    set.add(listener);
    return () => {
      set.delete(listener);
    };
  }

  /** True when at least one listener is registered (lets callers skip payload allocation). */
  has(type: keyof M): boolean {
    const set = this.listeners.get(type);
    return set !== undefined && set.size > 0;
  }

  emit = <K extends keyof M>(type: K, payload: M[K]): void => {
    const set = this.listeners.get(type);
    if (!set) return;
    for (const fn of set) (fn as Listener<M[K]>)(payload);
  };

  clear(): void {
    this.listeners.clear();
  }
}
