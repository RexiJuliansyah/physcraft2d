# PRODUCT.md — Physcraft Studio

## 1. Product Vision

**Physcraft Studio** is a local-first, browser-based 2D physics simulation studio designed specifically for high-retention YouTube video production—not an interactive player game.

It powers the **Physcraft 2D (`@physcraft2d`)** YouTube channel by enabling a solo creator to design rule-driven 2D physics experiments, discover dramatic unscripted outcomes via fast deterministic *seed hunting*, and export stutter-free **1080p/4K 60 FPS MP4** videos directly from the browser without screen-recording software (OBS).

---

## 2. Brand & Channel Alignment (`Physcraft 2D`)

Every visual and audio output rendered inside the studio viewport must reinforce a cohesive, recognizable brand identity:

- **Channel Name & Handle:** `Physcraft 2D` (`@physcraft2d`)
- **Positioning:** *Neon Physics Lab* — modern dark-slate arenas with high-contrast neon creatures, reactive expressions, dynamic rule stacking, and satisfying procedural audio.
- **Hero Mascot:** **Spark** — a glowing Neon Cyan (`#22D3EE`) orb with large expressive eyes and optional procedural appendages (such as legged marble feet).
- **Editorial Promise:** *"100% real-time physics, zero scripted winners."* Determinism via visible Run Seeds (`#9421-RNG`) is both a production tool and a trust signal for viewers.
- **Sonic Identity:** Procedural collision audio (pop-synth pitch escalation, lava low-rumble, impact cues) generated via Web Audio API takes priority over generic background music.

---

## 3. Target Deliverables & Video Formats

| Deliverable | Aspect Ratio | Target Resolution & FPS | Typical Duration | Primary Distribution |
|---|---|---|---|---|
| **Long-Form Episode** | `16:9` | `1920x1080` (scalable to `3840x2160`), locked `60 FPS` | `8:30 – 12:00` | YouTube Long-Form (mid-roll eligible) |
| **Short-Form Clip** | `9:16` | `1080x1920`, locked `60 FPS` | `0:30 – 0:60` | YouTube Shorts, TikTok, Instagram Reels |

All recording overlays (`Live Survivors`, `Kill Feed`, `Tracking Box`, `Level Hazard Banner`) must render cleanly inside both aspect ratios as part of the exported video frame.

---

## 4. Core Creator Workflow

The studio UI and engine architecture exist to make this exact 5-step production loop effortless:

1. **Select & Tune Arena:** Pick a procedural track preset (e.g., *The Abyssal Plunge*) and adjust obstacle spacing.
2. **Configure Experiment:** Set creature count (`10–500`), base physics (`radius`, `elasticity`, `gravity`), optional procedural appendages (`Legged Marbles`, `Mini Wheel`, `Wings`), and stack 1–4 active rules (`Rising Lava`, `Infection`, `Size Growth`, `Sudden Death Gate`).
3. **Fast Seed Hunting (`4x / 8x / MAX`):** Run rapid headless/accelerated previews across random seeds until an exciting race with a dramatic climax or upset ending appears.
4. **Lock Seed & Direct Camera:** Lock the winning seed (`Seed: #9421-RNG`), verify `Auto-Director Camera` framing, `Auto Slow-Mo on Hazard`, visual FX toggles, and procedural audio levels.
5. **Deterministic Offline Export:** Trigger `WebCodecs MP4` offline export at fixed `1/60s` timestep to produce an identical, zero-frame-drop video file ready for upload.

---

## 5. Content Pillars Supported

1. **Rule-Stack Survival:** Hundreds of creatures navigating modular hazards while stacked mechanics escalate tension (e.g., *Size Growth on Bounce + Rising Lava*).
2. **Infection & Ecosystem Chaos:** Emergent simulations driven by collision state transitions (e.g., *1 Infected vs. 249 Survivors*).
3. **Mechanical Appendage Showdowns:** Comparing simple 1–2 joint or impulse-based creature bodies (*Legged Marbles*, *Mini Wheels*, *Wings*) on identical gauntlets.

---

## 6. MVP Scope (Milestones 1–4)

- **Headless Rapier2D Core:** Fixed `1/60s` deterministic physics with seeded PRNG (`Mulberry32`) supporting 250–500 active entities.
- **PixiJS v8 Neon Renderer:** Expressive reactive eyes, neon motion trails, screen shake, animated lava hazard, and in-canvas recording HUD.
- **Modular Active Rule Stack:** Pluggable rules (`Rising Lava`, `Infection on Touch`, `Size Growth on Bounce`, `Sudden Death Gate`) plus scheduled `Event Timeline` triggers.
- **Lightweight Procedural Appendages:** Toggleable `Legged Marbles`, `Mini Wheel`, and `Wings` built without full ragdoll instability.
- **Auto-Director Camera:** Smart lead-cluster tracking, smooth zoom, and automatic slow-motion on climactic hazard moments.
- **Procedural Audio Engine:** Collision-impulse Web Audio synth + lava rumble, synchronized in both live preview and offline export.
- **Offline Video Export:** `WebCodecs` + `mp4-muxer` pipeline supporting `16:9` and `9:16` at locked `60 FPS`.
- **Local Persistence:** Save/load experiment presets as local JSON or `localStorage`.

---

## 7. Explicit Non-Goals (Out of Scope for MVP)

AI agents MUST NOT implement or scaffold the following unless explicitly promoted in a future milestone:

- **No Backend, Auth, or Cloud Database:** Everything runs 100% locally in the browser.
- **No Interactive Player Controls / Multiplayer:** Viewers watch emergent physics; creatures are never steered by keyboard/mouse input.
- **No Freehand Level Drawing Editor (MVP):** Arenas use parameterized procedural presets first. SVG level importing (`SvgLevelImporter`) is deferred to Phase 2.
- **No Full Multi-Joint Ragdoll Stickmen / Bicycles (MVP):** Complex 10+ joint active ragdolls are explicitly excluded from MVP to preserve physics stability and fast shipping.
- **No Non-Linear Video Editing (NLE):** No cut/splice/subtitle track editor; the studio exports clean continuous simulation takes.
- **No OBS / Screen-Capture Dependency:** Video capture must be deterministic frame-by-frame via WebCodecs, never reliant on live monitor refresh rates.

---

## 8. Product Success Criteria

- **100% Seed Parity:** Exporting a locked seed produces the exact same elimination order, timing, and winner observed during `8x`/`MAX` preview hunting.
- **Zero Dropped Frames:** Exported MP4 files maintain a constant `60.00 FPS` even when complex scenes (500 entities + trails) render slower than real-time locally.
- **Rapid Episode Turnaround:** A creator can configure a brand-new rule combination, find a compelling seed, and render a publish-ready `1080p 60 FPS` video in under 30 minutes.