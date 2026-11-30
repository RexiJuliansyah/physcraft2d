import RAPIER from '@dimforge/rapier2d-compat';

let rapierReady: Promise<void> | null = null;

/** Idempotent Rapier WASM initialization (compat build embeds WASM as base64). */
export function ensureRapierInit(): Promise<void> {
  rapierReady ??= RAPIER.init();
  return rapierReady;
}
