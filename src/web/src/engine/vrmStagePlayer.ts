import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { VRM, VRMLoaderPlugin, VRMUtils } from "@pixiv/three-vrm";
import type { FramingMode, HitResult, HitZone } from "../bridge/hostBridge";
import type { GazePhysics, GazePhysicsSnapshot } from "./gazePhysics";
import {
  VrmActionController,
  type VrmActionId,
  type VrmActionMeta,
} from "./vrmActions";
import {
  VrmaMotionEngine,
  type VrmaCatalogEntry,
  type VrmaMotionMeta,
} from "./vrmaMotionEngine";

export interface VrmMotionFeedback {
  id: string;
  label: string;
  tag: string;
  line: string;
  durationMs: number;
  particles?: "heart" | "sakura";
  source: "vrma" | "procedural";
}

export interface VrmModelInfo {
  name: string;
  url: string;
  kind: "vrm" | "glb";
  size: number;
}

export interface VrmLoadStatus {
  loaded: boolean;
  name: string;
  label: string;
  kind: "vrm" | "glb";
  error?: string;
}

const VRM_FRIENDLY_LABELS: Record<string, string> = {
  "shiori_01_sailor_twinbun.vrm": "樱粉双丸子·水手服",
  "shiori_02_magic_academy.vrm": "樱粉双马尾·魔法学院",
  "shiori_03_alchemy_dress.vrm": "樱粉呆毛·炼金洋装",
  "shiori_04_sailor_coat.vrm": "樱粉直发·水手风衣",
  "shiori_05_neko_maid.vrm": "樱粉猫耳·经典女仆",
  "sample_seed_san.vrm": "Seed-san 示范模型（VRM 1.0）",
  "shiori-3d-sample.glb": "Shiori 原创 3D 样例",
};

export function friendlyVrmLabel(filename: string): string {
  const lower = filename.toLowerCase();
  if (VRM_FRIENDLY_LABELS[lower]) return VRM_FRIENDLY_LABELS[lower];
  return filename.replace(/\.(vrm|glb)$/i, "");
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function easeOutCubic(t: number): number {
  const u = 1 - clamp(t, 0, 1);
  return 1 - u * u * u;
}

/**
 * Custom AIRI-grade Japanese Anime NPR / MToon-inspired shader for static/rigged GLB models:
 * - Soft two-tone cel-shading with warm sakura-peach shade tint (eliminates cold gray plaster shadow)
 * - Gentle spherical face-lighting blend so anime faces stay clean, bright, and porcelain-soft
 * - Delicate warm-sakura Fresnel Rim Light that gives rich 3D figurine separation over any wallpaper
 */
function createAnimeCelMaterial(baseMap: THREE.Texture | null, baseColor: THREE.Color, isSkinned: boolean): THREE.ShaderMaterial {
  if (baseMap) {
    baseMap.colorSpace = THREE.SRGBColorSpace;
    baseMap.needsUpdate = true;
  }

  return new THREE.ShaderMaterial({
    transparent: false,
    side: THREE.DoubleSide,
    uniforms: {
      uMap: { value: baseMap },
      uHasMap: { value: baseMap ? 1.0 : 0.0 },
      uBaseColor: { value: baseColor.clone() },
      uLightDir: { value: new THREE.Vector3(0.32, 0.52, 0.79).normalize() },
      uShadeColor: { value: new THREE.Color(0xe6bcc4) }, // warm sakura-peach shadow tint
      uRimColor: { value: new THREE.Color(0xfff0f4) },   // soft warm-white sakura rim glow
      uRimStrength: { value: 0.34 },
      uRimPower: { value: 3.0 },
    },
    vertexShader: `
      #include <common>
      #include <skinning_pars_vertex>
      varying vec2 vUv;
      varying vec3 vNormalView;
      varying vec3 vViewPos;
      varying float vHeightNorm;

      void main() {
        vUv = uv;
        vHeightNorm = clamp(position.y / 1.58, 0.0, 1.0);

        #include <skinbase_vertex>
        vec3 objectNormal = vec3(normal);
        #include <skinnormal_vertex>
        vec3 transformed = vec3(position);
        #include <skinning_vertex>

        vec4 mvPosition = modelViewMatrix * vec4(transformed, 1.0);
        vViewPos = -mvPosition.xyz;
        vNormalView = normalize(normalMatrix * objectNormal);
        gl_Position = projectionMatrix * mvPosition;
      }
    `,
    fragmentShader: `
      uniform sampler2D uMap;
      uniform float uHasMap;
      uniform vec3 uBaseColor;
      uniform vec3 uLightDir;
      uniform vec3 uShadeColor;
      uniform vec3 uRimColor;
      uniform float uRimStrength;
      uniform float uRimPower;

      varying vec2 vUv;
      varying vec3 vNormalView;
      varying vec3 vViewPos;
      varying float vHeightNorm;

      void main() {
        vec4 tex = uHasMap > 0.5 ? texture2D(uMap, vUv) : vec4(1.0);
        vec3 albedo = tex.rgb * uBaseColor;

        vec3 N = length(vNormalView) > 0.0001 ? normalize(vNormalView) : vec3(0.0, 0.0, 1.0);
        if (!gl_FrontFacing) N = -N;
        vec3 V = length(vViewPos) > 0.0001 ? normalize(vViewPos) : vec3(0.0, 0.0, 1.0);
        vec3 L = normalize(uLightDir);

        // Soften normals slightly around the face/head region (y > 0.74) like anime MToon face-normal transfer
        float headMask = smoothstep(0.74, 0.84, vHeightNorm);
        vec3 faceDir = vec3(N.x * 0.45, N.y * 0.45 + 0.14, max(N.z, 0.68));
        vec3 softFaceN = normalize(mix(N, faceDir, headMask * 0.62));

        float ndl = dot(softFaceN, L);
        // Smooth two-step anime cel ramp (bright lit side, soft warm-tinted shadow side)
        float celRamp = smoothstep(-0.18, 0.38, ndl);
        vec3 shaded = albedo * mix(uShadeColor * 0.86, vec3(0.99, 0.98, 0.97), celRamp);

        // Subtle upward ambient skylight fill so under-chin & skirt pleats never go muddy black
        float hemi = clamp(N.y * 0.5 + 0.5, 0.0, 1.0);
        shaded += albedo * mix(vec3(0.035, 0.025, 0.035), vec3(0.045, 0.048, 0.055), hemi);

        // Safe NaN-free AIRI-style Fresnel Rim Light on silhouette edges
        float ndv = clamp(dot(N, V), 0.0, 1.0);
        float fresnel = pow(max(1.0 - ndv, 0.0001), uRimPower);
        float rimMask = smoothstep(0.28, 0.92, fresnel) * mix(0.60, 1.0, headMask);
        vec3 finalCol = shaded + uRimColor * rimMask * uRimStrength * (0.45 + 0.55 * celRamp);

        // Gentle filmic shoulder to prevent blown highlights on white sailor collar & skin
        finalCol = clamp(finalCol / (1.0 + max(finalCol - 0.82, vec3(0.0)) * 0.42), 0.0, 1.0);

        gl_FragColor = vec4(finalCol, 1.0);
        #include <colorspace_fragment>
      }
    `,
    defines: isSkinned ? {} : {},
  });
}

/**
 * AIRI-inspired Three.js + @pixiv/three-vrm transparent 3D stage renderer.
 * Supports BOTH:
 * 1) Native VRoid Studio `.vrm` models (MToon, SpringBone hair physics, blink/happy expressions, lookAt)
 * 2) Refined Blender `.glb` models (upgraded automatically to custom anime NPR cel-shading + rigged gaze/breathing)
 */
export class VrmStagePlayer {
  readonly canvas: HTMLCanvasElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly loader: GLTFLoader;

  private rootGroup: THREE.Group | null = null;
  private vrm: VRM | null = null;
  private rigBones: Partial<Record<"hips" | "spine" | "chest" | "neck" | "head", THREE.Object3D>> = {};
  private modelKind: "vrm" | "glb" = "glb";
  private modelName = "";
  private modelHeight = 1.58;
  private eyeAnchorY = 1.33;
  private availableModels: VrmModelInfo[] = [];

  private framing: FramingMode = "bust";
  private camPos = new THREE.Vector3(0, 1.32, 1.48);
  private camTarget = new THREE.Vector3(0, 1.24, 0);
  private camFromPos = new THREE.Vector3();
  private camToPos = new THREE.Vector3();
  private camFromTarget = new THREE.Vector3();
  private camToTarget = new THREE.Vector3();
  private camAnimStartMs = 0;
  private readonly camAnimDurationMs = 380;

  // VRM blink, mocap (.vrma), procedural fallback actions & expression timers
  private readonly actions = new VrmActionController();
  private readonly vrma = new VrmaMotionEngine();
  private readonly tmpAddEuler = new THREE.Euler(0, 0, 0, "YXZ");
  private readonly tmpClampEuler = new THREE.Euler(0, 0, 0, "YXZ");
  private readonly tmpAddQuat = new THREE.Quaternion();
  private readonly tmpBeforeQuat = new THREE.Quaternion();
  private readonly tmpInvQuat = new THREE.Quaternion();
  private readonly lastAppliedGaze = new Map<THREE.Object3D, THREE.Quaternion>();
  private nextBlinkMs = 0;
  private blinkPhase = 0;
  private dozeLidLevel = 0;
  private happyUntilMs = 0;
  private reactionBoost = 0;
  private baseRootPos = new THREE.Vector3(0, 0, 0);

  // Synchronous 96x96 offscreen alpha hit-testing canvas (zero-stall click-through)
  private readonly sampleCanvas: HTMLCanvasElement;
  private readonly sampleCtx: CanvasRenderingContext2D;
  private sampleData: Uint8ClampedArray | null = null;
  private lastSampleMs = 0;

  // LookAt dummy target for VRM eyes
  private readonly lookAtTarget = new THREE.Object3D();

  constructor(canvas: HTMLCanvasElement, private readonly gazePhysics: GazePhysics) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      alpha: true,
      antialias: true,
      precision: "highp",
      premultipliedAlpha: true,
      preserveDrawingBuffer: true,
      powerPreference: "high-performance",
    });
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.00;

    this.scene = new THREE.Scene();

    // AIRI-grade anime studio 3-point soft lighting (balanced for MToon so whites & blush stay crisp)
    const keyLight = new THREE.DirectionalLight(0xfffaf6, 1.18);
    keyLight.position.set(1.1, 2.0, 2.6);
    this.scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0xffe9f0, 0.56);
    rimLight.position.set(-1.6, 2.0, -1.8);
    this.scene.add(rimLight);

    const hemiLight = new THREE.HemisphereLight(0xfffbf9, 0xf2dce2, 0.76);
    this.scene.add(hemiLight);

    // 32 deg mid-telephoto portrait lens (zero wide-angle facial distortion!)
    this.camera = new THREE.PerspectiveCamera(30, 230 / 310, 0.1, 25);
    this.camera.position.copy(this.camPos);
    this.camera.lookAt(this.camTarget);
    this.scene.add(this.lookAtTarget);

    this.loader = new GLTFLoader();
    this.loader.register((parser) => new VRMLoaderPlugin(parser));

    this.sampleCanvas = document.createElement("canvas");
    this.sampleCanvas.width = 96;
    this.sampleCanvas.height = 96;
    const sctx = this.sampleCanvas.getContext("2d", { willReadFrequently: true });
    if (!sctx) throw new Error("2D context unavailable for 3D hit sampling");
    this.sampleCtx = sctx;
  }

  isLoaded(): boolean {
    return this.rootGroup !== null;
  }

  getModelName(): string {
    return this.modelName;
  }

  getModelKind(): "vrm" | "glb" {
    return this.modelKind;
  }

  getAvailableModels(): VrmModelInfo[] {
    return this.availableModels;
  }

  getFraming(): FramingMode {
    return this.framing;
  }

  isViewTransitioning(nowMs: number): boolean {
    return (
      (this.camAnimStartMs > 0 && nowMs - this.camAnimStartMs < this.camAnimDurationMs) ||
      this.actions.isActive(nowMs) ||
      this.vrma.isActive()
    );
  }

  getVrmaCatalog(): VrmaCatalogEntry[] {
    return this.vrma.getCatalog();
  }

  getCurrentMotionName(): string {
    return this.vrma.getCurrentMotionFile();
  }

  hasVrmaIdle(): boolean {
    return this.vrma.hasIdleActive();
  }

  getHandMetrics(): Record<string, number> | null {
    const h = this.vrm?.humanoid;
    if (!this.vrm || !h) return null;
    this.vrm.scene.updateMatrixWorld(true);
    const lHand = h.getNormalizedBoneNode("leftHand");
    const rHand = h.getNormalizedBoneNode("rightHand");
    const lMid = h.getNormalizedBoneNode("leftMiddleProximal") ?? lHand;
    const rMid = h.getNormalizedBoneNode("rightMiddleProximal") ?? rHand;
    const lIdx = h.getNormalizedBoneNode("leftIndexProximal");
    const lLit = h.getNormalizedBoneNode("leftLittleProximal");
    const rIdx = h.getNormalizedBoneNode("rightIndexProximal");
    const rLit = h.getNormalizedBoneNode("rightLittleProximal");
    const chest = h.getNormalizedBoneNode("chest") ?? h.getNormalizedBoneNode("spine");
    const head = h.getNormalizedBoneNode("head");
    if (!lHand || !rHand || !lMid || !rMid || !chest || !head) return null;

    const pLH = new THREE.Vector3();
    const pRH = new THREE.Vector3();
    const pLM = new THREE.Vector3();
    const pRM = new THREE.Vector3();
    const pCh = new THREE.Vector3();
    const pHd = new THREE.Vector3();
    lHand.getWorldPosition(pLH);
    rHand.getWorldPosition(pRH);
    lMid.getWorldPosition(pLM);
    rMid.getWorldPosition(pRM);
    chest.getWorldPosition(pCh);
    head.getWorldPosition(pHd);

    let palmDot = 0;
    if (lIdx && lLit && rIdx && rLit) {
      const pLI = new THREE.Vector3();
      const pLL = new THREE.Vector3();
      const pRI = new THREE.Vector3();
      const pRL = new THREE.Vector3();
      lIdx.getWorldPosition(pLI);
      lLit.getWorldPosition(pLL);
      rIdx.getWorldPosition(pRI);
      rLit.getWorldPosition(pRL);
      const lN = new THREE.Vector3().subVectors(pLM, pLH).cross(new THREE.Vector3().subVectors(pLI, pLL)).normalize();
      const rN = new THREE.Vector3().subVectors(pRI, pRL).cross(new THREE.Vector3().subVectors(pRM, pRH)).normalize();
      palmDot = Math.round(lN.dot(rN) * 100) / 100;
    }

    const round1 = (v: number) => Math.round(v * 10) / 10;
    return {
      wristGapCm: round1(pLH.distanceTo(pRH) * 100),
      palmGapCm: round1(pLM.distanceTo(pRM) * 100),
      palmDxCm: round1((pLM.x - pRM.x) * 100),
      palmDyCm: round1(Math.abs(pLM.y - pRM.y) * 100),
      palmDzCm: round1(Math.abs(pLM.z - pRM.z) * 100),
      palmDot,
      palmAboveChestCm: round1(((pLM.y + pRM.y) * 0.5 - pCh.y) * 100),
      palmBelowHeadCm: round1((pHd.y - (pLM.y + pRM.y) * 0.5) * 100),
      palmForwardOfChestCm: round1(((pLM.z + pRM.z) * 0.5 - pCh.z) * 100),
    };
  }

  async playVrmaFile(filename: string, nowMs = performance.now()): Promise<VrmMotionFeedback | null> {
    if (!this.vrm) return null;
    this.actions.cancel();
    const meta = await this.vrma.playFile(filename, nowMs);
    if (!meta) return null;
    return this.toVrmaFeedback(meta);
  }

  async playAction(id: VrmActionId, nowMs = performance.now()): Promise<VrmMotionFeedback> {
    // Prefer real .vrma motion-capture clip when mapped & available
    if (this.vrm) {
      const mapped = this.vrma.resolveSemanticFile(id);
      if (mapped) {
        this.actions.cancel();
        const vrmaMeta = await this.vrma.playFile(mapped, nowMs);
        if (vrmaMeta) {
          return this.toVrmaFeedback(vrmaMeta);
        }
      }
    }
    // Fallback to refined 54-bone procedural action (e.g. cozy headpat nuzzle or offline mode)
    this.vrma.stopOneShotAndReturnIdle();
    const proc = this.actions.trigger(id, nowMs);
    return this.toProcFeedback(proc);
  }

  async playNextAction(nowMs = performance.now()): Promise<VrmMotionFeedback> {
    if (this.vrm) {
      const nextFile = this.vrma.pickNextCycleFile();
      if (nextFile) {
        this.actions.cancel();
        const vrmaMeta = await this.vrma.playFile(nextFile, nowMs);
        if (vrmaMeta) {
          return this.toVrmaFeedback(vrmaMeta);
        }
      }
    }
    this.vrma.stopOneShotAndReturnIdle();
    return this.toProcFeedback(this.actions.triggerNextCycle(nowMs));
  }

  async playRandomAmbientMotion(nowMs = performance.now()): Promise<VrmMotionFeedback | null> {
    if (this.vrm) {
      const file = this.vrma.pickRandomAmbientFile();
      if (file) {
        const meta = await this.vrma.playFile(file, nowMs);
        if (meta) return this.toVrmaFeedback(meta);
      }
    }
    const fallbackPool: VrmActionId[] = ["stretch", "heart", "wink", "wave"];
    const chosen = fallbackPool[Math.floor(Math.random() * fallbackPool.length)];
    return this.toProcFeedback(this.actions.trigger(chosen, nowMs));
  }

  async uploadAndPlayVrma(file: File): Promise<{ ok: boolean; feedback?: VrmMotionFeedback; error?: string }> {
    const res = await this.vrma.uploadAndPlayFile(file);
    if (!res.ok || !res.meta) {
      return { ok: false, error: res.error };
    }
    this.actions.cancel();
    return { ok: true, feedback: this.toVrmaFeedback(res.meta) };
  }

  isActionActive(nowMs: number): boolean {
    return this.actions.isActive(nowMs) || this.vrma.isPlayingOneShot();
  }

  private toVrmaFeedback(meta: VrmaMotionMeta): VrmMotionFeedback {
    return {
      id: meta.file,
      label: meta.label,
      tag: meta.tag,
      line: meta.line,
      durationMs: 3200,
      particles: meta.particles,
      source: "vrma",
    };
  }

  private toProcFeedback(meta: VrmActionMeta): VrmMotionFeedback {
    return {
      id: meta.id,
      label: meta.label,
      tag: meta.tag,
      line: meta.line,
      durationMs: meta.durationMs,
      particles: meta.particles,
      source: "procedural",
    };
  }

  private restorePreviousAdditiveGaze(): void {
    if (this.lastAppliedGaze.size === 0) return;
    for (const [bone, delta] of this.lastAppliedGaze) {
      this.tmpInvQuat.copy(delta).invert();
      bone.quaternion.multiply(this.tmpInvQuat).normalize();
    }
    this.lastAppliedGaze.clear();
  }

  private applyAdditiveGaze(
    bone: THREE.Object3D | null | undefined,
    rx: number,
    ry: number,
    rz: number,
    clampAnatomical = false,
  ): void {
    if (!bone) return;
    this.tmpBeforeQuat.copy(bone.quaternion);
    this.tmpAddEuler.set(
      clamp(rx, -0.45, 0.45),
      clamp(ry, -0.58, 0.58),
      clamp(rz, -0.36, 0.36),
      "YXZ",
    );
    this.tmpAddQuat.setFromEuler(this.tmpAddEuler);
    bone.quaternion.multiply(this.tmpAddQuat).normalize();

    if (clampAnatomical) {
      this.tmpClampEuler.setFromQuaternion(bone.quaternion, "YXZ");
      const cx = clamp(this.tmpClampEuler.x, -0.62, 0.56);
      const cy = clamp(this.tmpClampEuler.y, -1.05, 1.05);
      const cz = clamp(this.tmpClampEuler.z, -0.52, 0.52);
      if (cx !== this.tmpClampEuler.x || cy !== this.tmpClampEuler.y || cz !== this.tmpClampEuler.z) {
        this.tmpClampEuler.set(cx, cy, cz, "YXZ");
        bone.quaternion.setFromEuler(this.tmpClampEuler);
      }
    }

    // Store exact applied delta (before^-1 * after) so next frame restores pre-gaze pose with zero drift
    const appliedDelta = this.tmpInvQuat.copy(this.tmpBeforeQuat).invert().multiply(bone.quaternion).clone();
    this.lastAppliedGaze.set(bone, appliedDelta);
  }

  private sharpenSceneTextures(root: THREE.Object3D): void {
    const maxAniso = Math.min(this.renderer.capabilities.getMaxAnisotropy() || 8, 8);
    const seen = new Set<THREE.Texture>();
    const upgradeTex = (tex: unknown): void => {
      if (!(tex instanceof THREE.Texture) || seen.has(tex)) return;
      seen.add(tex);
      tex.anisotropy = maxAniso;
      tex.magFilter = THREE.LinearFilter;
      tex.minFilter = THREE.LinearMipmapLinearFilter;
      tex.generateMipmaps = true;
      tex.needsUpdate = true;
    };
    root.traverse((obj) => {
      if (!(obj as THREE.Mesh).isMesh) return;
      const mats = Array.isArray((obj as THREE.Mesh).material)
        ? ((obj as THREE.Mesh).material as THREE.Material[])
        : [(obj as THREE.Mesh).material as THREE.Material];
      for (const m of mats) {
        if (!m) continue;
        const anyMat = m as unknown as Record<string, unknown>;
        for (const key of ["map", "shadeMultiplyTexture", "emissiveMap", "normalMap", "rimMultiplyTexture"]) {
          upgradeTex(anyMat[key]);
        }
        const uniforms = anyMat.uniforms as Record<string, { value?: unknown }> | undefined;
        if (uniforms) {
          for (const u of Object.values(uniforms)) {
            upgradeTex(u?.value);
          }
        }
      }
    });
  }

  private enhanceVrmLookAt(vrm: VRM): void {
    const la = vrm.lookAt;
    if (!la) return;
    la.target = this.lookAtTarget;
    la.autoUpdate = true;
    // Tune VRM eye limits carefully:
    // - Horizontal: crisp 13 deg tracking so side glances are vivid
    // - Vertical UP: strictly capped at <= 4.8 deg so eyes NEVER roll back into white sclera!
    //   Upward gaze is carried gracefully by head+neck pitch instead.
    // - Vertical DOWN: gentle 7.5 deg downward glance
    const applier = la.applier as unknown as Record<string, { outputScale?: number }> | undefined;
    if (applier) {
      for (const key of ["rangeMapHorizontalInner", "rangeMapHorizontalOuter"]) {
        const rm = applier[key];
        if (rm && typeof rm.outputScale === "number") {
          rm.outputScale = clamp(rm.outputScale, 11, 13.5);
        }
      }
      const up = applier.rangeMapVerticalUp;
      if (up && typeof up.outputScale === "number") {
        up.outputScale = Math.min(up.outputScale, 4.8);
      }
      const down = applier.rangeMapVerticalDown;
      if (down && typeof down.outputScale === "number") {
        down.outputScale = Math.min(down.outputScale, 7.5);
      }
    }
  }

  private applyRelaxedArmPose(vrm: VRM, breath: number): void {
    const h = vrm.humanoid;
    if (!h) return;
    // Note: After rotateVRM0, positive +Z lowers leftUpperArm and negative -Z lowers rightUpperArm.
    const lShoulder = h.getNormalizedBoneNode("leftShoulder");
    const rShoulder = h.getNormalizedBoneNode("rightShoulder");
    const lArm = h.getNormalizedBoneNode("leftUpperArm");
    const rArm = h.getNormalizedBoneNode("rightUpperArm");
    const lForearm = h.getNormalizedBoneNode("leftLowerArm");
    const rForearm = h.getNormalizedBoneNode("rightLowerArm");

    if (lShoulder) lShoulder.rotation.z = 0.05;
    if (rShoulder) rShoulder.rotation.z = -0.05;
    if (lArm) {
      lArm.rotation.z = 1.18 + breath * 0.025;
      lArm.rotation.x = 0.04;
      lArm.rotation.y = -0.06;
    }
    if (rArm) {
      rArm.rotation.z = -1.18 - breath * 0.025;
      rArm.rotation.x = 0.04;
      rArm.rotation.y = 0.06;
    }
    if (lForearm) {
      lForearm.rotation.z = 0.06;
      lForearm.rotation.y = -0.14;
    }
    if (rForearm) {
      rForearm.rotation.z = -0.06;
      rForearm.rotation.y = 0.14;
    }
  }

  private computeCameraPose(framing: FramingMode): { pos: THREE.Vector3; target: THREE.Vector3 } {
    const H = this.modelHeight || 1.58;
    const eyeY = this.eyeAnchorY || H * 0.84;
    if (framing === "full") {
      // Full body figurine framing with generous top headroom for speech bubble & zero cropped shoes
      return {
        pos: new THREE.Vector3(0, H * 0.54, H * 2.24),
        target: new THREE.Vector3(0, H * 0.52, 0),
      };
    }
    // Bust framing anchored directly to humanoid head height (with clean headroom for cat ears/ahoge & bubble)
    const bustTargetY = eyeY - H * 0.032;
    return {
      pos: new THREE.Vector3(0, bustTargetY + 0.025, H * 1.04),
      target: new THREE.Vector3(0, bustTargetY, 0),
    };
  }

  setFraming(framing: FramingMode, animate = true): void {
    this.framing = framing;
    const next = this.computeCameraPose(framing);
    if (!animate) {
      this.camPos.copy(next.pos);
      this.camTarget.copy(next.target);
      this.camAnimStartMs = 0;
      this.camera.position.copy(this.camPos);
      this.camera.lookAt(this.camTarget);
      return;
    }
    this.camFromPos.copy(this.camPos);
    this.camFromTarget.copy(this.camTarget);
    this.camToPos.copy(next.pos);
    this.camToTarget.copy(next.target);
    this.camAnimStartMs = performance.now();
  }

  triggerReaction(nowMs: number, boost = 1.0): void {
    this.happyUntilMs = nowMs + 2200;
    this.reactionBoost = Math.max(this.reactionBoost, boost);
  }

  private disposeCurrent(): void {
    this.lastAppliedGaze.clear();
    this.vrma.detachVrm();
    this.actions.cancel();
    if (this.rootGroup) {
      this.scene.remove(this.rootGroup);
      const disposedTex = new Set<THREE.Texture>();
      const disposeMat = (m: THREE.Material | null | undefined): void => {
        if (!m) return;
        const anyMat = m as unknown as Record<string, unknown>;
        for (const key of [
          "map",
          "shadeMultiplyTexture",
          "emissiveMap",
          "normalMap",
          "rimMultiplyTexture",
          "matcapTexture",
          "outlineWidthMultiplyTexture",
          "uvAnimationMaskTexture",
          "roughnessMap",
          "metalnessMap",
          "aoMap",
          "alphaMap",
        ]) {
          const tex = anyMat[key];
          if (tex instanceof THREE.Texture && !disposedTex.has(tex)) {
            disposedTex.add(tex);
            tex.dispose();
          }
        }
        const uniforms = anyMat.uniforms as Record<string, { value?: unknown }> | undefined;
        if (uniforms) {
          for (const u of Object.values(uniforms)) {
            if (u?.value instanceof THREE.Texture && !disposedTex.has(u.value)) {
              disposedTex.add(u.value);
              u.value.dispose();
            }
          }
        }
        m.dispose();
      };
      this.rootGroup.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          const mesh = obj as THREE.Mesh;
          mesh.geometry?.dispose();
          const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          for (const m of mats) disposeMat(m);
        }
      });
      VRMUtils.deepDispose(this.rootGroup);
      this.rootGroup = null;
    }
    this.vrm = null;
    this.rigBones = {};
    this.sampleData = null;
    this.renderer.renderLists.dispose();
  }

  getMemoryInfo(): { geometries: number; textures: number; programs: number } {
    return {
      geometries: this.renderer.info.memory.geometries,
      textures: this.renderer.info.memory.textures,
      programs: this.renderer.info.programs?.length ?? 0,
    };
  }

  async refreshModelList(): Promise<VrmModelInfo[]> {
    const resp = await fetch("/api/vrm/list", { cache: "no-store" });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = (await resp.json()) as { models?: VrmModelInfo[] };
    this.availableModels = data.models ?? [];
    return this.availableModels;
  }

  async discoverAndLoadPreferred(preferredName?: string): Promise<VrmLoadStatus> {
    try {
      const list = await this.refreshModelList();
      if (list.length === 0) {
        return {
          loaded: false,
          name: "",
          label: "",
          kind: "vrm",
          error: "尚未在 assets/vrm/ 中找到 .vrm 或 .glb 3D 模型，可直接把 VRoid Studio 导出的 shiori.vrm 拖入窗口。",
        };
      }
      const prefLower = (preferredName ?? "").trim().toLowerCase();
      const chosen =
        (prefLower ? list.find((m) => m.name.toLowerCase() === prefLower) : undefined) ??
        list.find((m) => m.kind === "vrm" && m.name.toLowerCase().startsWith("shiori_")) ??
        list.find((m) => m.kind === "vrm") ??
        list.find((m) => m.name.toLowerCase().includes("refined")) ??
        list[0];
      return await this.loadFromUrl(chosen.url, chosen.name);
    } catch (err) {
      return {
        loaded: false,
        name: "",
        label: "",
        kind: "vrm",
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async loadModelByName(name: string): Promise<VrmLoadStatus> {
    try {
      const list = await this.refreshModelList();
      const target = list.find((m) => m.name.toLowerCase() === name.toLowerCase());
      if (!target) {
        return await this.discoverAndLoadPreferred();
      }
      return await this.loadFromUrl(target.url, target.name);
    } catch (err) {
      return {
        loaded: false,
        name,
        label: friendlyVrmLabel(name),
        kind: "vrm",
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async cycleNextModel(): Promise<VrmLoadStatus> {
    try {
      const list = await this.refreshModelList();
      const vrms = list.filter((m) => m.kind === "vrm");
      const pool = vrms.length > 0 ? vrms : list;
      if (pool.length === 0) {
        return {
          loaded: false,
          name: "",
          label: "",
          kind: "vrm",
          error: "assets/vrm/ 中暂无可切换的 3D 模型",
        };
      }
      const curIdx = pool.findIndex((m) => m.name.toLowerCase() === this.modelName.toLowerCase());
      const next = pool[(curIdx + 1) % pool.length];
      return await this.loadFromUrl(next.url, next.name);
    } catch (err) {
      return {
        loaded: false,
        name: "",
        label: "",
        kind: "vrm",
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async loadFromUrl(url: string, displayName?: string): Promise<VrmLoadStatus> {
    const name = displayName ?? url.split("/").pop() ?? "model.vrm";
    const isVrmHint = name.toLowerCase().endsWith(".vrm");

    try {
      const gltf = await this.loader.loadAsync(url);
      this.disposeCurrent();

      const loadedVrm = (gltf.userData?.vrm as VRM | undefined) ?? null;
      const root = new THREE.Group();

      if (loadedVrm) {
        VRMUtils.removeUnnecessaryVertices(gltf.scene);
        VRMUtils.combineSkeletons(gltf.scene);
        VRMUtils.rotateVRM0(loadedVrm);
        loadedVrm.scene.traverse((obj) => {
          obj.frustumCulled = false;
        });
        if (loadedVrm.lookAt) {
          this.enhanceVrmLookAt(loadedVrm);
        }
        // Apply natural relaxed arms BEFORE measuring bounding box so arms never skew framing!
        this.applyRelaxedArmPose(loadedVrm, 0);
        loadedVrm.update(0);
        this.sharpenSceneTextures(loadedVrm.scene);

        root.add(loadedVrm.scene);
        this.vrm = loadedVrm;
        this.modelKind = "vrm";
      } else {
        // Upgraded Anime NPR / MToon Cel-Shaded GLB
        gltf.scene.traverse((obj) => {
          obj.frustumCulled = false;
          if ((obj as THREE.Mesh).isMesh) {
            const mesh = obj as THREE.Mesh;
            const isSkinned = (mesh as THREE.SkinnedMesh).isSkinnedMesh === true;
            const origMat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
            const std = origMat as THREE.MeshStandardMaterial | undefined;
            const map = std?.map ?? null;
            const color = std?.color ? std.color.clone() : new THREE.Color(0xffffff);
            mesh.material = createAnimeCelMaterial(map, color, isSkinned);
          }
          const lower = obj.name.toLowerCase();
          if (lower === "hips" || lower === "spine" || lower === "chest" || lower === "neck" || lower === "head") {
            this.rigBones[lower] = obj;
          }
        });
        root.add(gltf.scene);
        this.modelKind = isVrmHint ? "vrm" : "glb";
      }

      // Normalize grounding & measure exact height for camera framing
      root.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(root);
      const size = new THREE.Vector3();
      box.getSize(size);

      if (size.y > 0.05) {
        const scale = 1.58 / size.y;
        root.scale.setScalar(scale);
        root.updateMatrixWorld(true);
        const box2 = new THREE.Box3().setFromObject(root);
        const center2 = new THREE.Vector3();
        box2.getCenter(center2);
        root.position.set(-center2.x, -box2.min.y, -center2.z);
        this.baseRootPos.copy(root.position);
        this.modelHeight = 1.58;
      } else {
        this.baseRootPos.set(0, 0, 0);
      }

      // Compute precise eye-level Y from humanoid head bone when available
      root.updateMatrixWorld(true);
      this.eyeAnchorY = this.modelHeight * 0.84;
      const headNode = loadedVrm?.humanoid?.getNormalizedBoneNode("head");
      if (headNode) {
        const headWorld = new THREE.Vector3();
        headNode.getWorldPosition(headWorld);
        if (headWorld.y > 0.4 && headWorld.y < this.modelHeight * 1.15) {
          this.eyeAnchorY = headWorld.y + 0.065;
        }
      }

      this.scene.add(root);
      this.rootGroup = root;
      this.modelName = name;
      this.setFraming(this.framing, false);

      // Attach native VRMA motion-capture idle loop if available on disk
      if (loadedVrm) {
        await this.vrma.attachVrm(loadedVrm);
      }

      return { loaded: true, name, label: friendlyVrmLabel(name), kind: this.modelKind };
    } catch (err) {
      return {
        loaded: false,
        name,
        label: friendlyVrmLabel(name),
        kind: isVrmHint ? "vrm" : "glb",
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async loadFromFile(file: File): Promise<VrmLoadStatus> {
    // Persist locally to assets/vrm/ when running inside Go host so next launch auto-loads it!
    try {
      const uploadResp = await fetch(`/api/vrm/upload?name=${encodeURIComponent(file.name)}`, {
        method: "POST",
        body: file,
      });
      if (uploadResp.ok) {
        const res = (await uploadResp.json()) as { url: string; name: string };
        return await this.loadFromUrl(`${res.url}?t=${Date.now()}`, res.name);
      }
    } catch {
      // Fallback to local blob URL
    }
    const blobUrl = URL.createObjectURL(file);
    try {
      return await this.loadFromUrl(blobUrl, file.name);
    } finally {
      URL.revokeObjectURL(blobUrl);
    }
  }

  private captureAlphaSample(nowMs: number, force = false): void {
    if (!force && nowMs - this.lastSampleMs < 100) return;
    if (this.canvas.width === 0 || this.canvas.height === 0) return;
    this.lastSampleMs = nowMs;
    this.sampleCtx.clearRect(0, 0, 96, 96);
    this.sampleCtx.drawImage(this.canvas, 0, 0, 96, 96);
    this.sampleData = this.sampleCtx.getImageData(0, 0, 96, 96).data;
  }

  hitTest(lx: number, ly: number): HitResult {
    const w = this.canvas.clientWidth || 1;
    const h = this.canvas.clientHeight || 1;
    if (lx < 0 || lx > w || ly < 0 || ly > h || !this.sampleData) {
      return { opaque: false, zone: "none" };
    }
    const sx = clamp(Math.floor((lx / w) * 96), 0, 95);
    const sy = clamp(Math.floor((ly / h) * 96), 0, 95);
    const alpha = this.sampleData[(sy * 96 + sx) * 4 + 3];
    if (alpha < 22) {
      return { opaque: false, zone: "none" };
    }

    const ny = ly / h;
    let zone: HitZone = "body";
    if (this.framing === "bust") {
      if (ny < 0.34) zone = "head";
      else if (ny < 0.50) zone = "face";
      else if (ny < 0.65 && lx < w * 0.44) zone = "braid";
      else if (ny < 0.68) zone = "ribbon";
    } else {
      if (ny < 0.22) zone = "head";
      else if (ny < 0.31) zone = "face";
      else if (ny < 0.42) zone = "ribbon";
    }
    return { opaque: true, zone, partId: `vrm_${zone}` };
  }

  stepAndRender(
    nowMs: number,
    dtSec: number,
    dozeMode: boolean,
    sampleAlpha = true,
  ): GazePhysicsSnapshot {
    // Crisp 1.75x–2.0x supersampling (cuts framebuffer pixels by 56% vs 3x for effortless 120FPS & lower VRAM)
    const nativeDpr = window.devicePixelRatio || 1;
    const renderScale = clamp(Math.max(nativeDpr * 1.25, 1.75), 1.75, 2.0);
    const cssW = this.canvas.clientWidth || 280;
    const cssH = this.canvas.clientHeight || 380;
    const targetW = Math.round(cssW * renderScale);
    const targetH = Math.round(cssH * renderScale);
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.renderer.setPixelRatio(renderScale);
      this.renderer.setSize(cssW, cssH, false);
      this.camera.aspect = cssW / Math.max(cssH, 1);
      this.camera.updateProjectionMatrix();
    }

    // Smooth camera framing transition
    if (this.camAnimStartMs > 0) {
      const p = (nowMs - this.camAnimStartMs) / this.camAnimDurationMs;
      if (p >= 1) {
        this.camPos.copy(this.camToPos);
        this.camTarget.copy(this.camToTarget);
        this.camAnimStartMs = 0;
      } else {
        const k = easeOutCubic(p);
        this.camPos.lerpVectors(this.camFromPos, this.camToPos, k);
        this.camTarget.lerpVectors(this.camFromTarget, this.camToTarget, k);
      }
      this.camera.position.copy(this.camPos);
      this.camera.lookAt(this.camTarget);
    }

    const snap = this.gazePhysics.update(nowMs);
    const t = nowMs * 0.001;
    const dt = clamp(dtSec, 0.001, 0.05);
    this.reactionBoost = Math.max(0, this.reactionBoost - dt * 1.4);

    // Gentle organic breathing, slow weight sway & joyful reaction bounce
    const breath = Math.sin(t * 2.1);
    const slowSway = Math.sin(t * 0.72);
    const happyHop = this.reactionBoost > 0 ? Math.sin(t * 14) * 0.020 * this.reactionBoost : 0;

    if (this.vrm) {
      // Native .vrma motion-capture engine + additive quaternion 60Hz gaze + anti-eye-roll + SpringBone physics!
      const h = this.vrm.humanoid;
      const head = h?.getNormalizedBoneNode("head");
      const neck = h?.getNormalizedBoneNode("neck");
      const chest = h?.getNormalizedBoneNode("chest");
      const spine = h?.getNormalizedBoneNode("spine");

      const procActive = this.actions.isActive(nowMs);
      const rad = Math.PI / 180;

      let targetHappy = nowMs < this.happyUntilMs ? 0.85 : 0;
      let targetRelaxed = 0;
      let targetBlinkLeft = 0;
      let targetBlinkRight = 0;
      let targetAa = 0;
      let targetOh = 0;
      let rootOffX = 0;
      let rootOffY = 0;
      let rootRotY = 0;

      if (!procActive && this.vrma.isActive()) {
        // 0. Undo previous frame's additive gaze BEFORE mixer.update(dt) so Three.js PropertyMixer
        //    static-frame skip optimizations can NEVER accumulate head/neck rotation!
        this.restorePreviousAdditiveGaze();

        // 1. Advance true skeletal motion-capture (.vrma) via THREE.AnimationMixer
        const m = this.vrma.step(dt, nowMs, dozeMode);
        const gazeMix = m.gazeMix;

        // 2. Layer live 60Hz mouse gaze + optional rhythmic secondary motion ADDITIVELY via
        //    protected quaternion deltas (restored cleanly before next frame's mixer.update!).
        // Verified rotateVRM0 normalizedBone signs: +X = pitch UP, +Y = yaw viewer-right, +Z = roll viewer-right
        const beatNod = m.rhythmBounce * 3.8;
        const beatTilt = m.rhythmSway * 5.2;
        this.applyAdditiveGaze(
          head,
          (snap.headY * 0.85 + happyHop * 85 - beatNod) * rad * gazeMix + (-beatNod * 0.65) * rad,
          snap.headX * 0.82 * rad * gazeMix + (m.rhythmSway * 3.2) * rad,
          snap.headZ * 0.58 * rad * gazeMix + beatTilt * rad,
          true,
        );
        this.applyAdditiveGaze(
          neck,
          snap.headY * 0.42 * rad * gazeMix + (-beatNod * 0.35) * rad,
          snap.headX * 0.38 * rad * gazeMix + (m.rhythmSway * 1.6) * rad,
          snap.headZ * 0.24 * rad * gazeMix + (beatTilt * 0.45) * rad,
          true,
        );
        this.applyAdditiveGaze(
          chest,
          snap.bodyY * 0.30 * rad * gazeMix + (-m.rhythmBounce * 2.4) * rad,
          snap.bodyX * 0.52 * rad * gazeMix + (m.rhythmSway * 2.8) * rad,
          snap.bodyZ * 0.38 * rad * gazeMix + (m.rhythmSway * 3.2) * rad,
          false,
        );
        this.applyAdditiveGaze(
          spine,
          snap.bodyY * 0.14 * rad * gazeMix + (-m.rhythmBounce * 1.2) * rad,
          snap.bodyX * 0.24 * rad * gazeMix + (m.rhythmSway * 1.5) * rad,
          snap.bodyZ * 0.24 * rad * gazeMix + (m.rhythmSway * 1.8) * rad,
          false,
        );
        rootOffY += m.rhythmBounce * 0.008;

        targetHappy = Math.max(targetHappy, m.happy);
        targetRelaxed = m.relaxed;
        targetBlinkLeft = m.blinkLeft;
        targetBlinkRight = m.blinkRight;
        targetAa = m.mouthAa;
        targetOh = m.mouthOh;
      } else {
        this.restorePreviousAdditiveGaze();
        // Procedural 54-bone fallback (or headpat nuzzle gesture)
        const act = this.actions.evaluateAndApplyFullBody(this.vrm, nowMs, breath, slowSway);
        const gazeMix = act.active ? 0.35 : 1.0;

        if (head) {
          head.rotation.order = "XYZ";
          head.rotation.y = snap.headX * 0.82 * rad * gazeMix + act.headY;
          head.rotation.x = (snap.headY * 0.85 + happyHop * 85) * rad * gazeMix + act.headX;
          head.rotation.z = snap.headZ * 0.65 * rad * gazeMix + act.headZ;
        }
        if (neck) {
          neck.rotation.order = "XYZ";
          neck.rotation.y = snap.headX * 0.38 * rad * gazeMix + act.neckY;
          neck.rotation.x = snap.headY * 0.42 * rad * gazeMix + act.neckX;
          neck.rotation.z = snap.headZ * 0.26 * rad * gazeMix + act.neckZ;
        }
        if (chest) {
          chest.rotation.order = "XYZ";
          chest.rotation.x = breath * 0.022 + snap.bodyY * 0.36 * rad * gazeMix + act.chestX;
          chest.rotation.y = snap.bodyX * 0.62 * rad * gazeMix + act.chestY;
          chest.rotation.z = snap.bodyZ * 0.50 * rad * gazeMix + act.chestZ;
        }
        if (spine) {
          spine.rotation.order = "XYZ";
          spine.rotation.x = breath * 0.012 + snap.bodyY * 0.18 * rad * gazeMix + act.spineX;
          spine.rotation.z = slowSway * 0.018 + snap.bodyZ * 0.34 * rad * gazeMix + act.spineZ;
          spine.rotation.y = snap.bodyX * 0.30 * rad * gazeMix + act.spineY;
        }

        targetHappy = Math.max(targetHappy, act.happy);
        targetRelaxed = act.relaxed;
        targetBlinkLeft = act.blinkLeft;
        targetBlinkRight = act.blinkRight;
        targetAa = act.mouthAa;
        targetOh = act.mouthOh;
        rootOffX = act.rootX;
        rootOffY = act.rootY;
        rootRotY = act.rootRotY;
      }

      // Natural eye LookAt target: crisp horizontal follow, gentle restrained upward vertical
      // (so upward cursor lifts her head naturally instead of rolling eyes white!)
      const eyeUpOffset = snap.eyeY > 0 ? snap.eyeY * 0.36 : snap.eyeY * 0.62;
      this.lookAtTarget.position.set(
        snap.eyeX * 1.45,
        this.eyeAnchorY + eyeUpOffset,
        1.55,
      );

      // Auto-blink, wink & rich expression blending
      const em = this.vrm.expressionManager;
      if (em) {
        if (nowMs >= this.nextBlinkMs) {
          this.blinkPhase = 1.0;
          this.nextBlinkMs = nowMs + 2800 + ((Math.sin(nowMs * 0.013) * 0.5 + 0.5) * 3200);
        }
        if (this.blinkPhase > 0) {
          this.blinkPhase = Math.max(0, this.blinkPhase - dt * 6.8);
        }
        const lidK = 1 - Math.exp(-8 * dt);
        this.dozeLidLevel = lerp(this.dozeLidLevel, dozeMode ? 0.72 : 0, lidK);
        const normalBlink = Math.sin(this.blinkPhase * Math.PI);
        const autoBlink = Math.max(normalBlink, this.dozeLidLevel);
        const hasSplitBlink = targetBlinkLeft > 0.02 || targetBlinkRight > 0.02;

        if (hasSplitBlink) {
          em.setValue("blink", 0);
          em.setValue("blinkLeft", clamp(targetBlinkLeft, 0, 1));
          em.setValue("blinkRight", clamp(targetBlinkRight, 0, 1));
        } else {
          em.setValue("blinkLeft", 0);
          em.setValue("blinkRight", 0);
          em.setValue("blink", clamp(autoBlink, 0, 1));
        }

        const exprK = 1 - Math.exp(-10 * dt);
        const mouthK = 1 - Math.exp(-12 * dt);
        em.setValue("happy", lerp(em.getValue("happy") ?? 0, targetHappy, exprK));
        em.setValue("relaxed", lerp(em.getValue("relaxed") ?? 0, targetRelaxed, exprK));
        em.setValue("aa", lerp(em.getValue("aa") ?? 0, targetAa, mouthK));
        em.setValue("oh", lerp(em.getValue("oh") ?? 0, targetOh, mouthK));
        em.update();
      }

      if (this.rootGroup) {
        this.rootGroup.position.set(
          this.baseRootPos.x + rootOffX,
          this.baseRootPos.y + happyHop + rootOffY,
          this.baseRootPos.z,
        );
        this.rootGroup.rotation.y = rootRotY;
      }
      this.vrm.update(dt);
    } else if (this.rootGroup) {
      // Rigged refined GLB animation (smooth skeletal breathing + 3D gaze + drag sway!)
      const rad = Math.PI / 180;
      const head = this.rigBones.head;
      const neck = this.rigBones.neck;
      const chest = this.rigBones.chest;
      const spine = this.rigBones.spine;

      if (head) {
        head.rotation.y = snap.headX * 0.52 * rad;
        head.rotation.x = (-snap.headY * 0.42 - happyHop * 140) * rad;
        head.rotation.z = -snap.headZ * 0.42 * rad;
      }
      if (neck) {
        neck.rotation.y = snap.headX * 0.25 * rad;
        neck.rotation.x = -snap.headY * 0.2 * rad;
        neck.rotation.z = -snap.headZ * 0.2 * rad;
      }
      if (chest) {
        chest.rotation.x = breath * 0.022 + snap.bodyY * 0.16 * rad;
        chest.rotation.y = snap.bodyX * 0.35 * rad;
        chest.rotation.z = -snap.bodyZ * 0.32 * rad;
      }
      if (spine) {
        spine.rotation.z = Math.sin(t * 0.85) * 0.014 - snap.bodyZ * 0.25 * rad;
      }
      this.rootGroup.position.y = breath * 0.004 + happyHop;
      this.rootGroup.rotation.y = snap.bodyX * 0.18 * rad;
    }

    this.renderer.render(this.scene, this.camera);
    // Only read back 96x96 hit alpha when cursor is near window (or on very first frame), avoiding GPU stalls at 120FPS
    if (sampleAlpha || !this.sampleData) {
      this.captureAlphaSample(nowMs, !this.sampleData);
    }
    return snap;
  }
}
