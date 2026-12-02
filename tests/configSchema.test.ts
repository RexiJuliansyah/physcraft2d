import { describe, expect, it } from 'vitest';
import {
  DEFAULT_BG_IMAGE_CONFIG,
  DEFAULT_BRANDING_CONFIG,
  sanitizeBrandingConfig,
  sanitizeBrandingLive,
} from '../src/engine/constants';
import {
  STUDIO_CONFIG_VERSION,
  createDefaultExportBundle,
  parseStudioConfigJson,
  serializeStudioConfig,
} from '../src/store/configSchema';
import { useStudioStore } from '../src/store/studioStore';

describe('Config JSON Portability & Schema Validation', () => {
  it('round-trips a customized studio config bundle losslessly', () => {
    const bundle = createDefaultExportBundle();
    bundle.simConfig.seed = 77777;
    bundle.simConfig.count = 320;
    bundle.simConfig.baseRadiusPx = 15;
    bundle.simConfig.elasticity = 0.9;
    bundle.simConfig.gravity = 16.5;
    bundle.simConfig.presetId = 'pinball-drop';
    bundle.simConfig.obstacleSpacingPx = 85;
    bundle.simConfig.appendages = { legged: true, miniWheel: true, wings: true };
    bundle.aspectRatio = '9:16';
    bundle.camera = {
      mode: 'followLeader',
      baseZoom: 1.75,
      smoothZoom: 0.65,
      followWeight: 'locked',
      autoSlowMo: false,
    };
    bundle.cameraKeyframes = [
      {
        id: 'kf-1',
        timeSec: 4.5,
        type: 'manual',
        worldX: 640,
        worldY: 2200,
        zoomMultiplier: 2.6,
        transition: 'smooth',
        label: 'Spinner Close-Up',
      },
      {
        id: 'kf-2',
        timeSec: 12.0,
        type: 'auto',
        autoMode: 'smartDirector',
        zoomMultiplier: 1.15,
        transition: 'cut',
      },
    ];
    bundle.fx.visualTheme = 'blueprintFlat';
    bundle.fx.neonMotionTrails = false;
    bundle.audio = { collisionPop: 55, lowRumble: 90, masterVolume: 40 };
    bundle.branding = {
      watermarkEnabled: true,
      watermarkText: '@physcraft_custom',
      watermarkOpacity: 0.65,
      watermarkPosition: 'bottom-center',
      endCardEnabled: false,
      endCardCta: 'DROP A LIKE FOR ROUND 2!',
    };
    bundle.bgImage = {
      enabled: true,
      mode: 'cover',
      dim: 0.55,
      parallax: 0.35,
    };
    bundle.autoRestartOnWinner = true;

    const json = serializeStudioConfig(bundle);
    const parsed = parseStudioConfigJson(json);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.bundle).toEqual(bundle);
    }
  });

  it('clamps out-of-range numeric values safely into documented FSD bounds', () => {
    const raw = JSON.stringify({
      version: STUDIO_CONFIG_VERSION,
      simConfig: {
        seed: 42,
        count: 9999,
        baseRadiusPx: 2,
        elasticity: 5.0,
        gravity: -10,
        presetId: 'spinner-gauntlet',
        obstacleSpacingPx: 999,
        appendages: { legged: false, miniWheel: true, wings: false },
        rules: [
          { id: 'rising-lava', enabled: true, params: { baseSpeed: 50, onsetTime: -5 } },
          { id: 'size-growth', enabled: true, params: { growthPerBounce: 99, maxRadius: 200, cooldownMs: 1 } },
        ],
      },
      camera: { mode: 'fullArena', smoothZoom: 4, followWeight: 'low', autoSlowMo: true },
      audio: { collisionPop: 500, lowRumble: -20, masterVolume: 120 },
    });

    const parsed = parseStudioConfigJson(raw);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      const { simConfig, camera, audio } = parsed.bundle;
      expect(simConfig.count).toBe(500);
      expect(simConfig.baseRadiusPx).toBe(6);
      expect(simConfig.elasticity).toBe(1.0);
      expect(simConfig.gravity).toBe(0);
      expect(simConfig.obstacleSpacingPx).toBe(120);
      expect(simConfig.rules[0]?.params['baseSpeed']).toBe(8.0);
      expect(simConfig.rules[0]?.params['onsetTime']).toBe(0);
      expect(simConfig.rules[1]?.params['maxRadius']).toBe(48);
      expect(simConfig.rules[1]?.params['cooldownMs']).toBe(50);
      expect(camera.smoothZoom).toBe(1.0);
      expect(audio).toEqual({ collisionPop: 100, lowRumble: 0, masterVolume: 100 });
    }
  });

  it('gracefully rejects malformed JSON, wrong version, or missing simConfig', () => {
    expect(parseStudioConfigJson('{bad json').ok).toBe(false);
    expect(parseStudioConfigJson('[]').ok).toBe(false);
    expect(parseStudioConfigJson(JSON.stringify({ version: 99, simConfig: {} })).ok).toBe(false);
    expect(parseStudioConfigJson(JSON.stringify({ version: 1 })).ok).toBe(false);
  });

  it('defaults branding cleanly when importing legacy v1 JSON without branding field', () => {
    const legacyV1 = JSON.stringify({
      version: STUDIO_CONFIG_VERSION,
      simConfig: { seed: 1234, count: 100 },
      aspectRatio: '16:9',
      camera: { mode: 'leadCluster', smoothZoom: 0.85, followWeight: 'high', autoSlowMo: true },
    });
    const parsed = parseStudioConfigJson(legacyV1);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.bundle.branding).toEqual(DEFAULT_BRANDING_CONFIG);
      expect(parsed.bundle.bgImage).toEqual(DEFAULT_BG_IMAGE_CONFIG);
      expect(parsed.bundle.camera.mode).toBe('leadCluster');
      expect(parsed.bundle.camera.baseZoom).toBe(1.0);
      expect(parsed.bundle.cameraKeyframes).toEqual([]);
      expect(parsed.bundle.fx.visualTheme).toBe('industrial25d');
    }

    // Config omitting camera.mode defaults to Camera System v2 `smartDirector`
    const omittedCamera = parseStudioConfigJson(
      JSON.stringify({ version: STUDIO_CONFIG_VERSION, simConfig: { seed: 42 } }),
    );
    expect(omittedCamera.ok).toBe(true);
    if (omittedCamera.ok) {
      expect(omittedCamera.bundle.camera.mode).toBe('smartDirector');
    }
  });

  it('clamps branding opacity/lengths on parse and preserves live spaces/empty text while typing', () => {
    // Guardrail #1: live sanitizer does NOT trim or empty-fallback
    const live = sanitizeBrandingLive({
      watermarkText: '',
      endCardCta: 'WATCH MORE ',
      watermarkOpacity: 1.5,
      watermarkPosition: 'bottom-left',
    });
    expect(live.watermarkText).toBe('');
    expect(live.endCardCta).toBe('WATCH MORE ');
    expect(live.watermarkOpacity).toBe(0.8);

    // Committed sanitizer trims & restores defaults when empty
    const committed = sanitizeBrandingConfig(live);
    expect(committed.watermarkText).toBe(DEFAULT_BRANDING_CONFIG.watermarkText);
    expect(committed.endCardCta).toBe('WATCH MORE');

    // Out-of-bounds parse payload gets clamped and sanitized
    const raw = JSON.stringify({
      version: STUDIO_CONFIG_VERSION,
      simConfig: { seed: 42 },
      branding: {
        watermarkEnabled: true,
        watermarkText: '   ',
        watermarkOpacity: 0.01,
        watermarkPosition: 'invalid-corner',
        endCardEnabled: true,
        endCardCta: 'A'.repeat(120),
      },
    });
    const parsed = parseStudioConfigJson(raw);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.bundle.branding.watermarkText).toBe(DEFAULT_BRANDING_CONFIG.watermarkText);
      expect(parsed.bundle.branding.watermarkOpacity).toBe(0.2);
      expect(parsed.bundle.branding.watermarkPosition).toBe(DEFAULT_BRANDING_CONFIG.watermarkPosition);
      expect(parsed.bundle.branding.endCardCta.length).toBe(56);
    }
  });

  it('never marks simulation isDirty when updating branding live (Guardrail #5)', () => {
    const store = useStudioStore.getState();
    store.applyImportedBundle(createDefaultExportBundle());
    expect(useStudioStore.getState().isDirty).toBe(false);

    useStudioStore.getState().setBranding({
      watermarkText: '  ',
      watermarkPosition: 'bottom-center',
      watermarkOpacity: 0.7,
      endCardCta: 'SUBSCRIBE ',
    });
    expect(useStudioStore.getState().isDirty).toBe(false);
    expect(useStudioStore.getState().branding.endCardCta).toBe('SUBSCRIBE ');

    useStudioStore.getState().commitBranding();
    expect(useStudioStore.getState().isDirty).toBe(false);
    expect(useStudioStore.getState().branding.watermarkText).toBe(
      DEFAULT_BRANDING_CONFIG.watermarkText,
    );
    expect(useStudioStore.getState().branding.endCardCta).toBe('SUBSCRIBE');

    // Switching Visual Style (`industrial25d` <-> `blueprintFlat`) must never mark isDirty
    useStudioStore.getState().setVisualTheme('blueprintFlat');
    expect(useStudioStore.getState().fx.visualTheme).toBe('blueprintFlat');
    expect(useStudioStore.getState().isDirty).toBe(false);
    useStudioStore.getState().setVisualTheme('industrial25d');
    expect(useStudioStore.getState().isDirty).toBe(false);

    // Updating custom background image settings must never mark isDirty
    useStudioStore.getState().setBgImage({
      enabled: true,
      mode: 'cover',
      dim: 0.65,
      parallax: 0.4,
    });
    expect(useStudioStore.getState().bgImage).toEqual({
      enabled: true,
      mode: 'cover',
      dim: 0.65,
      parallax: 0.4,
    });
    expect(useStudioStore.getState().isDirty).toBe(false);
    useStudioStore.getState().setBgImage(DEFAULT_BG_IMAGE_CONFIG);
    expect(useStudioStore.getState().isDirty).toBe(false);

    // Updating Base Zoom, camera keyframes, and Draw Zoom Box state must NEVER mark isDirty
    useStudioStore.getState().setBaseZoom(2.4);
    expect(useStudioStore.getState().camera.baseZoom).toBe(2.4);
    expect(useStudioStore.getState().isDirty).toBe(false);

    useStudioStore.getState().upsertCameraKeyframe({
      id: 'k-a',
      timeSec: 5.0,
      type: 'manual',
      worldX: 600,
      worldY: 1800,
      zoomMultiplier: 2.8,
      transition: 'smooth',
    });
    // Guardrail #2: upserting within 0.05s replaces existing keyframe in place
    useStudioStore.getState().upsertCameraKeyframe({
      id: 'k-b',
      timeSec: 5.03,
      type: 'manual',
      worldX: 620,
      worldY: 1900,
      zoomMultiplier: 3.1,
      transition: 'cut',
    });
    expect(useStudioStore.getState().cameraKeyframes).toHaveLength(1);
    expect(useStudioStore.getState().cameraKeyframes[0]?.zoomMultiplier).toBe(3.1);
    expect(useStudioStore.getState().isDirty).toBe(false);

    // Guardrail #5: switching aspect ratio or opening modals exits Draw Zoom Box cleanly
    useStudioStore.getState().setZoomBoxMode(true, 'k-a');
    expect(useStudioStore.getState().isDrawingZoomBox).toBe(true);
    useStudioStore.getState().setAspectRatio('9:16');
    expect(useStudioStore.getState().isDrawingZoomBox).toBe(false);

    useStudioStore.getState().setZoomBoxMode(true, null);
    useStudioStore.getState().setExportModalOpen(true);
    expect(useStudioStore.getState().isDrawingZoomBox).toBe(false);
    useStudioStore.getState().setExportModalOpen(false);

    useStudioStore.getState().setZoomBoxMode(true, null);
    useStudioStore.getState().setSeedHunterModalOpen(true);
    expect(useStudioStore.getState().isDrawingZoomBox).toBe(false);
    useStudioStore.getState().setSeedHunterModalOpen(false);

    useStudioStore.getState().clearCameraKeyframes();
    useStudioStore.getState().setBaseZoom(1.0);
    useStudioStore.getState().setAspectRatio('16:9');
    expect(useStudioStore.getState().isDirty).toBe(false);
  });

  it('clamps camera baseZoom & cameraKeyframes and drops invalid manual entries on JSON parse', () => {
    const raw = JSON.stringify({
      version: STUDIO_CONFIG_VERSION,
      simConfig: { seed: 42 },
      camera: { mode: 'smartDirector', baseZoom: 9.9, smoothZoom: 0.85, followWeight: 'high', autoSlowMo: true },
      cameraKeyframes: [
        { id: 'late', timeSec: 18, type: 'auto', autoMode: 'followLeader', zoomMultiplier: 0.1, transition: 'linear' },
        { id: 'broken-manual', timeSec: 2, type: 'manual', zoomMultiplier: 2.0, transition: 'smooth' }, // missing worldX/worldY -> dropped
        { id: 'early', timeSec: -5, type: 'manual', worldX: 500, worldY: 900, zoomMultiplier: 12.0, transition: 'bogus' },
      ],
    });
    const parsed = parseStudioConfigJson(raw);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.bundle.camera.baseZoom).toBe(3.5);
      expect(parsed.bundle.cameraKeyframes).toHaveLength(2);
      expect(parsed.bundle.cameraKeyframes[0]).toEqual({
        id: 'early',
        timeSec: 0,
        type: 'manual',
        worldX: 500,
        worldY: 900,
        zoomMultiplier: 5.0,
        transition: 'smooth',
      });
      expect(parsed.bundle.cameraKeyframes[1]).toEqual({
        id: 'late',
        timeSec: 18,
        type: 'auto',
        autoMode: 'followLeader',
        zoomMultiplier: 0.7,
        transition: 'linear',
      });
    }
  });

  it('clamps bgImage dim/parallax and falls back invalid mode safely on JSON parse', () => {
    const raw = JSON.stringify({
      version: STUDIO_CONFIG_VERSION,
      simConfig: { seed: 42 },
      bgImage: {
        enabled: false,
        mode: 'stretch-invalid',
        dim: 2.5,
        parallax: -0.4,
      },
    });
    const parsed = parseStudioConfigJson(raw);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.bundle.bgImage).toEqual({
        enabled: false,
        mode: 'tile',
        dim: 0.85,
        parallax: 0,
      });
    }
  });

  it('supports blackHole rule round-trip, clamps bounds, normalizes string mode/bool drift, and keeps legacy JSON compatible', () => {
    // 1. Legacy v1 config with only the original 4 rules (no blackHole) parses cleanly
    const legacy = JSON.stringify({
      version: STUDIO_CONFIG_VERSION,
      simConfig: {
        seed: 9421,
        rules: [
          { id: 'rising-lava', enabled: true, params: { baseSpeed: 2.8, onsetTime: 25 } },
          { id: 'infection', enabled: true, params: { initialInfected: 1, speedBoost: 1.15 } },
          { id: 'size-growth', enabled: true, params: { growthPerBounce: 0.5, maxRadius: 32, cooldownMs: 150 } },
          { id: 'sudden-death-gate', enabled: true, params: { triggerTime: 55, closeDuration: 15 } },
        ],
      },
    });
    const parsedLegacy = parseStudioConfigJson(legacy);
    expect(parsedLegacy.ok).toBe(true);
    if (parsedLegacy.ok) {
      expect(parsedLegacy.bundle.simConfig.rules.some((r) => r.id === 'blackHole')).toBe(false);
    }

    // 2. blackHole with out-of-range bounds + string mode / boolean drift normalizes cleanly
    const withBh = JSON.stringify({
      version: STUDIO_CONFIG_VERSION,
      simConfig: {
        seed: 42,
        rules: [
          {
            id: 'blackHole',
            enabled: true,
            params: {
              onsetTime: 999,
              pullRadius: 10,
              pullStrength: 99,
              coreRadius: 200,
              mode: 'eventHorizon',
              drift: false,
            },
          },
        ],
      },
    });
    const parsedBh = parseStudioConfigJson(withBh);
    expect(parsedBh.ok).toBe(true);
    if (parsedBh.ok) {
      const bh = parsedBh.bundle.simConfig.rules.find((r) => r.id === 'blackHole');
      expect(bh).toBeDefined();
      expect(bh?.enabled).toBe(true);
      expect(bh?.params).toEqual({
        onsetTime: 120,
        pullRadius: 120,
        pullStrength: 4.0,
        coreRadius: 56,
        mode: 1,
        drift: 0,
        anchorX: 0.5,
        anchorY: 0.5,
      });

      // Lossless serialize -> parse round-trip
      const reparsed = parseStudioConfigJson(serializeStudioConfig(parsedBh.bundle));
      expect(reparsed.ok).toBe(true);
      if (reparsed.ok) {
        expect(reparsed.bundle.simConfig.rules).toEqual(parsedBh.bundle.simConfig.rules);
      }
    }
  });

  it('supports gravityFlip rule round-trip, clamps flipDurationSec <= intervalSec - 2.5, and keeps legacy JSON compatible', () => {
    const legacy = JSON.stringify({
      version: STUDIO_CONFIG_VERSION,
      simConfig: {
        seed: 9421,
        rules: [
          { id: 'rising-lava', enabled: true, params: { baseSpeed: 2.8, onsetTime: 25 } },
          { id: 'blackHole', enabled: false, params: { onsetTime: 15 } },
        ],
      },
    });
    const parsedLegacy = parseStudioConfigJson(legacy);
    expect(parsedLegacy.ok).toBe(true);
    if (parsedLegacy.ok) {
      expect(parsedLegacy.bundle.simConfig.rules.some((r) => r.id === 'gravityFlip')).toBe(false);
    }

    const withGf = JSON.stringify({
      version: STUDIO_CONFIG_VERSION,
      simConfig: {
        seed: 42,
        rules: [
          {
            id: 'gravityFlip',
            enabled: true,
            params: {
              onsetTime: -5,
              intervalSec: 6,
              flipDurationSec: 10, // must clamp strictly <= intervalSec - 2.5 = 3.5
              warningSec: 9,
              flipStrength: 3.0,
            },
          },
        ],
      },
    });
    const parsedGf = parseStudioConfigJson(withGf);
    expect(parsedGf.ok).toBe(true);
    if (parsedGf.ok) {
      const gf = parsedGf.bundle.simConfig.rules.find((r) => r.id === 'gravityFlip');
      expect(gf).toBeDefined();
      expect(gf?.enabled).toBe(true);
      expect(gf?.params).toEqual({
        onsetTime: 0,
        intervalSec: 6,
        flipDurationSec: 3.5,
        warningSec: 3.0,
        flipStrength: 1.6,
        shiftDir: 0,
      });

      const reparsed = parseStudioConfigJson(serializeStudioConfig(parsedGf.bundle));
      expect(reparsed.ok).toBe(true);
      if (reparsed.ok) {
        expect(reparsed.bundle.simConfig.rules).toEqual(parsedGf.bundle.simConfig.rules);
      }
    }
  });

  it('supports hydraulic-crusher preset round-trip and normalizes camelCase alias cleanly', () => {
    const bundle = createDefaultExportBundle();
    bundle.simConfig.presetId = 'hydraulic-crusher';
    const parsed = parseStudioConfigJson(serializeStudioConfig(bundle));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.bundle.simConfig.presetId).toBe('hydraulic-crusher');
    }

    const camelAlias = parseStudioConfigJson(
      JSON.stringify({
        version: STUDIO_CONFIG_VERSION,
        simConfig: { seed: 42, presetId: 'hydraulicCrusher' },
      }),
    );
    expect(camelAlias.ok).toBe(true);
    if (camelAlias.ok) {
      expect(camelAlias.bundle.simConfig.presetId).toBe('hydraulic-crusher');
    }
  });

  it('supports gravity-chamber preset round-trip and toggles studio audioEnabled without marking isDirty', () => {
    const bundle = createDefaultExportBundle();
    bundle.simConfig.presetId = 'gravity-chamber';
    const parsed = parseStudioConfigJson(serializeStudioConfig(bundle));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.bundle.simConfig.presetId).toBe('gravity-chamber');
    }

    // Audio monitor toggle lives strictly outside SimConfig -> never marks isDirty
    useStudioStore.getState().markApplied(useStudioStore.getState().simConfig);
    expect(useStudioStore.getState().isDirty).toBe(false);
    const prev = useStudioStore.getState().audioEnabled;
    useStudioStore.getState().toggleAudioEnabled();
    expect(useStudioStore.getState().audioEnabled).toBe(!prev);
    expect(useStudioStore.getState().isDirty).toBe(false);
    useStudioStore.getState().setAudioEnabled(true);
    expect(useStudioStore.getState().audioEnabled).toBe(true);
    expect(useStudioStore.getState().isDirty).toBe(false);
  });

  it('supports laserSweeper rule round-trip, clamps sweepDurationSec <= intervalSec - chargeSec - 1, coerces string/bool params, and preserves legacy JSON', () => {
    const withLs = JSON.stringify({
      version: STUDIO_CONFIG_VERSION,
      simConfig: {
        seed: 42,
        rules: [
          {
            id: 'laserSweeper',
            enabled: true,
            params: {
              onsetTime: -5,
              intervalSec: 6,
              chargeSec: 2.0,
              sweepDurationSec: 8.0, // must clamp <= 6 - 2 - 1 = 3.0
              beamWidth: 99,
              mode: 'deflect',
              dualEmitter: true,
            },
          },
        ],
      },
    });
    const parsed = parseStudioConfigJson(withLs);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      const ls = parsed.bundle.simConfig.rules.find((r) => r.id === 'laserSweeper');
      expect(ls).toBeDefined();
      expect(ls?.enabled).toBe(true);
      expect(ls?.params).toEqual({
        onsetTime: 0,
        intervalSec: 6,
        chargeSec: 2.0,
        sweepDurationSec: 3.0,
        beamWidth: 24,
        mode: 1,
        dualEmitter: 1,
        mountWall: 0,
        anchorPos: 0,
      });

      const reparsed = parseStudioConfigJson(serializeStudioConfig(parsed.bundle));
      expect(reparsed.ok).toBe(true);
      if (reparsed.ok) {
        expect(reparsed.bundle.simConfig.rules).toEqual(parsed.bundle.simConfig.rules);
      }
    }

    // Legacy v1 JSON without laserSweeper parses cleanly with no error
    const legacy = JSON.stringify({
      version: STUDIO_CONFIG_VERSION,
      simConfig: {
        seed: 123,
        rules: [{ id: 'rising-lava', enabled: true, params: { baseSpeed: 2.8, onsetTime: 25 } }],
      },
    });
    const legacyParsed = parseStudioConfigJson(legacy);
    expect(legacyParsed.ok).toBe(true);
  });

  it('supports multi-direction rising-lava (numeric, string, risingLava alias) and blackHole anchorX/anchorY clamping with legacy fallback', () => {
    const raw = JSON.stringify({
      version: STUDIO_CONFIG_VERSION,
      simConfig: {
        seed: 77,
        rules: [
          {
            id: 'risingLava', // camelCase alias
            enabled: true,
            params: { baseSpeed: 4.0, onsetTime: 10, direction: 'left' },
          },
          {
            id: 'blackHole',
            enabled: true,
            params: {
              onsetTime: 5,
              drift: false,
              anchorX: -0.5, // clamps to 0.1
              anchorY: 1.8, // clamps to 0.9
            },
          },
        ],
      },
    });
    const parsed = parseStudioConfigJson(raw);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      const lava = parsed.bundle.simConfig.rules.find((r) => r.id === 'rising-lava');
      expect(lava?.params['direction']).toBe(2); // 'left'
      const bh = parsed.bundle.simConfig.rules.find((r) => r.id === 'blackHole');
      expect(bh?.params['anchorX']).toBe(0.1);
      expect(bh?.params['anchorY']).toBe(0.9);

      const reparsed = parseStudioConfigJson(serializeStudioConfig(parsed.bundle));
      expect(reparsed.ok).toBe(true);
      if (reparsed.ok) {
        expect(reparsed.bundle.simConfig.rules).toEqual(parsed.bundle.simConfig.rules);
      }
    }

    // Legacy v1 JSON omitting direction on rising-lava defaults cleanly to 0 ('auto')
    const legacyLava = parseStudioConfigJson(
      JSON.stringify({
        version: STUDIO_CONFIG_VERSION,
        simConfig: {
          seed: 9421,
          rules: [{ id: 'rising-lava', enabled: true, params: { baseSpeed: 2.8, onsetTime: 25 } }],
        },
      }),
    );
    expect(legacyLava.ok).toBe(true);
    if (legacyLava.ok) {
      const lava = legacyLava.bundle.simConfig.rules.find((r) => r.id === 'rising-lava');
      expect(lava?.params['direction']).toBe(0);
    }

    // String aliases ('bottom-up', 'left-right', 'right-left', 'top-down') coerce cleanly
    const aliasCases: readonly (readonly [string, number])[] = [
      ['bottom-up', 1],
      ['up', 1],
      ['left-right', 2],
      ['right-left', 3],
      ['top-down', 4],
      ['down', 4],
    ];
    for (const [alias, expectedCode] of aliasCases) {
      const res = parseStudioConfigJson(
        JSON.stringify({
          version: STUDIO_CONFIG_VERSION,
          simConfig: {
            seed: 9421,
            rules: [
              {
                id: 'rising-lava',
                enabled: true,
                params: { baseSpeed: 2.8, onsetTime: 25, direction: alias },
              },
            ],
          },
        }),
      );
      expect(res.ok).toBe(true);
      if (res.ok) {
        const lava = res.bundle.simConfig.rules.find((r) => r.id === 'rising-lava');
        expect(lava?.params['direction']).toBe(expectedCode);
      }
    }
  });

  it('supports laserSweeper mountWall/anchorPos and gravityFlip shiftDir string/numeric round-trip with legacy fallback', () => {
    const raw = JSON.stringify({
      version: STUDIO_CONFIG_VERSION,
      simConfig: {
        seed: 88,
        rules: [
          {
            id: 'laserSweeper',
            enabled: true,
            params: { mountWall: 'bottom', anchorPos: 1.5, dualEmitter: true },
          },
          {
            id: 'gravityFlip',
            enabled: true,
            params: { shiftDir: 'left', onsetTime: 4 },
          },
        ],
      },
    });
    const parsed = parseStudioConfigJson(raw);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      const ls = parsed.bundle.simConfig.rules.find((r) => r.id === 'laserSweeper');
      expect(ls?.params['mountWall']).toBe(4); // 'bottom'
      expect(ls?.params['anchorPos']).toBe(0.9); // clamped max
      const gf = parsed.bundle.simConfig.rules.find((r) => r.id === 'gravityFlip');
      expect(gf?.params['shiftDir']).toBe(1); // 'left'

      const reparsed = parseStudioConfigJson(serializeStudioConfig(parsed.bundle));
      expect(reparsed.ok).toBe(true);
      if (reparsed.ok) {
        expect(reparsed.bundle.simConfig.rules).toEqual(parsed.bundle.simConfig.rules);
      }
    }

    // anchorPos < 0.05 snaps cleanly to 0 (Auto-Track)
    const autoAnchor = parseStudioConfigJson(
      JSON.stringify({
        version: STUDIO_CONFIG_VERSION,
        simConfig: {
          seed: 1,
          rules: [{ id: 'laserSweeper', enabled: true, params: { anchorPos: 0.02 } }],
        },
      }),
    );
    expect(autoAnchor.ok).toBe(true);
    if (autoAnchor.ok) {
      const ls = autoAnchor.bundle.simConfig.rules.find((r) => r.id === 'laserSweeper');
      expect(ls?.params['anchorPos']).toBe(0);
    }
  });

  it('supports sawblades rule round-trip, clamps bounds, coerces string orientation, and preserves legacy v1 JSON', () => {
    const raw = JSON.stringify({
      version: STUDIO_CONFIG_VERSION,
      simConfig: {
        seed: 55,
        rules: [
          {
            id: 'sawblades',
            enabled: true,
            params: {
              count: 99, // clamps to 6
              onsetTime: -3, // clamps to 0
              radiusPx: 100, // clamps to 52
              patrolSpeed: 9.5, // clamps to 4.0
              railSpan: 1.5, // clamps to 0.8
              orientation: 'vertical', // coerces to 2
            },
          },
        ],
      },
    });
    const parsed = parseStudioConfigJson(raw);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      const sb = parsed.bundle.simConfig.rules.find((r) => r.id === 'sawblades');
      expect(sb).toBeDefined();
      expect(sb?.enabled).toBe(true);
      expect(sb?.params).toEqual({
        count: 6,
        onsetTime: 0,
        radiusPx: 52,
        patrolSpeed: 4.0,
        railSpan: 0.8,
        orientation: 2,
      });

      const reparsed = parseStudioConfigJson(serializeStudioConfig(parsed.bundle));
      expect(reparsed.ok).toBe(true);
      if (reparsed.ok) {
        expect(reparsed.bundle.simConfig.rules).toEqual(parsed.bundle.simConfig.rules);
      }
    }

    // Legacy v1 JSON without sawblades parses cleanly
    const legacy = parseStudioConfigJson(
      JSON.stringify({
        version: STUDIO_CONFIG_VERSION,
        simConfig: {
          seed: 9421,
          rules: [{ id: 'rising-lava', enabled: true, params: { baseSpeed: 2.8, onsetTime: 25 } }],
        },
      }),
    );
    expect(legacy.ok).toBe(true);
    if (legacy.ok) {
      expect(legacy.bundle.simConfig.rules.some((r) => r.id === 'sawblades')).toBe(false);
    }
  });

  it('supports windZones rule round-trip, clamps bounds, coerces string direction, and preserves legacy v1 JSON', () => {
    const raw = JSON.stringify({
      version: STUDIO_CONFIG_VERSION,
      simConfig: {
        seed: 55,
        rules: [
          {
            id: 'windZones',
            enabled: true,
            params: {
              count: 99, // clamps to 6
              onsetTime: -5, // clamps to 0
              strength: 99, // clamps to 34
              pulseSec: 25, // clamps to 12
              jetSpan: 1.5, // clamps to 0.75
              direction: 'left', // coerces to 2
            },
          },
        ],
      },
    });
    const parsed = parseStudioConfigJson(raw);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      const wz = parsed.bundle.simConfig.rules.find((r) => r.id === 'windZones');
      expect(wz).toBeDefined();
      expect(wz?.enabled).toBe(true);
      expect(wz?.params).toEqual({
        count: 6,
        onsetTime: 0,
        strength: 34,
        pulseSec: 12,
        jetSpan: 0.75,
        direction: 2,
      });

      const reparsed = parseStudioConfigJson(serializeStudioConfig(parsed.bundle));
      expect(reparsed.ok).toBe(true);
      if (reparsed.ok) {
        expect(reparsed.bundle.simConfig.rules).toEqual(parsed.bundle.simConfig.rules);
      }
    }

    // Legacy v1 JSON without windZones parses cleanly
    const legacy = parseStudioConfigJson(
      JSON.stringify({
        version: STUDIO_CONFIG_VERSION,
        simConfig: {
          seed: 9421,
          rules: [{ id: 'rising-lava', enabled: true, params: { baseSpeed: 2.8, onsetTime: 25 } }],
        },
      }),
    );
    expect(legacy.ok).toBe(true);
    if (legacy.ok) {
      expect(legacy.bundle.simConfig.rules.some((r) => r.id === 'windZones')).toBe(false);
    }
  });

  it('supports closingWalls rule round-trip, clamps bounds, coerces string axis & mode, and preserves legacy v1 JSON', () => {
    const raw = JSON.stringify({
      version: STUDIO_CONFIG_VERSION,
      simConfig: {
        seed: 55,
        rules: [
          {
            id: 'closingWalls',
            enabled: true,
            params: {
              onsetTime: -5, // clamps to 0
              closeSpeedPx: 500, // clamps to 120
              minGapRatio: 1.5, // clamps to 0.5
              axis: 'both', // coerces to 3
              mode: 'spiked', // coerces to 1
            },
          },
        ],
      },
    });
    const parsed = parseStudioConfigJson(raw);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      const cw = parsed.bundle.simConfig.rules.find((r) => r.id === 'closingWalls');
      expect(cw).toBeDefined();
      expect(cw?.enabled).toBe(true);
      expect(cw?.params).toEqual({
        onsetTime: 0,
        closeSpeedPx: 120,
        minGapRatio: 0.5,
        axis: 3,
        mode: 1,
      });

      const reparsed = parseStudioConfigJson(serializeStudioConfig(parsed.bundle));
      expect(reparsed.ok).toBe(true);
      if (reparsed.ok) {
        expect(reparsed.bundle.simConfig.rules).toEqual(parsed.bundle.simConfig.rules);
      }
    }

    // Legacy v1 JSON without closingWalls parses cleanly
    const legacy = parseStudioConfigJson(
      JSON.stringify({
        version: STUDIO_CONFIG_VERSION,
        simConfig: {
          seed: 9421,
          rules: [{ id: 'rising-lava', enabled: true, params: { baseSpeed: 2.8, onsetTime: 25 } }],
        },
      }),
    );
    expect(legacy.ok).toBe(true);
    if (legacy.ok) {
      expect(legacy.bundle.simConfig.rules.some((r) => r.id === 'closingWalls')).toBe(false);
    }
  });
});
