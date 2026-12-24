import { StandardParameter } from "@ikijs/format";
import type { CursorTelemetry, DragTelemetry } from "../bridge/hostBridge";

class Spring1D {
  value = 0;
  velocity = 0;

  constructor(
    private readonly omega: number,
    private readonly zeta: number,
  ) {}

  step(target: number, dtSec: number): number {
    const dt = Math.min(Math.max(dtSec, 0), 0.05);
    const substeps = dt > 0.012 ? 2 : 1;
    const h = dt / substeps;
    for (let i = 0; i < substeps; i++) {
      const accel =
        this.omega * this.omega * (target - this.value) -
        2 * this.zeta * this.omega * this.velocity;
      this.velocity += accel * h;
      this.value += this.velocity * h;
    }
    return this.value;
  }

  impulse(deltaVelocity: number): void {
    this.velocity += deltaVelocity;
  }
}

export interface GazePhysicsSnapshot {
  eyeX: number;
  eyeY: number;
  headX: number;
  headY: number;
  headZ: number;
  bodyX: number;
  bodyY: number;
  bodyZ: number;
  gazeActive: boolean;
  dragActive: boolean;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * 3-Tier Inertia Gaze & Drag Physics:
 * - Tier 1 (fastest): EyeballX / EyeballY
 * - Tier 2 (medium):  AngleX / AngleY / AngleZ
 * - Tier 3 (subtle):  BodyAngleX / BodyAngleY / BodyAngleZ
 *
 * Also handles:
 * - Soft idle decay after 8s cursor inactivity or distant cursor (never creepy staring!)
 * - Drag counter-tilt & natural spring bounce on release
 * - Doze head droop and headpat leaning response
 */
export class GazePhysics {
  // Tier 1: Eyes (snappy, slight critical damping)
  private readonly eyeX = new Spring1D(17.5, 0.88);
  private readonly eyeY = new Spring1D(17.5, 0.88);

  // Tier 2: Head (organic medium lag)
  private readonly headX = new Spring1D(8.2, 0.76);
  private readonly headY = new Spring1D(7.6, 0.78);
  private readonly headZ = new Spring1D(7.0, 0.68);

  // Tier 3: Body (subtle heavy inertia)
  private readonly bodyX = new Spring1D(4.4, 0.82);
  private readonly bodyY = new Spring1D(4.6, 0.74);
  private readonly bodyZ = new Spring1D(5.2, 0.62);

  // Drag counter-tilt springs (bouncy on release!)
  private readonly dragTiltHead = new Spring1D(10.5, 0.48);
  private readonly dragTiltBody = new Spring1D(7.8, 0.44);
  private readonly dragBounceY = new Spring1D(12.0, 0.42);

  private targetNormX = 0;
  private targetNormY = 0;
  private lastCursorMoveMs = 0;
  private lastCursorGx = Number.NaN;
  private lastCursorGy = Number.NaN;
  private hasCursor = false;
  private cursorInZone = false;
  private zoneBlend = 0;

  private dragActive = false;
  private dragVx = 0;
  private dragVy = 0;

  private headpatLeanX = 0;
  private headpatActive = false;
  private dozeFactor = 0;
  private quietFactor = 0;

  // AIRI-style autonomous eye saccades when cursor is idle
  private saccadeX = 0;
  private saccadeY = 0;
  private nextSaccadeMs = 0;

  private lastUpdateMs = 0;

  private static readonly CURSOR_IDLE_TIMEOUT_MS = 4500;

  onCursorTelemetry(t: CursorTelemetry, nowMs: number): boolean {
    // Active tracking zone: a square centered on Shiori's display area, expanding
    // ~half-ring beyond the visible window (side = 1.6 * max(winW, winH), e.g. 640x640 for 300x400).
    // Outside this square, Shiori relaxes back to natural forward idle instead of staring across the screen.
    const centerX = t.winW * 0.5;
    const centerY = t.winH * 0.5;
    const halfSide = Math.max(t.winW, t.winH) * 0.8;
    const inSquare =
      Math.abs(t.lx - centerX) <= halfSide && Math.abs(t.ly - centerY) <= halfSide;

    const moved =
      Number.isNaN(this.lastCursorGx) ||
      Math.hypot(t.gx - this.lastCursorGx, t.gy - this.lastCursorGy) > 1.2;

    if (moved) {
      this.lastCursorGx = t.gx;
      this.lastCursorGy = t.gy;
      if (inSquare) {
        this.lastCursorMoveMs = nowMs;
      }
      this.hasCursor = true;
    }

    const wasInZone = this.cursorInZone;
    this.cursorInZone = inSquare;
    const justEntered = inSquare && !wasInZone;
    if (justEntered) {
      this.lastCursorMoveMs = nowMs;
    }

    if (!inSquare) {
      this.targetNormX = 0;
      this.targetNormY = 0;
      return false;
    }

    // Gaze origin anchored at Shiori's eyes so hovering near her face looks straight ahead
    const eyeOriginX = t.winW * 0.5;
    const eyeOriginY = t.winH * 0.34;
    const dx = t.lx - eyeOriginX;
    const dy = eyeOriginY - t.ly; // +y is UP in model space

    this.targetNormX = clamp(dx / halfSide, -1, 1);
    this.targetNormY = clamp(dy / halfSide, -1, 1);
    return moved || justEntered;
  }

  onLocalPointer(lx: number, ly: number, width: number, height: number, nowMs: number): void {
    this.onCursorTelemetry(
      {
        gx: lx,
        gy: ly,
        lx,
        ly,
        winW: width,
        winH: height,
        screenW: width,
        screenH: height,
        insideWindow: lx >= 0 && lx <= width && ly >= 0 && ly <= height,
      },
      nowMs,
    );
  }

  onDragTelemetry(d: DragTelemetry): void {
    const wasDragging = this.dragActive;
    this.dragActive = d.active;

    if (d.active) {
      this.dragVx = clamp(d.vx, -2400, 2400);
      this.dragVy = clamp(d.vy, -2400, 2400);
    } else {
      if (wasDragging) {
        // Trigger natural spring bounce on release!
        const releaseEnergyX = clamp(-this.dragVx * 0.035, -38, 38);
        const releaseBounceY = d.snapped ? -52 : clamp(-this.dragVy * 0.03 - 18, -44, 30);
        this.dragTiltHead.impulse(releaseEnergyX);
        this.dragTiltBody.impulse(releaseEnergyX * 0.65);
        this.dragBounceY.impulse(releaseBounceY);
      }
      this.dragVx = 0;
      this.dragVy = 0;
    }
  }

  setMoodModifiers(opts: {
    headpatActive: boolean;
    headpatLeanX: number;
    doze: boolean;
    quiet: boolean;
  }): void {
    this.headpatActive = opts.headpatActive;
    this.headpatLeanX = clamp(opts.headpatLeanX, -1, 1);
    this.dozeFactor = opts.doze ? 1 : 0;
    this.quietFactor = opts.quiet ? 1 : 0;
  }

  isGazeActive(nowMs: number): boolean {
    if (!this.hasCursor || !this.cursorInZone || this.quietFactor > 0.5) {
      return false;
    }
    return nowMs - this.lastCursorMoveMs < GazePhysics.CURSOR_IDLE_TIMEOUT_MS;
  }

  update(nowMs: number): GazePhysicsSnapshot {
    const dtSec =
      this.lastUpdateMs === 0 ? 0.016 : clamp((nowMs - this.lastUpdateMs) / 1000, 0.001, 0.06);
    this.lastUpdateMs = nowMs;

    const active = this.isGazeActive(nowMs);
    const timeSinceMove = nowMs - this.lastCursorMoveMs;
    const idleBlend = !this.hasCursor
      ? 0
      : timeSinceMove < GazePhysics.CURSOR_IDLE_TIMEOUT_MS
        ? 1
        : Math.max(0, 1 - (timeSinceMove - GazePhysics.CURSOR_IDLE_TIMEOUT_MS) / 2000);

    // Smoothly blend in/out when cursor enters or leaves the centered square zone
    const targetZone = this.cursorInZone ? 1 : 0;
    const zoneRate = targetZone > this.zoneBlend ? 7.5 : 3.2;
    this.zoneBlend += (targetZone - this.zoneBlend) * Math.min(1, dtSec * zoneRate);

    const gazeWeight =
      this.zoneBlend * idleBlend * (1 - this.dozeFactor * 0.9) * (1 - this.quietFactor * 0.75);

    // AIRI-style organic ambient sway + natural micro-saccades when idle
    const t = nowMs * 0.001;
    if (nowMs >= this.nextSaccadeMs) {
      // Deterministic-feeling organic focus glance every 2.2-4.6s
      const seed = Math.sin(nowMs * 0.0173) * 43758.5453;
      const r1 = seed - Math.floor(seed);
      const seed2 = Math.sin(nowMs * 0.0291 + 1.7) * 23421.631;
      const r2 = seed2 - Math.floor(seed2);
      // 45% glance back near center, 55% glance toward a soft side/upward focus
      if (r1 < 0.45) {
        this.saccadeX = (r2 - 0.5) * 0.14;
        this.saccadeY = (r1 - 0.2) * 0.12;
      } else {
        this.saccadeX = (r2 - 0.5) * 0.56;
        this.saccadeY = (r1 - 0.65) * 0.34;
      }
      this.nextSaccadeMs = nowMs + 2200 + r2 * 2400;
    }

    const ambientX = Math.sin(t * 0.42) * 0.12 + this.saccadeX * 0.72;
    const ambientY = Math.sin(t * 0.31 + 0.7) * 0.07 + this.saccadeY * 0.65;

    const gx = this.targetNormX * gazeWeight + ambientX * (1 - gazeWeight);
    const gy = this.targetNormY * gazeWeight + ambientY * (1 - gazeWeight);

    // Tier 1: Eyes (snappy full-range tracking + subtle idle saccades)
    const eyeSaccadeWeight = (1 - gazeWeight) * (1 - this.dozeFactor);
    const ex = this.eyeX.step(clamp(gx * 1.0 + this.saccadeX * 0.35 * eyeSaccadeWeight, -1, 1), dtSec);
    const ey = this.eyeY.step(clamp(gy * 0.95 + this.saccadeY * 0.25 * eyeSaccadeWeight - this.dozeFactor * 0.25, -1, 1), dtSec);

    // Tier 2: Head (degrees — expressive anime head tracking across 2K desktop)
    const headPatTilt = this.headpatActive ? this.headpatLeanX * 11.5 : 0;
    const headPatNod = this.headpatActive ? 5.0 : 0;
    const dozeNod = this.dozeFactor * (-11 + Math.sin(t * 1.15) * 2.4);
    const dozeTilt = this.dozeFactor * (6.5 + Math.sin(t * 0.85) * 1.8);

    const hx = this.headX.step(clamp(gx * 26, -28, 28), dtSec);
    const hy = this.headY.step(clamp(gy * 18 + headPatNod + dozeNod, -22, 22), dtSec);
    const hz = this.headZ.step(clamp(gx * -7.5 + headPatTilt + dozeTilt, -22, 22), dtSec);

    // Tier 3: Body (degrees — natural shoulder/torso follow-through)
    const bx = this.bodyX.step(clamp(gx * 9.5, -12, 12), dtSec);
    const by = this.bodyY.step(clamp(gy * 4.5 - this.dozeFactor * 3.0, -9, 9), dtSec);
    const bz = this.bodyZ.step(clamp(gx * -3.6 + headPatTilt * 0.4, -10, 10), dtSec);

    // Drag counter-tilt: moving right (+vx) lags head & body backward (-Z roll)
    const targetDragHeadZ = this.dragActive ? clamp(-this.dragVx * 0.015, -18, 18) : 0;
    const targetDragBodyZ = this.dragActive ? clamp(-this.dragVx * 0.009, -9, 9) : 0;
    const targetDragY = this.dragActive ? clamp(-this.dragVy * 0.006, -6, 6) : 0;

    const dHeadZ = this.dragTiltHead.step(targetDragHeadZ, dtSec);
    const dBodyZ = this.dragTiltBody.step(targetDragBodyZ, dtSec);
    const dBodyY = this.dragBounceY.step(targetDragY, dtSec);

    return {
      eyeX: clamp(ex, -1, 1),
      eyeY: clamp(ey, -1, 1),
      headX: clamp(hx, -28, 28),
      headY: clamp(hy, -24, 24),
      headZ: clamp(hz + dHeadZ, -26, 26),
      bodyX: clamp(bx, -10, 10),
      bodyY: clamp(by + dBodyY, -10, 10),
      bodyZ: clamp(bz + dBodyZ, -10, 10),
      gazeActive: active,
      dragActive: this.dragActive,
    };
  }

  /**
   * Composes gaze & drag inertia onto parameters emitted by IkiMotion BEFORE
   * PhysicsMotion & HairChainMotion read them, so hair & braids react organically!
   */
  composeParameter(
    id: string,
    baseValue: number,
    snap: GazePhysicsSnapshot,
    dozeMode: boolean,
  ): number {
    switch (id) {
      case StandardParameter.EyeballX:
        return clamp(baseValue * 0.2 + snap.eyeX, -1, 1);
      case StandardParameter.EyeballY:
        return clamp(baseValue * 0.2 + snap.eyeY, -1, 1);
      case StandardParameter.AngleX:
        return clamp(baseValue * 0.35 + snap.headX, -30, 30);
      case StandardParameter.AngleY:
        return clamp(baseValue * 0.35 + snap.headY, -30, 30);
      case StandardParameter.AngleZ:
        return clamp(baseValue * 0.35 + snap.headZ, -30, 30);
      case StandardParameter.EyeOpenLeft:
      case StandardParameter.EyeOpenRight:
        return dozeMode ? Math.min(baseValue, 0.22) : baseValue;
      default:
        return baseValue;
    }
  }
}
