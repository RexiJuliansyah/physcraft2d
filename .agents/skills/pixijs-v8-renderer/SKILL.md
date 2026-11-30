---
name: pixijs-v8-renderer
description: Implements and optimizes 2D WebGL2 rendering using PixiJS v8 (pixi.js) in Physcraft Studio. Use when editing src/render/—including async Application initialization, worldContainer vs hudContainer layering, pooled neon motion trails, reactive creature eyes and appendages, animated lava hazards, screen shake, In-Canvas HUD layouts (16:9 and 9:16), and synchronous frame rendering for WebCodecs capture. Do not use for Rapier2D physics logic, React UI styling, or Zustand store definitions.
---

# PixiJS v8 Renderer (`pixi.js` v8)

Patterns and strict v8 API rules for rendering 250–500 neon physics creatures, pooled trails, and In-Canvas YouTube HUD at locked 60 FPS in both live preview and offline WebCodecs export.

---

## 1. Initialization & Controlled Render Loop

PixiJS v8 requires asynchronous initialization and exposes `app.canvas` (never `app.view`). Because `StudioController` and `WebCodecsExporter` own frame stepping, disable the built-in ticker auto-start and render synchronously on demand.

```ts
import { Application, Container } from 'pixi.js';

export class PixiRenderer {
  readonly app = new Application();
  readonly worldContainer = new Container();
  readonly hudContainer = new Container();

  async init(hostEl: HTMLElement, width = 1920, height = 1080): Promise<void> {
    await this.app.init({
      width,
      height,
      backgroundColor: 0x0d1117,
      antialias: true,
      preference: 'webgl',
      autoStart: false,       // StudioController & WebCodecsExporter drive renderFrame()
      resolution: 1,          // Keep 1:1 logical pixels so 1920x1080 / 3840x2160 export is exact
      preserveDrawingBuffer: false,
    });

    hostEl.replaceChildren(this.app.canvas);
    this.app.stage.addChild(this.worldContainer, this.hudContainer);
  }

  renderFrame(alpha: number): void {
    this.syncWorld(alpha);
    this.syncHud();
    this.app.renderer.render(this.app.stage); // Synchronous draw immediately before VideoFrame capture
  }
}
```

---

## 2. Strict PixiJS v8 Syntax Cheatsheet

Never generate PixiJS v7 APIs. Follow these exact v8 signatures:

| Task | Correct PixiJS v8 Syntax | Forbidden v7 Syntax |
|---|---|---|
| Canvas element | `app.canvas` | `app.view` |
| Filled circle | `g.circle(0, 0, r).fill({ color: 0x22d3ee, alpha: 1 })` | `g.beginFill(0x22d3ee); g.drawCircle(0, 0, r); g.endFill()` |
| Stroked rect | `g.roundRect(0, 0, w, h, 8).fill(0x0b111e).stroke({ width: 1.5, color: 0x22d3ee })` | `g.lineStyle(1.5, 0x22d3ee); g.drawRoundedRect(...)` |
| Text creation | `new Text({ text: 'ALIVE: 250/250', style: { fontFamily: 'JetBrains Mono', fontSize: 16, fill: 0xf8fafc } })` | `new Text('ALIVE: 250/250', { ... })` |
| Graphics reuse | `g.clear().circle(0, 0, r).fill(color)` or share `GraphicsContext` | Re-instantiating `new Graphics()` per frame |
| Blend mode | `sprite.blendMode = 'add'` | `sprite.blendMode = BLEND_MODES.ADD` |
| Container children | `container.addChild(a, b)` (never attach children to `Sprite` or `Graphics` leaf nodes) | Adding child displays onto a `Sprite` |

---

## 3. Scene Graph Layering & Coordinate Conversion

Keep world physics coordinates cleanly separated from viewport HUD coordinates:

```text
app.stage
├── worldContainer          # Scaled/panned by AutoDirectorCamera + ScreenShake offset
│   ├── backgroundGrid      # Static lab coordinate grid
│   ├── obstacleLayer       # Neon walls, ramps, rotating gears, crusher gates
│   ├── trailLayer          # Pooled additive motion trails (TrailPool)
│   ├── creatureLayer       # Pooled creature containers (body, appendages, eyes, aura)
│   ├── hazardLayer         # Animated rising lava + pooled splash particles
│   └── debugLayer          # Optional wireframe colliders (forced visible = false during export)
└── hudContainer            # Fixed to output canvas size (1920x1080 or 1080x1920); NEVER shakes
    ├── trackingReticle     # Projected from world #1 leader -> canvas screen coords
    ├── liveSurvivorsCard
    ├── killFeedStack
    ├── hazardBanner
    └── winnerOverlay
```

- **Meter-to-Pixel Conversion:** Import `PIXELS_PER_METER` from `src/engine/constants.ts`. Convert every Rapier position via `px = worldX * PIXELS_PER_METER`.
- **Deterministic Slow-Mo Interpolation:** Render creature transforms using `alpha` (`0..1`):
  ```ts
  const rx = (entity.prevX + (entity.x - entity.prevX) * alpha) * PIXELS_PER_METER;
  const ry = (entity.prevY + (entity.y - entity.prevY) * alpha) * PIXELS_PER_METER;
  const rot = entity.prevAngle + (entity.angle - entity.prevAngle) * alpha;
  ```
- **World-to-Screen Projection (for `Tracking Reticle`):**
  ```ts
  const screenX = (rx - camera.x) * camera.zoom + canvasWidth * 0.5 + shakeX;
  const screenY = (ry - camera.y) * camera.zoom + canvasHeight * 0.5 + shakeY;
  ```

---

## 4. Zero-Allocation Object Pooling (`CreatureLayer`, `TrailPool`, Particles)

At 250–500 creatures and 60 FPS, allocating `new Graphics()` or `new Sprite()` inside `renderFrame()` causes GC stutter and WebGL texture leaks.

- **Pre-Baked Textures (`app.renderer.generateTexture`):**
  - Generate shared soft-glow orb halo, sclera/pupil eye circles, and splash droplet textures **once** during `init()`.
  - Tint reusable `Sprite` instances via `sprite.tint = entity.colorHex` and adjust `sprite.scale.set(entity.radius / baseRadius)` when `Size Growth on Bounce` fires—avoid redrawing `Graphics` paths every frame for 500 orbs.
- **Creature Pool:** Allocate `500` creature visual slots on reset; hide eliminated slots via `slot.visible = false` rather than destroying/rebuilding containers mid-run.
- **Neon Motion Trails (`TrailPool`):**
  - Maintain a fixed ring buffer (`historyLength = 10`) of `(x, y)` points per active entity.
  - Draw all trails onto a single pooled `Graphics` (or pre-allocated `MeshRope` / tapered quad pool) using `blendMode = 'add'` and quadratic alpha falloff (`0.0 → 0.55`).
  - Clear ring history immediately when `Neon Motion Trails` is toggled off or an entity is eliminated.
- **Lava Splash Particle Pool:** Pre-allocate `160` pooled `Sprite` droplets; recycle oldest active particle when pool saturates.

---

## 5. Reactive Eye Expressions & Appendage Visuals

- **Eye Tracking:** Keep each creature's `eyeGroup` counter-rotated (`eyeGroup.rotation = -bodyRot`) so faces stay upright while the orb rolls. Offset pupils along normalized velocity `(vx, vy)` clamped to `maxPupilOffset`.
- **Panic State:** When `lavaY - entity.y < panicDistance` or near a closing `Sudden Death Gate`, scale sclera slightly (`1.18`) and shrink pupils (`0.75`) for instant visual readability.
- **Infection Aura:** Toggle a subtle pulsing violet/toxic-lime ring sprite (`0xa855f7` / `0x84cc16`, `blendMode = 'add'`) only on entities with `entity.infected === true`.
- **Appendages:** Read actual Rapier appendage body transforms from `EntityRecord` for `Legged Marbles` and `Mini Wheel`; for `Wings`, drive pure visual flap angle from deterministic `simTime` and `entity.phaseOffset`.

---

## 6. In-Canvas HUD & Aspect-Ratio Safe Margins

All recording overlays live inside `hudContainer` and reposition whenever `resize(width, height)` is called:

- **16:9 (`1920×1080` reference):** Scale HUD layout factor `s = width / 1920`, outer margin `28 * s`. Place `Live Survivors` top-right, `Kill Feed` directly below (max 3 rows), `Hazard Banner` bottom-center (`y = height - 56 * s`).
- **9:16 Shorts (`1080×1920` reference):** Scale `s = width / 1080`, top safe margin `140 * s`, bottom safe margin `320 * s` (clears YouTube Shorts title/action chrome). Keep `Kill Feed` compact (max 2 rows).
- **Avoid Text Texture Thrashing:** Only mutate `textObj.text = nextStr` when the string value actually changes (compare against cached string). Never reassign `Text.text` every frame when the counter or Top 3 names have not changed.

---

## 7. Resize, Export Mode & Cleanup Rules

- **Preview vs. Export Resolution:**
  - In preview, keep internal canvas resolution matched to the active profile aspect ratio (e.g., `1280×720` or `1920×1080` scaled via CSS `width: 100%; height: 100%` inside `ViewportShell.tsx`).
  - When `WebCodecsExporter` starts, call `app.renderer.resize(profile.width, profile.height)`, set `debugLayer.visible = false`, and re-layout `hudContainer`.
  - When export finishes or cancels, restore preview dimensions cleanly.
- **Clean Teardown:** On React unmount (strict mode double-mount safety), call `app.destroy({ removeView: true }, { children: true, texture: true })` and guard against calling `init()` twice on a destroyed instance.

---

## 8. Gotchas (High-Severity Traps)

1. **Blank Black Frames in WebCodecs Export:** With `preserveDrawingBuffer: false`, the WebGL drawing buffer clears after compositor presentation. Always call `this.app.renderer.render(this.app.stage)` synchronously and construct `new VideoFrame(this.app.canvas, ...)` **in the exact same JavaScript turn** (before any `await`).
2. **PixiJS v8 Leaf-Node Child Error:** Unlike v7, adding children to a `Sprite` or `Graphics` logs warnings or breaks bounds in v8. Always wrap orb body, eyes, aura, and appendages inside a parent `Container`.
3. **React StrictMode Double-Mount Crash:** Mounting/unmounting `ViewportShell` twice in dev triggers concurrent `app.init()` calls. Track an `isDisposed` flag before awaiting `app.init()` and destroy immediately if disposed before initialization resolves.
4. **Blurry In-Canvas HUD Text:** Never scale up a small canvas (`640×360`) to `1080p` via CSS or export. Render `hudContainer` at native export resolution (`resolution: 1` at `1920×1080` or `3840×2160`) with `Text` font sizes scaled proportionally.
5. **Text Re-Upload Bottleneck:** Updating `Tracking Reticle` speed (`SPD: 24.13m/s`) every single tick regenerates a GPU text texture 60 times/sec. Round displayed speed to whole integers (`Math.round(speed)`) and update `textObj.text` only when the integer changes.
6. **Memory Leak on `Graphics.clear()` vs Re-Creation:** Creating `new Graphics()` inside `renderFrame()` leaks WebGL buffers rapidly during 10-minute offline exports (`36,000` frames). Reuse persistent pooled objects exclusively.