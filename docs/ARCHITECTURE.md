# ARCHITECTURE.md — Physcraft Studio

This document defines **how** Physcraft Studio is structured technically, enforcing strict separation between deterministic headless physics, PixiJS v8 rendering, procedural audio, offline WebCodecs export, and the React studio shell.

---

## 1. Four-Layer Architecture & Dependency Boundaries

Dependencies flow strictly downward from UI to the headless core. **Reverse imports are forbidden.**

```text
+-------------------------------------------------------------------+
| Layer 4: Studio UI & Export Orchestration                         |
|   src/ui/ (React 19 + Tailwind)   src/export/ (WebCodecs + MP4)   |
+------------------------------+------------------------------------+
                               | reads throttled telemetry (10 Hz)
                               | dispatches config & transport actions
                               v
+-------------------------------------------------------------------+
| Layer 3: State Bridge & Presentation                              |
|   src/store/ (Zustand)  src/render/ (PixiJS v8)  src/audio/ (WAA) |
+------------------------------+------------------------------------+
                               | reads EntityRecord snapshots & EventBus
                               v
+-------------------------------------------------------------------+
| Layer 2: Rules, Obstacles & Director                              |
|   src/rules/            src/obstacles/           src/camera/      |
+------------------------------+------------------------------------+
                               | operates on World, EntityManager, PRNG
                               v
+-------------------------------------------------------------------+
| Layer 1: Headless Simulation Core (Pure TS + Rapier2D WASM)       |
|   src/engine/ (SimulationEngine, EntityManager, PRNG, EventBus)   |
+-------------------------------------------------------------------+
```

### Strict Import Rules (Enforceable via ESLint `no-restricted-imports`)
- `src/engine/`, `src/rules/`, `src/obstacles/`, `src/camera/`:
  - **ALLOWED:** `@dimforge/rapier2d-compat`, pure TypeScript utilities, internal Layer 1–2 modules.
  - **FORBIDDEN:** `react`, `react-dom`, `pixi.js`, `zustand`, `window`, `document`, `requestAnimationFrame`, `Math.random()`, `Date.now()`.
- `src/render/`:
  - Reads immutable/read-only state from `SimulationEngine` and `StudioConfig`. Never mutates Rapier physics state.
- `src/ui/`:
  - Never imports `RAPIER` or `SimulationEngine` directly; communicates exclusively through `src/store/studioStore.ts` actions and a thin `StudioController` facade.

---

## 2. Repository Directory Structure

```text
physcraft-studio/
├── AGENTS.md
├── docs/
│   ├── PRODUCT.md
│   ├── FSD.md
│   ├── ARCHITECTURE.md
│   ├── UI_DESIGN.md
│   └── MILESTONES.md
├── .agents/
│   └── skills/
│       ├── rapier2d-physics-engine/SKILL.md
│       └── pixijs-v8-renderer/SKILL.md
├── src/
│   ├── main.tsx
│   ├── App.tsx
│   ├── controller/
│   │   └── StudioController.ts       # Owns rAF preview loop, links Engine + Renderer + Audio + Exporter
│   ├── engine/
│   │   ├── types.ts                  # Shared domain types & interfaces
│   │   ├── PRNG.ts                   # Seeded Mulberry32 generator
│   │   ├── EventBus.ts               # Strongly-typed synchronous pub/sub
│   │   ├── CollisionGroups.ts        # Bitmask helpers (orb vs appendage vs sensor)
│   │   ├── EntityManager.ts          # Entity lifecycle, prev/curr transforms, ranking
│   │   ├── AppendageFactory.ts       # Legged Marbles, Mini Wheel, Wings builders
│   │   ├── TimelineScheduler.ts      # Scheduled milestone triggers & deterministic fast-forward
│   │   └── SimulationEngine.ts       # Canonical fixed-timestep orchestrator
│   ├── rules/
│   │   ├── RulePlugin.ts             # RulePlugin interface & RuleRegistry
│   │   ├── RisingLavaRule.ts
│   │   ├── InfectionRule.ts
│   │   ├── SizeGrowthRule.ts
│   │   └── SuddenDeathGateRule.ts
│   ├── obstacles/
│   │   ├── ObstaclePresets.ts        # Preset definitions ("The Abyssal Plunge", etc.)
│   │   └── ProceduralTrackGen.ts     # Builds Rapier walls, ramps, spinners, splitters
│   ├── camera/
│   │   └── AutoDirectorCamera.ts     # Lead cluster framing, damped zoom, slow-mo state
│   ├── render/
│   │   ├── PixiRenderer.ts           # PixiJS v8 app, worldContainer, hudContainer, resize
│   │   ├── CreatureLayer.ts          # Pooled sprites, reactive eyes, appendages
│   │   ├── TrailPool.ts              # Pooled neon motion trail ribbons
│   │   ├── HazardLayer.ts            # Animated lava, splash particles, screen shake
│   │   └── HudOverlayLayer.ts        # In-canvas Live Survivors, Kill Feed, Tracking Box, Banners
│   ├── audio/
│   │   ├── ProceduralAudioEngine.ts  # Live Web Audio API synth (voice-capped + compressor)
│   │   ├── AudioCueRecorder.ts       # Logs timestamped cues during offline export
│   │   └── OfflineAudioMixer.ts      # Renders cue log via OfflineAudioContext for MP4 muxing
│   ├── export/
│   │   ├── ExportProfiles.ts         # 1080p 16:9, 4K 16:9, 1080x1920 9:16 profiles
│   │   └── WebCodecsExporter.ts      # Offline deterministic VideoEncoder + AudioEncoder + mp4-muxer
│   ├── store/
│   │   └── studioStore.ts            # Zustand config state + 10 Hz throttled telemetry
│   └── ui/
│       ├── TopBar.tsx
│       ├── LeftRulesPanel.tsx
│       ├── RightProductionPanel.tsx
│       ├── ViewportShell.tsx         # Houses Pixi canvas with locked aspect ratio
│       ├── TimelineBar.tsx
│       ├── PerfSparkline.tsx
│       └── ExportModal.tsx
└── tests/
    ├── determinism.test.ts           # Verifies 1x vs 8x identical replay per seed
    ├── rules.test.ts                 # Headless unit tests for all 4 RulePlugins
    └── timeline.test.ts              # Fast-forward and event trigger parity tests
```

---

## 3. Core TypeScript Contracts (`src/engine/types.ts`)

All modules communicate through these canonical interfaces:

```ts
export type AppendageType = 'legged' | 'miniWheel' | 'wings';
export type CameraMode = 'leadCluster' | 'followLeader' | 'fullArena';
export type SpeedMultiplier = 1 | 2 | 4 | 8 | 'MAX';
export type ExportProfileId = '1080p-16:9' | '4k-16:9' | 'shorts-9:16';

export interface EntityRecord {
  readonly id: number;
  readonly name: string;
  readonly colorHex: number;
  readonly bodyHandle: number;
  readonly colliderHandle: number;
  readonly appendageBodyHandles: number[];
  readonly appendageJointHandles: number[];
  readonly phaseOffset: number;

  // Dynamic simulation state
  alive: boolean;
  infected: boolean;
  radius: number;
  lastGrowthTick: number;
  eliminatedAtTick: number | null;
  eliminatedBy: string | null;

  // Transform snapshots for deterministic Slow-Mo visual interpolation
  prevX: number;
  prevY: number;
  prevAngle: number;
  x: number;
  y: number;
  angle: number;
  vx: number;
  vy: number;
  speed: number;
  progressScore: number; // Higher = closer to lead (used for Top 3 ranking & camera)
}

export interface TimelineEvent {
  readonly id: string;
  readonly timeSec: number;
  readonly label: string;
  readonly category: 'spawn' | 'hazard' | 'gate' | 'showdown';
  triggered: boolean;
}

export interface RuleContext {
  readonly world: import('@dimforge/rapier2d-compat').World;
  readonly entities: EntityManager;
  readonly simTime: number;
  readonly tick: number;
  readonly dt: number;
  readonly rng: () => number;
  readonly emit: EventBus['emit'];
  readonly queueEntityRemoval: (entityId: number, reason: string) => void;
  readonly queueRadiusUpdate: (entityId: number, newRadius: number) => void;
}

export interface RulePlugin {
  readonly id: string;
  readonly label: string;
  enabled: boolean;
  params: Record<string, number | boolean>;
  onInit?(ctx: RuleContext): void;
  onPreStep?(ctx: RuleContext): void;
  onCollision?(ctx: RuleContext, aHandle: number, bHandle: number, impulse: number): void;
  onPostStep?(ctx: RuleContext): void;
  getHazardLevel?(): { active: boolean; stage: number; lavaY?: number; bannerText?: string };
}

export interface TelemetrySnapshot {
  runState: 'running' | 'paused' | 'winner' | 'exporting';
  fps: number;
  aliveCount: number;
  totalCount: number;
  eliminatedCount: number;
  simTime: number;
  tick: number;
  seed: number;
  physicsStepMs: number;
  memoryMb: number | null;
  activeStageBanner: string | null;
  winner: { id: number; name: string; colorHex: number; timeSec: number } | null;
  timelineEvents: TimelineEvent[];
}
```

### Synchronous Engine EventBus (`src/engine/EventBus.ts`)
Used to broadcast discrete simulation occurrences to PixiJS FX, In-Canvas Kill Feed, Procedural Audio, and `AudioCueRecorder`:

```ts
export interface SimEventMap {
  collision: { x: number; y: number; impulse: number; entityA?: number; entityB?: number };
  eliminated: { entityId: number; name: string; colorHex: number; reason: string; x: number; y: number; tick: number };
  infected: { sourceId: number; targetId: number; x: number; y: number };
  sizeChanged: { entityId: number; newRadius: number };
  stageChanged: { stage: number; label: string; triggerSlowMo: boolean };
  winnerFound: { entityId: number; name: string; colorHex: number; simTime: number; seed: number };
}
```

---

## 4. Physics Lifecycle, Determinism & Collision Filtering

### 4.1 Seeded PRNG (`Mulberry32`)
- `SimulationEngine.reset(config)` instantiates a fresh `PRNG(config.seed)` and creates a brand-new `RAPIER.World({ x: 0, y: config.gravity })`.
- Spawning order, color/name assignments, appendage phase offsets, and obstacle variations all consume this single PRNG in a fixed sequence.
- `world.timestep = 1 / 60` is hardcoded and never mutated during slow-mo or fast-forward.

### 4.2 Collision Groups Bitmask (`src/engine/CollisionGroups.ts`)
Rapier2D encodes `membership` in the upper 16 bits and `filter` in the lower 16 bits (`(membership << 16) | filter`):

| Group | Bit | Collides With | Purpose |
|---|---|---|---|
| `WORLD_STATIC` | `0x0001` | `CREATURE`, `APPENDAGE` | Walls, ramps, spinners, splitters |
| `CREATURE` | `0x0002` | `WORLD_STATIC`, `CREATURE`, `HAZARD_SENSOR` | Main marble/creature orb |
| `APPENDAGE` | `0x0004` | `WORLD_STATIC`, `HAZARD_SENSOR` | Legs & mini wheels (never collides with `CREATURE` orbs to prevent self-jitter) |
| `HAZARD_SENSOR` | `0x0008` | `CREATURE` | Rising lava & elimination gates (configured as `setSensor(true)` + `ActiveEvents.COLLISION_EVENTS`) |

### 4.3 Deferred Mutation Queue
Inside `eventQueue.drainCollisionEvents`, rules may only call `ctx.queueEntityRemoval(...)` or `ctx.queueRadiusUpdate(...)`. Immediately after collision processing finishes, `flushDeferredWorldMutations()`:
1. Removes eliminated creature rigid bodies and all attached `appendageJointHandles` / `appendageBodyHandles` cleanly via `world.removeImpulseJoint` and `world.removeRigidBody`.
2. Rebuilds/updates circle collider radii via `collider.setShape(RAPIER.ColliderDesc.ball(newRadius).shape)` (or swaps collider safely) while preserving velocity.

---

## 5. Dual-Loop Execution & Deterministic Slow-Mo

`StudioController` manages two mutually exclusive execution modes:

### 5.1 Mode A — Real-Time Preview Loop (`requestAnimationFrame`)
- Runs when `isExporting === false`.
- **Normal & Fast-Forward (`1x`, `2x`, `4x`, `8x`):** Executes `N` calls to `engine.stepFixed(1 / 60)` per render frame, then renders once (`alpha = 1.0`).
- **Seed-Hunting (`MAX`):** Runs a tight `while` loop calling `engine.stepFixed(1 / 60)` until `performance.now() - frameStart >= 12` ms (or a winner is found), then renders 1 frame.
- **Deterministic Auto Slow-Mo (`0.25x`):**
  - Instead of changing `dt` (which breaks Rapier determinism), the controller advances a visual accumulator by `0.25` per render frame.
  - Every `4` render frames, `engine.stepFixed(1 / 60)` runs once.
  - On intermediate frames (`alpha = 0.25, 0.50, 0.75, 1.0`), `PixiRenderer` linearly interpolates each entity's display transform between `(prevX, prevY, prevAngle)` and `(x, y, angle)`.
  - Result: silky-smooth `60 FPS` slow-motion with **100% identical physics outcomes** regardless of whether `Auto Slow-Mo` is enabled.

### 5.2 Mode B — Offline Deterministic Export Loop (`WebCodecsExporter`)
- Triggered when clicking `REC` / `Start Export`.
- Cancels `requestAnimationFrame`, resets the engine with the locked seed, and resizes the PixiJS renderer to the exact target profile (`1920x1080`, `3840x2160`, or `1080x1920`).
- Runs an asynchronous `for` loop (yielding microtasks when `videoEncoder.encodeQueueSize > 8` for backpressure):
  1. Advance simulation according to current visual time-scale (`1.0` or `0.25` slow-mo interpolation) using exact `engine.stepFixed(1 / 60)`.
  2. Log every collision/elimination/lava cue into `AudioCueRecorder` with exact output video timestamp (`frameIndex / 60`).
  3. Call `pixiRenderer.renderFrame(interpolationAlpha)` synchronously.
  4. Capture `const frame = new VideoFrame(pixiRenderer.canvas, { timestamp: Math.round((frameIndex * 1_000_000) / 60), duration: Math.round(1_000_000 / 60) })`.
  5. Call `videoEncoder.encode(frame, { keyFrame: frameIndex % 120 === 0 })` and **immediately call `frame.close()`**.
  6. Stop after winner detection + `180` outro frames (`3.0s`), or upon user cancellation.
- **Audio Muxing Pass:**
  1. Passes recorded `AudioCueRecorder` cues to `OfflineAudioMixer` (`OfflineAudioContext` at `48000 Hz`, stereo) to synthesize the complete soundtrack faster than real-time.
  2. Feeds rendered PCM audio chunks to `AudioEncoder` (`mp4a.40.2`, `192 kbps`).
  3. Flushes `VideoEncoder`, `AudioEncoder`, and `mp4-muxer` (`ArrayBufferTarget`) and triggers browser `.mp4` download.
  4. Restores viewport size and resumes preview mode cleanly.

---

## 6. Zustand State Bridge (`src/store/studioStore.ts`)

To avoid 60 FPS React re-renders:
- **Config Slice:** Holds `StudioConfig` (spawner params, appendages, active rules, obstacle preset, camera settings, FX toggles, audio gains, export profile). UI sliders update Zustand directly; `StudioController` subscribes via `useStudioStore.subscribe(...)` (transient subscription) and applies live parameters to the engine/renderer without re-rendering unrelated components.
- **Telemetry Slice:** Updated by `StudioController` on a fixed `100ms` timer (**10 Hz**), pushing a single `TelemetrySnapshot` plus appending the latest `physicsStepMs` into a fixed-length `60`-element ring buffer for `PerfSparkline`.
- **Selector Rule:** React components MUST subscribe to narrow atomic slices (e.g., `useStudioStore((s) => s.telemetry.fps)`), never the whole store object.

---

## 7. PixiJS v8 Rendering & Layering (`src/render/PixiRenderer.ts`)

PixiJS v8 is initialized with `{ antialias: true, preference: 'webgl', preserveDrawingBuffer: false, backgroundColor: 0x0d1117 }`.

```text
app.stage
├── worldContainer          # Transformed by AutoDirectorCamera (position, scale) + ScreenShake offset
│   ├── backgroundGrid      # Subtle dark-slate lab coordinate grid
│   ├── obstacleLayer       # Neon walls, ramps, rotating gear sprites, gates
│   ├── trailLayer          # Pooled additive-blend velocity ribbons (TrailPool)
│   ├── creatureLayer       # Pooled orbs, appendages, directional eyes, infection aura
│   └── hazardLayer         # Animated rising lava surface + pooled splash particles
└── hudContainer            # Fixed to output viewport coordinates (NEVER affected by camera zoom/shake)
    ├── trackingReticle     # Projected from world #1 leader position -> screen coords
    ├── liveSurvivorsCard   # Top-right ranked leaderboard + ALIVE counter
    ├── killFeedStack       # Up to 3 animated elimination toasts + ELIMINATED pill
    ├── hazardBanner        # Bottom-center stage alert banner
    └── winnerOverlay       # End-of-run showcase card
```

- **Zero Per-Frame Allocations:** `TrailPool` and particle emitters pre-allocate fixed pools on init/reset to eliminate garbage-collection spikes during 250–500 creature chaos.
- **Aspect Ratio Projection:** `hudContainer` repositions cards dynamically using safe margins (`24px` for `16:9`, `32px` top/bottom safe zones for `9:16` Shorts so YouTube Shorts UI chrome does not cover the HUD).

---

## 8. Procedural Audio Architecture (`src/audio/`)

Both live preview (`AudioContext`) and offline export (`OfflineAudioContext`) share the exact same **pure Web Audio synthesis graph factory** (`synthesizeCue(ctx, destination, cue, volumes)`):
- **Collision Pop-Synth:** Short sine/triangle oscillator with rapid exponential pitch sweep (`220 Hz–1100 Hz` mapped from collision impulse) and `45ms` decay envelope.
- **Voice Limiter:** Tracks active voices (max `12` simultaneous) and enforces a `25ms` minimum cooldown per pitch band so 250 simultaneous bounces sound crisp rather than distorted.
- **Lava Low Rumble:** Continuous filtered pink/brown noise + `55 Hz` sub-oscillator whose gain scales smoothly with lava stage and proximity to the lead cluster.
- **Master Chain:** Sub-busses route through a `DynamicsCompressorNode` (`threshold: -14dB, ratio: 6`) into master `GainNode`.