import type { FramingMode, HitResult, HitZone } from "../bridge/hostBridge";

export interface StrokeEvent {
  type: "gentle_pat" | "pat_milestone" | "rough_swipe";
  patMeter: number;
  leanX: number;
  x: number;
  y: number;
}

const SAMPLE_SIZE = 128;
const SAMPLE_INTERVAL_MS = 100; // 10 Hz
const ALPHA_THRESHOLD = 20; // ~8% opacity

function classifyPartId(partId: string): HitZone | null {
  const id = partId.toLowerCase();
  if (id.includes("ribbon") || id.includes("bow") || id.includes("tie") || id.includes("collar_acc")) {
    return "ribbon";
  }
  if (id.includes("braid") || id.includes("side_hair") || id.includes("hair_side") || id.includes("twintail") || id.includes("hair_back")) {
    return "braid";
  }
  if (id.includes("head") || id.includes("hair_top") || id.includes("hair_front") || id.includes("bang") || id.includes("ahoge") || id.includes("crown")) {
    return "head";
  }
  if (id.includes("face") || id.includes("eye") || id.includes("brow") || id.includes("nose") || id.includes("mouth") || id.includes("cheek") || id.includes("blush")) {
    return "face";
  }
  if (id.includes("body") || id.includes("torso") || id.includes("dress") || id.includes("skirt") || id.includes("arm") || id.includes("hand") || id.includes("leg") || id.includes("shoe") || id.includes("cape")) {
    return "body";
  }
  return null;
}

/**
 * Per-pixel alpha hit-tester + 5-zone region classifier + Headpat Stroke Detector.
 *
 * Samples the WebGL2 canvas immediately after `renderFrame()` onto a 128x128
 * offscreen 2D canvas at 10Hz — zero GPU stall and never reads a cleared buffer!
 */
export class HitTester {
  private readonly offscreen: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private alphaMap = new Uint8Array(SAMPLE_SIZE * SAMPLE_SIZE);
  private hasSample = false;
  private lastSampleMs = -Infinity;

  // Opaque bounding box in normalized [0..1] canvas coordinates
  private bboxMinX = 0.25;
  private bboxMaxX = 0.75;
  private bboxMinY = 0.08;
  private bboxMaxY = 0.96;

  // Headpat stroke detector state
  private lastHeadX = 0;
  private lastHeadTimeMs = 0;
  private inHeadZone = false;
  private lastDir = 0;
  private reversals = 0;
  private strokeDistance = 0;
  private patMeter = 0;
  private lastMilestoneMs = 0;
  private lastRoughMs = 0;
  private smoothedLeanX = 0;

  constructor(
    private readonly glCanvas: HTMLCanvasElement,
    private readonly getFraming: () => FramingMode,
    private readonly lookupPartId?: (lx: number, ly: number) => string | undefined,
  ) {
    this.offscreen = document.createElement("canvas");
    this.offscreen.width = SAMPLE_SIZE;
    this.offscreen.height = SAMPLE_SIZE;
    const ctx = this.offscreen.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("2D offscreen canvas unavailable for HitTester");
    this.ctx = ctx;
  }

  /**
   * Must be called synchronously right after `player.renderFrame()`.
   * Throttled internally to 10Hz.
   */
  maybeCapture(nowMs: number, force = false): void {
    if (!force && nowMs - this.lastSampleMs < SAMPLE_INTERVAL_MS) return;
    if (this.glCanvas.width === 0 || this.glCanvas.height === 0) return;

    this.lastSampleMs = nowMs;
    this.ctx.clearRect(0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
    this.ctx.drawImage(this.glCanvas, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
    const img = this.ctx.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE).data;

    let minX = SAMPLE_SIZE;
    let maxX = -1;
    let minY = SAMPLE_SIZE;
    let maxY = -1;

    for (let y = 0; y < SAMPLE_SIZE; y++) {
      const rowOff = y * SAMPLE_SIZE;
      for (let x = 0; x < SAMPLE_SIZE; x++) {
        const a = img[(rowOff + x) * 4 + 3];
        this.alphaMap[rowOff + x] = a;
        if (a > ALPHA_THRESHOLD) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }

    if (maxX >= minX && maxY >= minY) {
      this.bboxMinX = minX / SAMPLE_SIZE;
      this.bboxMaxX = (maxX + 1) / SAMPLE_SIZE;
      this.bboxMinY = minY / SAMPLE_SIZE;
      this.bboxMaxY = (maxY + 1) / SAMPLE_SIZE;
    }
    this.hasSample = true;
  }

  hitTest(lx: number, ly: number, useExactPartLookup = false): HitResult {
    const w = this.glCanvas.clientWidth;
    const h = this.glCanvas.clientHeight;
    if (!this.hasSample || w <= 0 || h <= 0 || lx < 0 || ly < 0 || lx >= w || ly >= h) {
      return { opaque: false, zone: "none" };
    }

    const nx = lx / w;
    const ny = ly / h;
    const sx = Math.min(SAMPLE_SIZE - 1, Math.max(0, Math.floor(nx * SAMPLE_SIZE)));
    const sy = Math.min(SAMPLE_SIZE - 1, Math.max(0, Math.floor(ny * SAMPLE_SIZE)));

    // Check 3x3 neighborhood max alpha for forgiving thin-hair / ribbon hit-testing
    let maxAlpha = this.alphaMap[sy * SAMPLE_SIZE + sx];
    if (maxAlpha <= ALPHA_THRESHOLD) {
      for (let dy = -1; dy <= 1; dy++) {
        const py = sy + dy;
        if (py < 0 || py >= SAMPLE_SIZE) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const px = sx + dx;
          if (px < 0 || px >= SAMPLE_SIZE) continue;
          const a = this.alphaMap[py * SAMPLE_SIZE + px];
          if (a > maxAlpha) maxAlpha = a;
        }
      }
    }

    if (maxAlpha <= ALPHA_THRESHOLD) {
      return { opaque: false, zone: "none" };
    }

    let partId: string | undefined;
    if (useExactPartLookup && this.lookupPartId) {
      partId = this.lookupPartId(lx, ly);
      if (partId) {
        const fromPart = classifyPartId(partId);
        if (fromPart) {
          return { opaque: true, zone: fromPart, partId };
        }
      }
    }

    const zone = this.classifyByFigureBox(nx, ny);
    return { opaque: true, zone, partId };
  }

  private classifyByFigureBox(nx: number, ny: number): HitZone {
    const boxW = Math.max(0.08, this.bboxMaxX - this.bboxMinX);
    const boxH = Math.max(0.12, this.bboxMaxY - this.bboxMinY);
    const relX = (nx - this.bboxMinX) / boxW; // 0 left .. 1 right
    const relY = (ny - this.bboxMinY) / boxH; // 0 top  .. 1 bottom
    const distFromCenterX = Math.abs(relX - 0.5);

    if (this.getFraming() === "bust") {
      // Bust framing: head & face occupy roughly top 56% of rendered box
      if (relY < 0.24) {
        return distFromCenterX > 0.34 ? "braid" : "head";
      }
      if (relY < 0.53) {
        return distFromCenterX > 0.27 ? "braid" : "face";
      }
      if (relY < 0.67 && distFromCenterX < 0.19) {
        return "ribbon";
      }
      if (relY < 0.72 && distFromCenterX > 0.34) {
        return "braid";
      }
      return "body";
    }

    // Full-body standing framing: head occupies top ~25% of figure height
    if (relY < 0.11) {
      return distFromCenterX > 0.32 ? "braid" : "head";
    }
    if (relY < 0.24) {
      return distFromCenterX > 0.24 ? "braid" : "face";
    }
    if (relY < 0.32 && distFromCenterX < 0.18) {
      return "ribbon";
    }
    if (relY < 0.42 && distFromCenterX > 0.32) {
      return "braid";
    }
    return "body";
  }

  /**
   * Feeds pointer motion inside the window to detect gentle headpat strokes
   * vs erratic fast swipes. Returns a StrokeEvent when significant motion occurs.
   */
  feedStroke(lx: number, ly: number, zone: HitZone, nowMs: number, dragging: boolean): StrokeEvent | null {
    if (dragging || zone !== "head") {
      this.inHeadZone = false;
      this.patMeter = Math.max(0, this.patMeter - 0.035);
      this.smoothedLeanX *= 0.85;
      return null;
    }

    if (!this.inHeadZone) {
      this.inHeadZone = true;
      this.lastHeadX = lx;
      this.lastHeadTimeMs = nowMs;
      this.lastDir = 0;
      this.reversals = 0;
      this.strokeDistance = 0;
      return null;
    }

    const dtMs = nowMs - this.lastHeadTimeMs;
    if (dtMs < 12) return null;

    const dx = lx - this.lastHeadX;
    const absDx = Math.abs(dx);
    const speedPxPerSec = (absDx / dtMs) * 1000;

    this.lastHeadX = lx;
    this.lastHeadTimeMs = nowMs;

    if (absDx < 2.2) {
      this.patMeter = Math.max(0, this.patMeter - 0.015);
      return null;
    }

    const dir = dx > 0 ? 1 : -1;
    this.smoothedLeanX = this.smoothedLeanX * 0.72 + dir * 0.28;

    // Fast erratic swipe check -> surprised!
    if (speedPxPerSec > 1350 && absDx > 24 && nowMs - this.lastRoughMs > 1800) {
      this.lastRoughMs = nowMs;
      this.patMeter = Math.max(0, this.patMeter - 0.3);
      this.reversals = 0;
      this.strokeDistance = 0;
      return {
        type: "rough_swipe",
        patMeter: this.patMeter,
        leanX: this.smoothedLeanX,
        x: lx,
        y: ly,
      };
    }

    // Gentle rhythmic back-and-forth headpat
    if (speedPxPerSec >= 35 && speedPxPerSec <= 920) {
      if (this.lastDir !== 0 && dir !== this.lastDir) {
        this.reversals++;
      }
      this.lastDir = dir;
      this.strokeDistance += absDx;

      const gain = Math.min(0.14, (absDx / 110) * (this.reversals >= 1 ? 1.35 : 0.75));
      this.patMeter = Math.min(1, this.patMeter + gain);

      if (
        (this.patMeter >= 0.85 || (this.reversals >= 3 && this.strokeDistance >= 140)) &&
        nowMs - this.lastMilestoneMs > 2600
      ) {
        this.lastMilestoneMs = nowMs;
        this.reversals = 0;
        this.strokeDistance = 0;
        this.patMeter = 0.45;
        return {
          type: "pat_milestone",
          patMeter: 1,
          leanX: this.smoothedLeanX,
          x: lx,
          y: ly,
        };
      }

      if (this.patMeter > 0.22) {
        return {
          type: "gentle_pat",
          patMeter: this.patMeter,
          leanX: this.smoothedLeanX,
          x: lx,
          y: ly,
        };
      }
    }

    return null;
  }

  getPatMeter(): number {
    return this.patMeter;
  }

  decayPatMeter(dtSec: number): void {
    this.patMeter = Math.max(0, this.patMeter - dtSec * 0.28);
    if (this.patMeter <= 0.01) {
      this.smoothedLeanX *= 0.9;
    }
  }
}
