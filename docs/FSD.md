# FSD.md — Functional Specification Document

This document defines **what** Physcraft Studio must do across all five studio zones, including exact parameter ranges, defaults, rule mechanics, edge cases, and testable acceptance criteria.

---

## 1. Zone 1 — Top Header & Live Telemetry Bar

### 1.1 Studio Header Controls
- **Brand Identity:** Displays `PHYSCRAFT STUDIO` with version badge (`v1.x`).
- **Top Menu Actions:**
  - `File`: New Experiment, Export Config JSON, Import Config JSON.
  - `Scene`: Reset Simulation (`R`), Randomize Seed & Reset (`Shift+R`).
  - `Physics`: Toggle Collision Wireframe Debug (preview-only; never rendered in video export).
  - `YouTube Export`: Opens Export Confirmation / Progress Modal (same trigger as `REC` button).
  - `Settings`: Aspect ratio quick-switch (`16:9` / `9:16`), toggle `Auto-Save to localStorage`.
- **Primary Action (`REC` Button):**
  - Idle state: `REC - [Profile Summary]` (e.g., `REC - 1080p 60FPS`).
  - Exporting state: `REC [MM:SS] - Encoding...` with progress percentage and `Cancel Export` action.

### 1.2 Live Telemetry Strip (Throttled to 10 Hz)
Displays monospace (`tabular-nums`) status pills:
1. **Run State Pill:** `SIMULATION RUNNING` (green), `PAUSED` (amber), `WINNER FOUND` (cyan), or `EXPORTING MP4` (red pulse).
2. **FPS Readout:** Live preview render FPS (e.g., `60.0 FPS`).
3. **Entity Counter:** `Alive / Total Entities` (e.g., `248 / 250 Entities`).
4. **Seed Control Pill:** `Seed: #9421-RNG` — clicking opens inline numeric/string seed editor plus a one-click `Randomize` icon. Editing and confirming immediately resets the simulation to tick `0` using the new seed.
5. **Simulation Clock:** `Time: MM:SS.CC` derived strictly from `tickCount / 60`.
6. **Engine Badge:** Static indicator `Physics: Rapier2D (WASM)`.

---

## 2. Zone 2 — Left Panel (`CREATURE & PHYSICS RULES`)

### 2.1 Entity Spawner
Parameters that define initial population and global world physics:

| Parameter | Control | Min | Max | Step | Default | Live Update Behavior |
|---|---|---|---|---|---|---|
| `Count` | Number + Slider | `10` | `500` | `10` | `250` | Marks config dirty; applies on Reset |
| `Base Radius` | Slider (`px`) | `6` | `24` | `1` | `12` | Marks config dirty; applies on Reset |
| `Elasticity` | Slider (restitution) | `0.10` | `1.00` | `0.05` | `0.75` | Updates existing creature colliders immediately |
| `Gravity` | Slider (`m/s²`) | `0.0` | `25.0` | `0.5` | `12.0` | Updates `world.gravity.y` immediately |

- **Entity Naming & Colors:** Each spawned creature deterministically receives a unique neon palette color, display name (e.g., `Cyan Spark #42`, `Lime Hopper #108`, `Fireball #17`), and spawn position derived solely from `PRNG`.

### 2.2 Procedural Appendages
Independent toggles that attach lightweight physics appendages to spawned creatures (combinable; apply on Reset):

| Appendage | Default | Physics & Visual Behavior |
|---|---|---|
| `Legged Marbles` | `Enabled` | Attaches 2 small capsule legs via `RevoluteJoint` driven by deterministic sinusoidal motor torque (`sin(simTime * freq + entityPhase)`). Self-collision with parent orb disabled via `CollisionGroups`. |
| `Mini Wheel` | `Disabled` | Attaches 1 motorized wheel collider underneath the orb with constant angular velocity and self-collision filtered out. |
| `Wings` | `Disabled` | Applies periodic deterministic upward impulse bursts (`cooldown` + subtle flutter) without extra joints; renders animated neon wings in PixiJS. |

### 2.3 Active Rule Stack
A modular list of toggleable rules. Each item shows a checkbox, rule name with primary parameter badge, inline parameter control, and remove (`×`) button. An `+ Add Rule` selector lets users re-add removed rules.

| Rule ID | Label | Default | Configurable Params | Functional Behavior |
|---|---|---|---|---|
| `rising-lava` | `Rising Lava Hazard` | `Enabled` | `baseSpeed` (`0.5–8.0 m/s`, default `2.8`), `onsetTime` (`0–120s`, default `25s`) | Spawns a bottom sensor hazard that begins rising at `onsetTime`. Escalates speed across stages (`Stage 1 → 2 → 3`). Any creature overlapping the lava sensor is queued for elimination, triggers splash particles, Kill Feed entry, and rumble audio. |
| `infection` | `Infection on Touch` | `Enabled` | `initialInfected` (`1–10`, default `1`), `speedBoost` (`1.0–1.5x`, default `1.15x`) | Marks `initialInfected` deterministic creatures as `INFECTED` (toxic lime/violet aura). On creature-to-creature collision, healthy targets become `INFECTED`. Infected creatures count separately and can trigger an alternate elimination or takeover win condition when configured. |
| `size-growth` | `Size Growth on Bounce` | `Enabled` | `growthPerBounce` (`0.2–2.0px`, default `0.5px`), `maxRadius` (`18–48px`, default `32px`), `cooldownMs` (`50–500ms`, default `150ms`) | On valid obstacle/creature collision exceeding minimum impulse threshold, queues a radius increase up to `maxRadius` (re-scales Rapier collider and Pixi sprite safely post-step). |
| `sudden-death-gate` | `Sudden Death Gate` | `Enabled` | `triggerTime` (`30–180s`, default `55s`), `closeDuration` (`5–30s`, default `15s`) | Activates moving crusher/gate walls at `triggerTime` that progressively narrow the safe choke point, eliminating lagging creatures trapped behind or crushed past tolerance. |

### 2.4 Obstacle Generator
- **`Preset` Dropdown:**
  1. `The Abyssal Plunge` *(Default)* — Multi-tier neon ramps, rotating gear spinners, mid-course splitters, and central drop toward the lava basin.
  2. `Spinner Gauntlet` — Vertical cascade of counter-rotating gears, bumper pins, and narrow choke gates.
  3. `Pinball Drop` — High-restitution peg grid with angled kickers and dual-lane funnels.
- **`Obstacle Spacing` Slider:** `35px` – `120px` (step `5px`, default `65px`). Procedurally adjusts vertical/horizontal clearance between modular obstacles on Reset.

---

## 3. Zone 3 — Center Viewport & In-Canvas HUD

The central workspace renders a locked-aspect PixiJS WebGL2 canvas (`16:9` or `9:16`) centered with dark letterboxing. **All overlays below MUST render inside PixiJS `hudContainer`** so they are captured verbatim by `WebCodecsExporter`:

1. **Tracking Reticle (`Show Ranks & Names`):** Animated cyan bracket box smoothly tracking the `#1` leading creature with monospace label: `TRACKING: #1 [NAME] (SPD: XXm/s)`.
2. **Live Survivors Card (Top-Right):** Compact dark translucent card displaying:
   - Header: `LIVE SURVIVORS:`
   - Top 3 leading alive entities color-matched to their orb colors.
   - Footer counter: `ALIVE: [alive] / [total]`.
3. **Kill Feed & Elimination Counter (`Kill Feed Overlay`):** Positioned beneath Live Survivors; displays up to 3 fading recent elimination events (e.g., `Magenta Wheel fell into Lava!`) plus a persistent red pill `ELIMINATED: [eliminated]/[total]`.
4. **Level Hazard Banner (Bottom-Center):** Slides/fades in during stage transitions or high-danger phases (e.g., `LEVEL HAZARD: RISING LAVA (STAGE 3)`).
5. **Winner Showcase Overlay:** Triggered when `alive === 1` (or `0` simultaneous tie): highlights the winning creature name, color badge, survival time, and run seed.

---

## 4. Zone 4 — Right Panel (`YOUTUBE PRODUCTION SUITE`)

### 4.1 Auto-Director Camera
| Control | Options / Range | Default | Functional Behavior |
|---|---|---|---|
| `Mode` | `Focus Lead Cluster`, `Follow #1 Leader`, `Full Arena` | `Focus Lead Cluster` | `Focus Lead Cluster`: frames top 15% alive creatures (min 3). `Follow #1 Leader`: tracks rank #1 entity. `Full Arena`: frames entire active track height/width. |
| `Smooth Zoom` | `0.10` – `1.00` (step `0.05`) | `0.85` | Exponential damping factor controlling zoom transitions without jitter. |
| `Follow Weight` | `Low` (`0.04`), `Medium` (`0.08`), `High` (`0.14`), `Locked` (`0.35`) | `High` | Camera pan responsiveness per frame. |
| `Auto Slow-Mo on Hazard` | Toggle | `Enabled` | Smoothly lowers presentation time-scale to `0.25x` for `2.5s` when alive count drops to `<= 3` or when a major `Hazard Max` / `Showdown` event triggers. **Determinism rule:** physics still steps at exact `1/60s`; slow-mo stretches/interpolates visual frames (`4` render frames per `1` physics step) so simulation outcomes never diverge. |

### 4.2 Recording & Rendering
- **`Target Profile` Dropdown:**
  - `Target 1080p 60FPS (16:9)` (`1920x1080`, default)
  - `Target 4K 60FPS (16:9)` (`3840x2160`)
  - `YouTube Shorts 60FPS (9:16)` (`1080x1920`)
- **Read-Only Pipeline Indicators:**
  - `Render Pipeline`: `WebCodecs MP4`
  - `Fixed Timestep`: `1/60s [Locked]`
  - `Frame Buffer`: Live status (`Stable`, `Busy`, `Flushing`).
- **Offline Export Behavior:** Clicking `REC` resets the simulation to tick `0` with the currently locked seed, detaches `requestAnimationFrame`, renders every frame deterministically (`step → render → VideoEncoder`), mixes synchronized procedural audio via `OfflineAudioContext`, and downloads `physcraft-[seed]-[profile].mp4` upon winner completion (plus `3s` outro hold) or manual stop.

### 4.3 Visual FX & HUD Toggles
All default to `Enabled` and apply instantaneously without resetting physics:
- `Show Ranks & Names` — Toggles tracking box and creature rank tags.
- `Neon Motion Trails` — Toggles fading velocity ribbon trails behind moving creatures.
- `Eye Expressions` — Toggles directional pupil tracking (looks toward velocity vector; widens in panic near hazards).
- `Screen Shake on Impact` — Toggles damped camera offset impulses on heavy collisions and hazard stage escalations.
- `Kill Feed Overlay` — Toggles in-canvas elimination toasts.

### 4.4 Procedural Audio (`Web Audio API`)
- `Collision Pop-Synth` (`0–100%`, default `75%`): Impulse-scaled pitched percussive pops (higher velocity = brighter pitch; capped voice polyphony to avoid clipping at 250+ creatures).
- `Low Rumble Bass` (`0–100%`, default `60%`): Filtered low-frequency rumble proportional to lava proximity and hazard stage.
- `SFX Volume` (`0–100%`, default `80%`): Master output gain (with mute at `0%`).

---

## 5. Zone 5 — Bottom Bar (`EVENT TIMELINE` & Perf Telemetry)

### 5.1 Event Timeline Track
- Displays simulation progress scrubber against a scheduled list of milestone events for the active track/rules:
  - Example default markers: `00:00 Spawn`, `00:25 Lava Onset`, `00:55 Spinner Gate`, `01:20 Splitter`, `01:45 Hazard Max`, `02:20 Showdown`.
- Color-coded vertical ticks indicate upcoming vs. triggered events.
- Clicking a future event marker (or `Jump to Next Event`) fast-forwards deterministically in a batched headless loop to that exact timestamp.

### 5.2 Transport & Speed Controls
- **Transport Buttons:** `Reset (00:00)`, `Play / Pause (Space)`, `Step +1 Tick (.)`, `Jump to Next Event`.
- **Speed Multiplier Group:** Exclusive buttons `1x`, `2x`, `4x`, `8x`, `MAX`.
  - `1x`–`8x`: Executes `N` fixed physics ticks per render frame.
  - `MAX`: Executes batched headless ticks per animation budget (`~12ms` per frame) for ultra-fast seed hunting.
- **`Auto-Restart on Winner` Checkbox:** When enabled during preview (never during export), waits `2.0s` after a winner is crowned, increments/randomizes the seed, and starts the next run automatically.

### 5.3 Performance Sparkline & Telemetry
- Compact rolling line graph (`60` samples) displaying physics step duration in milliseconds (`Physics Engine Load: X.Xms`).
- Monospace readouts for JS Heap / estimated memory (`Memory: XXXMB`, gracefully showing `N/A` if browser hides `performance.memory`) and active renderer (`GPU: WebGL2 (PixiJS)`).

---

## 6. Key Edge Cases & Safeguards

1. **Simultaneous Final Elimination:** If the last 2+ surviving creatures enter lava on the exact same `1/60s` tick, the tiebreaker is the highest vertical position (`y` farthest from lava) on the previous tick; if still equal, lowest deterministic entity ID wins.
2. **Size Growth Physics Blowup:** `Size Growth on Bounce` enforces a hard cap (`maxRadius <= 48px`) and per-entity cooldown (`>= 50ms`) so colliding creatures never expand infinitely inside tight corridors.
3. **Audio Clipping Storm:** Procedural audio limits concurrent collision synths (e.g., max `12` voices, minimum `25ms` retrigger window per pitch band) plus a `DynamicsCompressorNode` on the master bus.
4. **Mid-Run Structural Config Edits:** Changing `Count`, `Base Radius`, `Appendages`, `Preset`, or `Obstacle Spacing` while running displays a subtle `Reset Required` hint on the Reset button without corrupting the active simulation state.
5. **Unsupported Browser WebCodecs:** If `typeof VideoEncoder === 'undefined'`, the `REC` button disables gracefully with a tooltip specifying Chromium/Chrome/Edge requirement.

---

## 7. Verifiable Functional Acceptance Criteria

- **AC-1 (Determinism):** Running `The Abyssal Plunge` with `Seed #9421` and `250` creatures at `1x` vs `8x` produces identical elimination order, timestamps, and final winner.
- **AC-2 (Rule Isolation & Stacking):** Each of the 4 rules (`Rising Lava`, `Infection`, `Size Growth`, `Sudden Death Gate`) visibly alters simulation outcomes independently and stacks cleanly without runtime exceptions.
- **AC-3 (In-Canvas Recording Completeness):** Exporting a 10-second test clip via `WebCodecsExporter` produces a playable `.mp4` containing the creatures, neon trails, lava, `Live Survivors`, `Kill Feed`, and `Tracking Box` at constant `60 FPS`.
- **AC-4 (Aspect Ratio Parity):** Switching between `16:9 (1080p)` and `9:16 (Shorts)` keeps all In-Canvas HUD elements readable and inside safe frame margins without overlapping the center action.
- **AC-5 (Zero React Loop Leakage):** Running `250` creatures at `8x` keeps UI sliders responsive with telemetry React updates strictly `<= 10 Hz`.