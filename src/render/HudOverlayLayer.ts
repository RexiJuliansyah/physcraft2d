import { Container, Graphics, Text } from 'pixi.js';
import {
  DEFAULT_BRANDING_CONFIG,
  PIXELS_PER_METER,
  clamp,
  sanitizeBrandingConfig,
} from '../engine/constants';
import type { BrandingConfig, SimulationView } from '../engine/types';
import { THEME } from './theme';

const PPM = PIXELS_PER_METER;
const MAX_KILL_ROWS = 3;

export interface HudFxFlags {
  readonly showRanksAndNames: boolean;
  readonly killFeedOverlay: boolean;
}

/** Active world-pixel -> canvas-pixel transform from `worldContainer` (covers AutoDirector + Free Explore). */
export interface HudWorldTransform {
  readonly offsetX: number;
  readonly offsetY: number;
  readonly scale: number;
}

interface KillFeedEntry {
  text: string;
  colorHex: number;
  createdAtSimTime: number;
}

interface TopRowNodes {
  readonly dot: Graphics;
  readonly label: Text;
  cachedText: string;
  cachedColor: number;
}

interface KillRowNodes {
  readonly root: Container;
  readonly bg: Graphics;
  readonly dot: Graphics;
  readonly label: Text;
  cachedText: string;
}

function formatClock(sec: number): string {
  const totalCs = Math.floor(sec * 100);
  const cs = totalCs % 100;
  const totalSec = Math.floor(totalCs / 100);
  const s = totalSec % 60;
  const m = Math.floor(totalSec / 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

/**
 * In-Canvas Recording HUD rendered strictly inside PixiJS `hudContainer` (NEVER React DOM).
 * Zero per-frame allocations; text textures are only re-uploaded when strings change.
 */
export class HudOverlayLayer {
  readonly container = new Container();

  private width = 1920;
  private height = 1080;
  private isPortrait = false;
  private scale = 1;

  // 1. Tracking Reticle
  private readonly reticleRoot = new Container();
  private readonly reticleG = new Graphics();
  private readonly reticleTagBg = new Graphics();
  private readonly reticleTagText: Text;
  private cachedReticleText = '';
  private reticlePillW = 0;
  private reticlePillH = 0;

  // 2. Live Survivors Card (Top-Right)
  private readonly survivorsRoot = new Container();
  private readonly survivorsBg = new Graphics();
  private readonly survivorsTitle: Text;
  private readonly topRows: TopRowNodes[] = [];
  private readonly aliveFooter: Text;
  private cachedAliveFooter = '';

  // 3. Kill Feed Stack + ELIMINATED Pill
  private readonly killFeedRoot = new Container();
  private readonly killRows: KillRowNodes[] = [];
  private readonly elimPillBg = new Graphics();
  private readonly elimPillText: Text;
  private cachedElimText = '';
  private readonly killFeedEntries: KillFeedEntry[] = [];

  // 4. Level Hazard Banner (Bottom-Center)
  private readonly bannerRoot = new Container();
  private readonly bannerBg = new Graphics();
  private readonly bannerText: Text;
  private cachedBannerText = '';
  private activeBannerMessage: string | null = null;
  private bannerExpiresAtSimTime = 0;

  // 5. Channel Watermark (Aspect-Safe Placement)
  private branding: BrandingConfig = { ...DEFAULT_BRANDING_CONFIG };
  private readonly watermarkRoot = new Container();
  private readonly watermarkBg = new Graphics();
  private readonly watermarkDot = new Graphics();
  private readonly watermarkLabel: Text;
  private watermarkPillW = 160;
  private watermarkPillH = 34;
  private lastWatermarkDrawKey = '';

  // 6. Winner Showcase Overlay + Custom End-Card (Center)
  private readonly winnerRoot = new Container();
  private readonly winnerBg = new Graphics();
  private readonly winnerEmblem = new Graphics();
  private readonly winnerHeading: Text;
  private readonly winnerNameText: Text;
  private readonly winnerMetaText: Text;
  private readonly endCardRoot = new Container();
  private readonly endCardDivider = new Graphics();
  private readonly endCardBadgeBg = new Graphics();
  private readonly endCardBadgeGlow = new Graphics();
  private readonly endCardBadgeDot = new Graphics();
  private readonly endCardHandleText: Text;
  private readonly endCardCtaText: Text;
  private cachedWinnerKey = '';
  private winnerOutroFrames = 0;

  constructor() {
    // ---- Tracking Reticle ----
    this.reticleTagText = new Text({
      text: '',
      style: {
        fontFamily: 'JetBrains Mono, monospace',
        fontSize: 15,
        fontWeight: '600',
        fill: THEME.cyan,
      },
    });
    this.reticleRoot.addChild(this.reticleG, this.reticleTagBg, this.reticleTagText);
    this.reticleRoot.visible = false;

    // ---- Live Survivors Card ----
    this.survivorsTitle = new Text({
      text: 'LIVE SURVIVORS:',
      style: {
        fontFamily: 'Space Grotesk, Inter, sans-serif',
        fontSize: 14,
        fontWeight: '700',
        letterSpacing: 1.2,
        fill: THEME.textSecondary,
      },
    });
    this.aliveFooter = new Text({
      text: 'ALIVE: 0 / 0',
      style: {
        fontFamily: 'JetBrains Mono, monospace',
        fontSize: 15,
        fontWeight: '600',
        fill: THEME.lime,
      },
    });
    this.survivorsRoot.addChild(this.survivorsBg, this.survivorsTitle, this.aliveFooter);

    for (let i = 0; i < 3; i++) {
      const dot = new Graphics();
      const label = new Text({
        text: '',
        style: {
          fontFamily: 'JetBrains Mono, monospace',
          fontSize: 14,
          fontWeight: '500',
          fill: THEME.textPrimary,
        },
      });
      this.survivorsRoot.addChild(dot, label);
      this.topRows.push({ dot, label, cachedText: '', cachedColor: -1 });
    }

    // ---- Kill Feed Stack + ELIMINATED Pill ----
    this.elimPillText = new Text({
      text: 'ELIMINATED: 0/0',
      style: {
        fontFamily: 'JetBrains Mono, monospace',
        fontSize: 13,
        fontWeight: '600',
        fill: THEME.crimson,
      },
    });
    this.killFeedRoot.addChild(this.elimPillBg, this.elimPillText);

    for (let i = 0; i < MAX_KILL_ROWS; i++) {
      const root = new Container();
      const bg = new Graphics();
      const dot = new Graphics();
      const label = new Text({
        text: '',
        style: {
          fontFamily: 'JetBrains Mono, monospace',
          fontSize: 12,
          fontWeight: '500',
          fill: THEME.textPrimary,
        },
      });
      root.addChild(bg, dot, label);
      root.visible = false;
      this.killFeedRoot.addChild(root);
      this.killRows.push({ root, bg, dot, label, cachedText: '' });
    }

    // ---- Level Hazard Banner ----
    this.bannerText = new Text({
      text: '',
      style: {
        fontFamily: 'Space Grotesk, Inter, sans-serif',
        fontSize: 20,
        fontWeight: '700',
        letterSpacing: 1.5,
        fill: THEME.textPrimary,
      },
    });
    this.bannerText.anchor.set(0.5);
    this.bannerRoot.addChild(this.bannerBg, this.bannerText);
    this.bannerRoot.visible = false;

    // ---- Channel Watermark ----
    this.watermarkLabel = new Text({
      text: DEFAULT_BRANDING_CONFIG.watermarkText,
      style: {
        fontFamily: 'JetBrains Mono, monospace',
        fontSize: 15,
        fontWeight: '700',
        letterSpacing: 0.8,
        fill: THEME.textPrimary,
      },
    });
    this.watermarkRoot.addChild(this.watermarkBg, this.watermarkDot, this.watermarkLabel);
    this.watermarkRoot.visible = DEFAULT_BRANDING_CONFIG.watermarkEnabled;
    this.watermarkRoot.alpha = DEFAULT_BRANDING_CONFIG.watermarkOpacity;

    // ---- Winner Showcase Overlay + Custom End-Card ----
    this.winnerHeading = new Text({
      text: 'WINNER FOUND',
      style: {
        fontFamily: 'Space Grotesk, Inter, sans-serif',
        fontSize: 22,
        fontWeight: '700',
        letterSpacing: 2.4,
        fill: THEME.cyan,
      },
    });
    this.winnerHeading.anchor.set(0.5);

    this.winnerNameText = new Text({
      text: '',
      style: {
        fontFamily: 'Space Grotesk, Inter, sans-serif',
        fontSize: 38,
        fontWeight: '700',
        fill: THEME.textPrimary,
      },
    });
    this.winnerNameText.anchor.set(0.5);

    this.winnerMetaText = new Text({
      text: '',
      style: {
        fontFamily: 'JetBrains Mono, monospace',
        fontSize: 18,
        fontWeight: '500',
        fill: THEME.textSecondary,
      },
    });
    this.winnerMetaText.anchor.set(0.5);

    this.endCardHandleText = new Text({
      text: DEFAULT_BRANDING_CONFIG.watermarkText,
      style: {
        fontFamily: 'JetBrains Mono, monospace',
        fontSize: 16,
        fontWeight: '700',
        letterSpacing: 0.8,
        fill: THEME.cyan,
      },
    });
    this.endCardHandleText.anchor.set(0, 0.5);

    this.endCardCtaText = new Text({
      text: DEFAULT_BRANDING_CONFIG.endCardCta,
      style: {
        fontFamily: 'Space Grotesk, Inter, sans-serif',
        fontSize: 15,
        fontWeight: '700',
        letterSpacing: 1.1,
        fill: THEME.textPrimary,
        align: 'center',
        wordWrap: true,
        wordWrapWidth: 536,
        lineHeight: 22,
      },
    });
    this.endCardCtaText.anchor.set(0.5, 0);

    this.endCardRoot.addChild(
      this.endCardDivider,
      this.endCardBadgeBg,
      this.endCardBadgeGlow,
      this.endCardBadgeDot,
      this.endCardHandleText,
      this.endCardCtaText,
    );
    this.endCardRoot.visible = false;

    this.winnerRoot.addChild(
      this.winnerBg,
      this.winnerEmblem,
      this.winnerHeading,
      this.winnerNameText,
      this.winnerMetaText,
      this.endCardRoot,
    );
    this.winnerRoot.visible = false;

    this.container.addChild(
      this.reticleRoot,
      this.survivorsRoot,
      this.killFeedRoot,
      this.bannerRoot,
      this.watermarkRoot,
      this.winnerRoot,
    );
    this.resize(1920, 1080);
  }

  /** Updates Channel Watermark and Winner End-Card config (applies trimmed display fallback). */
  setBranding(branding: BrandingConfig): void {
    this.branding = sanitizeBrandingConfig(branding);
  }

  reset(): void {
    this.killFeedEntries.length = 0;
    this.activeBannerMessage = null;
    this.bannerExpiresAtSimTime = 0;
    this.bannerRoot.visible = false;
    this.winnerRoot.visible = false;
    this.endCardRoot.visible = false;
    this.cachedWinnerKey = '';
    this.winnerOutroFrames = 0;
    for (const row of this.killRows) row.root.visible = false;
  }

  pushElimination(name: string, colorHex: number, reason: string, simTime: number): void {
    const cause =
      reason === 'Lava'
        ? 'fell into Lava!'
        : reason === 'blackHole'
          ? 'lost to Black Hole!'
          : reason === 'crushed'
            ? 'crushed by Hydraulic Press!'
            : reason === 'laser'
              ? 'vaporized by Laser Sweeper!'
              : reason === 'sawblade'
                ? 'shredded by Circular Saw!'
                : reason === 'closingWallSpiked'
                  ? 'impaled by Closing Walls!'
                  : reason === 'closingWall'
                    ? 'crushed by Closing Walls!'
                    : 'crushed by Gate!';
    this.killFeedEntries.unshift({
      text: `${name} ${cause}`,
      colorHex,
      createdAtSimTime: simTime,
    });
    if (this.killFeedEntries.length > MAX_KILL_ROWS) {
      this.killFeedEntries.length = MAX_KILL_ROWS;
    }
  }

  pushStageBanner(label: string, simTime: number): void {
    this.activeBannerMessage = label;
    this.bannerExpiresAtSimTime = simTime + 4.5;
  }

  resize(width: number, height: number): void {
    this.width = width;
    this.height = height;
    this.isPortrait = height > width;
    this.scale = this.isPortrait ? width / 1080 : width / 1920;

    const s = this.scale;
    const marginX = 28 * s;
    const topSafe = this.isPortrait ? 140 * s : 28 * s;
    // Polish Fix #2: widened card fits full creature names + elimination causes with zero ellipsis truncation.
    const cardW = (this.isPortrait ? 344 : 336) * s;
    const cardH = 152 * s;

    // Position Live Survivors card top-right within safe margins
    this.survivorsRoot.position.set(width - cardW - marginX, topSafe);
    this.survivorsBg
      .clear()
      .roundRect(0, 0, cardW, cardH, 10 * s)
      .fill({ color: THEME.hudFill, alpha: 0.84 })
      .stroke({ width: 1.5 * s, color: THEME.cyan, alpha: 0.4 });

    this.survivorsTitle.style.fontSize = Math.round(13 * s);
    this.survivorsTitle.position.set(14 * s, 12 * s);

    for (let i = 0; i < this.topRows.length; i++) {
      const row = this.topRows[i] as TopRowNodes;
      const ry = (42 + i * 26) * s;
      row.dot.position.set(20 * s, ry + 8 * s);
      row.label.style.fontSize = Math.round(14 * s);
      row.label.position.set(34 * s, ry);
    }

    this.aliveFooter.style.fontSize = Math.round(14 * s);
    this.aliveFooter.position.set(14 * s, cardH - 28 * s);

    // Position Kill Feed stack directly below Live Survivors
    const kfY = topSafe + cardH + 10 * s;
    this.killFeedRoot.position.set(width - cardW - marginX, kfY);

    const pillH = 30 * s;
    this.elimPillBg
      .clear()
      .roundRect(0, 0, cardW, pillH, 8 * s)
      .fill({ color: THEME.hudFill, alpha: 0.84 })
      .stroke({ width: 1.5 * s, color: THEME.crimson, alpha: 0.65 });
    this.elimPillText.style.fontSize = Math.round(13 * s);
    this.elimPillText.position.set(14 * s, 7 * s);

    const rowH = 28 * s;
    for (let i = 0; i < this.killRows.length; i++) {
      const kr = this.killRows[i] as KillRowNodes;
      kr.root.position.set(0, pillH + 6 * s + i * (rowH + 5 * s));
      kr.bg
        .clear()
        .roundRect(0, 0, cardW, rowH, 6 * s)
        .fill({ color: THEME.hudFill, alpha: 0.8 })
        .stroke({ width: 1 * s, color: 0x94a3b8, alpha: 0.25 });
      kr.dot.position.set(14 * s, rowH * 0.5);
      kr.label.style.fontSize = Math.round(11.5 * s);
      kr.label.position.set(26 * s, 7 * s);
    }

    // Position Level Hazard Banner bottom-center above safe margin
    const bannerY = this.isPortrait ? height - 340 * s : height - 56 * s;
    this.bannerRoot.position.set(width * 0.5, bannerY);
    this.bannerText.style.fontSize = Math.round(19 * s);
    this.redrawBannerBg();

    // Position Winner Showcase Overlay centered (card geometry redraws dynamically via layoutWinnerCard)
    this.winnerRoot.position.set(width * 0.5, height * 0.46);
    this.cachedWinnerKey = '';
    this.lastWatermarkDrawKey = '';
    this.layoutWinnerCard();

    // Tracking Reticle font size (reset cache so pill geometry rebuilds for new viewport scale)
    this.reticleTagText.style.fontSize = Math.round(14 * s);
    this.cachedReticleText = '';
  }

  sync(
    view: SimulationView,
    worldTransform: HudWorldTransform,
    alpha: number,
    fx: HudFxFlags,
  ): void {
    const ranking = view.getRanking();
    this.syncTrackingReticle(view, ranking, worldTransform, alpha, fx.showRanksAndNames);
    this.syncLiveSurvivors(view, ranking);
    this.syncKillFeed(view, fx.killFeedOverlay);
    this.syncHazardBanner(view);
    this.syncWatermark();
    this.syncWinnerOverlay(view);
  }

  private syncTrackingReticle(
    view: SimulationView,
    ranking: readonly number[],
    worldTransform: HudWorldTransform,
    alpha: number,
    enabled: boolean,
  ): void {
    if (!enabled || ranking.length === 0 || view.winner !== null) {
      this.reticleRoot.visible = false;
      return;
    }

    const leaderId = ranking[0];
    const leader = leaderId === undefined ? undefined : view.entities[leaderId];
    if (!leader?.alive) {
      this.reticleRoot.visible = false;
      return;
    }

    // Guardrail #2: interpolate world position by `alpha` and project via active `worldContainer` transform
    // so the reticle locks 1:1 onto #1 across AutoDirector (with shake) AND Free Explore pan/zoom.
    const lx = (leader.prevX + (leader.x - leader.prevX) * alpha) * PPM;
    const ly = (leader.prevY + (leader.y - leader.prevY) * alpha) * PPM;
    const activeScale = worldTransform.scale;
    const rx = lx * activeScale + worldTransform.offsetX;
    const ry = ly * activeScale + worldTransform.offsetY;

    const s = this.scale;
    const boxHalf = Math.max(22 * s, leader.radius * PPM * activeScale + 10 * s);
    const corner = Math.max(8 * s, boxHalf * 0.36);

    // Hide cleanly when the #1 orb is panned completely outside the visible canvas bounds
    if (
      rx < -boxHalf ||
      rx > this.width + boxHalf ||
      ry < -boxHalf ||
      ry > this.height + boxHalf
    ) {
      this.reticleRoot.visible = false;
      return;
    }

    this.reticleRoot.visible = true;
    this.reticleRoot.position.set(rx, ry);

    const g = this.reticleG.clear();
    const stroke = { width: 2.5 * s, color: THEME.cyan, alpha: 0.95 };
    // Four corner brackets
    g.moveTo(-boxHalf, -boxHalf + corner).lineTo(-boxHalf, -boxHalf).lineTo(-boxHalf + corner, -boxHalf).stroke(stroke);
    g.moveTo(boxHalf - corner, -boxHalf).lineTo(boxHalf, -boxHalf).lineTo(boxHalf, -boxHalf + corner).stroke(stroke);
    g.moveTo(-boxHalf, boxHalf - corner).lineTo(-boxHalf, boxHalf).lineTo(-boxHalf + corner, boxHalf).stroke(stroke);
    g.moveTo(boxHalf - corner, boxHalf).lineTo(boxHalf, boxHalf).lineTo(boxHalf, boxHalf - corner).stroke(stroke);

    const spd = Math.round(leader.speed);
    const padX = 8 * s;
    const padY = 4 * s;
    const nextTag = `TRACKING: #1 ${leader.name.toUpperCase()} (SPD: ${spd}m/s)`;
    if (nextTag !== this.cachedReticleText) {
      this.cachedReticleText = nextTag;
      this.reticleTagText.text = nextTag;
      const tw = this.reticleTagText.width + padX * 2;
      const th = this.reticleTagText.height + padY * 2;
      this.reticlePillW = tw;
      this.reticlePillH = th;
      this.reticleTagBg
        .clear()
        .roundRect(0, 0, tw, th, 4 * s)
        .fill({ color: THEME.hudFill, alpha: 0.86 })
        .stroke({ width: 1 * s, color: THEME.cyan, alpha: 0.65 });
    }

    // Clamp pill X strictly inside [marginX, width - marginX - pillWidth] and flip below reticle near topSafe
    const marginX = 28 * s;
    const topSafe = this.isPortrait ? 140 * s : 28 * s;
    const tw = this.reticlePillW;
    const th = this.reticlePillH;
    const maxPillX = Math.max(marginX, this.width - marginX - tw);
    const screenPillX = clamp(rx - tw * 0.5, marginX, maxPillX);
    const aboveScreenY = ry - boxHalf - th - 6 * s;
    const belowScreenY = ry + boxHalf + 6 * s;
    const screenPillY = aboveScreenY < topSafe ? belowScreenY : aboveScreenY;

    const localPillX = screenPillX - rx;
    const localPillY = screenPillY - ry;
    this.reticleTagBg.position.set(localPillX, localPillY);
    this.reticleTagText.position.set(localPillX + padX, localPillY + padY);
  }

  private syncLiveSurvivors(view: SimulationView, ranking: readonly number[]): void {
    const s = this.scale;
    for (let i = 0; i < 3; i++) {
      const row = this.topRows[i] as TopRowNodes;
      const id = ranking[i];
      const entity = id === undefined ? undefined : view.entities[id];
      if (!entity?.alive) {
        if (row.cachedText !== '') {
          row.cachedText = '';
          row.label.text = '';
          row.dot.clear();
          row.cachedColor = -1;
        }
        continue;
      }
      const nextText = `#${i + 1} ${entity.name}`;
      if (nextText !== row.cachedText) {
        row.cachedText = nextText;
        row.label.text = nextText;
      }
      if (entity.colorHex !== row.cachedColor) {
        row.cachedColor = entity.colorHex;
        row.dot.clear().circle(0, 0, 5 * s).fill(entity.colorHex);
      }
    }

    const total = view.entities.length;
    const footer = `ALIVE: ${view.aliveCount} / ${total}`;
    if (footer !== this.cachedAliveFooter) {
      this.cachedAliveFooter = footer;
      this.aliveFooter.text = footer;
    }
  }

  private syncKillFeed(view: SimulationView, enabled: boolean): void {
    this.killFeedRoot.visible = enabled;
    if (!enabled) return;

    const total = view.entities.length;
    const eliminated = total - view.aliveCount;
    const elimStr = `ELIMINATED: ${eliminated}/${total}`;
    if (elimStr !== this.cachedElimText) {
      this.cachedElimText = elimStr;
      this.elimPillText.text = elimStr;
    }

    const maxVisible = this.isPortrait ? 2 : MAX_KILL_ROWS;
    const s = this.scale;
    for (let i = 0; i < MAX_KILL_ROWS; i++) {
      const row = this.killRows[i] as KillRowNodes;
      const entry = i < maxVisible ? this.killFeedEntries[i] : undefined;
      if (!entry) {
        row.root.visible = false;
        continue;
      }
      const age = view.simTime - entry.createdAtSimTime;
      if (age > 6) {
        row.root.visible = false;
        continue;
      }
      row.root.visible = true;
      row.root.alpha = age > 4.5 ? Math.max(0, 1 - (age - 4.5) / 1.5) : 1;
      if (entry.text !== row.cachedText) {
        row.cachedText = entry.text;
        row.label.text = entry.text;
        row.dot.clear().circle(0, 0, 4 * s).fill(entry.colorHex);
      }
    }
  }

  private syncHazardBanner(view: SimulationView): void {
    const persistentHazard = view.hazards.bannerText;
    const timedMessage =
      this.activeBannerMessage && view.simTime <= this.bannerExpiresAtSimTime
        ? this.activeBannerMessage
        : null;

    // Guardrail #4: derive live/scrub banner cleanly from active Gravity Flip/Shift phase (1:1 parity)
    let gravityFlipBanner: string | null = null;
    const gf = view.hazards.gravityFlip;
    if (gf?.active) {
      if (gf.phase === 'flipped') {
        gravityFlipBanner =
          gf.effectiveGravityX < -0.5
            ? 'GRAVITY SHIFT: LEFT'
            : gf.effectiveGravityX > 0.5
              ? 'GRAVITY SHIFT: RIGHT'
              : 'ANTI-GRAVITY ACTIVE';
      } else if (gf.phase === 'warning') {
        const secs = Math.max(1, Math.ceil(gf.countdownSec));
        gravityFlipBanner = `GRAVITY FLIP IN ${secs}s`;
      }
    }

    let laserBanner: string | null = null;
    const ls = view.hazards.laserSweeper;
    if (ls?.active) {
      if (ls.phase === 'firing') {
        laserBanner = 'LASER SWEEP ACTIVE';
      } else if (ls.phase === 'charging') {
        laserBanner = 'LASER SWEEPER CHARGING';
      }
    }

    const isGravityTimed =
      timedMessage !== null &&
      (timedMessage.startsWith('GRAVITY ') || timedMessage === 'ANTI-GRAVITY ACTIVE');
    const msg =
      (isGravityTimed && gravityFlipBanner ? gravityFlipBanner : timedMessage) ??
      gravityFlipBanner ??
      laserBanner ??
      (view.hazards.lavaStage >= 3 ? persistentHazard : null);

    if (!msg || view.winner !== null) {
      this.bannerRoot.visible = false;
      return;
    }

    this.bannerRoot.visible = true;
    if (msg !== this.cachedBannerText) {
      this.cachedBannerText = msg;
      this.bannerText.text = msg;
      this.redrawBannerBg();
    }
  }

  private redrawBannerBg(): void {
    const s = this.scale;
    const bw = Math.max(360 * s, this.bannerText.width + 48 * s);
    const bh = 44 * s;
    const accent = this.cachedBannerText.includes('BLACK HOLE')
      ? THEME.violet
      : this.cachedBannerText.includes('LASER') || this.cachedBannerText.includes('CLOSING WALLS')
        ? THEME.crimson
        : this.cachedBannerText.includes('GRAVITY FLIP')
          ? THEME.amber
          : this.cachedBannerText.includes('ANTI-GRAVITY') ||
              this.cachedBannerText.includes('GRAVITY SHIFT') ||
              this.cachedBannerText.includes('GRAVITY RESTORED')
            ? THEME.cyan
            : THEME.lava;
    this.bannerBg
      .clear()
      .roundRect(-bw * 0.5, -bh * 0.5, bw, bh, 10 * s)
      .fill({ color: THEME.hudFill, alpha: 0.9 })
      .stroke({ width: 2 * s, color: accent, alpha: 0.92 });
  }

  private syncWatermark(): void {
    if (!this.branding.watermarkEnabled) {
      this.watermarkRoot.visible = false;
      return;
    }

    const s = this.scale;
    const drawKey = `${this.width}x${this.height}|${this.branding.watermarkText}`;
    if (drawKey !== this.lastWatermarkDrawKey) {
      this.lastWatermarkDrawKey = drawKey;
      this.watermarkLabel.style.fontSize = Math.round(15 * s);
      this.watermarkLabel.text = this.branding.watermarkText;
      const padLeft = 28 * s;
      const padRight = 14 * s;
      const pillH = 34 * s;
      const pillW = Math.max(132 * s, this.watermarkLabel.width + padLeft + padRight);
      this.watermarkPillW = pillW;
      this.watermarkPillH = pillH;

      this.watermarkBg
        .clear()
        .roundRect(0, 0, pillW, pillH, 8 * s)
        .fill({ color: THEME.hudFill, alpha: 0.84 })
        .stroke({ width: 1.5 * s, color: THEME.cyan, alpha: 0.55 });
      this.watermarkDot.clear().circle(0, 0, 4.5 * s).fill(THEME.cyan);
      this.watermarkDot.position.set(14 * s, pillH * 0.5);
      this.watermarkLabel.position.set(padLeft, (pillH - this.watermarkLabel.height) * 0.5);
    }

    const marginX = 28 * s;
    const topSafe = this.isPortrait ? 140 * s : 28 * s;
    const bottomSafe = this.isPortrait ? 320 * s : 28 * s;
    let wx = marginX;
    let wy = topSafe;

    if (this.branding.watermarkPosition === 'bottom-left') {
      wx = marginX;
      wy = this.height - bottomSafe - this.watermarkPillH;
    } else if (this.branding.watermarkPosition === 'bottom-center') {
      wx = this.width * 0.5 - this.watermarkPillW * 0.5;
      if (this.bannerRoot.visible) {
        // Collision avoidance: shift cleanly above active Level Hazard Banner
        const bannerY = this.isPortrait ? this.height - 340 * s : this.height - 56 * s;
        wy = bannerY - 22 * s - this.watermarkPillH - 10 * s;
      } else {
        wy = this.height - bottomSafe - this.watermarkPillH;
      }
    }

    this.watermarkRoot.visible = true;
    this.watermarkRoot.alpha = this.branding.watermarkOpacity;
    this.watermarkRoot.position.set(wx, wy);
  }

  private layoutWinnerCard(): void {
    const s = this.scale;
    if (!this.branding.endCardEnabled) {
      this.endCardRoot.visible = false;
      const winW = (this.isPortrait ? 640 : 560) * s;
      const winH = 260 * s;
      this.winnerBg
        .clear()
        .roundRect(-winW * 0.5, -winH * 0.5, winW, winH, 16 * s)
        .fill({ color: THEME.hudFill, alpha: 0.92 })
        .stroke({ width: 2.5 * s, color: THEME.cyan, alpha: 0.85 });
      this.winnerEmblem.position.set(0, -64 * s);
      this.winnerHeading.style.fontSize = Math.round(20 * s);
      this.winnerHeading.position.set(0, -14 * s);
      this.winnerNameText.style.fontSize = Math.round(36 * s);
      this.winnerNameText.position.set(0, 32 * s);
      this.winnerMetaText.style.fontSize = Math.round(17 * s);
      this.winnerMetaText.position.set(0, 84 * s);
      return;
    }

    this.endCardRoot.visible = true;
    const winW = (this.isPortrait ? 680 : 600) * s;

    // Guardrail #3: wrap long custom CTAs cleanly within inner card width for 16:9 and 9:16
    this.endCardCtaText.style.fontSize = Math.round(15 * s);
    this.endCardCtaText.style.lineHeight = Math.round(22 * s);
    this.endCardCtaText.style.wordWrap = true;
    this.endCardCtaText.style.wordWrapWidth = Math.max(200, Math.round(winW - 64 * s));
    this.endCardCtaText.style.align = 'center';
    this.endCardCtaText.text = this.branding.endCardCta;

    const ctaHeight = Math.max(22 * s, this.endCardCtaText.height);
    const winH = Math.max(368 * s, 304 * s + ctaHeight + 28 * s);
    const topY = -winH * 0.5;

    this.winnerBg
      .clear()
      .roundRect(-winW * 0.5, topY, winW, winH, 16 * s)
      .fill({ color: THEME.hudFill, alpha: 0.94 })
      .stroke({ width: 2.5 * s, color: THEME.cyan, alpha: 0.88 });

    this.winnerEmblem.position.set(0, topY + 62 * s);
    this.winnerHeading.style.fontSize = Math.round(20 * s);
    this.winnerHeading.position.set(0, topY + 112 * s);
    this.winnerNameText.style.fontSize = Math.round(36 * s);
    this.winnerNameText.position.set(0, topY + 156 * s);
    this.winnerMetaText.style.fontSize = Math.round(17 * s);
    this.winnerMetaText.position.set(0, topY + 202 * s);

    const divY = topY + 230 * s;
    this.endCardDivider
      .clear()
      .moveTo(-winW * 0.5 + 32 * s, divY)
      .lineTo(winW * 0.5 - 32 * s, divY)
      .stroke({ width: 1.5 * s, color: THEME.cyan, alpha: 0.3 });

    this.endCardHandleText.style.fontSize = Math.round(16 * s);
    this.endCardHandleText.text = this.branding.watermarkText;
    const badgeY = topY + 266 * s;
    const badgeH = 34 * s;
    const dotPad = 28 * s;
    const rightPad = 16 * s;
    const badgeW = Math.min(
      winW - 64 * s,
      Math.max(152 * s, this.endCardHandleText.width + dotPad + rightPad),
    );
    const bx = -badgeW * 0.5;
    const by = badgeY - badgeH * 0.5;

    this.endCardBadgeBg
      .clear()
      .roundRect(bx, by, badgeW, badgeH, 17 * s)
      .fill({ color: 0x0f172a, alpha: 0.95 })
      .stroke({ width: 1.5 * s, color: THEME.cyan, alpha: 0.55 });
    this.endCardBadgeGlow
      .clear()
      .roundRect(bx - 1 * s, by - 1 * s, badgeW + 2 * s, badgeH + 2 * s, 18 * s)
      .stroke({ width: 2.5 * s, color: THEME.cyan, alpha: 0.92 });
    this.endCardBadgeDot.clear().circle(0, 0, 4.5 * s).fill(THEME.cyan);
    this.endCardBadgeDot.position.set(bx + 15 * s, badgeY);
    this.endCardHandleText.position.set(bx + dotPad, badgeY);

    this.endCardCtaText.position.set(0, topY + 298 * s);
  }

  private syncWinnerOverlay(view: SimulationView): void {
    const w = view.winner;
    if (!w) {
      this.winnerRoot.visible = false;
      this.winnerOutroFrames = 0;
      return;
    }

    this.winnerRoot.visible = true;
    this.winnerOutroFrames += 1;

    // Guardrail #4: include End-Card toggle, handle, CTA, and canvas size so live edits redraw immediately
    const key = `${w.id}|${w.seed}|${w.timeSec.toFixed(2)}|${this.width}x${this.height}|${this.branding.endCardEnabled ? 1 : 0}|${this.branding.watermarkText}|${this.branding.endCardCta}`;
    if (key !== this.cachedWinnerKey) {
      this.cachedWinnerKey = key;
      const s = this.scale;
      this.winnerEmblem
        .clear()
        .circle(0, 0, 30 * s)
        .fill({ color: w.colorHex, alpha: 0.25 })
        .circle(0, 0, 20 * s)
        .fill(w.colorHex)
        .stroke({ width: 3 * s, color: 0xffffff, alpha: 0.9 });
      this.winnerNameText.text = w.name;
      this.winnerMetaText.text = `Time: ${formatClock(w.timeSec)}  •  Seed #${w.seed}-RNG`;
      this.layoutWinnerCard();
    }

    // Deterministic frame-counter fade-in (24 frames) & subtle badge glow pulse (never Date.now())
    if (this.branding.endCardEnabled) {
      const fadeAlpha = Math.min(1, this.winnerOutroFrames / 24);
      const pulse = 0.55 + 0.45 * Math.sin(this.winnerOutroFrames * 0.15);
      this.endCardRoot.alpha = fadeAlpha;
      this.endCardBadgeGlow.alpha = pulse;
    }
  }

  destroy(): void {
    this.container.destroy({ children: true });
  }
}
