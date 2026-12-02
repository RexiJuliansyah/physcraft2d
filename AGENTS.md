# AGENTS.md — Physcraft Studio

**Physcraft Studio** is a local-first 2D web physics simulation studio built to produce deterministic 1080p/4K 60 FPS YouTube videos (16:9 long-form & 9:16 Shorts) for the **Physcraft 2D (`@physcraft2d`)** channel.

**Core Stack:** Vite, TypeScript (strict), `@dimforge/rapier2d-compat` (WASM), `pixi.js` v8 (WebGL2), React 19, Tailwind CSS, Zustand, Web Audio API, WebCodecs API + `mp4-muxer`, Vitest.

## Commands (Run Verbatim)

```bash
pnpm install                                  # Install dependencies
pnpm dev                                      # Start Vite dev server (localhost:5173)
pnpm tsc --noEmit                             # Strict type check (must pass before finishing)
pnpm test                                     # Run all Vitest suites
pnpm vitest run tests/determinism.test.ts     # Verify identical seed replay (1x vs 8x)
pnpm build                                    # Production bundle check
```

## Non-Negotiable Architecture Rules

1. **Headless Simulation Core:** Files in `src/engine/`, `src/rules/`, `src/obstacles/`, and `src/camera/` MUST NOT import `react`, `react-dom`, `pixi.js`, or access `window`/`document`.
2. **No Physics Loops in React:** Never run `requestAnimationFrame`, `RAPIER.World.step()`, or 60 FPS state updates inside React components/hooks. Push telemetry snapshots from the engine to Zustand throttled at **10 Hz** (`100ms`).
3. **Strict Determinism:** Never call `Math.random()` or `Date.now()` inside `src/engine/` or `src/rules/`. Use only the seeded `PRNG` (`Mulberry32`) and a fixed timestep of `dt = 1 / 60`.
4. **Deferred Rapier2D Mutation:** Never remove or resize a `RigidBody` or `Collider` inside `eventQueue.drainCollisionEvents()`. Queue mutations/removals and flush them immediately after `world.step()` completes.
5. **PixiJS v8 Syntax Only:** Never use deprecated v7 APIs (`app.view`, `beginFill()`, `endFill()`, `lineStyle()`). Always use `await app.init()`, `app.canvas`, and v8 chained `Graphics` (e.g., `g.circle(0, 0, r).fill(color)`).
6. **In-Canvas Recording HUD:** Render `Live Survivors`, `Kill Feed`, `Tracking Box`, and `Level Hazard Banner` inside PixiJS `hudContainer`—not React DOM—so `WebCodecsExporter` captures them directly.
7. **WebCodecs VRAM Safety:** Always call `videoFrame.close()` immediately after `encoder.encode(videoFrame)` inside the offline export loop.

## Canonical Step Order (Reference Pattern)

Follow this exact lifecycle per fixed physics tick in `src/engine/SimulationEngine.ts`:

```ts
stepFixed(dt = 1 / 60): void {
  this.rules.onPreStep(this.ctx);
  this.world.step(this.eventQueue);
  this.eventQueue.drainCollisionEvents((h1, h2, started) => {
    if (started) this.pendingCollisions.push([h1, h2]); // Queue only — never mutate world here
  });
  this.processCollisions();          // Runs RulePlugin.onCollision & queues removals/resizes
  this.flushDeferredWorldMutations();// Safe place to remove bodies or scale colliders
  this.rules.onPostStep(this.ctx);
  this.timeline.evaluate(this.simTime);
  this.camera.update(dt, this.entities);
  this.simTime += dt;
}
```

## Documentation Index (Load On Demand)

Read only the document relevant to your current task:

| Document | Read When... |
|---|---|
| `docs/PRODUCT.md` | Checking brand alignment (`Physcraft 2D`), user workflow, MVP scope, or Non-Goals |
| `docs/FSD.md` | Implementing UI panels, slider bounds, Rule Stack mechanics, Timeline, or HUD specs |
| `docs/ARCHITECTURE.md` | Implementing layer boundaries, TypeScript contracts, Dual-Loop export, or Zustand bridge |
| `docs/UI_DESIGN.md` | Styling dark studio panels, typography (`tabular-nums`), or checking Canvas vs DOM boundaries |
| `docs/MILESTONES.md` | Picking the next milestone task and verifying its Definition of Done |

## Skills & MCP Protocol

- **On-Demand Skills:** Check `.agents/skills/` before editing domain-heavy modules (`rapier2d-physics-engine`, `pixijs-v8-renderer`, `webcodecs-video-pipeline`).
- **Git Sync (Tunnel Required):** This machine reaches GitHub only through the local proxy at `127.0.0.1:8788`. Never run bare `git pull`/`git push`. Use the `git-tunnel-sync` skill (`-Action Status|Pull|Push|Sync`) instead — push must go over SSH port 443 via `connect.exe`; HTTPS push cannot authenticate.
- **Context7 MCP (Required for API Verification):** Query Context7 before writing non-trivial code against `pixi.js` v8, `@dimforge/rapier2d-compat`, or `mp4-muxer` to avoid stale API hallucinations.
- **Playwright MCP (Required for Visual Verification):** After UI or renderer changes, open `http://localhost:5173`, confirm `0` console/WebGL/WASM errors, test key controls, and inspect a viewport screenshot against `docs/UI_DESIGN.md`.

## Definition of Done

A task is complete only when:
1. `pnpm tsc --noEmit` exits with `0` errors.
2. `pnpm test` passes (including determinism tests whenever `src/engine/` or `src/rules/` changes).
3. `pnpm build` succeeds cleanly.
4. Any visual/UI change is verified in a live browser with zero console errors.