type ParticleKind = "sakura" | "heart" | "sparkle" | "zzz" | "snow";

interface Particle {
  kind: ParticleKind;
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  rot: number;
  vrot: number;
  alpha: number;
  life: number;
  maxLife: number;
  swayPhase: number;
}

/**
 * Lightweight 2D particle overlay:
 * - Sakura petals & warm hearts on headpat / milestones
 * - Soft floating Zzz during Doze
 * - Gentle drifting snowflakes during Christmas Eve Mode
 * - Automatically dims & suspends during QuietCompanion
 */
export class ParticleOverlay {
  private readonly ctx: CanvasRenderingContext2D;
  private particles: Particle[] = [];
  private christmasSnow = false;
  private quietDimmed = false;
  private snowAccumulator = 0;
  private lastTickMs = 0;

  constructor(private readonly canvas: HTMLCanvasElement) {
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("2D context unavailable for ParticleOverlay");
    this.ctx = ctx;
  }

  setChristmasSnow(enabled: boolean): void {
    this.christmasSnow = enabled;
  }

  setQuietDimmed(dimmed: boolean): void {
    this.quietDimmed = dimmed;
    if (dimmed) {
      this.particles = [];
      this.clear();
    }
  }

  spawn(kind: "sakura" | "heart" | "sparkle" | "zzz", x?: number, y?: number, count = 1): void {
    if (this.quietDimmed) return;
    const w = this.canvas.clientWidth || 340;
    const h = this.canvas.clientHeight || 460;

    for (let i = 0; i < count; i++) {
      if (this.particles.length > 72) {
        this.particles.shift();
      }
      const ox = x ?? w * (0.36 + Math.random() * 0.28);
      const oy = y ?? h * (0.2 + Math.random() * 0.14);

      if (kind === "heart") {
        this.particles.push({
          kind,
          x: ox + (Math.random() - 0.5) * 34,
          y: oy + (Math.random() - 0.5) * 16,
          vx: (Math.random() - 0.5) * 18,
          vy: -(36 + Math.random() * 24),
          size: 8 + Math.random() * 5,
          rot: (Math.random() - 0.5) * 0.3,
          vrot: (Math.random() - 0.5) * 0.6,
          alpha: 0.95,
          life: 0,
          maxLife: 1.5 + Math.random() * 0.6,
          swayPhase: Math.random() * Math.PI * 2,
        });
      } else if (kind === "sakura") {
        this.particles.push({
          kind,
          x: ox + (Math.random() - 0.5) * 60,
          y: oy - 12 + (Math.random() - 0.5) * 20,
          vx: (Math.random() - 0.5) * 26,
          vy: 14 + Math.random() * 22,
          size: 6 + Math.random() * 4.5,
          rot: Math.random() * Math.PI * 2,
          vrot: (Math.random() - 0.5) * 2.8,
          alpha: 0.9,
          life: 0,
          maxLife: 2.3 + Math.random() * 1.1,
          swayPhase: Math.random() * Math.PI * 2,
        });
      } else if (kind === "sparkle") {
        this.particles.push({
          kind,
          x: ox + (Math.random() - 0.5) * 40,
          y: oy + (Math.random() - 0.5) * 26,
          vx: (Math.random() - 0.5) * 42,
          vy: -(20 + Math.random() * 34),
          size: 5 + Math.random() * 4,
          rot: Math.random() * Math.PI,
          vrot: 2.4,
          alpha: 0.95,
          life: 0,
          maxLife: 0.9 + Math.random() * 0.4,
          swayPhase: 0,
        });
      } else if (kind === "zzz") {
        this.particles.push({
          kind,
          x: w * 0.63 + (Math.random() - 0.5) * 14,
          y: h * 0.24,
          vx: 10 + Math.random() * 6,
          vy: -(20 + Math.random() * 8),
          size: 13 + Math.random() * 4,
          rot: -0.1,
          vrot: 0.12,
          alpha: 0.85,
          life: 0,
          maxLife: 2.6,
          swayPhase: Math.random() * Math.PI * 2,
        });
      }
    }
  }

  private clear(): void {
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  render(nowMs: number): void {
    const dpr = window.devicePixelRatio || 1;
    const cssW = Math.max(1, this.canvas.clientWidth);
    const cssH = Math.max(1, this.canvas.clientHeight);
    const targetW = Math.floor(cssW * dpr);
    const targetH = Math.floor(cssH * dpr);
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
    }

    if (this.quietDimmed) {
      this.clear();
      this.lastTickMs = nowMs;
      return;
    }

    const dtSec = this.lastTickMs === 0 ? 0.016 : Math.min(0.1, (nowMs - this.lastTickMs) / 1000);
    this.lastTickMs = nowMs;

    // Spawn drifting Christmas Eve snowflakes
    if (this.christmasSnow) {
      this.snowAccumulator += dtSec * 5.2;
      while (this.snowAccumulator >= 1) {
        this.snowAccumulator -= 1;
        if (this.particles.length < 72) {
          this.particles.push({
            kind: "snow",
            x: Math.random() * cssW,
            y: -8,
            vx: -8 + Math.random() * 16,
            vy: 24 + Math.random() * 26,
            size: 2.2 + Math.random() * 3.2,
            rot: 0,
            vrot: 0.6,
            alpha: 0.72 + Math.random() * 0.25,
            life: 0,
            maxLife: cssH / 26 + 1.5,
            swayPhase: Math.random() * Math.PI * 2,
          });
        }
      }
    }

    if (this.particles.length === 0) {
      this.clear();
      return;
    }

    const ctx = this.ctx;
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);

    const alive: Particle[] = [];
    for (const p of this.particles) {
      p.life += dtSec;
      if (p.life >= p.maxLife || p.y > cssH + 24) continue;

      const sway = Math.sin(p.life * 2.4 + p.swayPhase) * (p.kind === "snow" ? 12 : 18);
      p.x += (p.vx + sway * 0.45) * dtSec;
      p.y += p.vy * dtSec;
      p.rot += p.vrot * dtSec;

      const progress = p.life / p.maxLife;
      const fadeIn = Math.min(1, progress * 5);
      const fadeOut = Math.max(0, 1 - Math.max(0, (progress - 0.65) / 0.35));
      const a = p.alpha * fadeIn * fadeOut;

      ctx.save();
      ctx.globalAlpha = a;
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);

      if (p.kind === "sakura") {
        ctx.fillStyle = "#f5b8c5";
        ctx.beginPath();
        ctx.moveTo(0, -p.size);
        ctx.bezierCurveTo(p.size * 0.9, -p.size * 0.5, p.size * 0.7, p.size * 0.7, 0, p.size);
        ctx.bezierCurveTo(-p.size * 0.7, p.size * 0.7, -p.size * 0.9, -p.size * 0.5, 0, -p.size);
        ctx.fill();
      } else if (p.kind === "heart") {
        const s = p.size * 0.55;
        ctx.fillStyle = "#e5788f";
        ctx.beginPath();
        ctx.moveTo(0, s * 1.15);
        ctx.bezierCurveTo(s * 1.5, s * 0.2, s * 1.4, -s * 1.1, 0, -s * 0.3);
        ctx.bezierCurveTo(-s * 1.4, -s * 1.1, -s * 1.5, s * 0.2, 0, s * 1.15);
        ctx.fill();
      } else if (p.kind === "sparkle") {
        const s = p.size;
        ctx.fillStyle = "#e7b971";
        ctx.beginPath();
        ctx.moveTo(0, -s);
        ctx.quadraticCurveTo(s * 0.2, -s * 0.2, s, 0);
        ctx.quadraticCurveTo(s * 0.2, s * 0.2, 0, s);
        ctx.quadraticCurveTo(-s * 0.2, s * 0.2, -s, 0);
        ctx.quadraticCurveTo(-s * 0.2, -s * 0.2, 0, -s);
        ctx.fill();
      } else if (p.kind === "zzz") {
        ctx.fillStyle = "#8a7b91";
        ctx.font = `700 ${Math.round(p.size)}px "Segoe UI", sans-serif`;
        ctx.fillText("z", 0, 0);
      } else if (p.kind === "snow") {
        ctx.fillStyle = "#ffffff";
        ctx.shadowColor = "rgba(180, 210, 245, 0.75)";
        ctx.shadowBlur = 4;
        ctx.beginPath();
        ctx.arc(0, 0, p.size, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.restore();
      alive.push(p);
    }

    ctx.restore();
    this.particles = alive;
  }
}
