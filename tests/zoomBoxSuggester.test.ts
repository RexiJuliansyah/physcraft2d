import { describe, expect, it } from 'vitest';
import {
  AutoDirectorCamera,
  ZOOM_BOX_EASE_IN_SEC,
  ZOOM_BOX_EASE_OUT_SEC,
} from '../src/camera/AutoDirectorCamera';
import {
  DEFAULT_MIN_GAP_SEC,
  SUGGEST_MAX_ZOOM_16_9,
  SUGGEST_MAX_ZOOM_9_16,
  computeVirtualZoomBox,
  selectSpacedCandidates,
  suggestZoomBoxes,
  type ArenaBounds,
  type ZoomBoxCandidate,
} from '../src/camera/ZoomBoxSuggester';
import {
  DEFAULT_SIM_CONFIG,
  FIXED_DT,
  PIXELS_PER_METER,
  sanitizeCameraKeyframes,
} from '../src/engine/constants';
import { SimulationEngine } from '../src/engine/SimulationEngine';
import type { CameraKeyframe, SimConfig } from '../src/engine/types';
import { buildProceduralTrack } from '../src/obstacles/ProceduralTrackGen';
import { RuleRegistry } from '../src/rules/RulePlugin';
import {
  createDefaultExportBundle,
  parseStudioConfigJson,
  serializeStudioConfig,
} from '../src/store/configSchema';

function cloneDefaultSimConfig(overrides: Partial<SimConfig> = {}): SimConfig {
  return {
    ...DEFAULT_SIM_CONFIG,
    appendages: { ...DEFAULT_SIM_CONFIG.appendages },
    rules: DEFAULT_SIM_CONFIG.rules.map((r) => ({ ...r, params: { ...r.params } })),
    ...overrides,
  };
}

describe('Hybrid Auto-Suggest Zoom Boxes', () => {
  it('computes aspect-locked virtual zoom boxes with 30% padding, zoom clamps, and arena bounds safety', () => {
    const bounds: ArenaBounds = { minX: 0, maxX: 30, minY: 0, maxY: 60 };

    // Single tight orb near top-left corner -> hits aspect zoom clamp & clamps cleanly inside arena
    const tight916 = computeVirtualZoomBox([{ x: 0.8, y: 1.0, radius: 0.3 }], bounds, '9:16');
    const tight169 = computeVirtualZoomBox([{ x: 0.8, y: 1.0, radius: 0.3 }], bounds, '16:9');

    expect(tight916.zoomMultiplier).toBeGreaterThanOrEqual(1.0);
    expect(tight916.zoomMultiplier).toBeLessThanOrEqual(SUGGEST_MAX_ZOOM_9_16);
    expect(tight169.zoomMultiplier).toBeGreaterThanOrEqual(1.0);
    expect(tight169.zoomMultiplier).toBeLessThanOrEqual(SUGGEST_MAX_ZOOM_16_9);
    expect(tight169.zoomMultiplier).toBeGreaterThan(tight916.zoomMultiplier);

    // Effective box remains strictly inside arena bounds
    expect(tight916.x).toBeGreaterThanOrEqual(bounds.minX);
    expect(tight916.y).toBeGreaterThanOrEqual(bounds.minY);
    expect(tight916.x + tight916.width).toBeLessThanOrEqual(bounds.maxX + 0.05);
    expect(tight916.y + tight916.height).toBeLessThanOrEqual(bounds.maxY + 0.05);

    // Wide 3-orb cluster produces a wider zoom than a single tight orb
    const wideCluster = computeVirtualZoomBox(
      [
        { x: 6, y: 20, radius: 0.4 },
        { x: 15, y: 24, radius: 0.4 },
        { x: 24, y: 28, radius: 0.4 },
      ],
      bounds,
      '16:9',
    );
    expect(wideCluster.zoomMultiplier).toBeLessThan(tight169.zoomMultiplier);
    expect(wideCluster.zoomMultiplier).toBeGreaterThanOrEqual(1.0);
    expect(Number.isFinite(wideCluster.worldX)).toBe(true);
    expect(Number.isFinite(wideCluster.worldY)).toBe(true);
  });

  it('enforces greedy priority selection, anti-jitter >= 2.0s spacing, and preserved manual keyframe clearance', () => {
    const pt = [{ x: 15, y: 20, radius: 0.3 }];
    const candidates: ZoomBoxCandidate[] = [
      { kind: 'lead_change', timeSec: 10.0, holdSec: 1.8, priority: 68, tieScore: 4, label: 'Lead 1', targets: pt },
      // Conflicts with Lead 1 (10.0 + 1.8 = 11.8; gap 12.5 - 11.8 = 0.7 < 2.0) -> higher-priority Hazard wins
      { kind: 'hazard_banner', timeSec: 12.5, holdSec: 2.0, priority: 84, tieScore: 2, label: 'Hazard', targets: pt },
      // Clean gap after Hazard (12.5 + 2.0 = 14.5; 17.5 - 14.5 = 3.0 >= 2.0)
      { kind: 'final_showdown', timeSec: 17.5, holdSec: 2.2, priority: 90, tieScore: 5, label: 'Showdown', targets: pt },
      // Conflicts with preserved manual keyframe at t=25.0
      { kind: 'lead_change', timeSec: 24.5, holdSec: 1.8, priority: 68, tieScore: 8, label: 'Blocked by Manual', targets: pt },
      // Winner far enough from manual keyframe (30.0 - 25.0 = 5.0 >= 2.0)
      { kind: 'winner', timeSec: 30.0, holdSec: 1.5, priority: 100, tieScore: 10, label: 'Winner', targets: pt },
    ];

    const manualKf: CameraKeyframe = {
      id: 'manual-1',
      timeSec: 25.0,
      type: 'manual',
      worldX: 600,
      worldY: 800,
      zoomMultiplier: 1.5,
      transition: 'smooth',
    };

    const chosen = selectSpacedCandidates(candidates, {
      maxBoxes: 6,
      minGapSec: DEFAULT_MIN_GAP_SEC,
      existingManualKeyframes: [manualKf],
    });

    expect(chosen.map((c) => c.label)).toEqual(['Hazard', 'Showdown', 'Winner']);
    for (let i = 1; i < chosen.length; i++) {
      const prev = chosen[i - 1] as ZoomBoxCandidate;
      const curr = chosen[i] as ZoomBoxCandidate;
      expect(curr.timeSec - (prev.timeSec + prev.holdSec)).toBeGreaterThanOrEqual(
        DEFAULT_MIN_GAP_SEC - 1e-6,
      );
    }
  });

  it('deterministically scans Seed #9421 headlessly and returns 3-6 spaced, aspect-clamped Zoom Boxes', async () => {
    const cfg = cloneDefaultSimConfig({ seed: 9421, count: 60 });

    const runA = await suggestZoomBoxes(cfg, '9:16', { maxSimCapSec: 90 });
    const runB = await suggestZoomBoxes(cfg, '9:16', { maxSimCapSec: 90 });
    const run169 = await suggestZoomBoxes(cfg, '16:9', { maxSimCapSec: 90 });
    const diffSeed = await suggestZoomBoxes(
      cloneDefaultSimConfig({ seed: 1337, count: 60 }),
      '9:16',
      { maxSimCapSec: 90 },
    );

    // 1. Strict bit-identical determinism across identical runs
    expect(runA.keyframes).toEqual(runB.keyframes);
    expect(runA.scannedDurationSec).toBe(runB.scannedDurationSec);

    // 2. Distinct seed diverges cleanly
    expect(diffSeed.keyframes).not.toEqual(runA.keyframes);

    // 3. Count (3..6), hold duration (1.5..2.5s), source tag, anti-jitter gap >= 2.0s, zoom clamps
    expect(runA.keyframes.length).toBeGreaterThanOrEqual(3);
    expect(runA.keyframes.length).toBeLessThanOrEqual(6);
    expect(run169.keyframes.length).toBeGreaterThanOrEqual(3);
    expect(run169.keyframes.length).toBeLessThanOrEqual(6);

    for (let i = 0; i < runA.keyframes.length; i++) {
      const kf = runA.keyframes[i] as CameraKeyframe;
      expect(kf.type).toBe('manual');
      expect(kf.source).toBe('autoSuggest');
      expect(kf.holdSec).toBeGreaterThanOrEqual(1.5);
      expect(kf.holdSec).toBeLessThanOrEqual(2.5);
      expect(kf.zoomMultiplier).toBeLessThanOrEqual(SUGGEST_MAX_ZOOM_9_16);
      if (i > 0) {
        const prev = runA.keyframes[i - 1] as CameraKeyframe;
        const gap = kf.timeSec - (prev.timeSec + (prev.holdSec ?? 0));
        expect(gap).toBeGreaterThanOrEqual(DEFAULT_MIN_GAP_SEC - 0.02);
      }
    }

    for (const kf of run169.keyframes) {
      expect(kf.zoomMultiplier).toBeLessThanOrEqual(SUGGEST_MAX_ZOOM_16_9);
    }
  });

  it('animates Zoom Box segments with asymmetric ease-in, steady hold, and ease-out back to Auto-Director', async () => {
    const cfg = cloneDefaultSimConfig({ seed: 9421, count: 40 });
    const engine = await SimulationEngine.create(buildProceduralTrack, cfg, new RuleRegistry());
    try {
      const camWithBox = new AutoDirectorCamera();
      const camAutoOnly = new AutoDirectorCamera();
      const W = 1920;
      const H = 1080;

      const boxX = 15 * PIXELS_PER_METER;
      const boxY = 18 * PIXELS_PER_METER;
      const boxKf: CameraKeyframe = {
        id: 'suggest-test-1',
        timeSec: 3.0,
        type: 'manual',
        worldX: boxX,
        worldY: boxY,
        zoomMultiplier: 2.2,
        transition: 'smooth',
        holdSec: 2.0,
        source: 'autoSuggest',
        label: 'Lead Overtake',
      };

      camWithBox.setKeyframes([boxKf]);
      camWithBox.reset(engine, W, H);
      camAutoOnly.reset(engine, W, H);

      const fitW = camWithBox.getFitWidthZoom(engine, W);
      const expectedBoxZoom = fitW * boxKf.zoomMultiplier;

      let zoomBeforeLeadIn = 0;
      let autoZoomBeforeLeadIn = 0;
      let zoomMidEaseIn = 0;
      let zoomMidHold = 0;
      let zoomMidEaseOut = 0;
      let zoomAfterRelease = 0;
      let autoZoomAfterRelease = 0;

      // Step 8.0s (480 ticks) deterministically
      for (let tick = 1; tick <= 480; tick++) {
        engine.stepFixed();
        camWithBox.update(engine, W, H, FIXED_DT, 1);
        camAutoOnly.update(engine, W, H, FIXED_DT, 1);

        const t = engine.simTime;
        // 1. Well before lead-in (t = 1.5s < 3.0 - 0.45): identical to Auto-Director
        if (Math.abs(t - 1.5) < 0.01) {
          zoomBeforeLeadIn = camWithBox.zoom;
          autoZoomBeforeLeadIn = camAutoOnly.zoom;
        }
        // 2. Mid ease-in (t = 3.0 - 0.2s): moving cleanly toward expectedBoxZoom
        if (Math.abs(t - (3.0 - ZOOM_BOX_EASE_IN_SEC * 0.45)) < 0.01) {
          zoomMidEaseIn = camWithBox.zoom;
        }
        // 3. Mid hold (t = 4.0s inside [3.0, 5.0]): locked tightly onto expectedBoxZoom
        if (Math.abs(t - 4.0) < 0.01) {
          zoomMidHold = camWithBox.zoom;
        }
        // 4. Mid ease-out (t = 5.0 + 0.4s inside [5.0, 5.85]): easing smoothly back toward auto
        if (Math.abs(t - (5.0 + ZOOM_BOX_EASE_OUT_SEC * 0.5)) < 0.01) {
          zoomMidEaseOut = camWithBox.zoom;
        }
        // 5. Well after release (t = 7.5s): converged back onto Auto-Director
        if (Math.abs(t - 7.5) < 0.01) {
          zoomAfterRelease = camWithBox.zoom;
          autoZoomAfterRelease = camAutoOnly.zoom;
        }
      }

      expect(zoomBeforeLeadIn).toBeCloseTo(autoZoomBeforeLeadIn, 6);
      expect(zoomMidEaseIn).toBeGreaterThan(zoomBeforeLeadIn);
      expect(zoomMidEaseIn).toBeLessThan(expectedBoxZoom);
      expect(zoomMidHold).toBeCloseTo(expectedBoxZoom, 2);
      expect(zoomMidEaseOut).toBeLessThan(zoomMidHold);
      expect(Math.abs(zoomAfterRelease - autoZoomAfterRelease)).toBeLessThan(0.05);
    } finally {
      engine.dispose();
    }
  });

  it('round-trips holdSec and source cleanly through sanitizeCameraKeyframes and configSchema JSON', () => {
    const bundle = createDefaultExportBundle();
    const kf: CameraKeyframe = {
      id: 'suggest-1-winner',
      timeSec: 18.4,
      type: 'manual',
      worldX: 540,
      worldY: 920,
      zoomMultiplier: 1.95,
      transition: 'smooth',
      holdSec: 2.1,
      source: 'autoSuggest',
      label: 'Winner Approach',
    };
    const json = serializeStudioConfig({ ...bundle, cameraKeyframes: [kf] });
    const parsed = parseStudioConfigJson(json);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.bundle.cameraKeyframes).toEqual([kf]);

    // Legacy keyframe without holdSec/source remains untouched (undefined fields omitted)
    const legacy = sanitizeCameraKeyframes([
      { id: 'kf-legacy', timeSec: 5, type: 'manual', worldX: 400, worldY: 600, zoomMultiplier: 1.5, transition: 'smooth' },
    ]);
    expect(legacy[0]?.holdSec).toBeUndefined();
    expect(legacy[0]?.source).toBeUndefined();
  });
});
