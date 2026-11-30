/**
 * Rapier2D interaction-group bitmasks.
 * Upper 16 bits = membership, lower 16 bits = filter.
 * Two colliders interact iff (A.membership & B.filter) !== 0 && (B.membership & A.filter) !== 0.
 */
export const CG = {
  WORLD_STATIC: 0x0001,
  CREATURE: 0x0002,
  APPENDAGE: 0x0004,
  HAZARD_SENSOR: 0x0008,
} as const;

export const packCollisionGroups = (membership: number, filter: number): number =>
  (((membership & 0xffff) << 16) | (filter & 0xffff)) >>> 0;

export const COLLISION_MASK = {
  WORLD_STATIC: packCollisionGroups(CG.WORLD_STATIC, CG.CREATURE | CG.APPENDAGE),
  CREATURE: packCollisionGroups(CG.CREATURE, CG.WORLD_STATIC | CG.CREATURE | CG.HAZARD_SENSOR),
  // Guardrail #1: Appendages collide strictly with WORLD_STATIC only (never creatures, other appendages, or sensors).
  APPENDAGE: packCollisionGroups(CG.APPENDAGE, CG.WORLD_STATIC),
  HAZARD_SENSOR: packCollisionGroups(CG.HAZARD_SENSOR, CG.CREATURE),
} as const;
