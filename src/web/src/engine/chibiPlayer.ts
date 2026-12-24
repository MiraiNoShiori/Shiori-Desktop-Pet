import type { ChibiAction, ChibiTelemetry, DragTelemetry, HitResult } from "../bridge/hostBridge";

const SPRITE_NAMES = ["idle", "walk", "run", "happy", "sit", "drag", "sleep", "climb"] as const;
type SpriteKey = (typeof SPRITE_NAMES)[number];

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * 60FPS Q-version Chibi Shiori Canvas renderer with procedural Squash & Stretch,
 * contact ground shadow, drag pendulum physics, sleepy floating Zzz, and crisp pixel hit-testing.
 */
export class ChibiPlayer {
  readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly sprites = new Map<SpriteKey, HTMLImageElement>();
  private readonly alphaMaps = new Map<SpriteKey, { w: number; h: number; data: Uint8ClampedArray }>();
  private loadedCount = 0;
  private loadingPromise: Promise<boolean> | null = null;

  private state: ChibiTelemetry = {
    action: "idle",
    facing: -1,
    vx: 0,
    vy: 0,
    onGround: true,
    wallSide: "",
    landingImpact: 0,
  };

  // Procedural spring animation state
  private squash = 0;
  private squashVel = 0;
  private dragSwing = 0;
  private dragSwingVel = 0;
  private dragVx = 0;
  private dragActive = false;
  private happyBoostUntil = 0;
  private lastDrawBox = { x: 0, y: 0, w: 0, h: 0, sprite: "idle" as SpriteKey, flipX: false };

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("2D context unavailable for ChibiPlayer");
    this.ctx = ctx;
  }

  isLoaded(): boolean {
    return this.loadedCount >= SPRITE_NAMES.length;
  }

  ensureLoaded(): Promise<boolean> {
    if (this.loadingPromise) return this.loadingPromise;
    this.loadingPromise = Promise.all(
      SPRITE_NAMES.map(
        (key) =>
          new Promise<void>((resolve) => {
            const img = new Image();
            img.decoding = "async";
            img.onload = () => {
              this.sprites.set(key, img);
              this.buildAlphaMap(key, img);
              this.loadedCount++;
              resolve();
            };
            img.onerror = () => resolve();
            img.src = `/chibi/${key}.webp`;
          }),
      ),
    ).then(() => this.loadedCount > 0);
    return this.loadingPromise;
  }

  private buildAlphaMap(key: SpriteKey, img: HTMLImageElement): void {
    const sampleSize = 96;
    const off = document.createElement("canvas");
    off.width = sampleSize;
    off.height = sampleSize;
    const octx = off.getContext("2d", { willReadFrequently: true });
    if (!octx) return;
    octx.drawImage(img, 0, 0, sampleSize, sampleSize);
    const data = octx.getImageData(0, 0, sampleSize, sampleSize).data;
    this.alphaMaps.set(key, { w: sampleSize, h: sampleSize, data });
  }

  applyTelemetry(next: ChibiTelemetry): void {
    if (next.landingImpact > 0.05) {
      // Trigger lively landing squash impulse!
      this.squashVel += next.landingImpact * 3.8;
    }
    this.state = { ...next };
  }

  onDragTelemetry(d: DragTelemetry): void {
    this.dragActive = d.active;
    this.dragVx = d.active ? clamp(d.vx, -2000, 2000) : 0;
  }

  triggerLocalHappy(nowMs: number): void {
    this.happyBoostUntil = nowMs + 1150;
    this.squashVel -= 2.4;
  }

  getAction(): ChibiAction {
    return this.state.action;
  }

  hitTest(lx: number, ly: number): HitResult {
    const b = this.lastDrawBox;
    if (b.w <= 1 || b.h <= 1) return { opaque: false, zone: "none" };
    if (lx < b.x || lx > b.x + b.w || ly < b.y || ly > b.y + b.h) {
      return { opaque: false, zone: "none" };
    }
    let u = (lx - b.x) / b.w;
    const v = (ly - b.y) / b.h;
    if (b.flipX) u = 1 - u;

    const map = this.alphaMaps.get(b.sprite);
    if (map) {
      const px = clamp(Math.floor(u * map.w), 0, map.w - 1);
      const py = clamp(Math.floor(v * map.h), 0, map.h - 1);
      const alpha = map.data[(py * map.w + px) * 4 + 3];
      if (alpha < 24) {
        return { opaque: false, zone: "none" };
      }
    }

    const zone = v < 0.44 ? "head" : v < 0.62 ? "face" : "body";
    return { opaque: true, zone, partId: `chibi_${b.sprite}` };
  }

  private resolveSpriteKey(nowMs: number): SpriteKey {
    if (this.dragActive || this.state.action === "drag") return "drag";
    if (nowMs < this.happyBoostUntil || this.state.action === "happy") return "happy";
    switch (this.state.action) {
      case "walk":
        return "walk";
      case "run":
        return "run";
      case "jump":
        return "happy";
      case "fall":
        return "drag";
      case "sit":
        return "sit";
      case "sleep":
        return "sleep";
      case "climb":
        return "climb";
      default:
        return "idle";
    }
  }

  render(nowMs: number, dtSec: number): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cssW = this.canvas.clientWidth || 152;
    const cssH = this.canvas.clientHeight || 176;
    const targetW = Math.round(cssW * dpr);
    const targetH = Math.round(cssH * dpr);
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
    }

    const ctx = this.ctx;
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, cssW, cssH);

    // Step squash-and-stretch spring (omega=18, zeta=0.46)
    const dt = clamp(dtSec, 0.001, 0.05);
    const squashAcc = -324 * this.squash - 16.5 * this.squashVel;
    this.squashVel += squashAcc * dt;
    this.squash = clamp(this.squash + this.squashVel * dt, -0.22, 0.26);

    // Step drag pendulum spring
    const targetSwing = this.dragActive ? clamp(-this.dragVx * 0.00048, -0.34, 0.34) : 0;
    const swingAcc = 144 * (targetSwing - this.dragSwing) - 10.5 * this.dragSwingVel;
    this.dragSwingVel += swingAcc * dt;
    this.dragSwing = clamp(this.dragSwing + this.dragSwingVel * dt, -0.42, 0.42);

    const spriteKey = this.resolveSpriteKey(nowMs);
    const img = this.sprites.get(spriteKey) ?? this.sprites.get("idle");
    if (!img) {
      ctx.restore();
      return;
    }

    const t = nowMs * 0.001;
    const act = this.state.action;

    // Procedural animation modifiers (makes single crisp frames feel like Spine animation!)
    let sx = 1.0 + this.squash;
    let sy = 1.0 - this.squash;
    let rot = this.dragSwing;
    let bobY = 0;
    let bobX = 0;

    if (this.dragActive || act === "drag") {
      bobY = Math.sin(t * 9.5) * 2.2;
      rot += Math.sin(t * 6.2) * 0.055;
    } else if (act === "walk") {
      const cycle = t * 9.2;
      const bounce = Math.abs(Math.sin(cycle));
      bobY = -bounce * 5.2;
      rot += Math.sin(cycle) * 0.045 + 0.03 * this.state.facing;
      sx *= 1 + (0.5 - bounce) * 0.05;
      sy *= 1 - (0.5 - bounce) * 0.05;
    } else if (act === "run") {
      const cycle = t * 14.5;
      const bounce = Math.abs(Math.sin(cycle));
      bobY = -bounce * 8.5;
      rot += Math.sin(cycle) * 0.065 + 0.08 * this.state.facing;
      sx *= 1 + (0.5 - bounce) * 0.08;
      sy *= 1 - (0.5 - bounce) * 0.08;
    } else if (act === "jump" || act === "fall") {
      const stretch = clamp(-this.state.vy / 1900, -0.1, 0.14);
      sx *= 1 - stretch;
      sy *= 1 + stretch;
      rot += clamp(this.state.vx / 2600, -0.14, 0.14);
    } else if (act === "climb") {
      const climbPhase = t * 6.8;
      bobY = Math.sin(climbPhase) * 3.0;
      rot += Math.sin(climbPhase) * 0.04;
    } else if (act === "sleep") {
      const breath = Math.sin(t * 1.9);
      sx *= 1 + breath * 0.022;
      sy *= 1 - breath * 0.024;
    } else if (act === "happy" || nowMs < this.happyBoostUntil) {
      const hop = Math.abs(Math.sin(t * 10.5));
      bobY = -hop * 9.0;
      rot += Math.sin(t * 10.5) * 0.07;
      sx *= 1 + (0.5 - hop) * 0.08;
      sy *= 1 - (0.5 - hop) * 0.08;
    } else {
      // Gentle idle / sit breathing
      const breath = Math.sin(t * 2.7);
      sx *= 1 + breath * 0.014;
      sy *= 1 - breath * 0.016;
      rot += Math.sin(t * 1.35) * 0.012;
    }

    // Reserve clean headroom for speech bubble + compact bottom shadow
    const spriteSize = Math.min(cssW * 0.84, cssH * 0.65);
    const anchorX = cssW * 0.5 + bobX;
    const groundBaseY = cssH - 12;

    // Grounded soft contact shadow (enhances AIRI / desktop figurine depth)
    if (act !== "climb" && !this.dragActive) {
      const airLift = this.state.onGround ? Math.max(0, -bobY) : 28;
      const shadowScale = clamp(1 - airLift / 65, 0.45, 1.0);
      const shadowAlpha = (this.state.onGround ? 0.22 : 0.1) * shadowScale;
      ctx.save();
      ctx.fillStyle = `rgba(54, 42, 46, ${shadowAlpha.toFixed(3)})`;
      ctx.beginPath();
      ctx.ellipse(anchorX, groundBaseY + 2, spriteSize * 0.24 * shadowScale, 4.5 * shadowScale, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Determine horizontal flip:
    // Our sprites face RIGHT by default; flip when facing left (-1).
    // Exception: climb sprite faces right (gripping right wall), so flip when gripping left wall!
    let flipX = this.state.facing < 0;
    if (act === "climb") {
      flipX = this.state.wallSide === "left";
    } else if (act === "idle" || act === "sit" || act === "sleep" || act === "happy") {
      flipX = false;
    }

    // Draw sprite anchored at feet (for bottom-aligned poses) or top-center (for drag)
    const pivotY = this.dragActive ? groundBaseY - spriteSize * 0.78 : groundBaseY;
    const drawYOffset = this.dragActive ? -spriteSize * 0.18 : -spriteSize * 0.96;

    ctx.save();
    ctx.translate(anchorX, pivotY + bobY);
    ctx.rotate(rot);
    ctx.scale(flipX ? -sx : sx, sy);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, -spriteSize * 0.5, drawYOffset, spriteSize, spriteSize);
    ctx.restore();

    // Update bounding box for accurate pixel hit-test
    this.lastDrawBox = {
      x: anchorX - (spriteSize * Math.abs(sx)) * 0.5,
      y: pivotY + bobY + drawYOffset * sy,
      w: spriteSize * Math.abs(sx),
      h: spriteSize * sy,
      sprite: spriteKey,
      flipX,
    };

    // Draw delicate floating "z Z" glyphs while sleeping
    if (act === "sleep") {
      ctx.save();
      ctx.font = '600 11px "Segoe UI", system-ui, sans-serif';
      for (let i = 0; i < 2; i++) {
        const phase = (t * 0.55 + i * 0.5) % 1;
        const zx = anchorX + spriteSize * 0.22 + phase * 14 + Math.sin(phase * Math.PI * 2) * 3;
        const zy = groundBaseY - spriteSize * 0.68 - phase * 26;
        const alpha = Math.sin(phase * Math.PI) * 0.85;
        ctx.fillStyle = `rgba(184, 91, 112, ${alpha.toFixed(3)})`;
        ctx.fillText(i === 0 ? "z" : "Z", zx, zy);
      }
      ctx.restore();
    }

    ctx.restore();
  }
}
