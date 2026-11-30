# UI_DESIGN.md — Physcraft Studio Design System

This document defines the visual language, layout geometry, typography, component ergonomics, and strict **PixiJS Canvas vs. React DOM** rendering boundaries for **Physcraft Studio**. All styling must align with the **Physcraft 2D (`@physcraft2d`)** *Neon Physics Lab* identity.

---

## 1. Visual Direction (`Neon Physics Lab`)

- **Aesthetic:** High-contrast dark engineering control room paired with luminous neon simulation visuals.
- **Hierarchy Rule:** The **Center Viewport** is the undisputed hero. Surrounding React studio panels use restrained dark-slate surfaces and thin hairline borders so neon creatures, trails, and lava pop immediately without visual clutter.
- **No Page Scroll:** The application shell locks strictly to `100vw × 100vh` (`overflow-hidden`). Only the interior of the Left and Right panels may scroll vertically when content exceeds viewport height.

---

## 2. Color Tokens (CSS Variables & Tailwind Mapping)

Define these tokens in `src/index.css` (`@theme` or `:root`) and mirror the neon hex values in `src/render/theme.ts` for PixiJS v8:

| Token | Hex / Value | Usage |
|---|---|---|
| `--bg-void` | `#090D14` | Viewport letterbox surround, deepest backdrop |
| `--bg-arena` | `#0D1117` | PixiJS WebGL2 simulation canvas background |
| `--bg-panel` | `#111827` | Left Panel, Right Panel, Bottom Timeline bar |
| `--bg-header` | `#0F1624` | Top Header & Live Telemetry strip |
| `--bg-card` | `#161F30` | Control group cards, dark translucent HUD cards |
| `--bg-elevated` | `#1E293B` | Inputs, dropdowns, inactive buttons, hover states |
| `--border-subtle` | `rgba(148, 163, 184, 0.14)` | Panel dividers, card outlines, hairline separators |
| `--border-active` | `rgba(34, 211, 238, 0.45)` | Focused inputs, active toggles, selected speed button |
| `--text-primary` | `#F8FAFC` | Panel headings, active values, primary HUD text |
| `--text-secondary` | `#94A3B8` | Field labels, menu links, secondary metadata |
| `--text-muted` | `#64748B` | Disabled controls, grid ticks, subtle captions |
| `--accent-cyan` | `#22D3EE` | Primary brand accent (*Spark* hero orb, sliders, tracking box) |
| `--accent-lime` | `#84CC16` | `SIMULATION RUNNING` pill, survivor highlights, positive state |
| `--accent-lava` | `#F97316` | Lava hazard glow, warning banners, stage escalation |
| `--accent-crimson` | `#F43F5E` | `REC` button, elimination counters, kill feed danger |
| `--accent-violet` | `#A855F7` | `Infection on Touch` aura & infected creature indicator |
| `--accent-amber` | `#F59E0B` | `PAUSED` state, `Reset Required` dirty-config badge |

---

## 3. Typography & Numeric Ergonomics

Load Google Fonts (or bundle locally) with clean fallbacks:

| Role | Font Family | Weight & Styling | Usage |
|---|---|---|---|
| **Display & HUD Titles** | `Space Grotesk` | `600–700`, `tracking-wider`, uppercase for section headers (`11px`) | Brand wordmark, panel section headers, In-Canvas Hazard Banner |
| **UI Labels & Controls** | `Inter`, `system-ui` | `400–500`, `12px–13px` | Slider labels, dropdown options, toggles, tooltips |
| **Telemetry & Counters** | `JetBrains Mono` | `500–600`, `11px–13px`, **mandatory `tabular-nums`** | FPS, Entity count, Seed (`#9421-RNG`), Clock (`01:42.15`), Slider readouts, Live Survivors, Perf Load (`8.2ms`) |

### Strict `tabular-nums` Rule
Every numeric value that updates dynamically (`FPS`, `Time`, `Alive/Total`, slider readouts, speed readouts, sparkline labels) MUST apply `font-variant-numeric: tabular-nums` (`tabular-nums` in Tailwind) and a fixed minimum width (`min-w-[...]`) so adjacent elements never jitter horizontally.

---

## 4. Studio Layout Geometry

```text
+-----------------------------------------------------------------------+
| TOP BAR (42px): Logo | File Scene Physics Export Settings | [● REC]   |
+-----------------------------------------------------------------------+
| TELEMETRY STRIP (34px): [RUNNING] [60 FPS] [248/250] [Seed] [Time]    |
+---------------+---------------------------------------+---------------+
|               |                                       |               |
|  LEFT PANEL   |           CENTER VIEWPORT             |  RIGHT PANEL  |
|  (280px,      |     Locked 16:9 or 9:16 PixiJS        |  (300px,      |
|  collapsible) |     WebGL2 Canvas centered inside     |  collapsible) |
|               |     #090D14 letterbox stage           |               |
|               |                                       |               |
+---------------+---------------------------------------+---------------+
| BOTTOM BAR (116px): [Event Timeline + Transport/Speed] | [Sparkline]  |
+-----------------------------------------------------------------------+
```

### Layout Proportions & Ergonomics
- **Top Header:** `42px` fixed height. Left: `PHYSCRAFT STUDIO` + muted version tag (`v1.0`) + horizontal menu links. Right: compact panel collapse buttons (`[Left]`, `[Right]`) and crimson `REC` CTA button.
- **Telemetry Strip:** `34px` fixed height directly under the header. Horizontal row of compact dark pills (`24px` height, `rounded-md`, `border-subtle`).
- **Left Panel (`CREATURE & PHYSICS RULES`):** `280px` width (`min-w-[260px]`), collapsible to `0px` (or slim icon rail) so the creator can preview full-width recordings. Contains stacked compact cards with `10px` vertical gap.
- **Right Panel (`YOUTUBE PRODUCTION SUITE`):** `300px` width (`min-w-[280px]`), collapsible independently from the Left Panel.
- **Center Viewport:** `flex-1` container using CSS `aspect-ratio` (`16/9` or `9/16`) scaled to fit within `max-w-full max-h-full` with `12px` inner breathing room and a `1px solid` hairline frame around the active recording boundary.
- **Bottom Bar (`EVENT TIMELINE` & Telemetry):** `116px` fixed height split horizontally:
  - Left (`flex-1`): Scrubber track with color-coded event ticks (`Spawn`, `Lava Onset`, `Spinner Gate`, `Splitter`, `Hazard Max`, `Showdown`) on top; Transport buttons (`Reset`, `Step`, `Play/Pause`, `Next Event`), segmented speed group (`1x 2x 4x 8x MAX`), and `Auto-Restart on Winner` toggle underneath.
  - Right (`260px` fixed): `PerfSparkline` SVG graph (`60` samples) + single-line footer readout (`Physics: 8.2ms • Mem: 142MB • WebGL2`).

---

## 5. Strict Canvas vs. React DOM Boundary

Never blur this boundary. Anything that must appear in the final YouTube `.mp4` **MUST** live in PixiJS; anything that controls the studio **MUST** live in React DOM.

| Element | Render Target | Container / Layer | Included in MP4 Export? |
|---|---|---|---|
| Background lab grid, walls, ramps, gears, gates | **PixiJS Canvas** | `worldContainer` | **Yes** |
| Creatures, eyes, appendages, infection aura | **PixiJS Canvas** | `worldContainer` | **Yes** |
| Neon motion trails, lava shader, splash particles | **PixiJS Canvas** | `worldContainer` | **Yes** |
| Screen shake & Auto-Director camera pan/zoom | **PixiJS Canvas** | `worldContainer` | **Yes** |
| Collision wireframe debug overlay | **PixiJS Canvas** | `worldContainer` (preview-only) | **No** (auto-hidden on export) |
| `Tracking Reticle` (`#1 [NAME] SPD`) | **PixiJS Canvas** | `hudContainer` | **Yes** (if toggle ON) |
| `Live Survivors` Top 3 Card & `ALIVE` counter | **PixiJS Canvas** | `hudContainer` | **Yes** |
| `Kill Feed` Toasts & `ELIMINATED` pill | **PixiJS Canvas** | `hudContainer` | **Yes** (if toggle ON) |
| `Level Hazard Banner` (`STAGE 1–3`) | **PixiJS Canvas** | `hudContainer` | **Yes** |
| `Winner Showcase Overlay` | **PixiJS Canvas** | `hudContainer` | **Yes** |
| Subtle corner brand watermark (`PHYSCRAFT 2D`) | **PixiJS Canvas** | `hudContainer` | **Yes** (optional toggle) |
| Top Header, Menus, `REC` button, Telemetry Strip | **React DOM** | `TopBar.tsx` | **No** |
| Spawner, Appendages, Active Rule Stack, Obstacles | **React DOM** | `LeftRulesPanel.tsx` | **No** |
| Camera, Export Profile, FX toggles, Audio sliders | **React DOM** | `RightProductionPanel.tsx` | **No** |
| Event Timeline, Transport, Speed, Perf Sparkline | **React DOM** | `TimelineBar.tsx` | **No** |
| Export Progress Modal / Config Import Dialog | **React DOM** | `ExportModal.tsx` | **No** |

---

## 6. In-Canvas HUD Specs & Aspect-Ratio Safe Margins

All In-Canvas HUD cards share one cohesive style: dark translucent fill (`0x0B111E`, alpha `0.82`), `1px` neon/slate stroke, crisp monospace numbers, and zero blurry bitmap upscaling.

### Safe Margin Rules
- **`16:9` Long-Form (`1920×1080` reference coordinate system):**
  - Outer safe margin: `28px` on all four sides.
  - `Live Survivors` card: Top-Right (`width: 260px`).
  - `Kill Feed` stack + `ELIMINATED` pill: Directly beneath `Live Survivors` (`gap: 10px`), right-aligned, max `3` visible rows.
  - `Level Hazard Banner`: Bottom-Center (`y = height - 56px`), centered pill with glowing lava-orange border.
- **`9:16` YouTube Shorts (`1080×1920` reference coordinate system):**
  - **YouTube/TikTok UI Chrome Protection:** Top safe margin `140px`, bottom safe margin `320px`, right margin `120px` on lower half.
  - `Live Survivors` card: Top-Right inside `y = 140px` safe zone (`width: 280px`).
  - `Kill Feed`: Top-Left or compact single-line toast directly under `Live Survivors` (max `2` rows to preserve vertical sightline).
  - `Level Hazard Banner`: Positioned above the bottom safe margin (`y = height - 340px`) so Shorts captions/buttons never cover it.

### In-Canvas Component Specs
1. **Tracking Reticle:** Four glowing cyan corner brackets (`#22D3EE`) surrounding the `#1` leader's projected screen bounds, paired with a compact tag above: `TRACKING: #1 CYAN SPARK (24 m/s)`.
2. **Creature Eye Expressions:** White sclera + dark pupil offset along normalized velocity vector (`clamp(vel, maxOffset)`). When within danger distance of Rising Lava or Sudden Death Gate, pupils shrink slightly and sclera widens for readable panic without text.
3. **Winner Showcase Overlay:** Semi-transparent centered card showing crown/glowing orb emblem, creature name, survival time (`MM:SS.CC`), and locked seed (`Seed #9421-RNG`) during the `3s` outro.

---

## 7. Control & Micro-Interaction Standards

- **Section Cards:** `bg-[#161F30]` with `border border-slate-400/15 rounded-lg p-3`. Section header features a `14px` Lucide icon + uppercase `11px` title (`text-slate-200 font-semibold tracking-wider`).
- **Sliders:** Full-width slim `4px` track (`bg-slate-800`) with cyan fill progress (`#22D3EE`) and `12px` circular thumb. Label on top-left (`12px text-slate-300`), current value on top-right (`12px font-mono tabular-nums text-cyan-300`).
- **Active Rule Stack Rows:** Compact bordered pill row containing:
  - Left: Checkbox (`accent-cyan-400`) + Rule label + concise parameter summary (e.g., `(+2.8 m/s)`).
  - Right: Expand/tune chevron (reveals inline mini-sliders) + subtle remove (`×`) icon.
  - Left accent border matches rule theme (Lava `#F97316`, Infection `#A855F7`, Growth `#22D3EE`, Gate `#F43F5E`).
- **Speed Multiplier Group:** Segmented button group (`1x | 2x | 4x | 8x | MAX`). Active button uses `bg-cyan-500/20 text-cyan-300 border-cyan-400/50`; `MAX` highlights in amber when active to signal accelerated headless stepping.
- **Dirty Config Indicator:** Whenever a reset-dependent parameter (`Count`, `Base Radius`, `Appendages`, `Preset`, `Spacing`) is changed mid-run, show a pulsing amber dot on the `Reset` transport button with tooltip `Reset required to apply structural changes`.
- **Scrollbars:** Custom thin `5px` dark scrollbars (`thumb: #334155`, `track: transparent`) inside Left/Right panels only.

---

## 8. Visual Verification Checklist (Playwright MCP)

Before marking any UI or renderer task done, inspect a live browser screenshot at `1440×900` (and `1280×720`) confirming:
1. Zero vertical or horizontal outer page scrollbars (`document.documentElement.scrollHeight === window.innerHeight`).
2. Center PixiJS canvas maintains exact `16:9` (or `9:16`) ratio with clean dark letterboxing and crisp non-blurry rendering.
3. All four telemetry readouts (`FPS`, `Entities`, `Seed`, `Time`) align stably using `tabular-nums`.
4. `Live Survivors`, `Kill Feed`, and `Tracking Reticle` render cleanly inside the canvas bounds without clipping or overlapping.
5. Collapsing Left and/or Right panels smoothly expands the center viewport without breaking WebGL canvas resize.