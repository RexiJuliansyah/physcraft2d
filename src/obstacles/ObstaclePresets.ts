import type { ObstaclePresetId } from '../engine/types';

/**
 * Preset descriptors for the Obstacle Generator (all 3 unlocked in Milestone 2).
 */
export interface ObstaclePresetInfo {
  readonly id: ObstaclePresetId;
  readonly label: string;
  readonly available: boolean;
  readonly description: string;
}

export const OBSTACLE_PRESETS: readonly ObstaclePresetInfo[] = [
  {
    id: 'abyssal-plunge',
    label: 'The Abyssal Plunge',
    available: true,
    description:
      'Multi-tier neon ramps, rotating gear spinners, mid-course splitter and a central drop into a closed catch basin.',
  },
  {
    id: 'spinner-gauntlet',
    label: 'Spinner Gauntlet',
    available: true,
    description:
      'Vertical cascade of counter-rotating gears, bumper pins and narrow choke gates.',
  },
  {
    id: 'pinball-drop',
    label: 'Pinball Drop',
    available: true,
    description:
      'High-restitution peg grid with angled kickers and dual-lane funnels.',
  },
  {
    id: 'hydraulic-crusher',
    label: 'Hydraulic Crusher',
    available: true,
    description:
      'Horizontal industrial conveyor gauntlet with 12 ceiling-mounted vertical hydraulic presses across 3 escalating sectors.',
  },
  {
    id: 'gravity-chamber',
    label: 'Gravity Chamber',
    available: true,
    description:
      'Open central zero-obstruction battle chamber with angled cross-shaft Boost Pads, rebound bumpers, and upward lava-rescue thrusters.',
  },
];

/** Shared layout constants for procedural tracks (meters / radians). */
export const TRACK_CONSTANTS = {
  width: 48,
  wallThickness: 1.2,
  rampThickness: 0.6,
  /** Minimum downward ramp slope (~10°) — prevents permanent upper-ledge stalls. */
  minRampSlope: 0.17,
  rampReach: 0.68,
  funnelDrop: 7,
  spinnerRadius: 3.1,
  twinSpinnerRadius: 2.6,
  spinnerSpeed: 1.4,
  twinSpinnerSpeed: 1.8,
  splitterHalfWidth: 6,
  splitterHeight: 5,
  staticFriction: 0.22,
  staticRestitution: 0.25,
  pegRestitution: 0.85,
} as const;
