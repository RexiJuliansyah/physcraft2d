/**
 * PixiJS v8 render layer for the Stage Editor Quick Test Drop sandbox marbles.
 * Marbles are drawn exclusively here (never React DOM) so editor frames stay crisp.
 */
import { Container, Graphics } from 'pixi.js';
import { PIXELS_PER_METER } from '../engine/constants';
import type { TestDropMarble } from '../editor/TestDropSandbox';

const MARBLE_COLORS = [0x67e8f9, 0xfbbf24, 0xf472b6, 0x86efac, 0xc4b5fd, 0xfda4af] as const;

export class TestDropLayer {
  readonly container = new Container();
  private readonly shadowG = new Graphics();
  private readonly bodyG = new Graphics();

  constructor() {
    this.container.addChild(this.shadowG, this.bodyG);
    this.container.visible = false;
  }

  /** Redraws the marble pool from a draw-ready world-meter snapshot. */
  sync(marbles: readonly TestDropMarble[]): void {
    this.container.visible = marbles.length > 0;
    this.shadowG.clear();
    this.bodyG.clear();
    if (marbles.length === 0) return;

    for (const m of marbles) {
      const px = m.x * PIXELS_PER_METER;
      const py = m.y * PIXELS_PER_METER;
      const r = Math.max(4, m.radius * PIXELS_PER_METER);
      this.shadowG
        .ellipse(px + r * 0.28, py + r * 0.62, r * 1.02, r * 0.58)
        .fill({ color: 0x020617, alpha: 0.38 });
    }

    for (const m of marbles) {
      const px = m.x * PIXELS_PER_METER;
      const py = m.y * PIXELS_PER_METER;
      const r = Math.max(4, m.radius * PIXELS_PER_METER);
      const color = MARBLE_COLORS[m.id % MARBLE_COLORS.length] as number;
      this.bodyG
        .circle(px, py, r)
        .fill({ color, alpha: 0.96 })
        .stroke({ width: Math.max(1, r * 0.16), color: 0x0b1120, alpha: 0.85 });
      this.bodyG
        .circle(px, py, r * 0.62)
        .fill({ color: 0xffffff, alpha: 0.2 });
      this.bodyG
        .circle(px - r * 0.3, py - r * 0.34, Math.max(1.2, r * 0.22))
        .fill({ color: 0xffffff, alpha: 0.72 });
    }
  }

  /** Hides and clears the layer (toggle off, test run, export, seed hunt, mode exit). */
  clear(): void {
    this.container.visible = false;
    this.shadowG.clear();
    this.bodyG.clear();
  }
}
