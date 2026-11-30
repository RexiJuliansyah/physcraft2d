import { describe, expect, it } from 'vitest';
import { PRNG, hashSeed } from '../src/engine/PRNG';
import { packCollisionGroups, COLLISION_MASK, CG } from '../src/engine/CollisionGroups';

describe('PRNG (Mulberry32)', () => {
  it('is reproducible for the same seed', () => {
    const a = new PRNG(9421);
    const b = new PRNG(9421);
    const seqA = Array.from({ length: 16 }, () => a.next());
    const seqB = Array.from({ length: 16 }, () => b.next());
    expect(seqA).toEqual(seqB);
    for (const v of seqA) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it('matches the reference Mulberry32 sequence (regression)', () => {
    const r = new PRNG(1);
    // Reference values for Mulberry32 seeded with 1.
    expect(r.next()).toBeCloseTo(0.6270739405881613, 12);
    expect(r.next()).toBeCloseTo(0.002735721180215478, 12);
    expect(r.next()).toBeCloseTo(0.5274470399599522, 12);
  });

  it('hashes string seeds deterministically', () => {
    expect(hashSeed('abc')).toBe(hashSeed('abc'));
    expect(hashSeed('abc')).not.toBe(hashSeed('abd'));
  });
});

describe('CollisionGroups', () => {
  it('packs membership/filter as unsigned 32-bit and isolates APPENDAGE strictly to WORLD_STATIC', () => {
    expect(packCollisionGroups(0x0002, 0x000b)).toBe(0x0002000b);
    expect(COLLISION_MASK.CREATURE >>> 16).toBe(CG.CREATURE);
    // Guardrail #1: Appendages collide strictly with WORLD_STATIC only (never creatures, other appendages, or sensors).
    expect(COLLISION_MASK.APPENDAGE & 0xffff).toBe(CG.WORLD_STATIC);
    expect(COLLISION_MASK.APPENDAGE & 0xffff & CG.CREATURE).toBe(0);
    expect(COLLISION_MASK.APPENDAGE & 0xffff & CG.APPENDAGE).toBe(0);
    expect(COLLISION_MASK.APPENDAGE & 0xffff & CG.HAZARD_SENSOR).toBe(0);
  });
});
