import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { VRM } from "@pixiv/three-vrm";
import {
  createVRMAnimationClip,
  VRMAnimation,
  VRMAnimationLoaderPlugin,
} from "@pixiv/three-vrm-animation";
import { applyRelaxedFingers, type VrmActionId } from "./vrmActions";

// Reusable math temporaries for zero-allocation 2-bone analytical clapping IK
const _cPosLS = new THREE.Vector3();
const _cPosRS = new THREE.Vector3();
const _cPosChest = new THREE.Vector3();
const _cPosNeck = new THREE.Vector3();
const _cMidSh = new THREE.Vector3();
const _cAxisL = new THREE.Vector3();
const _cAxisU = new THREE.Vector3();
const _cAxisF = new THREE.Vector3();
const _cWristCenter = new THREE.Vector3();
const _cTargetW = new THREE.Vector3();
const _cS = new THREE.Vector3();
const _cE0 = new THREE.Vector3();
const _cW0 = new THREE.Vector3();
const _cD = new THREE.Vector3();
const _cDHat = new THREE.Vector3();
const _cPole = new THREE.Vector3();
const _cBend = new THREE.Vector3();
const _cETarget = new THREE.Vector3();
const _cV1 = new THREE.Vector3();
const _cV2 = new THREE.Vector3();
const _cIdxP = new THREE.Vector3();
const _cMidP = new THREE.Vector3();
const _cLitP = new THREE.Vector3();
const _cRestF = new THREE.Vector3();
const _cRestT = new THREE.Vector3();
const _cRestP = new THREE.Vector3();
const _cTgtF = new THREE.Vector3();
const _cTgtT = new THREE.Vector3();
const _cTgtP = new THREE.Vector3();
const _cQOrigUA = new THREE.Quaternion();
const _cQOrigLA = new THREE.Quaternion();
const _cQOrigH = new THREE.Quaternion();
const _cQParentW = new THREE.Quaternion();
const _cQInvParentW = new THREE.Quaternion();
const _cQWorld = new THREE.Quaternion();
const _cQLocalUA = new THREE.Quaternion();
const _cQLocalLA = new THREE.Quaternion();
const _cQLocalH = new THREE.Quaternion();
const _cQHandRestW = new THREE.Quaternion();
const _cQShoulderTarget = new THREE.Quaternion();
const _cEuler = new THREE.Euler();
const _cMatRest = new THREE.Matrix4();
const _cMatTarget = new THREE.Matrix4();
const _cMatDelta = new THREE.Matrix4();

/**
 * Asymmetric crisp clapping open-envelope for one beat cycle u in [0, 1):
 *   u in [0.00, 0.12): crisp palm-to-palm impact hold (open ~= 0)
 *   u in [0.12, 0.56): breezy ease-out opening arc (0 -> 1)
 *   u in [0.56, 1.00): accelerating whip-snap back to contact (1 -> 0)
 */
function evalClapOpen(uRaw: number): number {
  const u = ((uRaw % 1) + 1) % 1;
  if (u < 0.08) {
    return 0.0;
  }
  if (u < 0.58) {
    const t = (u - 0.08) / 0.50;
    return 1.0 - Math.pow(1.0 - t, 2.4);
  }
  const t = (u - 0.58) / 0.42;
  return Math.pow(1.0 - t, 2.5);
}

/**
 * Self-calibrating analytical 2-bone limb IK + finger-bone-calibrated organic clapping
 * overlay for `daily_clapping.vrma`. Combines:
 *   - 5 lively asymmetric-easing claps with elliptical arc trajectory (no robotic straight lines)
 *   - Subtle natural height/tilt asymmetry (right palm slightly higher, left cupping gently)
 *   - Phase-lagged wrist follow-through & graded curved fingers (soft anime hands)
 *   - Breathing elbows & shoulders + returned rhythmic torso/head bounce cue
 */
function applyOrganicClapPose(
  vrm: VRM,
  p: number,
): { bounce: number; sway: number } {
  const h = vrm.humanoid;
  if (!h) return { bounce: 0, sway: 0 };

  const env = smoothstep(0.0, 0.12, p) * (1 - smoothstep(0.86, 1.0, p));
  if (env <= 0.01) return { bounce: 0, sway: 0 };

  const lShoulder = h.getNormalizedBoneNode("leftShoulder");
  const rShoulder = h.getNormalizedBoneNode("rightShoulder");
  const lUA = h.getNormalizedBoneNode("leftUpperArm");
  const rUA = h.getNormalizedBoneNode("rightUpperArm");
  const lLA = h.getNormalizedBoneNode("leftLowerArm");
  const rLA = h.getNormalizedBoneNode("rightLowerArm");
  const lHand = h.getNormalizedBoneNode("leftHand");
  const rHand = h.getNormalizedBoneNode("rightHand");
  const chest = h.getNormalizedBoneNode("chest") ?? h.getNormalizedBoneNode("spine");
  const neck = h.getNormalizedBoneNode("neck") ?? h.getNormalizedBoneNode("head");
  if (!lUA || !rUA || !lLA || !rLA || !lHand || !rHand || !chest || !neck) {
    return { bounce: 0, sway: 0 };
  }

  // 5 brisk cheerful claps across active window p in [0.10, 0.86] (~0.32s per clap)
  const phase = clamp((p - 0.10) / 0.76, 0, 1);
  // Start slightly open (u=0.42) so first beat accelerates smoothly into clap #1
  const beatPos = phase * 4.85 + 0.42;
  const openAmt = evalClapOpen(beatPos);
  const clapBeat = 1.0 - openAmt;
  // Secondary wrist follow-through lags arm translation by ~12% of a beat
  const wristLagOpen = evalClapOpen(beatPos - 0.12);

  // Gentle organic body rhythm: playful left-right sway + crisp beat bounce on impact
  const swayWave = Math.sin(phase * Math.PI * 2.4);
  const impactPulse = Math.pow(clapBeat, 2.2);

  // Breathing shoulders: slightly lifted & tucked inward on each clap, relaxed on open
  const shIn = 0.05 + clapBeat * 0.07;
  const shLift = 0.01 + clapBeat * 0.035;
  if (lShoulder) {
    _cEuler.set(0, -shIn, shLift, "XYZ");
    _cQShoulderTarget.setFromEuler(_cEuler);
    lShoulder.quaternion.slerp(_cQShoulderTarget, env);
  }
  if (rShoulder) {
    _cEuler.set(0, shIn, -shLift, "XYZ");
    _cQShoulderTarget.setFromEuler(_cEuler);
    rShoulder.quaternion.slerp(_cQShoulderTarget, env);
  }

  vrm.scene.updateMatrixWorld(true);
  lUA.getWorldPosition(_cPosLS);
  rUA.getWorldPosition(_cPosRS);
  chest.getWorldPosition(_cPosChest);
  neck.getWorldPosition(_cPosNeck);

  // Exact right-handed torso frame in world space:
  // axisL = character left (+X screen right), axisU = up (+Y), axisF = forward (+Z toward camera)
  const shSpan = Math.max(_cPosLS.distanceTo(_cPosRS), 0.16);
  _cMidSh.addVectors(_cPosLS, _cPosRS).multiplyScalar(0.5);
  _cAxisL.subVectors(_cPosLS, _cPosRS).normalize();
  _cAxisU.subVectors(_cPosNeck, _cPosChest).normalize();
  _cAxisF.crossVectors(_cAxisL, _cAxisU).normalize();
  _cAxisU.crossVectors(_cAxisF, _cAxisL).normalize();

  // Dynamic clapping center over the sailor bow with gentle rhythmic arc & left-right lilt
  const arcLift = impactPulse * 0.015 - Math.sin(openAmt * Math.PI * 0.85) * 0.012;
  const arcFwd = impactPulse * 0.016 - openAmt * 0.012;
  _cWristCenter
    .copy(_cMidSh)
    .addScaledVector(_cAxisL, swayWave * 0.018)
    .addScaledVector(_cAxisU, -0.46 * shSpan + arcLift)
    .addScaledVector(_cAxisF, 1.03 * shSpan + arcFwd);

  // Contact half-gap 0.95cm -> flush palm kiss; open half-gap 7.6cm -> clear lively separation
  const halfGap = 0.0095 + openAmt * 0.0665;

  const solveArm = (
    side: 1 | -1,
    ua: THREE.Object3D,
    la: THREE.Object3D,
    hand: THREE.Object3D,
  ): void => {
    _cQOrigUA.copy(ua.quaternion);
    _cQOrigLA.copy(la.quaternion);
    _cQOrigH.copy(hand.quaternion);

    // Measure exact T-pose rest directions, segment lengths & real finger-bone hand basis
    ua.quaternion.identity();
    la.quaternion.identity();
    hand.quaternion.identity();
    ua.updateMatrixWorld(true);

    ua.getWorldPosition(_cS);
    la.getWorldPosition(_cE0);
    hand.getWorldPosition(_cW0);
    hand.getWorldQuaternion(_cQHandRestW);

    const idxNode = h.getNormalizedBoneNode(side === 1 ? "leftIndexProximal" : "rightIndexProximal");
    const midNode = h.getNormalizedBoneNode(side === 1 ? "leftMiddleProximal" : "rightMiddleProximal");
    const litNode = h.getNormalizedBoneNode(side === 1 ? "leftLittleProximal" : "rightLittleProximal");

    const L1 = _cS.distanceTo(_cE0);
    const L2 = _cE0.distanceTo(_cW0);
    if (L1 < 0.05 || L2 < 0.05) {
      ua.quaternion.copy(_cQOrigUA);
      la.quaternion.copy(_cQOrigLA);
      hand.quaternion.copy(_cQOrigH);
      return;
    }

    // Measure exact rest hand orthonormal frame directly from actual finger bones
    if (idxNode && midNode && litNode) {
      idxNode.getWorldPosition(_cIdxP);
      midNode.getWorldPosition(_cMidP);
      litNode.getWorldPosition(_cLitP);
      _cRestF.subVectors(_cMidP, _cW0).normalize();
      _cRestT.subVectors(_cIdxP, _cLitP);
      _cRestT.addScaledVector(_cRestF, -_cRestT.dot(_cRestF)).normalize();
      if (side === 1) {
        _cRestP.crossVectors(_cRestF, _cRestT).normalize();
      } else {
        _cRestP.crossVectors(_cRestT, _cRestF).normalize();
      }
    } else {
      _cRestF.copy(_cAxisL).multiplyScalar(side);
      _cRestT.copy(_cAxisF);
      _cRestP.copy(_cAxisU).negate();
    }

    _cV1.subVectors(_cE0, _cS).normalize(); // uaRestDir

    // Subtle organic asymmetry: right hand (side=-1) sits ~7mm higher and swings slightly more,
    // left hand (side=+1) gently supports from below, breaking robotic symmetry while meeting flush!
    const sideHeightBias = -side * 0.0065;
    const sideArcDip = -Math.sin(openAmt * Math.PI) * 0.011;
    const sideGapScale = side === -1 ? 1.08 : 0.92;
    _cTargetW
      .copy(_cWristCenter)
      .addScaledVector(_cAxisL, side * halfGap * sideGapScale)
      .addScaledVector(_cAxisU, sideHeightBias + sideArcDip)
      .addScaledVector(_cAxisF, -side * 0.003);

    // 2-bone analytical law of cosines with breathing elbow pole (elbows flare gently on open beats)
    _cD.subVectors(_cTargetW, _cS);
    const rawDist = _cD.length();
    const minDist = Math.abs(L1 - L2) + 0.02;
    const maxDist = L1 + L2 - 0.004;
    const dist = clamp(rawDist, minDist, maxDist);
    _cDHat.copy(_cD).divideScalar(Math.max(rawDist, 1e-5));

    const cosA = clamp((L1 * L1 + dist * dist - L2 * L2) / (2 * L1 * dist), -1, 1);
    const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));

    _cPole
      .set(0, 0, 0)
      .addScaledVector(_cAxisL, side * (0.48 + openAmt * 0.24))
      .addScaledVector(_cAxisU, -0.88 - clapBeat * 0.06)
      .addScaledVector(_cAxisF, -0.10 - openAmt * 0.08)
      .normalize();
    _cBend.copy(_cPole).addScaledVector(_cDHat, -_cPole.dot(_cDHat));
    if (_cBend.lengthSq() < 1e-6) {
      _cBend.copy(_cAxisU).negate();
    } else {
      _cBend.normalize();
    }

    _cETarget
      .copy(_cS)
      .addScaledVector(_cDHat, L1 * cosA)
      .addScaledVector(_cBend, L1 * sinA);

    // Step 1: Rotate upperArm to point exactly at _cETarget
    _cV2.subVectors(_cETarget, _cS).normalize();
    _cQWorld.setFromUnitVectors(_cV1, _cV2);
    if (ua.parent) {
      ua.parent.getWorldQuaternion(_cQParentW);
    } else {
      _cQParentW.identity();
    }
    _cQInvParentW.copy(_cQParentW).invert();
    _cQLocalUA.copy(_cQInvParentW).multiply(_cQWorld).multiply(_cQParentW).normalize();
    ua.quaternion.copy(_cQLocalUA);
    ua.updateMatrixWorld(true);

    // Step 2: Rotate lowerArm so wrist lands precisely on _cTargetW
    la.getWorldPosition(_cE0);
    hand.getWorldPosition(_cW0);
    _cV1.subVectors(_cW0, _cE0).normalize();
    _cV2.subVectors(_cTargetW, _cE0).normalize();
    _cQWorld.setFromUnitVectors(_cV1, _cV2);
    ua.getWorldQuaternion(_cQParentW);
    _cQInvParentW.copy(_cQParentW).invert();
    _cQLocalLA.copy(_cQInvParentW).multiply(_cQWorld).multiply(_cQParentW).normalize();
    la.quaternion.copy(_cQLocalLA);
    la.updateMatrixWorld(true);

    // Step 3: Self-calibrated palm orientation with phase-lagged wrist follow-through & cute slight cross-angle
    // Right fingers tilt slightly more upward-inward, left slightly more angled -> natural anime clap!
    const fingerPitchBias = side === -1 ? 0.09 : -0.07;
    const wristWhipOut = wristLagOpen * 0.34;
    _cTgtF
      .set(0, 0, 0)
      .addScaledVector(_cAxisL, side * (-0.08 + wristWhipOut) + swayWave * 0.06)
      .addScaledVector(_cAxisU, 0.74 + fingerPitchBias)
      .addScaledVector(_cAxisF, 0.65 - wristLagOpen * 0.12)
      .normalize();
    _cTgtP
      .set(0, 0, 0)
      .addScaledVector(_cAxisL, -side * (0.95 - wristLagOpen * 0.10))
      .addScaledVector(_cAxisU, side * 0.14 - 0.03)
      .addScaledVector(_cAxisF, 0.16 + wristLagOpen * 0.34)
      .normalize();

    if (side === 1) {
      _cTgtT.crossVectors(_cTgtP, _cTgtF).normalize();
      _cTgtP.crossVectors(_cTgtF, _cTgtT).normalize();
      _cMatRest.makeBasis(_cRestF, _cRestT, _cRestP).transpose();
      _cMatTarget.makeBasis(_cTgtF, _cTgtT, _cTgtP);
    } else {
      _cTgtT.crossVectors(_cTgtF, _cTgtP).normalize();
      _cTgtP.crossVectors(_cTgtT, _cTgtF).normalize();
      _cMatRest.makeBasis(_cRestF, _cRestP, _cRestT).transpose();
      _cMatTarget.makeBasis(_cTgtF, _cTgtP, _cTgtT);
    }

    _cMatDelta.multiplyMatrices(_cMatTarget, _cMatRest);
    _cQWorld.setFromRotationMatrix(_cMatDelta).multiply(_cQHandRestW).normalize();

    la.getWorldQuaternion(_cQParentW);
    _cQInvParentW.copy(_cQParentW).invert();
    _cQLocalH.copy(_cQInvParentW).multiply(_cQWorld).normalize();

    // Smoothly blend IK solution over raw mocap at intro/outro edges
    ua.quaternion.copy(_cQOrigUA).slerp(_cQLocalUA, env).normalize();
    la.quaternion.copy(_cQOrigLA).slerp(_cQLocalLA, env).normalize();
    hand.quaternion.copy(_cQOrigH).slerp(_cQLocalH, env).normalize();
  };

  solveArm(1, lUA, lLA, lHand);
  solveArm(-1, rUA, rLA, rHand);

  // Soft graded anime finger curl (natural gentle curve instead of stiff flat boards)
  // Fingers relax slightly flatter on palm impact, curl gracefully as hands open
  const relaxFactor = 0.72 + wristLagOpen * 0.45;
  const fingerCurlTable: Array<[
    Parameters<NonNullable<VRM["humanoid"]>["getNormalizedBoneNode"]>[0],
    number,
  ]> = [
    ["leftIndexProximal", 0.12], ["leftIndexIntermediate", 0.14], ["leftIndexDistal", 0.08],
    ["leftMiddleProximal", 0.16], ["leftMiddleIntermediate", 0.18], ["leftMiddleDistal", 0.10],
    ["leftRingProximal", 0.21], ["leftRingIntermediate", 0.23], ["leftRingDistal", 0.13],
    ["leftLittleProximal", 0.27], ["leftLittleIntermediate", 0.28], ["leftLittleDistal", 0.16],
    ["rightIndexProximal", -0.12], ["rightIndexIntermediate", -0.14], ["rightIndexDistal", -0.08],
    ["rightMiddleProximal", -0.16], ["rightMiddleIntermediate", -0.18], ["rightMiddleDistal", -0.10],
    ["rightRingProximal", -0.21], ["rightRingIntermediate", -0.23], ["rightRingDistal", -0.13],
    ["rightLittleProximal", -0.27], ["rightLittleIntermediate", -0.28], ["rightLittleDistal", -0.16],
  ];
  for (const [fb, baseCurl] of fingerCurlTable) {
    const node = h.getNormalizedBoneNode(fb);
    if (!node) continue;
    node.rotation.set(0, 0, baseCurl * relaxFactor * env);
  }
  const lThumb = h.getNormalizedBoneNode("leftThumbProximal");
  const rThumb = h.getNormalizedBoneNode("rightThumbProximal");
  if (lThumb) lThumb.rotation.set(0.14 * env, 0.22 * env, 0.10 * env);
  if (rThumb) rThumb.rotation.set(0.14 * env, -0.22 * env, -0.10 * env);

  return {
    bounce: impactPulse * env,
    sway: swayWave * env,
  };
}

/**
 * Smooths raw 30fps QuaternionKeyframeTracks with 2-pass spherical Gaussian filtering
 * and 2x cubic-like midpoint subdivision so slow delicate motions (like `daily_sleepy.vrma`)
 * play with butter-smooth 120FPS curves and zero capture jitter.
 */
function smoothAndUpsampleClip(clip: THREE.AnimationClip): void {
  const qA = new THREE.Quaternion();
  const qB = new THREE.Quaternion();
  const qC = new THREE.Quaternion();
  const qTmp = new THREE.Quaternion();

  for (let tIdx = 0; tIdx < clip.tracks.length; tIdx++) {
    const track = clip.tracks[tIdx];
    if (!(track instanceof THREE.QuaternionKeyframeTrack)) continue;
    const times = track.times;
    const vals = track.values;
    const n = times.length;
    if (n < 4) continue;

    // 1. Align quaternion hemisphere continuity so slerp/nlerp never flips the long way around
    const buf = new Float32Array(vals.length);
    buf.set(vals);
    for (let i = 1; i < n; i++) {
      const p0 = (i - 1) * 4;
      const p1 = i * 4;
      const dot =
        buf[p0] * buf[p1] +
        buf[p0 + 1] * buf[p1 + 1] +
        buf[p0 + 2] * buf[p1 + 2] +
        buf[p0 + 3] * buf[p1 + 3];
      if (dot < 0) {
        buf[p1] = -buf[p1];
        buf[p1 + 1] = -buf[p1 + 1];
        buf[p1 + 2] = -buf[p1 + 2];
        buf[p1 + 3] = -buf[p1 + 3];
      }
    }

    // 2. Two-pass [0.22, 0.56, 0.22] normalized linear (NLERP) smoothing preserving endpoints
    const scratch = new Float32Array(buf.length);
    for (let pass = 0; pass < 2; pass++) {
      scratch.set(buf);
      for (let i = 1; i < n - 1; i++) {
        const a = (i - 1) * 4;
        const b = i * 4;
        const c = (i + 1) * 4;
        let x = buf[a] * 0.22 + buf[b] * 0.56 + buf[c] * 0.22;
        let y = buf[a + 1] * 0.22 + buf[b + 1] * 0.56 + buf[c + 1] * 0.22;
        let z = buf[a + 2] * 0.22 + buf[b + 2] * 0.56 + buf[c + 2] * 0.22;
        let w = buf[a + 3] * 0.22 + buf[b + 3] * 0.56 + buf[c + 3] * 0.22;
        const inv = 1 / Math.max(Math.hypot(x, y, z, w), 1e-6);
        scratch[b] = x * inv;
        scratch[b + 1] = y * inv;
        scratch[b + 2] = z * inv;
        scratch[b + 3] = w * inv;
      }
      buf.set(scratch);
    }

    // 3. 2x smooth cubic-midpoint upsampling (30fps -> 60fps spline-like density for 120Hz displays)
    const outN = n * 2 - 1;
    const newTimes = new Float32Array(outN);
    const newVals = new Float32Array(outN * 4);
    for (let i = 0; i < n; i++) {
      const dst = i * 2;
      newTimes[dst] = times[i];
      const si = i * 4;
      const di = dst * 4;
      newVals[di] = buf[si];
      newVals[di + 1] = buf[si + 1];
      newVals[di + 2] = buf[si + 2];
      newVals[di + 3] = buf[si + 3];

      if (i < n - 1) {
        newTimes[dst + 1] = (times[i] + times[i + 1]) * 0.5;
        const i0 = Math.max(0, i - 1) * 4;
        const i1 = i * 4;
        const i2 = (i + 1) * 4;
        const i3 = Math.min(n - 1, i + 2) * 4;
        // 4-point Catmull-Rom midpoint weights: [-1/16, 9/16, 9/16, -1/16]
        let mx = -0.0625 * buf[i0] + 0.5625 * buf[i1] + 0.5625 * buf[i2] - 0.0625 * buf[i3];
        let my = -0.0625 * buf[i0 + 1] + 0.5625 * buf[i1 + 1] + 0.5625 * buf[i2 + 1] - 0.0625 * buf[i3 + 1];
        let mz = -0.0625 * buf[i0 + 2] + 0.5625 * buf[i1 + 2] + 0.5625 * buf[i2 + 2] - 0.0625 * buf[i3 + 2];
        let mw = -0.0625 * buf[i0 + 3] + 0.5625 * buf[i1 + 3] + 0.5625 * buf[i2 + 3] - 0.0625 * buf[i3 + 3];
        const inv = 1 / Math.max(Math.hypot(mx, my, mz, mw), 1e-6);
        qA.set(buf[i1], buf[i1 + 1], buf[i1 + 2], buf[i1 + 3]);
        qB.set(buf[i2], buf[i2 + 1], buf[i2 + 2], buf[i2 + 3]);
        qC.set(mx * inv, my * inv, mz * inv, mw * inv);
        // Gentle safety blend with pure slerp midpoint to prevent any overshoot
        qTmp.copy(qA).slerp(qB, 0.5).slerp(qC, 0.65).normalize();
        const mi = (dst + 1) * 4;
        newVals[mi] = qTmp.x;
        newVals[mi + 1] = qTmp.y;
        newVals[mi + 2] = qTmp.z;
        newVals[mi + 3] = qTmp.w;
      }
    }

    clip.tracks[tIdx] = new THREE.QuaternionKeyframeTrack(track.name, newTimes, newVals);
  }
}

/**
 * Silky 120FPS drowsy eyelid, gentle yawn & slow breathing nodding cue for `daily_sleepy.vrma`.
 */
function evalSleepyPolish(p: number): {
  blink: number;
  mouthOh: number;
  bounce: number;
  sway: number;
} {
  const env = smoothstep(0.0, 0.16, p) * (1 - smoothstep(0.84, 1.0, p));
  if (env <= 0.005) return { blink: 0, mouthOh: 0, bounce: 0, sway: 0 };

  // Organic heavy-lidded blink wave: slow droop -> brief drowsy half-open peek -> deep cozy shut
  const droop1 = smoothstep(0.06, 0.28, p) * (1 - smoothstep(0.40, 0.54, p) * 0.52);
  const droop2 = smoothstep(0.56, 0.72, p);
  const lid = clamp(0.42 + droop1 * 0.48 + droop2 * 0.46, 0, 0.96);

  // Soft little yawn around p in [0.30, 0.58]
  const yawnIn = smoothstep(0.30, 0.43, p);
  const yawnOut = 1 - smoothstep(0.46, 0.60, p);
  const mouthOh = yawnIn * yawnOut * 0.36 * env;

  // Slow drowsy breath & sleepy nod-off (gentle dip then tiny sleepy catch-up)
  const slowBreath = Math.sin(p * Math.PI * 3.0);
  const nodDip = Math.sin(clamp((p - 0.14) / 0.72, 0, 1) * Math.PI * 2.0);
  const bounce = (0.38 * nodDip + 0.18 * slowBreath) * env;
  const sway = Math.sin(p * Math.PI * 1.5 + 0.35) * 0.58 * env;

  return {
    blink: lid * env,
    mouthOh,
    bounce,
    sway,
  };
}

export interface VrmaCatalogEntry {
  name: string;
  url: string;
  size: number;
  label?: string;
}

export interface VrmaMotionMeta {
  file: string;
  label: string;
  tag: string;
  line: string;
  particles?: "heart" | "sakura";
  isIdle?: boolean;
  /** Expression cues blended gently over pure-bone .vrma clips */
  mood: {
    happy?: number;
    relaxed?: number;
    winkLeft?: boolean;
    sleepy?: boolean;
    mouthAa?: number;
  };
  /** How strongly mouse gaze layers on top of this motion (0.35..1.0) */
  gazeMix: number;
  /** Horizontal hips drift clamp (meters) so avatar stays cleanly inside narrow desktop window */
  maxDriftX?: number;
  maxDriftZ?: number;
  /** Optional playback speed multiplier */
  timeScale?: number;
}

export interface VrmaFrameState {
  active: boolean;
  playingOneShot: boolean;
  currentFile: string;
  gazeMix: number;
  happy: number;
  relaxed: number;
  blinkLeft: number;
  blinkRight: number;
  mouthAa: number;
  mouthOh: number;
  /** Optional rhythmic secondary motion cues (applied safely via additive gaze channel) */
  rhythmBounce: number;
  rhythmSway: number;
}

export const BUILTIN_VRMA_META: Record<string, VrmaMotionMeta> = {
  "idle_loop.vrma": {
    file: "idle_loop.vrma",
    label: "自然呼吸待机",
    tag: "待机",
    line: "静静陪在你身边呢～",
    isIdle: true,
    mood: { relaxed: 0.14 },
    gazeMix: 1.0,
    maxDriftX: 0.06,
    maxDriftZ: 0.04,
  },
  "vrma_02_greeting.vrma": {
    file: "vrma_02_greeting.vrma",
    label: "礼貌鞠躬问候",
    tag: "鞠躬",
    line: "请多关照～今天也会好好陪着你的！",
    particles: "sakura",
    mood: { happy: 0.82, relaxed: 0.32 },
    gazeMix: 0.45,
    maxDriftX: 0.09,
    maxDriftZ: 0.06,
  },
  "vrma_03_peace.vrma": {
    file: "vrma_03_peace.vrma",
    label: "剪刀手比耶 Wink",
    tag: "比耶",
    line: "耶～眨眨眼，有没有被可爱到呀？",
    particles: "heart",
    mood: { happy: 0.84, relaxed: 0.28, winkLeft: true, mouthAa: 0.20 },
    gazeMix: 0.45,
    maxDriftX: 0.09,
    maxDriftZ: 0.06,
  },
  "vrma_04_shoot.vrma": {
    file: "vrma_04_shoot.vrma",
    label: "发射心动光波",
    tag: "心动射击",
    line: "Biu～接住我发射的心动光波吧！",
    particles: "heart",
    mood: { happy: 0.88, relaxed: 0.26, winkLeft: true, mouthAa: 0.24 },
    gazeMix: 0.42,
    maxDriftX: 0.09,
    maxDriftZ: 0.06,
  },
  "vrma_05_spin.vrma": {
    file: "vrma_05_spin.vrma",
    label: "轻盈转圈展示",
    tag: "转圈",
    line: "转个圈圈给你看～这身好看吗？",
    particles: "sakura",
    mood: { happy: 0.90, relaxed: 0.30, mouthAa: 0.16 },
    gazeMix: 0.25,
    maxDriftX: 0.08,
    maxDriftZ: 0.06,
  },
  "vrma_06_model_pose.vrma": {
    file: "vrma_06_model_pose.vrma",
    label: "偶像杂志摆拍",
    tag: "摆拍",
    line: "咔嚓～这个角度是不是超上镜！",
    particles: "sakura",
    mood: { happy: 0.78, relaxed: 0.30 },
    gazeMix: 0.48,
    maxDriftX: 0.09,
    maxDriftZ: 0.06,
  },
  "vrma_01_showcase.vrma": {
    file: "vrma_01_showcase.vrma",
    label: "全身可爱展示",
    tag: "展示",
    line: "哒哒～从头到脚都整理得漂漂亮亮哟！",
    particles: "sakura",
    mood: { happy: 0.84, relaxed: 0.28 },
    gazeMix: 0.40,
    maxDriftX: 0.09,
    maxDriftZ: 0.06,
  },
  "vrma_07_squat.vrma": {
    file: "vrma_07_squat.vrma",
    label: "元气热身运动",
    tag: "热身",
    line: "久坐对身体不好，跟我一起活动一下吧！",
    particles: "sakura",
    mood: { happy: 0.82, relaxed: 0.24, mouthAa: 0.18 },
    gazeMix: 0.45,
    maxDriftX: 0.08,
    maxDriftZ: 0.06,
  },
  "daily_clapping.vrma": {
    file: "daily_clapping.vrma",
    label: "开心拍手鼓掌",
    tag: "鼓掌",
    line: "啪啪啪～你真的太棒啦！",
    particles: "sakura",
    mood: { happy: 0.92, relaxed: 0.34, mouthAa: 0.26 },
    gazeMix: 0.55,
    maxDriftX: 0.08,
    maxDriftZ: 0.05,
    timeScale: 0.72,
  },
  "daily_blush.vrma": {
    file: "daily_blush.vrma",
    label: "害羞脸红扭捏",
    tag: "害羞",
    line: "唔哇……一直盯着我看会不好意思的啦！",
    particles: "heart",
    mood: { relaxed: 0.86, happy: 0.42 },
    gazeMix: 0.55,
    maxDriftX: 0.07,
    maxDriftZ: 0.05,
  },
  "daily_jump.vrma": {
    file: "daily_jump.vrma",
    label: "开心原地小跳",
    tag: "开心",
    line: "好耶！今天也是超棒的一天！",
    particles: "sakura",
    mood: { happy: 0.96, relaxed: 0.32, mouthAa: 0.34 },
    gazeMix: 0.48,
    maxDriftX: 0.08,
    maxDriftZ: 0.05,
  },
  "daily_look_around.vrma": {
    file: "daily_look_around.vrma",
    label: "好奇东张西望",
    tag: "好奇",
    line: "嗯哼～屏幕这边有什么好玩的事呀？",
    mood: { relaxed: 0.32 },
    gazeMix: 0.45,
    maxDriftX: 0.07,
    maxDriftZ: 0.05,
  },
  "daily_relax.vrma": {
    file: "daily_relax.vrma",
    label: "慵懒伸展放松",
    tag: "放松",
    line: "呼啊～放松一下肩膀，别太累着自己哟～",
    mood: { relaxed: 0.88, happy: 0.25 },
    gazeMix: 0.55,
    maxDriftX: 0.07,
    maxDriftZ: 0.05,
  },
  "daily_thinking.vrma": {
    file: "daily_thinking.vrma",
    label: "歪头认真思考",
    tag: "思考",
    line: "唔……让我想想接下来做什么好呢～",
    mood: { relaxed: 0.38 },
    gazeMix: 0.52,
    maxDriftX: 0.07,
    maxDriftZ: 0.05,
  },
  "daily_sleepy.vrma": {
    file: "daily_sleepy.vrma",
    label: "困倦眯眼打盹",
    tag: "犯困",
    line: "呼唔……有点困困的了，要不要一起小憩一会儿？",
    mood: { relaxed: 0.92, sleepy: true },
    gazeMix: 0.32,
    maxDriftX: 0.06,
    maxDriftZ: 0.04,
    timeScale: 0.78,
  },
  "daily_goodbye.vrma": {
    file: "daily_goodbye.vrma",
    label: "元气挥手打招呼",
    tag: "挥手",
    line: "嗨嗨～我一直都在这里陪着你哟！",
    particles: "sakura",
    mood: { happy: 0.90, relaxed: 0.32, mouthAa: 0.24 },
    gazeMix: 0.55,
    maxDriftX: 0.08,
    maxDriftZ: 0.05,
    timeScale: 0.88,
  },
};

/** Maps semantic pet actions to high-quality real mocap .vrma files */
export const SEMANTIC_ACTION_TO_VRMA: Partial<Record<VrmActionId, string>> = {
  wave: "daily_goodbye.vrma",
  wink: "vrma_03_peace.vrma",
  heart: "vrma_04_shoot.vrma",
  spin: "vrma_05_spin.vrma",
  cheer: "daily_jump.vrma",
  shy: "daily_blush.vrma",
  stretch: "daily_relax.vrma",
};

/** Curated interactive cycle order for the hover dock "动作" button */
const DOCK_CYCLE_PREFERRED = [
  "daily_goodbye.vrma",
  "daily_clapping.vrma",
  "vrma_03_peace.vrma",
  "daily_blush.vrma",
  "vrma_04_shoot.vrma",
  "daily_jump.vrma",
  "vrma_05_spin.vrma",
  "vrma_06_model_pose.vrma",
  "daily_thinking.vrma",
  "daily_relax.vrma",
  "vrma_02_greeting.vrma",
];

/** Gentle ambient motions triggered automatically every ~22–36s during idle */
export const VRMA_AMBIENT_POOL = [
  "daily_look_around.vrma",
  "daily_relax.vrma",
  "daily_thinking.vrma",
  "daily_clapping.vrma",
  "daily_goodbye.vrma",
  "vrma_03_peace.vrma",
];

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / Math.max(edge1 - edge0, 1e-5), 0, 1);
  return t * t * (3 - 2 * t);
}

export function getVrmaMeta(filename: string): VrmaMotionMeta {
  const lower = filename.toLowerCase();
  const preset = BUILTIN_VRMA_META[lower];
  if (preset) return preset;
  const clean = filename.replace(/\.vrma$/i, "").replace(/[_-]+/g, " ");
  return {
    file: filename,
    label: clean || "自定义动捕",
    tag: "动捕",
    line: `播放动捕动作：${clean || filename}`,
    particles: "sakura",
    mood: { happy: 0.65 },
    gazeMix: 0.45,
    maxDriftX: 0.10,
    maxDriftZ: 0.08,
  };
}

/**
 * Stabilizes the `hips.position` track of a generated VRM AnimationClip so:
 * 1) The avatar's feet stay grounded at its true rest hips height regardless of mocap actor height.
 * 2) Wide lateral/forward walking offsets stay gracefully centered inside the transparent pet window.
 */
function normalizeHipsTrack(
  clip: THREE.AnimationClip,
  restHipsPos: THREE.Vector3,
  maxDriftX: number,
  maxDriftZ: number,
): void {
  for (const track of clip.tracks) {
    if (!track.name.endsWith(".position")) continue;
    const lower = track.name.toLowerCase();
    if (!lower.includes("hips")) continue;
    const vals = track.values;
    if (vals.length < 3) continue;

    const x0 = vals[0];
    const y0 = vals[1];
    const z0 = vals[2];

    for (let i = 0; i < vals.length; i += 3) {
      const dx = (vals[i] - x0) * 0.55;
      const dy = (vals[i + 1] - y0) * 0.88;
      const dz = (vals[i + 2] - z0) * 0.45;
      vals[i] = restHipsPos.x + clamp(dx, -maxDriftX, maxDriftX);
      vals[i + 1] = Math.max(restHipsPos.y * 0.45, restHipsPos.y + dy);
      vals[i + 2] = restHipsPos.z + clamp(dz, -maxDriftZ, maxDriftZ);
    }
  }
}

/**
 * Native VRMA (.vrma) Motion-Capture Engine built on `@pixiv/three-vrm-animation` + `THREE.AnimationMixer`.
 * Supports seamless CrossFade transitions between `idle_loop.vrma` and one-shot mocap clips,
 * automatic rest-height grounding, custom user `.vrma` hot-loading, and additive gaze compatibility.
 */
export class VrmaMotionEngine {
  private readonly loader: GLTFLoader;
  private readonly animCache = new Map<string, VRMAnimation>();
  private readonly loadingPromises = new Map<string, Promise<VRMAnimation | null>>();
  private static readonly MAX_CACHED_ANIMS = 6;

  private catalog: VrmaCatalogEntry[] = [];
  private catalogLoaded = false;

  private vrm: VRM | null = null;
  private restHipsPos = new THREE.Vector3(0, 0.9, 0);
  private mixer: THREE.AnimationMixer | null = null;
  private boundClips = new Map<string, THREE.AnimationClip>();

  private idleAction: THREE.AnimationAction | null = null;
  private idleFile = "";
  private activeOneShot: THREE.AnimationAction | null = null;
  private activeOneShotMeta: VrmaMotionMeta | null = null;
  private activeOneShotDuration = 0;
  private activeOneShotStartedAt = 0;
  private activeOneShotFadingOut = false;

  private cycleIndex = 0;
  private attachToken = 0;
  private playSeq = 0;

  constructor() {
    this.loader = new GLTFLoader();
    this.loader.register((parser) => new VRMAnimationLoaderPlugin(parser));
  }

  getCatalog(): VrmaCatalogEntry[] {
    return this.catalog;
  }

  hasIdleActive(): boolean {
    return this.idleAction !== null && this.mixer !== null;
  }

  isActive(): boolean {
    return this.mixer !== null && (this.idleAction !== null || this.activeOneShot !== null);
  }

  isPlayingOneShot(): boolean {
    return this.activeOneShot !== null && !this.activeOneShotFadingOut;
  }

  getCurrentMotionFile(): string {
    if (this.activeOneShot && this.activeOneShotMeta) {
      return this.activeOneShotMeta.file;
    }
    return this.idleFile;
  }

  async refreshCatalog(): Promise<VrmaCatalogEntry[]> {
    try {
      const resp = await fetch("/api/vrm/animations", { cache: "no-store" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = (await resp.json()) as { animations?: VrmaCatalogEntry[] };
      this.catalog = (data.animations ?? []).map((entry) => ({
        ...entry,
        label: getVrmaMeta(entry.name).label,
      }));
      this.catalogLoaded = true;
    } catch {
      // Leave existing catalog intact (e.g., standalone Vite preview without Go host)
      this.catalogLoaded = true;
    }
    return this.catalog;
  }

  findEntry(nameOrFile: string): VrmaCatalogEntry | undefined {
    const lower = nameOrFile.trim().toLowerCase();
    return this.catalog.find((e) => e.name.toLowerCase() === lower);
  }

  resolveSemanticFile(id: VrmActionId): string | null {
    const mapped = SEMANTIC_ACTION_TO_VRMA[id];
    if (!mapped) return null;
    return this.findEntry(mapped)?.name ?? null;
  }

  pickNextCycleFile(): string | null {
    const interactive = this.catalog.filter((e) => !getVrmaMeta(e.name).isIdle);
    if (interactive.length === 0) return null;

    // Order curated motions first, then any extra user-dropped .vrma files!
    const ordered: VrmaCatalogEntry[] = [];
    const seen = new Set<string>();
    for (const pref of DOCK_CYCLE_PREFERRED) {
      const hit = interactive.find((e) => e.name.toLowerCase() === pref);
      if (hit) {
        ordered.push(hit);
        seen.add(hit.name.toLowerCase());
      }
    }
    for (const item of interactive) {
      if (!seen.has(item.name.toLowerCase())) {
        ordered.push(item);
      }
    }

    const chosen = ordered[this.cycleIndex % ordered.length];
    this.cycleIndex++;
    return chosen.name;
  }

  pickRandomAmbientFile(): string | null {
    const available = VRMA_AMBIENT_POOL.filter((f) => Boolean(this.findEntry(f)));
    if (available.length === 0) return null;
    return available[Math.floor(Math.random() * available.length)];
  }

  private async loadVrmaAsset(url: string): Promise<VRMAnimation | null> {
    const cached = this.animCache.get(url);
    if (cached) {
      // Refresh LRU recency
      this.animCache.delete(url);
      this.animCache.set(url, cached);
      return cached;
    }

    const inFlight = this.loadingPromises.get(url);
    if (inFlight) return inFlight;

    const promise = (async () => {
      try {
        const gltf = await this.loader.loadAsync(url);
        const list = gltf.userData?.vrmAnimations as VRMAnimation[] | undefined;
        const first = list?.[0] ?? null;
        if (first) {
          this.animCache.set(url, first);
          // Evict oldest non-idle animation to keep memory footprint lean
          if (this.animCache.size > VrmaMotionEngine.MAX_CACHED_ANIMS) {
            for (const key of this.animCache.keys()) {
              if (key.toLowerCase().includes("idle")) continue;
              this.animCache.delete(key);
              if (this.animCache.size <= VrmaMotionEngine.MAX_CACHED_ANIMS) break;
            }
          }
        }
        return first;
      } catch {
        return null;
      } finally {
        this.loadingPromises.delete(url);
      }
    })();

    this.loadingPromises.set(url, promise);
    return promise;
  }

  private getOrBindClip(entry: VrmaCatalogEntry, vrmAnim: VRMAnimation): THREE.AnimationClip | null {
    if (!this.vrm) return null;
    const key = entry.name.toLowerCase();
    const existing = this.boundClips.get(key);
    if (existing) return existing;

    const clip = createVRMAnimationClip(vrmAnim, this.vrm);
    const meta = getVrmaMeta(entry.name);
    normalizeHipsTrack(
      clip,
      this.restHipsPos,
      meta.maxDriftX ?? 0.09,
      meta.maxDriftZ ?? 0.06,
    );
    // Smooth and 2x upsample delicate slow clips (eliminates 30fps jitter at 120Hz!)
    if (key === "daily_sleepy.vrma" || key === "daily_relax.vrma" || key === "daily_thinking.vrma" || key === "idle_loop.vrma") {
      smoothAndUpsampleClip(clip);
    }
    this.boundClips.set(key, clip);
    return clip;
  }

  detachVrm(): void {
    this.attachToken++;
    this.playSeq++;
    if (this.mixer) {
      this.mixer.stopAllAction();
      if (this.vrm) {
        this.mixer.uncacheRoot(this.vrm.scene);
      }
      this.mixer = null;
    }
    this.vrm = null;
    this.boundClips.clear();
    this.idleAction = null;
    this.idleFile = "";
    this.activeOneShot = null;
    this.activeOneShotMeta = null;
    this.activeOneShotFadingOut = false;
  }

  async attachVrm(vrm: VRM): Promise<boolean> {
    this.detachVrm();
    const myAttach = this.attachToken;
    this.vrm = vrm;
    this.mixer = new THREE.AnimationMixer(vrm.scene);

    const hipsNode = vrm.humanoid?.getNormalizedBoneNode("hips");
    if (hipsNode) {
      this.restHipsPos.copy(hipsNode.position);
    } else {
      this.restHipsPos.set(0, 0.9, 0);
    }

    if (!this.catalogLoaded) {
      await this.refreshCatalog();
    }
    if (myAttach !== this.attachToken || this.vrm !== vrm || !this.mixer) {
      return false;
    }

    const idleEntry =
      this.findEntry("idle_loop.vrma") ??
      this.catalog.find((e) => e.name.toLowerCase().includes("idle"));
    if (!idleEntry) {
      return false;
    }

    const vrmAnim = await this.loadVrmaAsset(idleEntry.url);
    if (!vrmAnim || myAttach !== this.attachToken || this.vrm !== vrm || !this.mixer) {
      return false;
    }

    const clip = this.getOrBindClip(idleEntry, vrmAnim);
    if (!clip) return false;

    const action = this.mixer.clipAction(clip);
    action.setLoop(THREE.LoopRepeat, Infinity);
    this.idleAction = action;
    this.idleFile = idleEntry.name;

    if (!this.activeOneShot) {
      action.reset().play();
    }
    return true;
  }

  async playFile(filename: string, nowMs = performance.now()): Promise<VrmaMotionMeta | null> {
    if (!this.vrm || !this.mixer) return null;
    let entry = this.findEntry(filename);
    if (!entry) {
      await this.refreshCatalog();
      entry = this.findEntry(filename);
    }
    if (!entry) return null;

    const meta = getVrmaMeta(entry.name);
    const seq = ++this.playSeq;
    const myAttach = this.attachToken;
    const vrmAnim = await this.loadVrmaAsset(entry.url);
    if (!vrmAnim || seq !== this.playSeq || myAttach !== this.attachToken || !this.mixer || !this.vrm) {
      return null;
    }

    const clip = this.getOrBindClip(entry, vrmAnim);
    if (!clip) return null;

    if (meta.isIdle) {
      if (!this.idleAction) {
        const action = this.mixer.clipAction(clip);
        action.setLoop(THREE.LoopRepeat, Infinity);
        this.idleAction = action;
        this.idleFile = entry.name;
      }
      this.returnToIdle(0.38);
      return meta;
    }

    const nextAction = this.mixer.clipAction(clip);
    nextAction.enabled = true;
    nextAction.setLoop(THREE.LoopOnce, 1);
    nextAction.clampWhenFinished = true;
    nextAction.timeScale = meta.timeScale ?? 1.0;
    nextAction.reset();

    const fadeSec = meta.mood.sleepy ? 0.56 : 0.32;
    const prevOneShot = this.activeOneShot;
    if (prevOneShot && prevOneShot !== nextAction) {
      prevOneShot.fadeOut(fadeSec * 0.85);
    }
    if (this.idleAction && this.idleAction.isRunning()) {
      this.idleAction.fadeOut(fadeSec);
    }

    nextAction.fadeIn(fadeSec).play();
    this.activeOneShot = nextAction;
    this.activeOneShotMeta = meta;
    this.activeOneShotDuration = Math.max(clip.duration / nextAction.timeScale, 0.5);
    this.activeOneShotStartedAt = nowMs;
    this.activeOneShotFadingOut = false;
    return meta;
  }

  async uploadAndPlayFile(file: File): Promise<{ ok: boolean; meta?: VrmaMotionMeta; error?: string }> {
    try {
      const resp = await fetch(`/api/vrm/animations/upload?name=${encodeURIComponent(file.name)}`, {
        method: "POST",
        body: file,
      });
      if (resp.ok) {
        const res = (await resp.json()) as { name: string; url: string };
        // Clear any stale cache entry for overwritten file
        this.animCache.delete(res.url);
        this.boundClips.delete(res.name.toLowerCase());
        await this.refreshCatalog();
        const meta = await this.playFile(res.name, performance.now());
        if (meta) return { ok: true, meta };
        return { ok: false, error: "动捕文件已保存，但解析失败" };
      }
      return { ok: false, error: `上传失败 (HTTP ${resp.status})` };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  stopOneShotAndReturnIdle(): void {
    this.returnToIdle(0.32);
  }

  private returnToIdle(fadeSec: number): void {
    if (this.activeOneShot) {
      this.activeOneShot.fadeOut(fadeSec);
      this.activeOneShotFadingOut = true;
    }
    if (this.idleAction) {
      this.idleAction.enabled = true;
      this.idleAction.reset().fadeIn(fadeSec).play();
    }
  }

  step(dtSec: number, nowMs: number, dozeMode: boolean): VrmaFrameState {
    const out: VrmaFrameState = {
      active: false,
      playingOneShot: false,
      currentFile: "",
      gazeMix: 1.0,
      happy: 0,
      relaxed: 0,
      blinkLeft: 0,
      blinkRight: 0,
      mouthAa: 0,
      mouthOh: 0,
      rhythmBounce: 0,
      rhythmSway: 0,
    };

    if (!this.mixer || !this.vrm) return out;
    if (!this.idleAction && !this.activeOneShot) return out;

    const dt = clamp(dtSec, 0.001, 0.05);
    this.mixer.update(dt);
    out.active = true;

    // Gentle speed modulation when dozing in idle
    if (this.idleAction) {
      this.idleAction.timeScale = dozeMode ? 0.55 : 1.0;
    }

    if (this.activeOneShot && this.activeOneShotMeta) {
      const elapsedSec = (nowMs - this.activeOneShotStartedAt) * 0.001;
      const dur = this.activeOneShotDuration;
      const fadeLead = this.activeOneShotMeta.mood.sleepy
        ? Math.min(0.62, dur * 0.24)
        : Math.min(0.42, dur * 0.22);

      if (!this.activeOneShotFadingOut && elapsedSec >= dur - fadeLead) {
        this.returnToIdle(fadeLead);
      }

      if (elapsedSec >= dur + 0.08) {
        this.activeOneShot.stop();
        this.activeOneShot = null;
        this.activeOneShotMeta = null;
        this.activeOneShotFadingOut = false;
      } else {
        const meta = this.activeOneShotMeta;
        const p = clamp(elapsedSec / Math.max(dur, 0.1), 0, 1);
        const env = smoothstep(0.0, 0.14, p) * (1 - smoothstep(0.82, 1.0, p));

        out.playingOneShot = !this.activeOneShotFadingOut;
        out.currentFile = meta.file;
        out.gazeMix = 1.0 - (1.0 - meta.gazeMix) * env;
        out.happy = (meta.mood.happy ?? 0) * env;
        out.relaxed = (meta.mood.relaxed ?? 0) * env;

        if (meta.mood.mouthAa) {
          out.mouthAa = meta.mood.mouthAa * env * (0.45 + 0.55 * Math.sin(p * Math.PI * 3.0));
        }
        if (meta.mood.winkLeft) {
          const winkEnv = smoothstep(0.20, 0.30, p) * (1 - smoothstep(0.68, 0.80, p));
          out.blinkLeft = 0.96 * winkEnv;
        }
        if (meta.mood.sleepy) {
          const sp = evalSleepyPolish(p);
          out.blinkLeft = sp.blink;
          out.blinkRight = sp.blink;
          out.mouthOh = Math.max(out.mouthOh, sp.mouthOh);
          out.rhythmBounce = sp.bounce;
          out.rhythmSway = sp.sway;
        }
        if (meta.file.toLowerCase() === "daily_clapping.vrma") {
          const cue = applyOrganicClapPose(this.vrm, p);
          out.rhythmBounce = cue.bounce;
          out.rhythmSway = cue.sway;
        }
      }
    } else {
      // Idle loop (idle_loop.vrma has 22 core bones without finger tracks -> apply soft relaxed hand curve!)
      out.currentFile = this.idleFile;
      out.gazeMix = 1.0;
      out.relaxed = 0.12;
      applyRelaxedFingers(this.vrm);
    }

    return out;
  }
}
