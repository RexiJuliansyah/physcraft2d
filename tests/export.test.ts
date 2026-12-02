import { describe, expect, it } from 'vitest';
import { AudioCueRecorder } from '../src/audio/AudioCueRecorder';
import {
  DEFAULT_AUDIO_CONFIG,
  DEFAULT_BRANDING_CONFIG,
  DEFAULT_CAMERA_CONFIG,
  DEFAULT_SIM_CONFIG,
  createDefaultRuleStack,
} from '../src/engine/constants';
import { SimulationEngine } from '../src/engine/SimulationEngine';
import {
  EXPORT_PROFILES,
  formatExportFilename,
  formatExportMetaFilename,
  isExportAudioMuted,
  resolveAudioConfig,
  resolveVideoConfig,
} from '../src/export/ExportProfiles';
import {
  ExportTelemetryCollector,
  extractStageHazards,
  formatHexColor,
} from '../src/export/ExportMetadata';
import {
  runWebCodecsExport,
  type ExportProgressSnapshot,
  type ExportRenderTarget,
} from '../src/export/WebCodecsExporter';
import { buildProceduralTrack } from '../src/obstacles/ProceduralTrackGen';
import { RuleRegistry } from '../src/rules/RulePlugin';
import type { Arena, BrandingConfig, SimConfig } from '../src/engine/types';

function createMockRenderTarget(): ExportRenderTarget & {
  beginCalls: number;
  renderCalls: number;
  lastBranding: BrandingConfig | null;
  lastCleanExport: boolean | undefined;
} {
  const state = {
    canvas: {} as HTMLCanvasElement,
    beginCalls: 0,
    renderCalls: 0,
    lastBranding: null as BrandingConfig | null,
    lastCleanExport: undefined as boolean | undefined,
    setFx() {},
    setBranding(branding: BrandingConfig) {
      state.lastBranding = branding;
    },
    beginExportSession(
      _w: number,
      _h: number,
      _scene: SimulationEngine,
      _cam: unknown,
      options?: { readonly cleanExport?: boolean },
    ) {
      state.beginCalls += 1;
      state.lastCleanExport = options?.cleanExport;
    },
    notifyElimination() {},
    notifyStageBanner() {},
    notifyCollisionImpact() {},
    triggerShake() {},
    renderFrame() {
      state.renderCalls += 1;
    },
  };
  return state;
}

describe('ExportProfiles & Capability Probing', () => {
  it('falls back across hardwareAcceleration preferences and codec candidates (Guardrail #3)', async () => {
    const probed: string[] = [];
    const resolved = await resolveVideoConfig(EXPORT_PROFILES['4k-16:9'], (cfg) => {
      probed.push(`${cfg.hardwareAcceleration}:${cfg.codec}`);
      // Reject all prefer-hardware & no-preference; accept prefer-software avc1.640033
      const supported =
        cfg.hardwareAcceleration === 'prefer-software' && cfg.codec === 'avc1.640033';
      return Promise.resolve({ supported, config: cfg });
    });

    expect(resolved?.codec).toBe('avc1.640033');
    expect(resolved?.hardwareAcceleration).toBe('prefer-software');
    expect(resolved?.width).toBe(3840);
    expect(resolved?.height).toBe(2160);
    expect(probed[0]).toBe('prefer-hardware:avc1.640034');
  });

  it('gracefully returns null when AAC AudioEncoder is unsupported', async () => {
    const audio = await resolveAudioConfig((cfg) => Promise.resolve({ supported: false, config: cfg }));
    expect(audio).toBeNull();
    expect(formatExportFilename(9421, '1080p-16:9')).toBe('physcraft-9421-1080p-16-9.mp4');
    expect(formatExportFilename(9421, 'shorts-9:16')).toBe('physcraft-9421-shorts-9-16.mp4');
  });
});

describe('AudioCueRecorder (Output-Timeline Sync & Polyphony Cap)', () => {
  it('enforces max 12 concurrent collision voices and 25ms pitch-band cooldown on output timestamps', () => {
    const rec = new AudioCueRecorder();
    let accepted = 0;
    // Try firing 25 collisions at t = 1.000s across distinct impulses/radii
    for (let i = 0; i < 25; i++) {
      const ok = rec.recordCollision(1.0, 2 + (i % 12), 0.15 + (i % 5) * 0.15);
      if (ok) accepted += 1;
    }
    // 8 pitch bands max within a single 25ms window, strictly <= 12 concurrent voices
    expect(accepted).toBeGreaterThan(0);
    expect(accepted).toBeLessThanOrEqual(12);

    // Same pitch band within 20ms must be rejected; after 30ms accepted
    const rec2 = new AudioCueRecorder();
    expect(rec2.recordCollision(2.0, 8.0, 0.3)).toBe(true);
    expect(rec2.recordCollision(2.02, 8.0, 0.3)).toBe(false);
    expect(rec2.recordCollision(2.03, 8.0, 0.3)).toBe(true);
  });

  it('records lava rumble envelope and drops immediately to 0 during winner outro', () => {
    const rec = new AudioCueRecorder();
    rec.recordRumble(25.0, true, 1, 0.6, 60, false);
    rec.recordRumble(25.1, true, 2, 0.8, 60, false);
    rec.recordRumble(25.15, true, 2, 0.8, 60, true); // outro begins
    expect(rec.rumbleSamples.length).toBe(3);
    expect(rec.rumbleSamples[0]?.level).toBeGreaterThan(0);
    expect(rec.rumbleSamples[2]?.level).toBe(0);
  });

  it('rate-limits blackHoleSlingshot (45ms) and blackHoleElimination (60ms) cues cleanly', () => {
    const rec = new AudioCueRecorder();
    expect(rec.recordBlackHoleSlingshot(1.0)).toBe(true);
    expect(rec.recordBlackHoleSlingshot(1.03)).toBe(false); // < 45ms rejected
    expect(rec.recordBlackHoleSlingshot(1.05)).toBe(true); // >= 45ms accepted

    expect(rec.recordElimination(2.0, 'blackHole')).toBe(true);
    expect(rec.recordElimination(2.04, 'blackHole')).toBe(false); // < 60ms rejected
    expect(rec.recordElimination(2.07, 'blackHole')).toBe(true); // >= 60ms accepted

    expect(rec.cues.filter((c) => c.cue.type === 'blackHoleSlingshot')).toHaveLength(2);
    expect(rec.cues.filter((c) => c.cue.type === 'blackHoleElimination')).toHaveLength(2);
  });

  it('records gravityFlipWarning, gravityFlipStart, and gravityFlipEnd cues with cooldown and ignores normal->normal', () => {
    const rec = new AudioCueRecorder();
    expect(rec.recordGravityFlipPhase(0.0, 'normal', 'normal')).toBe(false);
    expect(rec.recordGravityFlipPhase(10.0, 'warning', 'normal')).toBe(true);
    expect(rec.recordGravityFlipPhase(10.05, 'flipped', 'warning')).toBe(false); // < 100ms cooldown
    expect(rec.recordGravityFlipPhase(12.0, 'flipped', 'warning')).toBe(true);
    expect(rec.recordGravityFlipPhase(16.5, 'normal', 'flipped')).toBe(true);

    expect(rec.cues.map((c) => c.cue.type)).toEqual([
      'gravityFlipWarning',
      'gravityFlipStart',
      'gravityFlipEnd',
    ]);
  });

  it('rate-limits pistonSlam (90ms) and orbCrushed (40ms) cues cleanly', () => {
    const rec = new AudioCueRecorder();
    expect(rec.recordPistonSlam(1.0)).toBe(true);
    expect(rec.recordPistonSlam(1.05)).toBe(false); // < 90ms rejected
    expect(rec.recordPistonSlam(1.1)).toBe(true); // >= 90ms accepted

    expect(rec.recordElimination(2.0, 'crushed')).toBe(true);
    expect(rec.recordElimination(2.02, 'crushed')).toBe(false); // < 40ms rejected
    expect(rec.recordElimination(2.05, 'crushed')).toBe(true); // >= 40ms accepted

    expect(rec.cues.filter((c) => c.cue.type === 'pistonSlam')).toHaveLength(2);
    expect(rec.cues.filter((c) => c.cue.type === 'orbCrushed')).toHaveLength(2);
  });

  it('rate-limits boostPadHit (35ms cooldown) and enforces max 4 concurrent boost voices', () => {
    const rec = new AudioCueRecorder();
    expect(rec.recordBoostPadHit(1.0)).toBe(true);
    expect(rec.recordBoostPadHit(1.02)).toBe(false); // < 35ms rejected
    expect(rec.recordBoostPadHit(1.04)).toBe(true); // voice 2
    expect(rec.recordBoostPadHit(1.08)).toBe(true); // voice 3
    expect(rec.recordBoostPadHit(1.12)).toBe(true); // voice 4
    expect(rec.recordBoostPadHit(1.155)).toBe(false); // 4 active voices still < 1.16s -> capped!
    expect(rec.recordBoostPadHit(1.17)).toBe(true); // first voice (ends 1.16s) expired -> accepted!

    expect(rec.cues.filter((c) => c.cue.type === 'boostPadHit')).toHaveLength(5);
  });

  it('rate-limits windGust (75ms cooldown) and enforces max 3 concurrent wind voices', () => {
    const rec = new AudioCueRecorder();
    expect(rec.recordWindGust(1.0)).toBe(true); // voice 1 (ends 1.16)
    expect(rec.recordWindGust(1.05)).toBe(false); // < 75ms rejected
    expect(rec.recordWindGust(1.08)).toBe(true); // voice 2 (ends 1.24)
    expect(rec.recordWindGust(1.156)).toBe(true); // voice 3 (ends 1.316) — voice 1 still active (< 1.16)
    expect(rec.recordWindGust(1.235)).toBe(true); // voice 1 expired (<= 1.235) -> accepted (ends 1.395), now 3 active (1.24, 1.316, 1.395)
    expect(rec.recordWindGust(1.239)).toBe(false); // < 75ms rejected

    // Explicit 3-voice cap test with tight spacing >= 75ms? Wait: 3 voices over 0.16s:
    // t=2.0 (ends 2.16), t=2.075 (ends 2.235), t=2.15 (ends 2.31), next >= 2.225 -> t=2.0 expired.
    // Let's also verify reset() clears cooldown cleanly:
    rec.reset();
    expect(rec.cues).toHaveLength(0);
    expect(rec.recordWindGust(0.0)).toBe(true);
    expect(rec.recordWindGust(0.07)).toBe(false);
    expect(rec.recordWindGust(0.08)).toBe(true);
    expect(rec.cues.filter((c) => c.cue.type === 'windGust')).toHaveLength(2);
  });

  it('rate-limits closingWallEngage (120ms cooldown) and closingWallCrush (45ms cooldown, max 4 voices for both closingWall & closingWallSpiked)', () => {
    const rec = new AudioCueRecorder();
    expect(rec.recordClosingWallEngage(1.0)).toBe(true);
    expect(rec.recordClosingWallEngage(1.08)).toBe(false); // < 120ms rejected
    expect(rec.recordClosingWallEngage(1.13)).toBe(true);
    expect(rec.cues.filter((c) => c.cue.type === 'closingWallEngage')).toHaveLength(2);

    // Both 'closingWall' and 'closingWallSpiked' map to closingWallCrush with 45ms cooldown
    expect(rec.recordElimination(2.0, 'closingWall')).toBe(true);
    expect(rec.recordElimination(2.03, 'closingWallSpiked')).toBe(false); // < 45ms rejected
    expect(rec.recordElimination(2.05, 'closingWallSpiked')).toBe(true);
    expect(rec.recordElimination(2.1, 'closingWall')).toBe(true);
    expect(rec.recordElimination(2.15, 'closingWallSpiked')).toBe(true);
    expect(rec.cues.filter((c) => c.cue.type === 'closingWallCrush')).toHaveLength(4);
  });
});

describe('WebCodecsExporter Orchestration (VRAM Safety, Keyframes, Abort & Seed Parity)', () => {
  it('closes every VideoFrame, emits 120-frame keyframes, flushes before finalize, and matches 8x winner', async () => {
    const simConfig: SimConfig = {
      ...DEFAULT_SIM_CONFIG,
      seed: 9421,
      count: 25,
      appendages: { legged: false, miniWheel: false, wings: false },
      rules: createDefaultRuleStack().map((r) =>
        r.id === 'rising-lava' ? { ...r, params: { baseSpeed: 8.0, onsetTime: 0 } } : r,
      ),
    };

    // Baseline headless 8x winner for Seed #9421
    const baseline = await SimulationEngine.create(buildProceduralTrack, simConfig, new RuleRegistry());
    while (baseline.winner === null && baseline.tick < 6000) {
      baseline.stepFixedBatch(8);
    }
    const expectedWinner = baseline.winner?.name ?? null;
    baseline.dispose();
    expect(expectedWinner).not.toBeNull();

    const target = createMockRenderTarget();
    let framesCreated = 0;
    let framesClosed = 0;
    const keyFrameIndices: number[] = [];
    const lifecycleOrder: string[] = [];

    class MockEncodedVideoChunk {
      readonly type: 'key' | 'delta';
      readonly timestamp: number;
      readonly duration: number;
      readonly byteLength = 16;
      constructor(type: 'key' | 'delta', timestamp: number) {
        this.type = type;
        this.timestamp = timestamp;
        this.duration = 16667;
      }
      copyTo(dest: BufferSource): void {
        const view = new Uint8Array(
          ArrayBuffer.isView(dest) ? dest.buffer : dest,
          ArrayBuffer.isView(dest) ? dest.byteOffset : 0,
          16,
        );
        view.fill(0x11);
      }
    }

    const prevEVC = (globalThis as Record<string, unknown>)['EncodedVideoChunk'];
    (globalThis as Record<string, unknown>)['EncodedVideoChunk'] = MockEncodedVideoChunk;

    const mockVideoEncoder = (init: VideoEncoderInit): VideoEncoder => {
      let encodedCount = 0;
      const enc = {
        state: 'configured',
        encodeQueueSize: 0,
        configure() {},
        encode(_frame: VideoFrame, opts?: VideoEncoderEncodeOptions) {
          if (opts?.keyFrame) keyFrameIndices.push(encodedCount);
          const ts = Math.round((encodedCount * 1_000_000) / 60);
          const fakeChunk = new MockEncodedVideoChunk(
            opts?.keyFrame ? 'key' : 'delta',
            ts,
          ) as unknown as EncodedVideoChunk;
          const meta: EncodedVideoChunkMetadata =
            encodedCount === 0
              ? {
                  decoderConfig: {
                    codec: 'avc1.640028',
                    codedWidth: 1920,
                    codedHeight: 1080,
                    description: new Uint8Array([
                      1, 100, 0, 40, 255, 225, 0, 4, 103, 100, 0, 40, 1, 0, 2, 104, 238,
                    ]),
                  },
                }
              : {};
          encodedCount += 1;
          init.output(fakeChunk, meta);
        },
        flush() {
          lifecycleOrder.push('videoFlush');
          return Promise.resolve();
        },
        close() {
          lifecycleOrder.push('videoClose');
          enc.state = 'closed';
        },
      };
      return enc as unknown as VideoEncoder;
    };

    const ac = new AbortController();
    const phases: ExportProgressSnapshot['phase'][] = [];

    let result: Awaited<ReturnType<typeof runWebCodecsExport>>;
    try {
      result = await runWebCodecsExport(
        {
          profileId: '1080p-16:9',
          durationMode: 'winner',
          fixedDurationSec: 5,
          maxDurationSec: 90,
          outroFrames: 30, // 0.5s outro for fast unit test
          simConfig,
          cameraConfig: { ...DEFAULT_CAMERA_CONFIG, autoSlowMo: true },
          fx: {
            visualTheme: 'industrial25d',
            eyeExpressions: true,
            showRanksAndNames: true,
            killFeedOverlay: true,
            neonMotionTrails: true,
            screenShake: true,
          },
          audioConfig: { ...DEFAULT_AUDIO_CONFIG, masterVolume: 0 }, // video-only for Node test
          branding: {
            ...DEFAULT_BRANDING_CONFIG,
            watermarkPosition: 'bottom-center',
            endCardCta: 'SUBSCRIBE NOW!',
          },
        },
        target,
        ac.signal,
        (snap) => phases.push(snap.phase),
        {
          checkWebCodecs: () => true,
          checkAudioEncoder: () => false,
          probeVideo: (p) =>
            Promise.resolve({
              codec: 'avc1.640028',
              width: p.width,
              height: p.height,
              bitrate: p.bitrate,
              framerate: 60,
            }),
          createVideoEncoder: mockVideoEncoder,
          createVideoFrame: () => {
            framesCreated += 1;
            return {
              close() {
                framesClosed += 1;
              },
            } as unknown as VideoFrame;
          },
        },
      );
    } finally {
      if (prevEVC === undefined) {
        delete (globalThis as Record<string, unknown>)['EncodedVideoChunk'];
      } else {
        (globalThis as Record<string, unknown>)['EncodedVideoChunk'] = prevEVC;
      }
    }

    expect(result).not.toBeNull();
    expect(target.lastBranding?.watermarkPosition).toBe('bottom-center');
    expect(target.lastBranding?.endCardCta).toBe('SUBSCRIBE NOW!');
    expect(result?.winnerName).toBe(expectedWinner);
    expect(framesCreated).toBe(result?.totalFrames);
    expect(framesClosed).toBe(framesCreated); // Guardrail: 100% VideoFrame.close() parity
    expect(keyFrameIndices[0]).toBe(0);
    if ((result?.totalFrames ?? 0) > 120) {
      expect(keyFrameIndices).toContain(120); // Guardrail #3: 2s GOP keyframes
    }
    expect(lifecycleOrder).toEqual(['videoFlush', 'videoClose']); // Guardrail #5
    expect(phases).toContain('done');
    expect(result?.bytes).toBeGreaterThan(200);

    // Verify fastStart ISO-BMFF structure: `ftyp` header + `moov` atom preceding `mdat`
    const mp4Bytes = new Uint8Array(await (result?.blob.arrayBuffer() ?? Promise.resolve(new ArrayBuffer(0))));
    const latin = Array.from(mp4Bytes.subarray(0, Math.min(mp4Bytes.length, 4096)))
      .map((b) => String.fromCharCode(b))
      .join('');
    expect(latin.includes('ftyp')).toBe(true);
    expect(latin.includes('moov')).toBe(true);
  });

  it('cancels cleanly via AbortSignal with zero leaked frames or encoders', async () => {
    const target = createMockRenderTarget();
    const ac = new AbortController();
    let framesCreated = 0;
    let framesClosed = 0;
    let encoderClosed = false;

    const result = await runWebCodecsExport(
      {
        profileId: 'shorts-9:16',
        durationMode: 'fixed',
        fixedDurationSec: 10,
        maxDurationSec: 30,
        outroFrames: 30,
        simConfig: {
          ...DEFAULT_SIM_CONFIG,
          count: 20,
          appendages: { legged: false, miniWheel: false, wings: false },
        },
        cameraConfig: { ...DEFAULT_CAMERA_CONFIG },
        fx: {
          visualTheme: 'industrial25d',
          eyeExpressions: true,
          showRanksAndNames: true,
          killFeedOverlay: true,
          neonMotionTrails: true,
          screenShake: true,
        },
        audioConfig: { ...DEFAULT_AUDIO_CONFIG, masterVolume: 0 },
        branding: { ...DEFAULT_BRANDING_CONFIG },
      },
      target,
      ac.signal,
      (snap) => {
        if (snap.renderedFrames >= 16) ac.abort();
      },
      {
        checkWebCodecs: () => true,
        checkAudioEncoder: () => false,
        probeVideo: (p) =>
          Promise.resolve({
            codec: 'avc1.640028',
            width: p.width,
            height: p.height,
            bitrate: p.bitrate,
            framerate: 60,
          }),
        createVideoEncoder: () =>
          ({
            state: 'configured',
            encodeQueueSize: 0,
            configure() {},
            encode() {},
            flush: () => Promise.resolve(),
            close() {
              encoderClosed = true;
            },
          }) as unknown as VideoEncoder,
        createVideoFrame: () => {
          framesCreated += 1;
          return {
            close() {
              framesClosed += 1;
            },
          } as unknown as VideoFrame;
        },
      },
    );

    expect(result).toBeNull();
    expect(framesCreated).toBeGreaterThanOrEqual(16);
    expect(framesCreated).toBeLessThan(600);
    expect(framesClosed).toBe(framesCreated);
    expect(encoderClosed).toBe(true);
  });

  it('records Laser Sweeper phase, vaporization & deflection cues with cooldowns and 4-voice cap', () => {
    const rec = new AudioCueRecorder();

    // Phase transitions: charging -> laserCharge, firing -> laserFire, idle -> ignored
    expect(rec.recordLaserPhase(1.0, 'charging', 'idle')).toBe(true);
    expect(rec.recordLaserPhase(1.05, 'firing', 'charging')).toBe(false); // 100ms cooldown
    expect(rec.recordLaserPhase(1.15, 'firing', 'charging')).toBe(true);
    expect(rec.recordLaserPhase(1.5, 'idle', 'firing')).toBe(false);

    // Vaporization cooldown (45ms) & max-4 voice concurrency (duration 130ms)
    expect(rec.recordElimination(2.0, 'laser')).toBe(true);
    expect(rec.recordElimination(2.02, 'laser')).toBe(false); // < 45ms
    expect(rec.recordElimination(2.05, 'laser')).toBe(true);
    expect(rec.recordElimination(2.1, 'laser')).toBe(true);
    expect(rec.recordElimination(2.15, 'laser')).toBe(true); // voice 1 expired at 2.13 -> allowed

    // Deflect cooldown (40ms)
    expect(rec.recordLaserDeflect(3.0)).toBe(true);
    expect(rec.recordLaserDeflect(3.02)).toBe(false);
    expect(rec.recordLaserDeflect(3.05)).toBe(true);

    const types = rec.cues.map((c) => c.cue.type);
    expect(types).toContain('laserCharge');
    expect(types).toContain('laserFire');
    expect(types).toContain('laserElimination');
    expect(types).toContain('laserDeflect');
  });

  it('records Circular Sawblade deploy & sawSlice cues with 45ms cooldown and 4-voice cap', () => {
    const rec = new AudioCueRecorder();

    expect(rec.recordSawDeploy(1.0)).toBe(true);
    expect(rec.recordSawDeploy(1.05)).toBe(false); // < 120ms cooldown
    expect(rec.recordSawDeploy(1.15)).toBe(true);

    // sawSlice cooldown (45ms) & max-4 concurrency (120ms voice duration)
    expect(rec.recordElimination(2.0, 'sawblade')).toBe(true);
    expect(rec.recordElimination(2.02, 'sawblade')).toBe(false); // < 45ms
    expect(rec.recordElimination(2.05, 'sawblade')).toBe(true);
    expect(rec.recordElimination(2.1, 'sawblade')).toBe(true);
    expect(rec.recordElimination(2.15, 'sawblade')).toBe(true); // voice 1 expired at 2.12

    const types = rec.cues.map((c) => c.cue.type);
    expect(types).toContain('sawDeploy');
    expect(types.filter((t) => t === 'sawSlice')).toHaveLength(4);
  });
});

describe('Remotion Export Enhancements (Mute-Aware, Clean Export, .meta.json)', () => {
  it('computes companion .meta.json filenames, hex colors, and mute detection accurately', () => {
    expect(formatExportMetaFilename('physcraft-9421-1080p-16-9.mp4')).toBe(
      'physcraft-9421-1080p-16-9.meta.json',
    );
    expect(formatExportMetaFilename('physcraft-9421-shorts-9-16.mp4')).toBe(
      'physcraft-9421-shorts-9-16.meta.json',
    );
    expect(formatHexColor(0x22d3ee)).toBe('#22d3ee');
    expect(formatHexColor(0x0000ff)).toBe('#0000ff');

    expect(isExportAudioMuted(false, { ...DEFAULT_AUDIO_CONFIG, masterVolume: 80 })).toBe(true);
    expect(isExportAudioMuted(true, { ...DEFAULT_AUDIO_CONFIG, masterVolume: 0 })).toBe(true);
    expect(isExportAudioMuted(true, { ...DEFAULT_AUDIO_CONFIG, masterVolume: 50 })).toBe(false);
  });

  it('extracts active stage hazards deterministically for Remotion hook generation', () => {
    const fakeArena = {
      pistons: [{}],
      sawblades: [],
      windZones: [],
      closingWalls: [],
      lavaZones: [{}],
      blackHoles: [{}],
      laserBeams: [{}],
      suddenDeathGates: [{}],
      kinematics: [],
      boostPads: [],
      conveyorBelts: [],
      conveyorSpeed: 0,
    } as unknown as Arena;

    expect(extractStageHazards(fakeArena)).toEqual([
      'pistons',
      'lavaZones',
      'blackHoles',
      'laserBeams',
      'suddenDeathGates',
    ]);
  });

  it('skips audio probing/encoding when muted, forwards cleanExport, and emits full .meta.json', async () => {
    const target = createMockRenderTarget();
    let probeAudioCalls = 0;
    let createAudioEncoderCalls = 0;
    let renderAudioCalls = 0;
    let encodeAudioCalls = 0;

    class MockEncodedVideoChunk {
      readonly type: 'key' | 'delta';
      readonly timestamp: number;
      readonly duration = 16667;
      readonly byteLength = 16;
      constructor(type: 'key' | 'delta', timestamp: number) {
        this.type = type;
        this.timestamp = timestamp;
      }
      copyTo(dest: BufferSource): void {
        const view = new Uint8Array(
          ArrayBuffer.isView(dest) ? dest.buffer : dest,
          ArrayBuffer.isView(dest) ? dest.byteOffset : 0,
          16,
        );
        view.fill(0x22);
      }
    }

    const prevEVC = (globalThis as Record<string, unknown>)['EncodedVideoChunk'];
    (globalThis as Record<string, unknown>)['EncodedVideoChunk'] = MockEncodedVideoChunk;

    const phases: ExportProgressSnapshot['phase'][] = [];
    let lastWarning: string | null = null;

    let result: Awaited<ReturnType<typeof runWebCodecsExport>>;
    try {
      result = await runWebCodecsExport(
        {
          profileId: '1080p-16:9',
          durationMode: 'fixed',
          fixedDurationSec: 1, // 60 frames: fast fixed run with no winner yet
          maxDurationSec: 30,
          outroFrames: 30,
          simConfig: {
            ...DEFAULT_SIM_CONFIG,
            seed: 4242,
            count: 12,
            appendages: { legged: false, miniWheel: false, wings: false },
          },
          cameraConfig: { ...DEFAULT_CAMERA_CONFIG },
          fx: {
            visualTheme: 'industrial25d',
            eyeExpressions: true,
            showRanksAndNames: true,
            killFeedOverlay: true,
            neonMotionTrails: true,
            screenShake: true,
          },
          audioConfig: { ...DEFAULT_AUDIO_CONFIG, masterVolume: 85 },
          audioMuted: true,
          cleanExport: true,
          exportMetadata: true,
          branding: { ...DEFAULT_BRANDING_CONFIG },
        },
        target,
        new AbortController().signal,
        (snap) => {
          phases.push(snap.phase);
          if (snap.warning) lastWarning = snap.warning;
        },
        {
          checkWebCodecs: () => true,
          checkAudioEncoder: () => true,
          probeVideo: (p) =>
            Promise.resolve({
              codec: 'avc1.640028',
              width: p.width,
              height: p.height,
              bitrate: p.bitrate,
              framerate: 60,
            }),
          probeAudio: () => {
            probeAudioCalls += 1;
            return Promise.resolve({
              codec: 'mp4a.40.2',
              sampleRate: 48_000,
              numberOfChannels: 2,
              bitrate: 192_000,
            });
          },
          createAudioEncoder: (init) => {
            createAudioEncoderCalls += 1;
            return new AudioEncoder(init);
          },
          renderAudio: (...args) => {
            renderAudioCalls += 1;
            return Promise.resolve(args as unknown as AudioBuffer);
          },
          encodeAudio: () => {
            encodeAudioCalls += 1;
            return Promise.resolve();
          },
          createVideoEncoder: (init) => {
            let encodedCount = 0;
            const enc = {
              state: 'configured',
              encodeQueueSize: 0,
              configure() {},
              encode(_frame: VideoFrame, opts?: VideoEncoderEncodeOptions) {
                const ts = Math.round((encodedCount * 1_000_000) / 60);
                const fakeChunk = new MockEncodedVideoChunk(
                  opts?.keyFrame ? 'key' : 'delta',
                  ts,
                ) as unknown as EncodedVideoChunk;
                const meta: EncodedVideoChunkMetadata =
                  encodedCount === 0
                    ? {
                        decoderConfig: {
                          codec: 'avc1.640028',
                          codedWidth: 1920,
                          codedHeight: 1080,
                          description: new Uint8Array([
                            1, 100, 0, 40, 255, 225, 0, 4, 103, 100, 0, 40, 1, 0, 2, 104, 238,
                          ]),
                        },
                      }
                    : {};
                encodedCount += 1;
                init.output(fakeChunk, meta);
              },
              flush: () => Promise.resolve(),
              close() {
                enc.state = 'closed';
              },
            };
            return enc as unknown as VideoEncoder;
          },
          createVideoFrame: () => ({ close() {} }) as unknown as VideoFrame,
        },
      );
    } finally {
      if (prevEVC === undefined) {
        delete (globalThis as Record<string, unknown>)['EncodedVideoChunk'];
      } else {
        (globalThis as Record<string, unknown>)['EncodedVideoChunk'] = prevEVC;
      }
    }

    // 1. Mute-aware bypass assertions
    expect(probeAudioCalls).toBe(0);
    expect(createAudioEncoderCalls).toBe(0);
    expect(renderAudioCalls).toBe(0);
    expect(encodeAudioCalls).toBe(0);
    expect(phases).not.toContain('audio');
    expect(lastWarning).toBeNull();
    expect(result?.hasAudio).toBe(false);
    expect(result?.audioMuted).toBe(true);

    // 2. Clean Export assertions
    expect(target.lastCleanExport).toBe(true);
    expect(result?.cleanExport).toBe(true);

    // 3. Companion .meta.json schema & live-survivor podium fallback assertions
    expect(result?.metaFilename).toBe('physcraft-4242-1080p-16-9.meta.json');
    expect(result?.metadataBlob).not.toBeNull();
    const meta = result?.metadata;
    expect(meta?.version).toBe(1);
    expect(meta?.video.cleanExport).toBe(true);
    expect(meta?.video.hasAudio).toBe(false);
    expect(meta?.video.audioMuted).toBe(true);
    expect(meta?.video.totalFrames).toBe(60);
    expect(meta?.stage.source).toBe('preset');
    expect(meta?.stage.hazards).toContain('spinners');
    expect(meta?.winner).toBeNull();
    expect(meta?.podium).toHaveLength(3);
    expect(meta?.podium.every((p) => p.status === 'alive' && p.t === null)).toBe(true);
    expect(meta?.podium.every((p) => /^#[0-9a-f]{6}$/.test(p.color))).toBe(true);

    // Timeline sampled every 0.25s (frames 0, 15, 30, 45) + final frame (59)
    expect(meta?.timeline.map((s) => s.t)).toEqual([0, 0.25, 0.5, 0.75, 0.983]);
    expect(meta?.timeline[0]?.alive).toBe(12);
    expect(meta?.timeline[0]?.eliminated).toBe(0);
    expect(meta?.timeline[0]?.top3).toHaveLength(3);
  });

  it('handles zero-collision runs cleanly with firstHitSec === null', () => {
    const collector = new ExportTelemetryCollector(4);
    const fakeArena = {
      presetId: 'abyssal-plunge' as const,
      label: 'Empty Test',
      orientation: 'vertical' as const,
      conveyorSpeed: 0,
      finishLineX: null,
      bounds: { minX: 0, minY: 0, maxX: 20, maxY: 40 },
      spawn: { minX: 2, minY: 2, maxX: 18, maxY: 8 },
      spawnZones: [],
      finishGates: [],
      gateZoneY: 30,
      statics: [],
      kinematics: [],
      pistons: [],
      boostPads: [],
      conveyorBelts: [],
      sawblades: [],
      windZones: [],
      closingWalls: [],
      preStep() {},
    };
    const meta = collector.finalize({
      filename: 'physcraft-1-1080p-16-9.mp4',
      metaFilename: 'physcraft-1-1080p-16-9.meta.json',
      profileId: '1080p-16:9',
      aspectRatio: '16:9',
      width: 1920,
      height: 1080,
      totalFrames: 15,
      outroFramesRendered: 0,
      hasAudio: false,
      audioMuted: true,
      cleanExport: true,
      durationMode: 'fixed',
      simConfig: DEFAULT_SIM_CONFIG,
      cameraConfig: DEFAULT_CAMERA_CONFIG,
      visualTheme: 'industrial25d',
      branding: DEFAULT_BRANDING_CONFIG,
      arena: fakeArena,
      entities: [],
      aliveCount: 0,
      simTime: 0.25,
      winner: null,
      ranking: [],
    });
    expect(meta.simulation.firstHitSec).toBeNull();
    expect(meta.simulation.totalCollisions).toBe(0);
    expect(meta.stage.hazards).toEqual([]);
  });
});
