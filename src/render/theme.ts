/** PixiJS hex mirrors of the CSS design tokens (docs/UI_DESIGN.md §2). */
export const THEME = {
  bgVoid: 0x090d14,
  bgArena: 0x0d1117,
  bgCard: 0x161f30,
  hudFill: 0x0b111e,
  gridMinor: 0x1a2333,
  gridMajor: 0x223047,
  // 2.5D Industrial Sci-Fi shaft & extrusion tokens
  shaftVoid: 0x06090f,
  shaftSubGrid: 0x101826,
  girderDark: 0x0d1420,
  girderEdge: 0x1e2c40,
  bulkheadPlate: 0x111827,
  bulkheadPanel: 0x1b2638,
  bulkheadBevel: 0x334155,
  extrudeDepth: 0x0a101b,
  extrudeTruss: 0x1e293b,
  shadowColor: 0x020408,
  specularEdge: 0xa5f3fc,
  sparkCore: 0xfef08a,
  textPrimary: 0xf8fafc,
  textSecondary: 0x94a3b8,
  cyan: 0x22d3ee,
  lime: 0x84cc16,
  lava: 0xf97316,
  lavaDeep: 0xdc2626,
  crimson: 0xf43f5e,
  violet: 0xa855f7,
  amber: 0xf59e0b,
  pupil: 0x0b111e,
  sclera: 0xffffff,
} as const;

/** Neon stroke color per obstacle kind (presentation-only; engine stays color-agnostic). */
export const OBSTACLE_COLORS = {
  wall: 0x3b82f6,
  ramp: 0x22d3ee,
  funnel: 0x38bdf8,
  splitter: 0xf43f5e,
  basin: 0x84cc16,
  spinner: 0xf97316,
  peg: 0x818cf8,
  piston: 0xf59e0b,
  boostPad: 0x10b981,
  conveyorBelt: 0x22d3ee,
  sawblade: 0xf97316,
  windZone: 0x38bdf8,
  closingWall: 0xe11d48,
} as const;

export interface AspectResolution {
  readonly width: number;
  readonly height: number;
}

/** Internal preview resolution per aspect (native 1080p reference — crisp, no CSS upscaling blur). */
export const ASPECT_RESOLUTION = {
  '16:9': { width: 1920, height: 1080 },
  '9:16': { width: 1080, height: 1920 },
} as const satisfies Record<string, AspectResolution>;
