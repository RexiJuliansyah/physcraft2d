# MILESTONES.md — Physcraft Studio Execution Plan

This document is the living task checklist for building **Physcraft Studio** (MVP Milestones 1–4). AI agents MUST complete milestones sequentially and satisfy every **Exit Criteria** gate before moving to the next milestone.

---

## Global Gate (Required at End of Every Milestone)

- [x] `pnpm tsc --noEmit` exits with `0` errors.
- [x] `pnpm test` passes all existing and newly added Vitest suites.
- [x] `pnpm build` completes cleanly with zero bundle errors.
- [x] Playwright MCP verification at `http://localhost:5173` (`1440×900`) confirms `0` console/WebGL/WASM errors and matches `docs/UI_DESIGN.md`.

---

## Milestone 1 — Core Sandbox & Studio Shell

**Goal:** Establish a deterministic headless Rapier2D simulation running 250 neon creatures on one procedural preset track, rendered cleanly in PixiJS v8 inside the 3-column dark studio shell.

### Tasks
- [x] **1.1 Project Scaffold & Guardrails**
  - Initialize Vite + React 19 + TypeScript (strict) + Tailwind CSS + Lucide + Zustand + Vitest.
  - Install `@dimforge/rapier2d-compat` and `pixi.js` (v8).
  - Configure ESLint `no-restricted-imports` to block `react`, `pixi.js`, and `zustand` inside `src/engine/`, `src/rules/`, `src/obstacles/`, and `src/camera/`.
- [x] **1.2 Headless Engine Foundation (`src/engine/`)**
  - Implement `PRNG.ts` (`Mulberry32`), `EventBus.ts`, `CollisionGroups.ts`, and `types.ts`.
  - Implement `EntityManager.ts` (deterministic spawn positions, names, neon colors, `prev/curr` transform snapshots, progress ranking).
  - Implement `SimulationEngine.ts` with `await RAPIER.init()`, fixed timestep `1/60s`, `EventQueue(true)`, and deferred mutation queue.
- [x] **1.3 First Procedural Arena (`src/obstacles/`)**
  - Build `ProceduralTrackGen.ts` and `ObstaclePresets.ts` with Preset #1: **`The Abyssal Plunge`** (neon walls, multi-tier ramps, rotating gear spinners, mid-course splitter, bottom catch zone) respecting `Obstacle Spacing`.
- [x] **1.4 PixiJS v8 Viewport (`src/render/`)**
  - Implement `PixiRenderer.ts` (`await app.init()`, `worldContainer`, `hudContainer`, dark-slate lab grid, crisp locked `16:9` / `9:16` resize).
  - Implement `CreatureLayer.ts` with glowing neon orbs and directional `Eye Expressions` (vel-tracking pupils).
- [x] **1.5 Studio Shell & Controller (`src/controller/`, `src/store/`, `src/ui/`)**
  - Implement `studioStore.ts` (Config Slice + 10 Hz throttled Telemetry Slice + 60-sample `physicsStepMs` ring buffer).
  - Implement `StudioController.ts` owning the `requestAnimationFrame` loop (`1x`, `2x`, `4x`, `8x`, `MAX` speed stepping).
  - Build `TopBar.tsx`, `LeftRulesPanel.tsx` (Spawner + Obstacle Generator), `RightProductionPanel.tsx` (shell + FX toggles), `ViewportShell.tsx`, `TimelineBar.tsx` (transport + speed + `PerfSparkline.tsx`), and collapsible side panels.
- [x] **1.6 Determinism Test (`tests/determinism.test.ts`)**
  - Add headless Vitest suite proving `Seed #9421` with `250` creatures produces identical entity positions and progress rankings across repeated runs at `1x` vs `8x` over `600` ticks.

### Milestone 1 Exit Criteria
- [x] 250 creatures spawn and tumble smoothly through *The Abyssal Plunge* at `60 FPS` preview (`1x`) and accelerate cleanly at `8x` / `MAX`.
- [x] Changing `Gravity` or `Elasticity` updates live; changing `Count`, `Base Radius`, `Preset`, or `Obstacle Spacing` displays the amber `Reset Required` indicator.
- [x] Seed editor pill (`#9421-RNG`) resets deterministically to tick `0` with identical replay.
- [x] Outer page has zero scrollbars (`scrollHeight === innerHeight`) and collapsing Left/Right panels smoothly expands the center viewport.
- [x] `pnpm vitest run tests/determinism.test.ts` passes (`AC-1` baseline).

---

## Milestone 2 — Active Rule Stack, Timeline, Auto-Director & In-Canvas HUD

**Goal:** Deliver the signature **Physcraft 2D** rule-stacking chaos, scheduled event timeline, cinematic Auto-Director camera with deterministic slow-mo, and full In-Canvas recording HUD.

### Tasks
- [x] **2.1 Modular Rule Stack (`src/rules/`)**
  - Implement `RulePlugin.ts` & `RuleRegistry`.
  - Implement `RisingLavaRule.ts` (bottom sensor collider, `onsetTime`, `Stage 1 → 2 → 3` escalation, queued eliminations).
  - Implement `InfectionRule.ts` (deterministic initial infected, viral transfer on creature collision, speed boost, violet/toxic aura flag).
  - Implement `SizeGrowthRule.ts` (impulse-thresholded radius growth, per-entity cooldown, `maxRadius` hard cap, safe post-step collider rescale).
  - Implement `SuddenDeathGateRule.ts` (timed moving choke walls / crusher gate).
- [x] **2.2 Additional Arena Presets (`src/obstacles/`)**
  - Add `Spinner Gauntlet` and `Pinball Drop` presets to `ObstaclePresets.ts`.
- [x] **2.3 Event Timeline & Fast-Forward (`src/engine/TimelineScheduler.ts`, `src/ui/TimelineBar.tsx`)**
  - Wire default scheduled markers (`Spawn`, `Lava Onset`, `Spinner Gate`, `Splitter`, `Hazard Max`, `Showdown`).
  - Support deterministic headless fast-forward when clicking a future marker or `Jump to Next Event`.
  - Implement `Auto-Restart on Winner` (preview-only) and tiebreaker logic for simultaneous final eliminations.
- [x] **2.4 Auto-Director Camera & Deterministic Slow-Mo (`src/camera/AutoDirectorCamera.ts`)**
  - Implement `Focus Lead Cluster`, `Follow #1 Leader`, and `Full Arena` modes with `Smooth Zoom` and `Follow Weight`.
  - Implement `Auto Slow-Mo on Hazard` (`0.25x` visual time-scale via `prev/curr` transform interpolation without mutating physics `dt = 1/60`).
- [x] **2.5 In-Canvas HUD (`src/render/HudOverlayLayer.ts`)**
  - Render `Tracking Reticle` (`TRACKING: #1 [NAME] (SPD: XXm/s)`), `Live Survivors` Top 3 + `ALIVE` counter, `Kill Feed` toasts + `ELIMINATED` pill, `Level Hazard Banner`, and `Winner Showcase Overlay` strictly inside PixiJS `hudContainer`.
  - Implement responsive safe-margin layout for both `16:9` and `9:16` Shorts aspect ratios (`AC-4`).
- [x] **2.6 Rule & Timeline Unit Tests (`tests/rules.test.ts`, `tests/timeline.test.ts`)**
  - Verify each of the 4 rules independently and stacked together without Rapier mutation crashes (`AC-2`).
  - Verify `Auto Slow-Mo` ON vs OFF produces identical physics winners and elimination ticks.

### Milestone 2 Exit Criteria
- [x] All 4 rules can be toggled, tuned inline, removed, and re-added cleanly in `LeftRulesPanel.tsx`.
- [x] Lava rises smoothly, eliminates creatures with Kill Feed updates, and triggers `Winner Showcase Overlay` when `1` survivor remains.
- [x] Switching `16:9` ↔ `9:16` repositions In-Canvas HUD within safe zones without clipping.
- [x] `tests/determinism.test.ts`, `tests/rules.test.ts`, and `tests/timeline.test.ts` all pass (`AC-1`, `AC-2`, `AC-4`, `AC-5`).

---

## Milestone 3 — Procedural Appendages, Visual FX & Procedural Audio

**Goal:** Elevate visual appeal and sonic satisfaction to YouTube-ready **Physcraft 2D** quality using lightweight appendages, pooled neon FX, and collision-driven Web Audio synthesis.

### Tasks
- [x] **3.1 Procedural Appendages (`src/engine/AppendageFactory.ts`)**
  - Implement `Legged Marbles` (2 capsule legs via `RevoluteJoint` + sinusoidal motor torque, filtered via `CollisionGroups.APPENDAGE`).
  - Implement `Mini Wheel` (motorized underside wheel collider with self-collision disabled).
  - Implement `Wings` (deterministic periodic upward impulse bursts + animated wing visuals in `CreatureLayer.ts`).
- [x] **3.2 Visual FX & Pooling (`src/render/TrailPool.ts`, `src/render/HazardLayer.ts`)**
  - Implement zero-allocation pooled `Neon Motion Trails` (velocity ribbons with additive glow).
  - Implement animated rising lava surface waves + pooled splash particles on lava elimination.
  - Implement damped `Screen Shake on Impact` applied only to `worldContainer` (never `hudContainer`).
  - Add panic eye widening when creatures approach hazards and infection pulse aura.
- [x] **3.3 Procedural Audio Engine (`src/audio/ProceduralAudioEngine.ts`)**
  - Build shared pure Web Audio synthesis graph factory (`Collision Pop-Synth`, `Low Rumble Bass`, master `DynamicsCompressorNode`, `SFX Volume`).
  - Enforce max `12` concurrent collision voices and `25ms` band cooldown to prevent clipping storms at 250–500 creatures.
  - Connect `RightProductionPanel.tsx` audio sliders live and handle browser autoplay unlock on first user interaction.
- [x] **3.4 Config Persistence (`src/store/studioStore.ts`)**
  - Implement JSON `Export Config` / `Import Config` actions in `TopBar.tsx` and optional `localStorage` auto-save.

### Milestone 3 Exit Criteria
- [x] Enabling `Legged Marbles`, `Mini Wheel`, and `Wings` individually or combined runs stably with `250` creatures and zero joint explosions or self-collision jitter.
- [x] `Neon Motion Trails`, `Screen Shake`, `Eye Expressions`, and `Kill Feed Overlay` toggles take effect instantaneously without resetting physics.
- [x] Procedural audio plays crisp collision pops and lava rumble with zero clipping/distortion during mass collisions.
- [x] Determinism suite still passes with all appendages and rules enabled simultaneously.

---

## Milestone 4 — Deterministic YouTube Export Pipeline (WebCodecs MP4)

**Goal:** Enable one-click offline frame-by-frame MP4 rendering at locked `60.00 FPS` with synchronized procedural audio for both `16:9` long-form and `9:16` Shorts.

### Tasks
- [x] **4.1 Export Profiles & Browser Capability Check (`src/export/ExportProfiles.ts`)**
  - Define `1080p-16:9` (`1920×1080`), `4k-16:9` (`3840×2160`), and `shorts-9:16` (`1080×1920`) profiles with bitrate & H.264 codec levels (`avc1.640028` / `avc1.640033`).
  - Gracefully disable `REC` with a clear tooltip when `VideoEncoder` is unavailable.
- [x] **4.2 Offline Audio Recording & Mixing (`src/audio/AudioCueRecorder.ts`, `src/audio/OfflineAudioMixer.ts`)**
  - Record exact output-timeline audio cues during the offline export loop.
  - Render synchronized stereo `48 kHz` audio via `OfflineAudioContext` using the shared synthesis factory.
- [x] **4.3 Offline Video Exporter (`src/export/WebCodecsExporter.ts`)**
  - Install and integrate `mp4-muxer` (`ArrayBufferTarget`, H.264 video + AAC audio).
  - Detach `rAF`, reset to locked seed, resize PixiJS canvas to exact target resolution, and execute deterministic offline loop (`step → render → VideoFrame → VideoEncoder.encode → videoFrame.close()`).
  - Respect `encodeQueueSize` backpressure (`> 8`), append `180` outro frames (`3.0s`) after winner detection, support `Cancel Export`, and auto-hide wireframe debug overlay.
- [x] **4.4 Export Modal & Progress UI (`src/ui/ExportModal.tsx`, `src/ui/TopBar.tsx`)**
  - Show live progress bar, encoded frame count, estimated remaining time, `Frame Buffer` status (`Stable` / `Busy` / `Flushing`), and `Cancel Export`.
  - Auto-download `physcraft-[seed]-[profile].mp4` upon completion and cleanly restore preview viewport state.

### Milestone 4 Exit Criteria
- [x] Exporting a `10s+` run in `1080p-16:9` and `shorts-9:16` downloads valid, playable `.mp4` files with zero dropped frames (`60.00 FPS` constant verified via `ffprobe` or browser playback).
- [x] Exported video contains all visual layers + In-Canvas HUD (`Live Survivors`, `Kill Feed`, `Tracking Reticle`, `Hazard Banner`) and synchronized collision/lava audio (`AC-3`).
- [x] Exported run outcome matches the `8x` preview outcome for the exact same locked seed (`AC-1`).
- [x] Browser memory stays stable during a full `60s+` export with zero leaked `VideoFrame` objects.

---

## Phase 2 Roadmap (Post-v1.0.0 MVP)

- [x] **Phase 2 Batch 1 — Watermark & Custom End-Card Toggle (`HudOverlayLayer.ts`, `RightProductionPanel.tsx`, `configSchema.ts`, `WebCodecsExporter.ts`)**
  - In-Canvas Channel Watermark (`@physcraft2d` default, `20%–80%` opacity, `Top-L` / `Bot-L` / `Bot-C` safe placements respecting `16:9` & `9:16 Shorts` margins + automatic shift above active `Level Hazard Banner`).
  - Deterministic Custom Winner End-Card toggle with pulsing handle badge + word-wrapped CTA footer driven by integer `winnerOutroFrames` counter, live redraw on active Winner screen, backward-compatible v1 JSON + `localStorage` persistence, and export session preservation.
- [x] **Phase 2 Batch 1.5 — Camera System v2 (Smart Auto-Director) & Anti-Earthquake Screen Shake (`AutoDirectorCamera.ts`, `ScreenShake.ts`)**
  - Replaced additive screen shake with peak-hold + cooldown micro-shakes (`tests/screenShake.test.ts`), keeping 250-orb bouncing steady while punching milestones/eliminations cleanly.
  - Upgraded camera to critically damped springs (`smartDirector` default), `9:16` optical center bias, showdown bounding box, lava tension framing, winner end-card clearance, and deterministic replay (`tests/camera.test.ts`).
- [x] **Phase 2 Batch 2 — Batch Seed Hunter (`DramaScorer.ts`, `seedHunter.worker.ts`, `BatchSeedHunter.ts`, `SeedHunterModal.tsx`)**
  - Headless Layer-2 `0–100` Drama Scorer (Duration Window Fit, Photo-Finish Margin with non-lava fallback, filtered Lead Swaps, Underdog Comeback + Close-Call Lava Brush, Pacing Spread) enforced in `tsconfig.core.json` and `eslint.config.js` `CORE`.
  - Bounded ES Module Web Worker pool (`1–4` workers, work-stealing queue, `engine.dispose()` in `finally` per seed, zero-hang `onerror`/`onmessageerror` handling, live preview/audio pause during scan, Top-10 streaming leaderboard, stale-config fingerprint guard, and 1:1 `Load` / `Load & Export`).
- [x] **Phase 2 Batch 3 — 2.5D Industrial Sci-Fi Visual Upgrade (`BackdropLayer.ts`, `ObstacleLayer.ts`, `HazardLayer.ts`, `CreatureLayer.ts`, `SparkPool.ts`)**
  - Added live `Visual Style` toggle (`2.5D Sci-Fi` default vs `2D Blueprint`) persisted outside `SimConfig` (`isDirty === false`).
  - Added multi-plane parallax industrial shaft with armored steel side bulkheads, depth-extruded bevelled obstacles with bumper hit-flash, PixiJS v8 GLSL molten magma shader with world-space UVs & rising embers, 3D specular orbs with ground shadows, and pooled metallic impact sparks.
- [x] **Phase 2 Batch 4 — Custom Background Image (`PNG / JPG / WebP`) & Manual-Start Lifecycle (`BackdropLayer.ts`, `bgImageStorage.ts`, `StudioController.ts`, `RightProductionPanel.tsx`)**
  - Added `Tile` (seamless WebGL2 NPOT vertical repeat confined inside armored side bulkheads) and `Cover` (zoom-independent viewport cover with dynamic parallax overscan) modes, live `Dim Scrim` (`0%–85%`) & `Parallax` (`0%–50%`) sliders, automatic girder hiding, `IndexedDB` blob persistence, monotonic async-race cancellation, zero-leak GPU texture/bitmap disposal, and 1:1 offline MP4 export parity.
  - Updated studio lifecycle so initial app load, `Reset`, and seed changes start cleanly in `PAUSED` at `00:00.00` (while preserving `Replay` on winner and `Auto-Restart on Winner` auto-play).
- [x] **Phase 2 Batch 5 — Base Zoom Multiplier, Deterministic Camera Keyframes, Draw Zoom Box & Tracking Reticle Clamping (`AutoDirectorCamera.ts`, `ViewportShell.tsx`, `TimelineBar.tsx`, `HudOverlayLayer.ts`, `WebCodecsExporter.ts`)**
  - Added `Base Zoom` (`0.8x`–`3.5x`) and `5.0x` zoom headroom in pure headless Layer-2 `AutoDirectorCamera`, `screenToWorld()` inverse projection, and aspect-safe `computeBoxFraming()` compensating for `9:16` `44%` optical center offset.
  - Added deterministic `CameraKeyframe` timeline evaluator (`manual` Pinned Area vs `auto` Auto-Director, `smooth` / `linear` / `cut` transitions driven by `visualSimTime` alpha for 60 FPS slow-mo smoothness, exact arrival on manual segments, smooth spring entry from Auto-Director, zero-span safety, JSON/localStorage persistence, and 1:1 `WebCodecsExporter` MP4 parity).
  - Built interactive viewport **Draw Zoom Box** framing overlay (`aspect-locked` neon box + live `Zoom` badge + `Esc`/aspect/modal auto-exit) and `TimelineBar` diamond keyframe track with dynamic max-range expansion and upward-floating popover editor (`scrollHeight === innerHeight`).
  - Clamped In-Canvas `Tracking Reticle` label pill within `[marginX, width - marginX - pillWidth]` with automatic flip below the reticle near `topSafe`.
- [x] **Phase 2 Batch 6 — Video-Player Time Slider, Background Pre-Bake Web Worker & Visual Scrub Cache (`ScrubCache.ts`, `timelinePrebake.worker.ts`, `TimelinePrebaker.ts`, `PixiRenderer.ts`, `StudioController.ts`, `TimelineBar.tsx`)**
  - Added pure Layer-2 headless `ScrubCache` (`src/timeline/ScrubCache.ts`, enforced in `tsconfig.core.json` and `eslint.config.js` `CORE`) storing 5 Hz (`12`-tick stride, max `180s` / `< 10 MB`) zero-copy `Transferable` `Float32Array` chunks with reusable `ScrubViewScratch`, exact `progressScore` ranking + `AutoDirectorCamera` framing parity (`tests/scrubCache.test.ts`).
  - Added dedicated ES Module Web Worker (`timelinePrebake.worker.ts`) and coordinator (`TimelinePrebaker.ts`) with guaranteed `engine.dispose()` in `finally`, `onerror`/`onmessageerror` teardown, `250ms` debounced restarts on live physics edits using strictly committed `SimConfig`, and clean cancellation on reset, `unmount()`, `Batch Seed Hunter`, and `WebCodecsExporter`.
  - Wired zero-flicker cached scrub preview (`beginScrub` / `scrubToTime` / `commitScrub` / `seekToTime`) with non-blocking chunked deterministic physics sync (`~10ms` `rAF` slices), immediate active-view redraws for `Draw Zoom Box` / `+ Keyframe` / `Base Zoom`, `winnerFound` seek clamping, and clean `clearTransientFx()` handoff on `Play`.
  - Upgraded `TimelineBar.tsx` into a decluttered linear video-player slider (base track → buffered bar → cyan progress → playhead thumb), top-edge color-coded event ticks with floating hover tooltips, clickable `mm:ss` jump input with isolated hotkey hygiene, and a dedicated slim `camera-keyframe-rail` supporting horizontal drag-to-retime (`h-[116px]`, zero outer scrollbars).
- [x] **Phase 2 Batch 7 — Rule Plugin #5: Black Hole Gravity Well (`BlackHoleRule.ts`, `ScrubCache.ts`, `HazardLayer.ts`, `synthGraph.ts`, `LeftRulesPanel.tsx`)**
  - Implemented pure headless Layer-2 `BlackHoleRule` (`src/rules/BlackHoleRule.ts`) with strict meter/pixel unit discipline (`coreRadiusM + 60 / PIXELS_PER_METER` drift wall margin), smooth `1.5s` spawn intensity ramp, deterministic sinusoidal drift patrol, softened inverse-square attraction + `18%` clockwise tangential swirl, zero-distance `NaN` fallback guard, `slingshot` mode (36-tick per-entity cooldown + ~30% outward blend + `'blackHoleSlingshot'` event), `eventHorizon` mode (deferred elimination via `'blackHole'` cause + winner eligibility in `RuleRegistry` & `DramaScorer`), and instant live toggle-off cleanup.
  - Extended `ScrubCache` (`Float32Array` stride-6 + `Uint8Array` mode) with zero-copy transferable chunks and onset-boundary coordinate snapping (interpolating `intensity` only so the singularity never flies in from `(0, 0)` while scrubbing).
  - Added zero-redraw pre-built unit-radius visuals inside `HazardLayer.underGlowContainer` (`2.5D Sci-Fi` additive lens halo, rotating accretion rings, dark void core, pulsing rim, and 20 pooled deterministic spiraling dust particles; `2D Blueprint` dashed pull ring + center crosshair reticle), slingshot spark bursts (`SparkPool.ts`), and `lost to Black Hole!` Kill Feed support (`HudOverlayLayer.ts`).
  - Added shared rate-limited procedural audio cues (`blackHoleSlingshot` `45ms` cooldown, `blackHoleElimination` `60ms` cooldown) in `synthGraph.ts`, `ProceduralAudioEngine.ts`, and `AudioCueRecorder.ts` with 1:1 offline `OfflineAudioMixer` + `WebCodecsExporter` MP4 parity.
  - Wired backward-compatible `configSchema.ts` JSON serialization and compact live inline controls (`Slingshot / Event Horizon`, `Onset`, `Radius`, `Strength`, `Core`, `Drift Patrol`) in `LeftRulesPanel.tsx` preserving `scrollHeight === innerHeight`.
- [x] **Phase 2 Batch 8 — Rule Plugin #6: Gravity Flip (`GravityFlipRule.ts`, `ScrubCache.ts`, `HazardLayer.ts`, `synthGraph.ts`, `LeftRulesPanel.tsx`)**
  - Implemented pure headless Layer-2 `GravityFlipRule` (`src/rules/GravityFlipRule.ts`) with explicit pre-onset branch (zero negative JS modulo for `onsetTime = 0` or `onsetTime < warningSec`), strict transition-only event/banner firing (`GRAVITY FLIP IN Xs`, `ANTI-GRAVITY ACTIVE`, `GRAVITY RESTORED`), `baseGravity` separation in `RuleContext`/`SimulationEngine`, wake + deterministic upward nudge on `'flipped'` entry, and immediate live `world.gravity.y` re-sync on `Gravity` slider drags, rule toggles, removal, and reset.
  - Extended `ScrubCache` (`gravityFlipPhase: Uint8Array` + `gravityFlipData: Float32Array` stride-3) with zero-copy transferable chunks, smooth intra-phase interpolation, clean boundary snapping, and instant hide when scrubbing backward to `'normal'`.
  - Added arena-anchored (`HazardLayer.setArena()`) zero-allocation `gravityFluxContainer` inside `underGlowContainer` (behind orbs & HUD, visible over custom background images): pulsing cyan/amber warning bulkhead rails, 28 pooled upward-drifting cyan/teal energy flux streaks in `2.5D Sci-Fi`, 16 pooled crisp upward dashed vector arrows in `2D Blueprint`, and scrub-aware cyan/amber hazard banners (`HudOverlayLayer.ts`).
  - Added shared rate-limited procedural audio cues (`gravityFlipWarning` double radar ping, `gravityFlipStart` upward anti-gravity sub-bass shift, `gravityFlipEnd` downward magnetic lock-in thump) in `synthGraph.ts`, `ProceduralAudioEngine.ts`, and `AudioCueRecorder.ts` with 1:1 offline `OfflineAudioMixer` + `WebCodecsExporter` MP4 parity.
  - Wired backward-compatible `configSchema.ts` JSON clamping (`flipDurationSec <= intervalSec - 2.5`) and compact live inline sliders (`Onset`, `Interval`, `Duration`, `Strength`) in `LeftRulesPanel.tsx` preserving `scrollHeight === innerHeight`.
- [x] **Phase 2 Batch 9 — Kinetic Piston Primitive & Horizontal Industrial Gauntlet Arena Preset #4: Hydraulic Crusher (`ProceduralTrackGen.ts`, `SimulationEngine.ts`, `EntityManager.ts`, `AutoDirectorCamera.ts`, `ScrubCache.ts`, `BackdropLayer.ts`, `ObstacleLayer.ts`, `SparkPool.ts`, `synthGraph.ts`)**
  - Added pure Layer-2 `PistonObstacle` (`kind: 'piston'`) supporting both cosine `'sine'` and continuous 5-phase `'crusher'` motion profiles (`evalCrusherProfile` continuous across `1.0 -> 0.0` cycle wrap: slow retract → top hold telegraph → fast cubic ease-in slam → bottom crush dwell → smooth lift), exact `tick === 0` pose placement, and `prevX / prevY` snapshots for `0.25x` Auto Slow-Mo interpolation.
  - Extended `Arena` with `orientation: 'vertical' | 'horizontal'`, `conveyorSpeed`, and `finishLineX`, building **Hydraulic Crusher** (`hydraulic-crusher`) as a `108m × 19m` 3-sector horizontal industrial gauntlet (`conveyorSpeed: 2.65 m/s`, `finishLineX: 100.0m`, steel floor `y = 18.0m`, ceiling `y = 1.0m`) with a dynamic left entry hopper, armored overhead steel girder gantry, **12 vertical crushing presses** across 3 escalating sectors (Wave Rhythm → Bumper Chokepoint & Twin Crushers → High-Speed Gauntlet & `4.8m` Final Colossus), staggered Sector 2 rebound bumper clusters, and an emerald checkered `FINISH` gate tuned for the `28–48s` YouTube Shorts sweet spot — while preserving all 3 vertical presets bit-for-bit.
  - Implemented pre-step + post-step deterministic geometric pinch crush elimination (`detectCrushedOrbs` flushing before `world.step()` for zero floor tunneling), finish-line + last-survivor winner detection even with zero extra elimination rules, `Batch Seed Hunter` eligibility (`DramaScorer.ts`), horizontal `progressScore` ranking, and zero-RAM `phase01` / `inCrushWindow` scrubbing parity in `ScrubCache.ts`.
  - Updated `AutoDirectorCamera.ts` with orientation-aware horizontal corridor panning across the full `108m` gauntlet (`~12–16m` press window in `9:16 Shorts`, height-anchored pan in `16:9`, and clean arena-edge clamping).
  - Built zero-allocation `2.5D Sci-Fi` & `2D Blueprint` industrial visuals: horizontal corridor bulkheads & `00m–80m` distance stencils, full-corridor deterministic scrolling `>>` conveyor chevrons, segmented beveled overhead steel girder plates with rivets/seams/truss relief and hydraulic mount brackets, chrome telescoping rods, bottom caution faces + slam-telegraph glow bars, recessed glowing steel floor anvils with scrub-hygienic flash reset (`resetFlashes()`), glowing `FINISH` gate beacon, horizontal floor-skimming crush splat & anvil-edge sparks (`SparkPool.ts`), `crushed by Hydraulic Press!` Kill Feed (`HudOverlayLayer.ts`), and 1:1 live + offline MP4 audio cues (`pistonSlam` `90ms` cooldown, `orbCrushed` `40ms` cooldown).
- [x] **Phase 2 Batch 10 — Interactive Boost Pad Primitive, Arena Preset #5 (`Gravity Chamber`) & Studio Audio Monitor Toggle (`ProceduralTrackGen.ts`, `SimulationEngine.ts`, `ObstacleLayer.ts`, `SparkPool.ts`, `synthGraph.ts`, `ProceduralAudioEngine.ts`, `AudioCueRecorder.ts`, `studioStore.ts`, `TopBar.tsx`, `App.tsx`)**
  - Added pure Layer-2 `BoostPadObstacle` (`kind: 'boostPad'`, world meters, strict `angle === Math.atan2(dirY, dirX)`) with deterministic post-step oriented-box overlap detection, zero-allocation integer cooldown key (`entityId * 4096 + padId`, default `18` ticks), velocity projection + `35%` perpendicular retention clamped safely to `<= 30 m/s`, explicit Rapier body wake (`setLinvel(..., true)`), and `'boostPadHit'` event emission.
  - Built Arena Preset #5: **Gravity Chamber** (`gravity-chamber`, `orientation: 'vertical'`) featuring upper staggered launch ramps + angled cross-shaft Boost Pads, a wide central zero-obstruction battle chamber (ideal for drifting `Black Hole` & `Gravity Flip`) framed by high-bounce side bumpers and vertically staggered side kick pads, and lower upward lava-rescue thrusters — ensuring zero 180° opposing ping-pong loops and strict wall clearances across `35px–120px` `Obstacle Spacing`, while preserving all 4 existing presets bit-for-bit.
  - Added zero-allocation `ObstacleLayer` visuals for both `2.5D Sci-Fi` (recessed metallic emitter plates, glowing emerald/cyan side rails, 3 pre-allocated `visualSimTime`-driven scrolling neon chevrons, additive hit flare) and `2D Blueprint` (oriented dashed sensor box with scrolling directional chevrons), directional cyan/emerald thruster sparks (`SparkPool.emitBoostBurst`), zero-RAM `ScrubCache` forwarding, and shared rate-limited `boostPadHit` audio (`35ms` cooldown, max `4` concurrent voices cleanly decremented in `onended`, suppressed during background seeks) with 1:1 live + offline MP4 parity.
  - Added app-wide live **Studio Audio Monitor Toggle** (`audioEnabled` persisted in `localStorage` under `'physcraft.audioEnabled'`, strictly outside `SimConfig` so it never marks `isDirty`, restarts pre-bake, or silences offline `WebCodecsExporter` MP4 audio) with compact `TopBar` speaker button (`data-testid="audio-toggle-btn"`) and input-guarded `M` hotkey.
- [x] **Phase 2 Batch 11 — Rule Plugin #7: Industrial Laser Sweeper (`LaserSweeperRule.ts`, `ScrubCache.ts`, `HazardLayer.ts`, `SparkPool.ts`, `HudOverlayLayer.ts`, `synthGraph.ts`, `LeftRulesPanel.tsx`)**
  - Implemented pure headless Layer-2 `LaserSweeperRule` (`src/rules/LaserSweeperRule.ts`) supporting both vertical arenas (wall-mounted emitters sweeping across the shaft) and horizontal arenas (ceiling-mounted emitters sweeping across the corridor) in single or opposing dual-emitter configurations.
  - Enforced strict deterministic guardrails: exact `targetCycleIdx` alignment across `'charging' -> 'firing'` (zero negative modulo & zero angle jump on ignition, `onsetTime === 0` safe), locked emitter anchors through `'charging' -> 'firing'` with Rising Lava clearance clamping on vertical arenas, exit-wall-only O(1) `clipRayToBounds()` (`t > 1e-4`), deferred `'eliminate'` vaporizations (`reason: 'laser'`, winner & `DramaScorer` eligible), bounded `'deflect'` impulses (`<= 30 m/s`) with `24`-tick integer cooldown keys (`entityId * 8 + beamIdx`), proximity panic eyes (`EntityManager.ts`), and instant live toggle-off cleanup.
  - Extended `ScrubCache` (`SCRUB_LASER_STRIDE = 10` + `laserPhase` + `laserMeta`) with zero-copy transferable chunks, smooth intra-phase beam interpolation recomputing `beam.angle = Math.atan2(ey - oy, ex - ox)`, and clean phase-boundary snapping.
  - Added zero-allocation pre-allocated foreground laser visuals inside `HazardLayer.ts` (`2.5D Sci-Fi` armored rotating turrets, pulsing targeting sightline, multi-layered additive crimson/amber plasma beams with white-hot core & wall scorch flares; `2D Blueprint` schematic emitters, pre-generated dashed `TilingSprite` sightline, solid schematic beams & scorch rings), radial vaporization & directional ricochet bursts (`SparkPool.ts`), `vaporized by Laser Sweeper!` Kill Feed & scrub-aware crimson banners (`HudOverlayLayer.ts`).
  - Added shared rate-limited procedural audio cues (`laserCharge`, `laserFire`, `laserElimination` `45ms` cooldown, `laserDeflect` `40ms` cooldown, max `4` concurrent laser voices cleanly decremented in `onended`, gated by `audioEnabled` & `suppressRealtimeFx`) with 1:1 offline `WebCodecsExporter` MP4 parity, backward-compatible `configSchema.ts` serialization (`sweepDurationSec <= intervalSec - chargeSec - 1.0`), and compact live inline controls in `LeftRulesPanel.tsx` preserving `scrollHeight === innerHeight`.
- [x] **Phase 2 Batch 12 — Stage Editor Prep Phase A: Multi-Direction & Orientation-Agnostic Hazards (`RisingLavaRule.ts`, `BlackHoleRule.ts`, `AutoDirectorCamera.ts`, `ScrubCache.ts`, `HazardLayer.ts`, `configSchema.ts`, `LeftRulesPanel.tsx`)**
  - Upgraded `RisingLavaRule` to support 4 sweep directions (`'bottom' | 'left' | 'right' | 'top'`) plus `'auto'` (`'bottom'` on vertical arenas, `'left'` left-to-right chase on horizontal corridors), preserving the exact `'bottom'` kinematic sensor + float integration path for 100% Seed #9421 bit-identical determinism while parking the Rapier sensor outside the arena for non-`'bottom'` directions (zero mid-run world mutations) and respecting `onsetTime` on live direction toggles.
  - Extended `HazardRenderState` (`lavaDirection`, `lavaFront`, preserving `lavaY` for `'bottom'`), `EntityManager` multi-direction lava panic eyes, `LaserSweeperRule` 4-axis lava anchor clearance, `DramaScorer` multi-direction survival distance, live & offline lava rumble proximity (`StudioController.ts`, `WebCodecsExporter.ts`), and `AutoDirectorCamera` horizontal/top lava tension framing.
  - Upgraded `HazardLayer.ts` with a 4-direction uniform world-space GLSL magma shader (`uDirection`, `uOrigin`, zero stretching on `108m × 19m`), outward-oriented additive heat bloom & 64 pooled embers along the active front edge, zero-allocation `2D Blueprint` lava (`Sprite` + `TilingSprite` dashed front line, zero per-frame `.clear()`), directional lava splash bursts (`spawnSplash()`), and horizontal ceiling/floor anti-gravity rails + evenly distributed upward flux streaks/arrows for `Gravity Flip` (plus `world.gravity.y < 0` conveyor guard in `SimulationEngine.ts`).
  - Made `BlackHoleRule` orientation-agnostic on narrow horizontal corridors (bounding drift before `finishLineX`, safe `minBound >= maxBound` midpoint fallback, and Stage-Editor-ready normalized `anchorX` / `anchorY` parameters shown in `LeftRulesPanel.tsx` when `Drift Patrol` is OFF).
  - Added axis-safe `lavaDirection: Uint8Array` tracking & transferables to `ScrubCache.ts` (never blending mismatched X/Y lava fronts), backward-compatible `configSchema.ts` parsing (numeric/string `direction`, `'risingLava'` alias, `anchorX`/`anchorY` clamping), and a compact 5-button `Direction` selector (`Auto | Bot | Left | Right | Top`) in `LeftRulesPanel.tsx` keeping `scrollHeight === innerHeight`.
- [x] **Phase 2 Batch 13 — Stage Editor Prep Phase A.2: Remaining Hazards Orientation Parity & 4-Way Controls (`LaserSweeperRule.ts`, `GravityFlipRule.ts`, `SuddenDeathGateRule.ts`, `SimulationEngine.ts`, `EntityManager.ts`, `ScrubCache.ts`, `HazardLayer.ts`, `HudOverlayLayer.ts`, `configSchema.ts`, `LeftRulesPanel.tsx`)**
  - Upgraded `LaserSweeperRule` with 4-wall mounting (`mountWall`: `'auto' | 'left' | 'right' | 'top' | 'bottom'`) and optional custom normalized `anchorPos` (`0` = auto-track active pack, `0.1–0.9` = fixed wall coordinate), with live `(wall, anchorPos)` lock invalidation, narrow-wall safe clamp fallback, and guaranteed non-overlapping deterministic `dualEmitter` placement on `'top'`/`'bottom'` mounts.
  - Upgraded `GravityFlipRule` to 3-way directional gravity shifts (`shiftDir`: `'up' | 'left' | 'right'`), emitting `effectiveGravityX` & `shiftDir` in `gravityFlipPhaseChanged`, recomputing `(world.gravity.x, world.gravity.y)` immediately on live direction switches during `'flipped'`, extending `SimulationEngine.applyConveyorDrive()` to yield during lateral shifts, and guaranteeing `{ x: 0, y: baseGravity }` restoration on `'normal'`, live disable, or `reset()`.
  - Upgraded `SuddenDeathGateRule` for full horizontal arena parity: vertical arenas retain exact bit-identical horizontal crusher walls (Seed #9421 preserved), while horizontal corridors mount vertical ceiling/floor crusher jaws in a clear inter-piston bay (`pickClearHorizontalGateX()`), reusing `SuddenDeathGateRenderState` with zero extra `ScrubCache` RAM, orientation-explicit inner-Y crimson jaw teeth (`view.arena.orientation === 'horizontal'` in `HazardLayer.ts`), and horizontal gate panic checks (`EntityManager.ts`).
  - Expanded `ScrubCache` (`SCRUB_GRAVITY_FLIP_STRIDE = 4` storing `[phaseProgress, countdownSec, effectiveGravityX, effectiveGravityY]`), upgraded `HazardLayer.syncGravityFlip()` for axis-correct horizontal wrapping of the 28 energy streaks and 16 Blueprint dashed arrows within `[arenaMinXPx + pad, arenaMaxXPx - pad]`, and updated `HudOverlayLayer.ts` for live/scrub-accurate `GRAVITY SHIFT: LEFT` / `GRAVITY SHIFT: RIGHT` banners.
  - Wired backward-compatible string/numeric `configSchema.ts` parsing (`shiftDir`, `mountWall`, `anchorPos`) and compact live controls (`Shift: Up | Left | Right`, `Wall: Auto | L | R | T | B`, `Anchor: Auto / 10%–90%`) in `LeftRulesPanel.tsx`, verified with 94/94 Vitest tests, Playwright (`1440×900`, `16:9` & `9:16 Shorts`, `2.5D Sci-Fi` & `2D Blueprint`), and a live `3s` WebCodecs MP4 export.
- [x] **Phase 2 Batch 14 — Physical Hazard #1: Circular Sawblade (`SawbladeObstacle` + `SawbladesRule.ts`, `SimulationEngine.ts`, `EntityManager.ts`, `AutoDirectorCamera.ts`, `ScrubCache.ts`, `HazardLayer.ts`, `SparkPool.ts`, `HudOverlayLayer.ts`, `synthGraph.ts`, `LeftRulesPanel.tsx`)**
  - Added Stage-Editor-ready, multi-instance, JSON-serializable `SawbladeObstacle` (`kind: 'sawblade'`, world meters) on `Arena` (empty `[]` across all 5 existing presets for 100% bit-identical determinism) and unified zero-allocation `SimulationView.sawblades` (`MAX_SAWBLADES = 16`, reusable `mergedSawblades` buffer).
  - Implemented pure headless Layer-2 `SawbladesRule` (`src/rules/SawbladesRule.ts`, `defaultEnabled: false`, accent `#F97316`) with shared sinusoidal rail evaluator `stepSawbladePose()` (monotonic `angle`, continuous spin on stationary saws with `patrolSpeed = 0` or `travel <= 0.01`, exact `tick === 0` pose), `0.8s` non-lethal `'deploying'` telegraph before `'active'` (`onsetTime === 0` safe, `SAWBLADES DEPLOYED` banner + `'sawbladeDeploy'` event), narrow-corridor wall & spawn clearance (`>= radius + 0.55m` with midpoint fallback on `19m`-tall `hydraulic-crusher`), pure geometric circle-circle slice elimination (`reason: 'sawblade'`), panic eyes (`EntityManager.ts`), `DramaScorer` & `RuleRegistry` winner eligibility, and cooldown-gated leader proximity `Auto Slow-Mo on Hazard` (`AutoDirectorCamera.ts`).
  - Extended `ScrubCache` (`SCRUB_SAWBLADE_STRIDE = 3`, `sawbladeMeta`, `sawbladeState`, `sawbladePos`) with 0 extra bytes and skipped zero-byte transferables when disabled, linear interpolation of `(x, y, monotonic angle)` across matching active/deploying frames, and `prevX/prevY/prevAngle` parity.
  - Built pre-allocated 16-slot `HazardLayer` sawblade visuals at canonical `40px` reference radius (zero per-frame `.clear()` or allocations, unstretched independent caution rail end-caps, hidden rails for stationary saws, instant slot hiding on live count shrink, `2.5D Sci-Fi` 14-tooth brushed steel disc + heated cutting rim + drop shadow + pulsing deploy ring, and `2D Blueprint` dashed rail + schematic wireframe disc), tangential metallic shred sparks (`SparkPool.emitSawSlice`) + micro-shake only (no magma splash), and `shredded by Circular Saw!` Kill Feed (`HudOverlayLayer.ts`).
  - Added shared rate-limited audio cues (`sawDeploy` `120ms` cooldown, `sawSlice` `45ms` cooldown & `4`-voice cap) across `synthGraph.ts`, `ProceduralAudioEngine.ts`, `AudioCueRecorder.ts`, `StudioController.ts`, and `WebCodecsExporter.ts`, backward-compatible `configSchema.ts` parsing, compact live inline controls (`Count`, `Onset`, `Size`, `Patrol Speed`, `Rail Span`, `Rail: Auto | H | V`) in `LeftRulesPanel.tsx`, and StrictMode-safe stale-mount guard in `PixiRenderer.init()`.
- [x] **Phase 2 Batch 15 — Physical Hazard #2: Wind / Air Jet Zone (`WindZoneObstacle` + `WindZonesRule.ts`, `SimulationEngine.ts`, `ScrubCache.ts`, `HazardLayer.ts`, `SparkPool.ts`, `synthGraph.ts`, `LeftRulesPanel.tsx`)**
  - Added Stage-Editor-ready, multi-instance, orientation-agnostic, JSON-serializable `WindZoneObstacle` (`kind: 'windZone'`, world meters) on `Arena` (empty `[]` across all 5 existing presets for 100% bit-identical determinism) and zero-allocation unified `SimulationView.windZones` (`MAX_WIND_ZONES = 12`, reusable `mergedWindZones` buffer).
  - Implemented pure headless Layer-2 `WindZonesRule` (`src/rules/WindZonesRule.ts`, `defaultEnabled: false`, accent `#38BDF8`, non-lethal utility rule keeping `hasEliminationRule()` unchanged) with pure `evaluateWindZoneIntensity()` distinguishing `deployed === false` (pre-onset) from `deployed === true && intensity === 0` (pulsing OFF trough so nozzles stay mounted), smooth `onsetTime === 0` ramp from `t = 0`, narrow-corridor wall/gantry/spawn clamping across `count: 1–6`, `jetSpan: 0.25–0.75`, and `direction: Auto | Up | Left | Right | Down`.
  - Implemented deterministic post-step oriented-box airflow acceleration in `SimulationEngine.applyWindZones()` (`lx = dx * dirX + dy * dirY`, `ly = -dx * dirY + dy * dirX`, nozzle `1.0` to tail `0.6` linear falloff, `<= 30 m/s` speed clamp, zero `NaN`, immediate `e.vx`/`e.vy`/`e.speed` sync, and `30`-tick per-`(entityId, zoneId)` integer cooldown key `entityId * 4096 + zoneId` emitting `'windGustHit'`).
  - Extended `ScrubCache` with ultra-compact 1-byte/zone `windZoneIntensity: Uint8Array` (`0` = hidden, `1` = deployed idle, `2..255` = active intensity), `0` extra bytes & skipped zero-byte transferables when disabled, `totalBytes` accounting, smooth interpolation between deployed frames (`>= 1`), and crisp boundary snapping across `0 <-> >=1`.
  - Built pre-allocated 12-slot `HazardLayer` wind zone visuals inside `underGlowContainer` (behind orbs, zero per-frame `.clear()` or allocations) with fixed-thickness aspect-safe turbine nozzles + rotating 6-blade fan emblem (staying visibly mounted & dimmed during pulsing OFF troughs), `visualSimTime`-driven 8-streak directional airflow ribbons (`2.5D Sci-Fi` + `2D Blueprint`), directional sky-blue gust puff particles (`SparkPool.emitWindPuff`), and synchronized rate-limited `windGust` bandpass air-whoosh audio (`75ms` cooldown, `3`-voice cap) across live preview and offline `WebCodecsExporter` MP4 export.
  - Wired backward-compatible string/numeric `configSchema.ts` parsing (`direction`) and compact live inline controls (`Dir: Auto | U | L | R | D`, `Count`, `Onset`, `Strength`, `Pulse`, `Span`) in `LeftRulesPanel.tsx`, verified with 106/106 Vitest tests, Playwright (`1440×900`, `16:9` & `9:16 Shorts`, `2.5D Sci-Fi` & `2D Blueprint`, steady & pulsing OFF troughs, `0` console errors), and a live `3.00s` `H.264 + AAC` MP4 export.
- [x] **Phase 2 Batch 16 — Physical Hazard #3: Closing / Shrinking Walls (`ClosingWallObstacle` + `ClosingWallsRule.ts`, `SimulationEngine.ts`, `EntityManager.ts`, `DramaScorer.ts`, `AutoDirectorCamera.ts`, `ScrubCache.ts`, `HazardLayer.ts`, `SparkPool.ts`, `HudOverlayLayer.ts`, `synthGraph.ts`, `LeftRulesPanel.tsx`)**
  - Added Stage-Editor-ready, multi-instance, orientation-agnostic, JSON-serializable `ClosingWallObstacle` (`kind: 'closingWall'`, world meters) on `Arena` (empty `[]` across all 5 existing presets for 100% bit-identical determinism) and reusable zero-allocation `SimulationView.closingWalls` (`MAX_CLOSING_WALLS = 8`).
  - Implemented pure headless Layer-2 `ClosingWallsRule` (`src/rules/ClosingWallsRule.ts`, `defaultEnabled: false`, accent `#E11D48`) with lazy zero-WASM-body allocation on default presets, zero-impulse park/unpark via `body.setTranslation({ x, y }, false)` reserving `body.setNextKinematicTranslation()` strictly for continuous per-tick advance, `'auto'` axis resolution (`'horizontal'` on vertical shafts, `'vertical'` ceiling/floor squeeze on horizontal corridors), `'both'` 4-way box squeeze, non-inverting `maxTravel` clamp, and `'inactive' -> 'warning' -> 'closing' -> 'holding'` lifecycle emitting `'closingWallsEngaged'` + `'CLOSING WALLS ENGAGED'` banner.
  - Added deterministic pre-step (flushed before `world.step()`) + post-step anti-tunneling elimination in `SimulationEngine.detectClosingWallEliminations()` checking exact `signedDist`, transverse span overlap, and independent dual-axis `remainingGap` against opposing active closing walls and arena boundaries — emitting distinct `'closingWallSpiked'` (`impaled by Closing Walls!`) vs `'closingWall'` (`crushed by Closing Walls!`) reasons, panic eyes (`EntityManager.ts`), `RuleRegistry` / `DramaScorer` winner eligibility (`mode === 'spiked' || minGapRatio <= 0.15`), and cooldown-gated `Auto Slow-Mo on Hazard` (`AutoDirectorCamera.ts`).
  - Extended `ScrubCache` (`SCRUB_CLOSING_WALL_STRIDE = 2`, `closingWallMeta`, `closingWallState`, `closingWallPos`) with 0 extra bytes & skipped zero-byte transferables when disabled, park-free `(originX, originY)` storage when inactive, smooth active `(x, y, travel)` interpolation, and crisp snapping across `0 <-> >=1` boundaries.
  - Built pre-allocated 8-slot `HazardLayer` closing wall assemblies with explicit canonical local `(depthPx, spanPx)` mapping (`+X` = inward advance), tiled riveted dark gunmetal bulkheads, non-stretching trailing hydraulic drive struts/collars spanning `travelPx`, pulsing yellow/black diagonal caution strips, optional energized crimson saw-tooth spiked trim (`2.5D Sci-Fi` + hatched schematic `2D Blueprint`), `SparkPool.emitClosingWallCrush()`, and synchronized live + offline `closingWallEngage` (`120ms` cooldown) & `closingWallCrush` (`45ms` cooldown, `4`-voice cap) audio cues.
  - Wired backward-compatible string/numeric `configSchema.ts` parsing (`axis`, `mode`) and compact live inline controls (`Axis: Auto | H | V | Box`, `Mode: Crush | Spiked`, `Onset`, `Speed`, `Min Gap`) in `LeftRulesPanel.tsx`, verified with 111/111 Vitest tests, Playwright (`1440×900`, `16:9` & `9:16 Shorts`, `Gravity Chamber` & `Hydraulic Crusher`, `Crush` & `Spiked`, `2.5D Sci-Fi` & `2D Blueprint`, smooth scrubbing, `0` console errors), and a live `3.00s` `H.264 + AAC` MP4 export.
- [x] **Phase 2 Batch 17 — Stage Editor Prep Phase B: Multi-Axis Crush Pistons, Placeable Conveyor Belts & Pure JSON `StageBlueprint` / `StageBuilder` (`StageBlueprint.ts`, `StageBuilder.ts`, `SimulationEngine.ts`, `EntityManager.ts`, `ScrubCache.ts`, `AutoDirectorCamera.ts`, `ObstacleLayer.ts`, `configSchema.ts`, `studioStore.ts`)**
  - Generalized `PistonObstacle` (`anvilPos?`, `crushEnabled?`) with a single shared canonical `getPistonLocalDims()` helper across `StageBuilder` (kinematic Rapier cuboids + rotation), `SimulationEngine.detectCrushedOrbs()` (pre-step & post-step arbitrary-axis static `anvilPos` / boundary pinch AND head-to-head opposing piston pinch), and `ObstacleLayer.ts` (rotated mounting brackets, chrome shafts, caution faces & slam warning bars with zero stretching at any angle including 45° diagonals), preserving `'hydraulic-crusher'` 100% bit-for-bit identical.
  - Added placeable multi-instance `ConveyorBeltObstacle` (`kind: 'conveyorBelt'`, static Rapier cuboids) with canonical orientation normalization (`canonicalizeConveyorOrientation`: `dirX >= 0` + negated `speed`, guaranteeing local `-Y` is always the upward-facing top deck), deterministic top-deck-only drive in `SimulationEngine.applyConveyorDrive()` (never pulling undersides, yielding cleanly under `Gravity Flip`, waking bodies, clamping `<= 30 m/s`), and crisp zero-allocation masked scrolling vector chevron belts (`>>>` / mirrored `<<<` for negative speed) in both `2.5D Sci-Fi` and `2D Blueprint` inside `ObstacleLayer.ts`.
  - Created pure Layer-2 `StageBlueprint.ts` (versioned JSON contract, strict finite-number clamping, array caps, bit-exact `cloneStageBlueprint`, `serializeStageBlueprint` / `deserializeStageBlueprint`) and headless `StageBuilder.ts` (`buildArenaFromBlueprint` with stage-placed `closingWalls` `onsetTime` support & zero warp impulse, plus lossless `exportArenaToStageBlueprint` excluding the 4 outer enclosure boundary boxes so preset export -> rebuild produces zero duplicate outer walls).
  - Added multi-instance `spawnZones` (`1–8`, deterministic round-robin distribution preserving single-zone presets bit-identically) in `EntityManager.ts`, oriented multi-instance `finishGates` (`0–4`) winner crowning in `SimulationEngine.evaluateWinner()` + emerald threshold visuals in `ObstacleLayer.ts`, `ScrubCache` forwarding (`conveyorBelts`, `spawnZones`, `finishGates`, dynamic sizing up to 32 pistons / 32 spinners), custom-bounds `AutoDirectorCamera` framing (`[20..160] × [15..120]` m in `16:9` & `9:16`), and backward-compatible `simConfig.customStage` wiring in `configSchema.ts`, `studioStore.ts` (`setPresetId()` clears `customStage`), `TimelinePrebaker.ts`, and `DramaScorer.ts`.
  - Verified with 117/117 Vitest tests (including new `tests/stageBlueprint.test.ts`), `pnpm tsc --noEmit`, `pnpm lint`, `pnpm build`, and live Playwright MCP check at `1440×900` (`scrollHeight === innerHeight === 900`, `0` console/WebGL/WASM errors, all 5 presets intact, custom `StageBlueprint` JSON import with horizontal/diagonal crush pistons + angled & reversed conveyor belts + dual spawn zones + oriented finish gate in `2.5D Sci-Fi` & `2D Blueprint`, smooth timeline scrubbing, and a `3.00s` `1920×1080` `H.264 + AAC` MP4 export).
- [ ] `SvgLevelImporter.ts` — Import custom arena walls/ramps drawn in Figma/Inkscape.
- [ ] Additional Rule Plugins (*Proliferation/Cloning*, *Food Chain Predators*).