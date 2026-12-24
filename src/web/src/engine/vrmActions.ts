import type { VRM, VRMHumanBoneName } from "@pixiv/three-vrm";

export type VrmActionId =
  | "heart"
  | "wave"
  | "wink"
  | "shy"
  | "cheer"
  | "stretch"
  | "spin"
  | "pat";

export type HandPreset = "relaxed" | "open" | "heart" | "peace" | "fist";

export interface VrmActionMeta {
  id: VrmActionId;
  label: string;
  tag: string;
  line: string;
  durationMs: number;
  particles?: "heart" | "sakura";
}

export const VRM_ACTION_CATALOG: VrmActionMeta[] = [
  {
    id: "heart",
    label: "双手比心心",
    tag: "比心",
    line: "送你一个大大的爱心～今天也要开心哟！",
    durationMs: 3000,
    particles: "heart",
  },
  {
    id: "wave",
    label: "元气挥手",
    tag: "打招呼",
    line: "嗨嗨～我一直都在这里陪着你哟！",
    durationMs: 2800,
    particles: "sakura",
  },
  {
    id: "wink",
    label: "剪刀手 Wink",
    tag: "Wink",
    line: "耶～眨眨眼，有没有被可爱到呀？",
    durationMs: 2700,
    particles: "heart",
  },
  {
    id: "spin",
    label: "转圈展示",
    tag: "展示",
    line: "转个圈圈给你看～这身好看吗？",
    durationMs: 2700,
    particles: "sakura",
  },
  {
    id: "cheer",
    label: "开心欢呼",
    tag: "加油",
    line: "好耶！今天也要元气满满地冲呀！",
    durationMs: 2600,
    particles: "sakura",
  },
  {
    id: "shy",
    label: "害羞捂脸",
    tag: "害羞",
    line: "唔哇……一直盯着我看会不好意思的啦！",
    durationMs: 2900,
    particles: "heart",
  },
  {
    id: "stretch",
    label: "慵懒伸懒腰",
    tag: "放松",
    line: "呼啊～伸个懒腰，肩膀放松一下吧～",
    durationMs: 3300,
  },
  {
    id: "pat",
    label: "享受摸头",
    tag: "摸摸头",
    line: "唔嗯～被温柔摸头感觉好安心呀！",
    durationMs: 2400,
    particles: "heart",
  },
];

export const VRM_CYCLE_ACTIONS: VrmActionId[] = [
  "heart",
  "wave",
  "wink",
  "cheer",
  "shy",
  "spin",
  "stretch",
];

export interface VrmActionFrameOutput {
  active: boolean;
  /** Additive head rotation offsets (radians, +X = look UP, +Y = look viewer-right, +Z = tilt viewer-right) */
  headX: number;
  headY: number;
  headZ: number;
  /** Additive neck offsets */
  neckX: number;
  neckY: number;
  neckZ: number;
  /** Additive chest/spine offsets (+X = arch back/lift chest, -X = lean forward) */
  chestX: number;
  chestY: number;
  chestZ: number;
  spineX: number;
  spineY: number;
  spineZ: number;
  /** Root vertical hop, lateral weight shift & Y spin */
  rootX: number;
  rootY: number;
  rootRotY: number;
  /** Target expression weights (0..1) */
  happy: number;
  relaxed: number;
  blinkLeft: number;
  blinkRight: number;
  mouthAa: number;
  mouthOh: number;
}

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / Math.max(edge1 - edge0, 1e-5), 0, 1);
  return t * t * (3 - 2 * t);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpVec(a: Vec3, b: Vec3, t: number): Vec3 {
  return {
    x: lerp(a.x, b.x, t),
    y: lerp(a.y, b.y, t),
    z: lerp(a.z, b.z, t),
  };
}

function envelope(p: number, fadeIn = 0.18, fadeOut = 0.24): number {
  return smoothstep(0, fadeIn, p) * (1 - smoothstep(1 - fadeOut, 1, p));
}

export function getVrmActionMeta(id: VrmActionId): VrmActionMeta {
  return VRM_ACTION_CATALOG.find((a) => a.id === id) ?? VRM_ACTION_CATALOG[0];
}

/**
 * Set a single normalized bone's Euler rotation cleanly with optional Euler order.
 */
function setBoneRot(vrm: VRM, bone: VRMHumanBoneName, v: Vec3, order: "XYZ" | "ZYX" = "XYZ"): void {
  const node = vrm.humanoid?.getNormalizedBoneNode(bone);
  if (node) {
    node.rotation.order = order;
    node.rotation.set(v.x, v.y, v.z);
  }
}

/**
 * Full 15-bone-per-hand finger pose synthesizer (30 finger bones total).
 * Verified coordinate convention after rotateVRM0:
 * - Left fingers extend along -X, curl toward palm (-Y) with POSITIVE +Z rotation.
 * - Right fingers extend along +X, curl toward palm (-Y) with NEGATIVE -Z rotation.
 */
interface FingerCurls {
  thumb: [number, number, number]; // [metacarpalZ, proximalZ, distalZ] + inward Y
  thumbY: number;
  index: [number, number, number];
  middle: [number, number, number];
  ring: [number, number, number];
  little: [number, number, number];
  indexSpreadY?: number;
  middleSpreadY?: number;
}

const HAND_PRESETS: Record<HandPreset, FingerCurls> = {
  // Natural graceful anime fingers (slightly staggered curve — eliminates stiff flat mannequin hands!)
  relaxed: {
    thumb: [0.18, 0.22, 0.16],
    thumbY: 0.35,
    index: [0.16, 0.20, 0.12],
    middle: [0.24, 0.28, 0.16],
    ring: [0.34, 0.36, 0.22],
    little: [0.42, 0.44, 0.28],
  },
  // Cheerful open palm for waving / cheering
  open: {
    thumb: [-0.08, 0.04, 0.04],
    thumbY: 0.12,
    index: [0.02, 0.04, 0.02],
    middle: [0.02, 0.04, 0.02],
    ring: [0.04, 0.06, 0.04],
    little: [0.06, 0.08, 0.05],
    indexSpreadY: 0.08,
    middleSpreadY: -0.02,
  },
  // Half-heart curved C-shape: four fingers arch smoothly into the upper lobe of a heart,
  // thumb tilts gently downward so both hands meet cleanly into a crisp symmetric heart!
  heart: {
    thumb: [0.08, 0.22, 0.18],
    thumbY: 0.32,
    index: [0.58, 0.88, 0.56],
    middle: [0.62, 0.92, 0.60],
    ring: [0.66, 0.94, 0.62],
    little: [0.70, 0.96, 0.64],
  },
  // Crisp V-sign peace hand: index & middle fully straight + clear V-spread, ring/little/thumb tucked!
  peace: {
    thumb: [0.52, 0.72, 0.62],
    thumbY: 0.82,
    index: [0.0, 0.0, 0.0],
    middle: [0.0, 0.0, 0.0],
    ring: [1.38, 1.48, 0.92],
    little: [1.42, 1.52, 0.95],
    indexSpreadY: 0.24,
    middleSpreadY: -0.18,
  },
  // Soft cute cat-paw fist for shy / cozy gestures
  fist: {
    thumb: [0.42, 0.62, 0.52],
    thumbY: 0.68,
    index: [1.15, 1.28, 0.75],
    middle: [1.22, 1.34, 0.78],
    ring: [1.28, 1.38, 0.82],
    little: [1.32, 1.40, 0.85],
  },
};

function lerpCurls(a: FingerCurls, b: FingerCurls, t: number): FingerCurls {
  const lt = (x: [number, number, number], y: [number, number, number]): [number, number, number] => [
    lerp(x[0], y[0], t),
    lerp(x[1], y[1], t),
    lerp(x[2], y[2], t),
  ];
  return {
    thumb: lt(a.thumb, b.thumb),
    thumbY: lerp(a.thumbY, b.thumbY, t),
    index: lt(a.index, b.index),
    middle: lt(a.middle, b.middle),
    ring: lt(a.ring, b.ring),
    little: lt(a.little, b.little),
    indexSpreadY: lerp(a.indexSpreadY ?? 0, b.indexSpreadY ?? 0, t),
    middleSpreadY: lerp(a.middleSpreadY ?? 0, b.middleSpreadY ?? 0, t),
  };
}

function applyHandCurls(vrm: VRM, side: "left" | "right", curls: FingerCurls): void {
  const h = vrm.humanoid;
  if (!h) return;
  const s = side === "left" ? 1 : -1;

  const setFinger = (
    prefix: "Index" | "Middle" | "Ring" | "Little",
    vals: [number, number, number],
    spreadY = 0,
  ) => {
    const p = h.getNormalizedBoneNode(`${side}${prefix}Proximal` as VRMHumanBoneName);
    const m = h.getNormalizedBoneNode(`${side}${prefix}Intermediate` as VRMHumanBoneName);
    const d = h.getNormalizedBoneNode(`${side}${prefix}Distal` as VRMHumanBoneName);
    if (p) p.rotation.set(0, spreadY * s, vals[0] * s);
    if (m) m.rotation.set(0, 0, vals[1] * s);
    if (d) d.rotation.set(0, 0, vals[2] * s);
  };

  const tMeta = h.getNormalizedBoneNode(`${side}ThumbMetacarpal` as VRMHumanBoneName);
  const tProx = h.getNormalizedBoneNode(`${side}ThumbProximal` as VRMHumanBoneName);
  const tDist = h.getNormalizedBoneNode(`${side}ThumbDistal` as VRMHumanBoneName);
  if (tMeta) tMeta.rotation.set(0.24, curls.thumbY * s, curls.thumb[0] * s);
  if (tProx) tProx.rotation.set(0, curls.thumbY * 0.45 * s, curls.thumb[1] * s);
  if (tDist) tDist.rotation.set(0, 0, curls.thumb[2] * s);

  setFinger("Index", curls.index, curls.indexSpreadY ?? 0);
  setFinger("Middle", curls.middle, curls.middleSpreadY ?? 0);
  setFinger("Ring", curls.ring, 0);
  setFinger("Little", curls.little, 0);
}

/**
 * Applies soft, natural relaxed finger curl on both hands (used when looping
 * core-body-only `.vrma` idle clips that do not author finger tracks).
 */
export function applyRelaxedFingers(vrm: VRM): void {
  applyHandCurls(vrm, "left", HAND_PRESETS.relaxed);
  applyHandCurls(vrm, "right", HAND_PRESETS.relaxed);
}

/**
 * Full-body organic VRM posture & action controller (54 bones: hips, spine, chest,
 * shoulders, arms, wrists, all 30 finger bones, legs & feet + follow-through lag).
 */
export class VrmActionController {
  private currentId: VrmActionId | null = null;
  private startMs = 0;
  private durationMs = 2600;
  private cycleIndex = 0;

  trigger(id: VrmActionId, nowMs: number): VrmActionMeta {
    const meta = getVrmActionMeta(id);
    this.currentId = meta.id;
    this.startMs = nowMs;
    this.durationMs = meta.durationMs;
    return meta;
  }

  triggerNextCycle(nowMs: number): VrmActionMeta {
    const id = VRM_CYCLE_ACTIONS[this.cycleIndex % VRM_CYCLE_ACTIONS.length];
    this.cycleIndex++;
    return this.trigger(id, nowMs);
  }

  isActive(nowMs: number): boolean {
    if (!this.currentId) return false;
    return nowMs - this.startMs < this.durationMs;
  }

  cancel(): void {
    this.currentId = null;
  }

  /**
   * Applies organic relaxed full-body pose + blended active 3D action across shoulders,
   * arms, hands, all 30 fingers, hips, and legs. Returns head/neck/chest/spine/root/expression deltas.
   */
  evaluateAndApplyFullBody(
    vrm: VRM | null,
    nowMs: number,
    breath: number,
    slowSway: number,
  ): VrmActionFrameOutput {
    const out: VrmActionFrameOutput = {
      active: false,
      headX: 0,
      headY: 0,
      headZ: 0,
      neckX: 0,
      neckY: 0,
      neckZ: 0,
      chestX: 0,
      chestY: 0,
      chestZ: 0,
      spineX: 0,
      spineY: 0,
      spineZ: 0,
      rootX: 0,
      rootY: 0,
      rootRotY: 0,
      happy: 0,
      relaxed: 0,
      blinkLeft: 0,
      blinkRight: 0,
      mouthAa: 0,
      mouthOh: 0,
    };

    // Living anime idle base pose (subtle shoulder breathing, slight elbow curve, gentle S-stance, relaxed fingers)
    const baseLSh: Vec3 = { x: 0, y: 0, z: 0.04 + breath * 0.015 };
    const baseRSh: Vec3 = { x: 0, y: 0, z: -0.04 - breath * 0.015 };
    const baseLU: Vec3 = { x: 0.04, y: -0.08, z: 1.18 + breath * 0.022 };
    const baseRU: Vec3 = { x: 0.04, y: 0.08, z: -1.18 - breath * 0.022 };
    const baseLL: Vec3 = { x: 0.0, y: -0.18, z: 0.06 };
    const baseRL: Vec3 = { x: 0.0, y: 0.18, z: -0.06 };
    const baseLH: Vec3 = { x: 0.0, y: 0.0, z: 0.05 };
    const baseRH: Vec3 = { x: 0.0, y: 0.0, z: -0.05 };
    const baseHipsRot: Vec3 = { x: 0, y: slowSway * 0.025, z: slowSway * 0.018 };
    const baseLLeg: Vec3 = { x: 0.02, y: 0, z: -0.02 - slowSway * 0.012 };
    const baseRLeg: Vec3 = { x: 0.02, y: 0, z: 0.02 - slowSway * 0.012 };
    const baseLKnee: Vec3 = { x: -0.04, y: 0, z: 0 };
    const baseRKnee: Vec3 = { x: -0.04, y: 0, z: 0 };
    const baseLFoot: Vec3 = { x: 0.02, y: 0, z: 0 };
    const baseRFoot: Vec3 = { x: 0.02, y: 0, z: 0 };

    let lSh = { ...baseLSh };
    let rSh = { ...baseRSh };
    let lU = { ...baseLU };
    let rU = { ...baseRU };
    let lL = { ...baseLL };
    let rL = { ...baseRL };
    let lH = { ...baseLH };
    let rH = { ...baseRH };
    let hipsRot = { ...baseHipsRot };
    let lLeg = { ...baseLLeg };
    let rLeg = { ...baseRLeg };
    let lKnee = { ...baseLKnee };
    let rKnee = { ...baseRKnee };
    let lFoot = { ...baseLFoot };
    let rFoot = { ...baseRFoot };
    let leftCurls = HAND_PRESETS.relaxed;
    let rightCurls = HAND_PRESETS.relaxed;

    if (this.currentId) {
      const elapsed = nowMs - this.startMs;
      if (elapsed >= this.durationMs) {
        this.currentId = null;
      } else {
        const p = clamp(elapsed / this.durationMs, 0, 1);
        const env = envelope(p, 0.18, 0.24);
        // Slightly delayed follow-through envelope for wrists, fingers & head so movement feels fluid, not robotic!
        const envLag = envelope(clamp(p - 0.04, 0, 1), 0.18, 0.22);
        out.active = true;

        switch (this.currentId) {
          case "heart": {
            // TRUE TWO-HANDED HEART GESTURE right over the sailor ribbon (elbows tucked cleanly in frame!):
            const pulse = Math.sin(p * Math.PI * 4) * 0.028;
            const w = env;
            const wLag = envLag;

            lSh = lerpVec(baseLSh, { x: 0, y: -0.22, z: -0.05 }, w);
            rSh = lerpVec(baseRSh, { x: 0, y: 0.22, z: 0.05 }, w);

            lU = lerpVec(baseLU, { x: 1.12, y: -0.76, z: 1.10 - pulse }, w);
            rU = lerpVec(baseRU, { x: 1.12, y: 0.76, z: -1.10 + pulse }, w);

            // Forearms angle sharply UP-INWARD so fingertips & thumbs meet symmetrically at centerline!
            lL = lerpVec(baseLL, { x: 0.0, y: -1.86, z: 0.48 }, w);
            rL = lerpVec(baseRL, { x: 0.0, y: 1.86, z: -0.48 }, w);

            lH = lerpVec(baseLH, { x: 0.14, y: -0.22, z: 0.42 }, wLag);
            rH = lerpVec(baseRH, { x: 0.14, y: 0.22, z: -0.42 }, wLag);

            leftCurls = lerpCurls(HAND_PRESETS.relaxed, HAND_PRESETS.heart, wLag);
            rightCurls = lerpCurls(HAND_PRESETS.relaxed, HAND_PRESETS.heart, wLag);

            hipsRot = lerpVec(baseHipsRot, { x: 0.04, y: -0.08, z: 0.05 }, w);
            lLeg = lerpVec(baseLLeg, { x: 0.06, y: 0, z: -0.05 }, w);
            rLeg = lerpVec(baseRLeg, { x: 0.08, y: 0, z: -0.02 }, w);
            lKnee = lerpVec(baseLKnee, { x: -0.10, y: 0, z: 0 }, w);
            rKnee = lerpVec(baseRKnee, { x: -0.14, y: 0, z: 0 }, w);

            out.rootX = -0.012 * w;
            out.rootY = (-0.010 + Math.abs(pulse) * 0.22) * w;
            out.spineX = -0.04 * w;
            out.spineZ = -0.04 * w;
            out.chestX = -0.03 * w;
            out.chestY = 0.06 * w;
            out.chestZ = -0.04 * w;
            out.neckZ = 0.05 * wLag;
            out.headZ = 0.13 * wLag;
            out.headX = 0.05 * wLag;
            out.happy = 0.90 * w;
            out.mouthAa = 0.24 * w * (0.5 + 0.5 * Math.sin(p * Math.PI * 2));
            break;
          }

          case "wave": {
            // Energetic cheek-level wave: elbow tucked neatly in front, open palm waving right beside cheek!
            const osc = Math.sin(p * Math.PI * 6.0);
            const oscLag = Math.sin(p * Math.PI * 6.0 - 0.55);
            const w = env;
            const wLag = envLag;

            rSh = lerpVec(baseRSh, { x: 0, y: 0.20, z: 0.10 }, w);
            rU = lerpVec(baseRU, { x: 1.38, y: 0.58, z: -1.02 + osc * 0.06 }, w);
            rL = lerpVec(baseRL, { x: 0.0, y: 1.92, z: -0.22 + osc * 0.26 }, w);
            rH = lerpVec(baseRH, { x: 0.0, y: 0.12, z: oscLag * 0.26 }, wLag);

            // Left arm relaxed gently near waist
            lSh = lerpVec(baseLSh, { x: 0, y: -0.06, z: 0.06 }, w);
            lU = lerpVec(baseLU, { x: 0.15, y: -0.18, z: 1.08 - osc * 0.03 }, w);
            lL = lerpVec(baseLL, { x: 0, y: -0.36, z: 0.10 }, w);
            lH = lerpVec(baseLH, { x: 0, y: 0, z: 0.12 }, wLag);

            rightCurls = lerpCurls(HAND_PRESETS.relaxed, HAND_PRESETS.open, wLag);
            leftCurls = HAND_PRESETS.relaxed;

            hipsRot = lerpVec(baseHipsRot, { x: 0, y: 0.07 + osc * 0.03, z: -0.05 + osc * 0.025 }, w);
            lLeg = lerpVec(baseLLeg, { x: 0.05, y: 0, z: -0.02 }, w);
            rLeg = lerpVec(baseRLeg, { x: 0.05, y: 0, z: 0.04 }, w);
            lKnee = lerpVec(baseLKnee, { x: -0.08, y: 0, z: 0 }, w);
            rKnee = lerpVec(baseRKnee, { x: -0.08, y: 0, z: 0 }, w);

            out.rootY = Math.abs(osc) * 0.012 * w;
            out.spineZ = (0.04 - osc * 0.025) * w;
            out.chestZ = (0.05 - osc * 0.03) * w;
            out.chestY = -0.08 * w;
            out.neckZ = -0.06 * wLag;
            out.headZ = (-0.12 + oscLag * 0.045) * wLag;
            out.headX = 0.05 * wLag;
            out.happy = 0.90 * w;
            out.mouthAa = 0.26 * w * (0.5 + 0.5 * Math.sin(p * Math.PI * 3));
            break;
          }

          case "wink": {
            // Idol cheek-side Peace-Sign Wink: crisp V-sign held right beside cheek completely inside frame!
            const w = env;
            const wLag = envLag;

            rSh = lerpVec(baseRSh, { x: 0, y: 0.22, z: 0.08 }, w);
            rU = lerpVec(baseRU, { x: 1.42, y: 0.66, z: -1.08 }, w);
            rL = lerpVec(baseRL, { x: 0.0, y: 2.04, z: -0.32 }, w);
            rH = lerpVec(baseRH, { x: 0.0, y: 0.16, z: -0.14 }, wLag);

            // Left hand rests playfully near hip
            lSh = lerpVec(baseLSh, { x: 0, y: -0.08, z: 0.08 }, w);
            lU = lerpVec(baseLU, { x: 0.10, y: -0.18, z: 0.94 }, w);
            lL = lerpVec(baseLL, { x: 0.0, y: -1.04, z: 0.26 }, w);
            lH = lerpVec(baseLH, { x: 0.0, y: 0.0, z: 0.22 }, wLag);

            rightCurls = lerpCurls(HAND_PRESETS.relaxed, HAND_PRESETS.peace, wLag);
            leftCurls = HAND_PRESETS.relaxed;

            hipsRot = lerpVec(baseHipsRot, { x: 0.03, y: -0.14, z: -0.08 }, w);
            lLeg = lerpVec(baseLLeg, { x: 0.06, y: 0, z: 0.04 }, w);
            rLeg = lerpVec(baseRLeg, { x: 0.12, y: 0, z: 0.08 }, w);
            lKnee = lerpVec(baseLKnee, { x: -0.08, y: 0, z: 0 }, w);
            rKnee = lerpVec(baseRKnee, { x: -0.20, y: 0, z: 0 }, w);
            rFoot = lerpVec(baseRFoot, { x: 0.08, y: 0, z: 0 }, w);

            out.rootX = 0.018 * w;
            out.rootY = -0.014 * w;
            out.spineZ = 0.07 * w;
            out.chestZ = 0.07 * w;
            out.chestY = 0.10 * w;
            out.neckZ = 0.06 * wLag;
            out.headZ = 0.18 * wLag;
            out.headY = 0.08 * wLag;
            out.headX = 0.05 * wLag;
            out.blinkLeft = 0.96 * w;
            out.happy = 0.72 * w;
            break;
          }

          case "shy": {
            // Both cute cat-paw fists tucked cozily beside cheeks, shoulders hunched softly, gentle sway!
            const sway = Math.sin(p * Math.PI * 4.0);
            const swayLag = Math.sin(p * Math.PI * 4.0 - 0.45);
            const w = env;
            const wLag = envLag;

            lSh = lerpVec(baseLSh, { x: 0, y: -0.22, z: -0.06 }, w);
            rSh = lerpVec(baseRSh, { x: 0, y: 0.22, z: 0.06 }, w);

            lU = lerpVec(baseLU, { x: 1.35, y: -0.78, z: 1.14 }, w);
            rU = lerpVec(baseRU, { x: 1.35, y: 0.78, z: -1.14 }, w);

            lL = lerpVec(baseLL, { x: 0.0, y: -2.08, z: 0.28 }, w);
            rL = lerpVec(baseRL, { x: 0.0, y: 2.08, z: -0.28 }, w);

            lH = lerpVec(baseLH, { x: 0.0, y: -0.18, z: 0.22 }, wLag);
            rH = lerpVec(baseRH, { x: 0.0, y: 0.18, z: -0.22 }, wLag);

            leftCurls = lerpCurls(HAND_PRESETS.relaxed, HAND_PRESETS.fist, wLag);
            rightCurls = lerpCurls(HAND_PRESETS.relaxed, HAND_PRESETS.fist, wLag);

            hipsRot = lerpVec(baseHipsRot, { x: -0.03, y: sway * 0.08, z: sway * 0.06 }, w);
            lLeg = lerpVec(baseLLeg, { x: 0.08, y: 0.06, z: -0.02 }, w);
            rLeg = lerpVec(baseRLeg, { x: 0.08, y: -0.06, z: 0.02 }, w);
            lKnee = lerpVec(baseLKnee, { x: -0.14, y: 0, z: 0 }, w);
            rKnee = lerpVec(baseRKnee, { x: -0.14, y: 0, z: 0 }, w);

            out.rootY = -0.015 * w;
            out.spineX = -0.06 * w;
            out.spineZ = sway * 0.05 * w;
            out.chestX = -0.05 * w;
            out.chestZ = sway * 0.06 * w;
            out.headX = -0.14 * wLag;
            out.headZ = swayLag * 0.12 * wLag;
            out.relaxed = 0.88 * w;
            out.happy = 0.38 * w;
            break;
          }

          case "cheer": {
            // Disney-grade 3-phase cheer: crouch anticipation -> joyful jump & V-arms -> soft landing cushion!
            const w = env;
            const crouch = smoothstep(0.0, 0.18, p) * (1 - smoothstep(0.18, 0.34, p));
            const air = smoothstep(0.22, 0.38, p) * (1 - smoothstep(0.68, 0.84, p));
            const hop = Math.sin(clamp((p - 0.22) / 0.62, 0, 1) * Math.PI) * air;
            const landCushion = smoothstep(0.74, 0.86, p) * (1 - smoothstep(0.86, 1.0, p));
            const kneeBend = crouch * 0.36 + landCushion * 0.26;

            lSh = lerpVec(baseLSh, { x: 0, y: -0.10, z: -0.24 }, air);
            rSh = lerpVec(baseRSh, { x: 0, y: 0.10, z: 0.24 }, air);

            lU = lerpVec(baseLU, { x: 0.10, y: -0.34, z: -0.38 - hop * 0.18 }, air);
            rU = lerpVec(baseRU, { x: 0.10, y: 0.34, z: 0.38 + hop * 0.18 }, air);
            lL = lerpVec(baseLL, { x: 0.08, y: -0.32, z: 0.12 }, air);
            rL = lerpVec(baseRL, { x: 0.08, y: 0.32, z: -0.12 }, air);

            leftCurls = lerpCurls(HAND_PRESETS.relaxed, HAND_PRESETS.open, air);
            rightCurls = lerpCurls(HAND_PRESETS.relaxed, HAND_PRESETS.open, air);

            lLeg = lerpVec(baseLLeg, { x: kneeBend * 0.85, y: 0, z: -0.04 * air }, 1);
            rLeg = lerpVec(baseRLeg, { x: kneeBend * 0.85, y: 0, z: 0.04 * air }, 1);
            lKnee = lerpVec(baseLKnee, { x: -kneeBend * 1.5 - hop * 0.24, y: 0, z: 0 }, 1);
            rKnee = lerpVec(baseRKnee, { x: -kneeBend * 1.5 - hop * 0.24, y: 0, z: 0 }, 1);
            lFoot = lerpVec(baseLFoot, { x: kneeBend * 0.65 - hop * 0.25, y: 0, z: 0 }, 1);
            rFoot = lerpVec(baseRFoot, { x: kneeBend * 0.65 - hop * 0.25, y: 0, z: 0 }, 1);

            out.rootY = -kneeBend * 0.11 + hop * 0.095;
            out.spineX = -crouch * 0.12 + air * 0.08;
            out.chestX = -crouch * 0.10 + air * 0.10;
            out.headX = 0.12 * air; // positive X = joyful chin lift!
            out.headZ = Math.sin(p * Math.PI * 4) * 0.06 * w;
            out.happy = 0.96 * w;
            out.mouthAa = 0.44 * hop;
            break;
          }

          case "stretch": {
            // Deep cozy full-body stretch: shoulders rise, spine arches (+X), arms lift high, eyes close!
            const peak = envelope(p, 0.28, 0.32);
            const sway = Math.sin(p * Math.PI * 2) * 0.06 * peak;

            lSh = lerpVec(baseLSh, { x: 0, y: 0, z: -0.28 }, peak);
            rSh = lerpVec(baseRSh, { x: 0, y: 0, z: 0.28 }, peak);

            lU = lerpVec(baseLU, { x: 0.12, y: -0.26, z: -0.68 }, peak);
            rU = lerpVec(baseRU, { x: 0.12, y: 0.26, z: 0.68 }, peak);
            lL = lerpVec(baseLL, { x: 0.10, y: -0.44, z: 0.28 }, peak);
            rL = lerpVec(baseRL, { x: 0.10, y: 0.44, z: -0.28 }, peak);

            leftCurls = lerpCurls(HAND_PRESETS.relaxed, HAND_PRESETS.open, peak);
            rightCurls = lerpCurls(HAND_PRESETS.relaxed, HAND_PRESETS.open, peak);

            // Slight tiptoe & back arch
            lFoot = lerpVec(baseLFoot, { x: -0.14, y: 0, z: 0 }, peak);
            rFoot = lerpVec(baseRFoot, { x: -0.14, y: 0, z: 0 }, peak);
            out.rootY = 0.022 * peak;
            out.spineX = 0.10 * peak; // +X = arch back
            out.chestX = 0.14 * peak;
            out.chestZ = sway;
            out.headX = 0.16 * peak; // +X = tilt head gently up
            out.headZ = sway * 1.4;
            out.relaxed = 0.92 * peak;
            out.blinkLeft = 0.9 * peak;
            out.blinkRight = 0.9 * peak;
            out.mouthOh = 0.28 * peak;
            break;
          }

          case "spin": {
            // Graceful ballet 360 twirl + landing curtsy!
            const windup = smoothstep(0.0, 0.12, p) * (1 - smoothstep(0.12, 0.24, p));
            const spinT = smoothstep(0.10, 0.84, p);
            const flare = envelope(p, 0.16, 0.22);
            const curtsy = smoothstep(0.76, 0.88, p) * (1 - smoothstep(0.88, 1.0, p));

            lSh = lerpVec(baseLSh, { x: 0, y: 0, z: -0.10 }, flare);
            rSh = lerpVec(baseRSh, { x: 0, y: 0, z: 0.10 }, flare);

            lU = lerpVec(baseLU, { x: 0.06, y: -0.20, z: 0.52 }, flare);
            rU = lerpVec(baseRU, { x: 0.06, y: 0.20, z: -0.52 }, flare);
            lL = lerpVec(baseLL, { x: 0, y: -0.32, z: 0.10 }, flare);
            rL = lerpVec(baseRL, { x: 0, y: 0.32, z: -0.10 }, flare);
            lH = lerpVec(baseLH, { x: 0, y: 0, z: -0.18 }, flare);
            rH = lerpVec(baseRH, { x: 0, y: 0, z: 0.18 }, flare);

            lLeg = lerpVec(baseLLeg, { x: curtsy * 0.22, y: 0, z: -0.04 * flare }, 1);
            rLeg = lerpVec(baseRLeg, { x: curtsy * 0.22, y: 0, z: 0.04 * flare }, 1);
            lKnee = lerpVec(baseLKnee, { x: -curtsy * 0.42, y: 0, z: 0 }, 1);
            rKnee = lerpVec(baseRKnee, { x: -curtsy * 0.42, y: 0, z: 0 }, 1);

            out.rootRotY = -windup * 0.22 + spinT * Math.PI * 2;
            out.rootY = Math.sin(spinT * Math.PI) * 0.036 - curtsy * 0.032;
            out.chestX = -curtsy * 0.14;
            out.headZ = 0.10 * Math.sin(spinT * Math.PI * 2) * flare;
            out.happy = 0.88 * flare;
            break;
          }

          case "pat": {
            // Blissful headpat nuzzle: soft hands clasped in front, relaxed shoulders, gentle head nuzzle!
            const nuzzle = Math.sin(p * Math.PI * 4.0);
            const w = env;
            const wLag = envLag;

            lSh = lerpVec(baseLSh, { x: 0, y: -0.12, z: 0.06 }, w);
            rSh = lerpVec(baseRSh, { x: 0, y: 0.12, z: -0.06 }, w);
            lU = lerpVec(baseLU, { x: 0.12, y: -0.58, z: 0.92 }, w);
            rU = lerpVec(baseRU, { x: 0.12, y: 0.58, z: -0.92 }, w);
            lL = lerpVec(baseLL, { x: 0.10, y: -1.32, z: 0.24 }, w);
            rL = lerpVec(baseRL, { x: 0.10, y: 1.32, z: -0.24 }, w);

            hipsRot = lerpVec(baseHipsRot, { x: 0, y: nuzzle * 0.05, z: nuzzle * 0.04 }, w);
            out.spineZ = nuzzle * 0.04 * w;
            out.chestZ = nuzzle * 0.05 * w;
            out.headZ = nuzzle * 0.15 * wLag;
            out.headX = 0.08 * wLag; // gently tilt slightly up into the pat (+X!)
            out.happy = 0.92 * w;
            out.relaxed = 0.82 * w;
            break;
          }
        }
      }
    }

    if (vrm?.humanoid) {
      setBoneRot(vrm, "leftShoulder", lSh);
      setBoneRot(vrm, "rightShoulder", rSh);
      // Use ZYX Euler order on upper arms so local X axial roll cleanly pitches bent forearms upright!
      setBoneRot(vrm, "leftUpperArm", lU, "ZYX");
      setBoneRot(vrm, "rightUpperArm", rU, "ZYX");
      setBoneRot(vrm, "leftLowerArm", lL);
      setBoneRot(vrm, "rightLowerArm", rL);
      setBoneRot(vrm, "leftHand", lH);
      setBoneRot(vrm, "rightHand", rH);
      setBoneRot(vrm, "hips", hipsRot);
      setBoneRot(vrm, "leftUpperLeg", lLeg);
      setBoneRot(vrm, "rightUpperLeg", rLeg);
      setBoneRot(vrm, "leftLowerLeg", lKnee);
      setBoneRot(vrm, "rightLowerLeg", rKnee);
      setBoneRot(vrm, "leftFoot", lFoot);
      setBoneRot(vrm, "rightFoot", rFoot);
      applyHandCurls(vrm, "left", leftCurls);
      applyHandCurls(vrm, "right", rightCurls);
    }

    return out;
  }
}
