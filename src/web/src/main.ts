import "./styles.css";
import {
  HostBridge,
  type AgySnapshot,
  type FramingMode,
  type HitResult,
  type ModelForm,
  type PetMode,
  type SceneSnapshot,
} from "./bridge/hostBridge";
import { ChibiPlayer } from "./engine/chibiPlayer";
import { GazePhysics } from "./engine/gazePhysics";
import { ShioriPlayer } from "./engine/shioriPlayer";
import { VrmStagePlayer } from "./engine/vrmStagePlayer";
import type { VrmActionId } from "./engine/vrmActions";
import { PetFsm } from "./fsm/petFsm";
import { ParticleOverlay } from "./fx/particleOverlay";
import { SoftChime } from "./fx/softChime";
import { HitTester } from "./hittest/hitTester";
import { AgyCopilotHud } from "./ui/agyCopilotHud";
import { AiriDock } from "./ui/airyDock";
import { SpeechBubble } from "./ui/speechBubble";
import { StudioPanel } from "./ui/studioPanel";

const params = new URLSearchParams(window.location.search);
const IS_STUDIO = params.get("studio") === "1";
const rawMode = params.get("mode");
const INITIAL_MODE: PetMode = IS_STUDIO
  ? "live2d"
  : rawMode === "chibi"
    ? "chibi"
    : rawMode === "live2d"
      ? "live2d"
      : "vrm";
const INITIAL_FORM: ModelForm = params.get("form") === "petite" ? "petite" : "maiden";
const INITIAL_FRAMING: FramingMode = params.get("framing") === "full" ? "full" : "bust";
const INITIAL_VRM_FILE = params.get("vrm") ?? "";

const appRoot = document.getElementById("app")!;
const bridge = new HostBridge();
const gazePhysics = new GazePhysics();

// Build stage DOM (embedded inside Studio viewport or full-window transparent Pet root)
const petRoot = document.createElement("div");
petRoot.className = "pet-root";

const stageCanvas = document.createElement("canvas");
stageCanvas.className = "pet-stage-canvas is-hidden";

const vrmCanvas = document.createElement("canvas");
vrmCanvas.className = "pet-vrm-canvas is-hidden";

const chibiCanvas = document.createElement("canvas");
chibiCanvas.className = "pet-chibi-canvas is-hidden";

const fxCanvas = document.createElement("canvas");
fxCanvas.className = "pet-fx-canvas";

const badgeEl = document.createElement("div");
badgeEl.className = "pet-badge";

const loadingCard = document.createElement("div");
loadingCard.className = "pet-loading-card";
loadingCard.innerHTML = `
  <div class="pet-loading-title">正在唤醒 Shiori...</div>
  <div class="pet-loading-desc">正在加载 3D 渲染舞台，请稍候。</div>
  <button class="pet-loading-btn" type="button">重新加载</button>
`;
const loadingTitle = loadingCard.querySelector(".pet-loading-title")!;
const loadingDesc = loadingCard.querySelector(".pet-loading-desc")!;
const loadingBtn = loadingCard.querySelector(".pet-loading-btn") as HTMLButtonElement;

const vrmFileInput = document.createElement("input");
vrmFileInput.type = "file";
vrmFileInput.accept = ".vrm,.glb";
vrmFileInput.style.display = "none";

petRoot.append(stageCanvas, vrmCanvas, chibiCanvas, fxCanvas, badgeEl, loadingCard, vrmFileInput);

// Lazily instantiate the Live2D WebGL2 player ONLY when entering Live2D/Studio mode,
// saving ~40-80MB GPU/RAM when running in default 3D VRM or Q-Chibi mode!
let live2dPlayer: ShioriPlayer | null = null;
let live2dForm: ModelForm = INITIAL_FORM;
let live2dFraming: FramingMode = INITIAL_FRAMING;

function ensureLive2dPlayer(): ShioriPlayer {
  if (!live2dPlayer) {
    live2dPlayer = new ShioriPlayer(stageCanvas, gazePhysics);
    live2dPlayer.setFraming(live2dFraming, false);
  }
  return live2dPlayer;
}

const vrmPlayer = new VrmStagePlayer(vrmCanvas, gazePhysics);
const chibi = new ChibiPlayer(chibiCanvas);
const particles = new ParticleOverlay(fxCanvas);
const speech = new SpeechBubble(petRoot);
const softChime = new SoftChime();

let studioPanel: StudioPanel | null = null;
let agyHud: AgyCopilotHud | null = null;
let petMode: PetMode = INITIAL_MODE;
let ghostMode = false;
let fadeOnHover = false;
let roamEnabled = true;
let locked = false;
let autoHideFullscreen = true;
let currentScene: SceneSnapshot | null = null;
let cursorInsideWindow = false;
let lastDockKeepAliveMs = 0;

const CHIBI_POKE_LINES = [
  "嘿咻！今天也在屏幕里巡逻哟～",
  "抓到我啦！要摸摸头还是看我爬墙呀？",
  "哒哒哒～任务栏上跑起来超顺滑的！",
  "唔哇，小巧一点就不会挡住你干活啦～",
  "呼呼，要和我一起休息一分钟吗？",
];
let chibiLineIdx = 0;

const VRM_POKE_LINES: Record<string, string[]> = {
  head: ["嘿嘿，3D 摸摸头感觉超柔和呢～", "头发会被揉蓬松的啦，不过我喜欢！"],
  face: ["唔，别一直戳我脸颊嘛～", "被这样近距离看着有点害羞呀……"],
  braid: ["这条樱花麻花辫可是我的标志哟！", "轻轻碰一下就好啦～"],
  ribbon: ["水手领的蝴蝶结系得整整齐齐对吧？", "这是我最喜欢的蓝灰色丝带～"],
  body: ["随时陪在你屏幕角落，累了就休息一会儿吧！", "拖入 VRoid 导出的 .vrm 还能解锁全套眨眼物理哟～"],
};
let vrmLineIdx = 0;
let nextIdleVrmActionMs = performance.now() + 24000;

function presentVrmMotionFeedback(
  meta: { tag: string; line: string; durationMs: number; particles?: "heart" | "sakura" },
  silent = false,
): void {
  if (meta.particles) {
    particles.spawn(
      meta.particles,
      (vrmCanvas.clientWidth || 280) * 0.5,
      (vrmCanvas.clientHeight || 380) * 0.34,
      meta.particles === "heart" ? 5 : 7,
    );
  }
  if (!silent) {
    speech.show(meta.tag, meta.line, Math.max(meta.durationMs + 400, 2600));
  }
}

async function triggerVrmActionWithFx(id?: VrmActionId, silent = false): Promise<void> {
  if (petMode !== "vrm" || !vrmPlayer.isLoaded()) return;
  const now = performance.now();
  fsm.markActivity(now);
  const meta = id ? await vrmPlayer.playAction(id, now) : await vrmPlayer.playNextAction(now);
  nextIdleVrmActionMs = now + 22000 + Math.random() * 14000;
  presentVrmMotionFeedback(meta, silent);
}

async function triggerVrmaFileWithFx(filename: string, silent = false): Promise<void> {
  if (petMode !== "vrm" || !vrmPlayer.isLoaded()) return;
  const now = performance.now();
  fsm.markActivity(now);
  const meta = await vrmPlayer.playVrmaFile(filename, now);
  if (!meta) return;
  nextIdleVrmActionMs = now + 22000 + Math.random() * 14000;
  presentVrmMotionFeedback(meta, silent);
}

async function triggerAmbientVrmMotion(): Promise<void> {
  if (petMode !== "vrm" || !vrmPlayer.isLoaded()) return;
  const now = performance.now();
  const isCodingFocus =
    currentScene?.category === "coding" || currentScene?.category === "creative";
  const baseInterval = currentScene?.lateNight ? 48000 : isCodingFocus ? 46000 : 24000;
  nextIdleVrmActionMs = now + baseInterval + Math.random() * 16000;
  if (currentScene?.lateNight && Math.random() < 0.65) {
    await vrmPlayer.playVrmaFile("daily_sleepy.vrma", now);
    return;
  }
  await vrmPlayer.playRandomAmbientMotion(now);
}

// Expose deterministic helpers for automated visual verification
(window as unknown as Record<string, unknown>).__shioriPlayAction = (id: VrmActionId) => {
  return triggerVrmActionWithFx(id, false);
};
(window as unknown as Record<string, unknown>).__shioriPlayVrma = (filename: string) => {
  return triggerVrmaFileWithFx(filename, false);
};
(window as unknown as Record<string, unknown>).__shioriSimulateAgy = async (mode: string) => {
  const resp = await fetch(`/api/agy/simulate?mode=${encodeURIComponent(mode)}`, { method: "POST" });
  if (resp.ok) {
    const data = (await resp.json()) as { agy?: AgySnapshot };
    if (data.agy) agyHud?.applySnapshot(data.agy, performance.now());
    return data.agy;
  }
  return null;
};
(window as unknown as Record<string, unknown>).__shioriGetMotionInfo = () => ({
  hasVrmaIdle: vrmPlayer.hasVrmaIdle(),
  currentMotion: vrmPlayer.getCurrentMotionName(),
  catalogCount: vrmPlayer.getVrmaCatalog().length,
  catalog: vrmPlayer.getVrmaCatalog().map((c) => c.name),
  handMetrics: vrmPlayer.getHandMetrics(),
});
(window as unknown as Record<string, unknown>).__shioriGetPerfStats = () => {
  const perfMem = (performance as unknown as { memory?: { usedJSHeapSize: number; totalJSHeapSize: number } }).memory;
  return {
    measuredFps: Math.round(measuredFps * 10) / 10,
    targetFps: petMode === "chibi" ? 120 : fsm.getTargetFps(false, IS_STUDIO),
    live2dInitialized: live2dPlayer !== null,
    webglMemory: vrmPlayer.getMemoryInfo(),
    jsHeapUsedMB: perfMem ? Math.round((perfMem.usedJSHeapSize / (1024 * 1024)) * 10) / 10 : null,
    jsHeapTotalMB: perfMem ? Math.round((perfMem.totalJSHeapSize / (1024 * 1024)) * 10) / 10 : null,
  };
};
(window as unknown as Record<string, unknown>).__shioriSetGaze = (gx: number, gy: number) => {
  const w = vrmCanvas.clientWidth || 280;
  const h = vrmCanvas.clientHeight || 380;
  const now = performance.now();
  const activeInSquare = gazePhysics.onCursorTelemetry(
    {
      gx,
      gy,
      lx: gx,
      ly: gy,
      winW: w,
      winH: h,
      screenW: 2560,
      screenH: 1440,
      insideWindow: gx >= 0 && gx <= w && gy >= 0 && gy <= h,
    },
    now,
  );
  if (activeInSquare) {
    fsm.markActivity(now);
  }
};
(window as unknown as Record<string, unknown>).__shioriForceDoze = () => {
  fsm.forceDozeForTest(performance.now());
  return fsm.getState();
};
(window as unknown as Record<string, unknown>).__shioriGetFsmState = () => ({
  state: fsm.getState(),
  isDoze: fsm.isDoze(),
});

const hitTester = new HitTester(
  stageCanvas,
  () => live2dPlayer?.getFraming() ?? live2dFraming,
  (lx, ly) => live2dPlayer?.hitTestPart(lx, ly),
);

function unifiedHitTest(lx: number, ly: number, exactPart = false): HitResult {
  if (!IS_STUDIO && !fadeOnHover && !ghostMode && (airiDock?.containsPoint(lx, ly) || agyHud?.containsPoint(lx, ly))) {
    return { opaque: true, zone: "dock" };
  }
  if (petMode === "chibi") {
    return chibi.hitTest(lx, ly);
  }
  if (petMode === "vrm") {
    return vrmPlayer.hitTest(lx, ly);
  }
  return hitTester.hitTest(lx, ly, exactPart);
}

// Expose hit-tester globally for Win32 host & automated verification
bridge.registerHitTester((lx, ly) => unifiedHitTest(lx, ly, false));

let airiDock: AiriDock | null = null;

function syncAiriDock(): void {
  if (!airiDock) return;
  airiDock.sync({
    mode: petMode,
    form: live2dPlayer?.getForm() ?? live2dForm,
    framing: petMode === "vrm" ? vrmPlayer.getFraming() : (live2dPlayer?.getFraming() ?? live2dFraming),
    roamEnabled,
    fadeOnHover,
  });
}

function updateHoverVisuals(nowMs: number): void {
  if (IS_STUDIO) return;
  const shouldFade = fadeOnHover && cursorInsideWindow && !dragStartedFromPointer;
  petRoot.classList.toggle("is-hover-faded", shouldFade);

  const showDock =
    !fadeOnHover &&
    !ghostMode &&
    !dragStartedFromPointer &&
    (cursorInsideWindow || nowMs - lastDockKeepAliveMs < 650);
  airiDock?.setVisible(showDock);
}

let preferredVrmFile = INITIAL_VRM_FILE;

async function loadVrmModel(announce = false, targetFile?: string): Promise<void> {
  if (targetFile !== undefined) {
    preferredVrmFile = targetFile;
  }
  if (petMode === "vrm") {
    loadingCard.classList.remove("is-hidden");
    loadingTitle.textContent = "正在加载 Shiori 3D...";
    loadingDesc.textContent = "正在初始化 AIRI 3D 舞台与卡通着色器";
  }
  const status = await vrmPlayer.discoverAndLoadPreferred(preferredVrmFile);
  if (status.loaded) {
    preferredVrmFile = status.name;
    loadingCard.classList.add("is-hidden");
    syncAiriDock();
    if (announce && petMode === "vrm") {
      speech.show(
        "3D 换装",
        status.kind === "vrm"
          ? `已换上：${status.label}`
          : "立体 3D 诗织上线啦～",
        2800,
      );
      particles.spawn("sakura", undefined, undefined, 6);
    }
  } else if (petMode === "vrm") {
    loadingTitle.textContent = "等待 3D 模型 (.vrm / .glb)";
    loadingDesc.textContent = status.error ?? "可将 VRoid Studio 导出的 shiori.vrm 直接拖进窗口";
  }
}

async function cycleVrmSkin(): Promise<void> {
  fsm.markActivity(performance.now());
  const status = await vrmPlayer.cycleNextModel();
  if (status.loaded) {
    preferredVrmFile = status.name;
    loadingCard.classList.add("is-hidden");
    syncAiriDock();
    if (bridge.isNativeHost) {
      bridge.send({ type: "setVrmFile", file: status.name });
    }
    void vrmPlayer.playAction("spin", performance.now());
    nextIdleVrmActionMs = performance.now() + 24000;
    particles.spawn("sakura", undefined, undefined, 8);
    speech.show("3D 换装", `已换上：${status.label}～`, 2800);
  }
}

async function importVrmaFile(file: File): Promise<void> {
  if (petMode !== "vrm") {
    if (bridge.isNativeHost) bridge.send({ type: "setMode", mode: "vrm" });
    await applyPetMode("vrm", false);
  }
  const res = await vrmPlayer.uploadAndPlayVrma(file);
  if (res.ok && res.feedback) {
    nextIdleVrmActionMs = performance.now() + 24000;
    particles.spawn("sakura", undefined, undefined, 8);
    speech.show("动捕导入", `已载入并试跳：${res.feedback.label}`, 3200);
  } else {
    speech.show("动捕导入", res.error ?? "导入 .vrma 动捕失败，请确认文件格式有效", 3200);
  }
}

async function importVrmFile(file: File): Promise<void> {
  if (petMode !== "vrm") {
    if (bridge.isNativeHost) bridge.send({ type: "setMode", mode: "vrm" });
    await applyPetMode("vrm", false);
  }
  loadingCard.classList.remove("is-hidden");
  loadingTitle.textContent = "正在导入 3D 模型...";
  loadingDesc.textContent = file.name;

  const status = await vrmPlayer.loadFromFile(file);
  if (status.loaded) {
    preferredVrmFile = status.name;
    if (bridge.isNativeHost) {
      bridge.send({ type: "setVrmFile", file: status.name });
    }
    loadingCard.classList.add("is-hidden");
    syncAiriDock();
    particles.spawn("sakura", undefined, undefined, 9);
    speech.show(
      status.kind === "vrm" ? "VRM 就绪" : "GLB 就绪",
      `已加载并记住 ${status.label}！`,
      3200,
    );
  } else {
    loadingTitle.textContent = "3D 模型加载失败";
    loadingDesc.textContent = status.error ?? "请确认文件为有效的 .vrm 或 .glb";
  }
}

vrmFileInput.addEventListener("change", () => {
  const file = vrmFileInput.files?.[0];
  vrmFileInput.value = "";
  if (file) void importVrmFile(file);
});

// Support direct drag-and-drop of VRoid Studio .vrm / .glb files right onto Shiori!
if (!IS_STUDIO) {
  window.addEventListener("dragover", (e) => {
    e.preventDefault();
    petRoot.classList.add("is-drop-active");
  });
  window.addEventListener("dragleave", (e) => {
    if (e.relatedTarget === null) {
      petRoot.classList.remove("is-drop-active");
    }
  });
  window.addEventListener("drop", (e) => {
    e.preventDefault();
    petRoot.classList.remove("is-drop-active");
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    if (/\.(vrm|glb)$/i.test(file.name)) {
      void importVrmFile(file);
    } else if (/\.vrma$/i.test(file.name)) {
      void importVrmaFile(file);
    }
  });
}

async function applyPetMode(nextMode: PetMode, announce = false): Promise<void> {
  petMode = nextMode;
  const isChibi = petMode === "chibi";
  const isVrm = petMode === "vrm";
  const isLive2D = petMode === "live2d";

  petRoot.classList.toggle("is-chibi", isChibi);
  stageCanvas.classList.toggle("is-hidden", !isLive2D);
  vrmCanvas.classList.toggle("is-hidden", !isVrm);
  chibiCanvas.classList.toggle("is-hidden", !isChibi);

  if (isChibi) {
    loadingCard.classList.add("is-hidden");
    await chibi.ensureLoaded();
    if (announce) {
      speech.show("Q版漫游", "变身二头身小 Shiori！我要去屏幕里撒欢啦～", 2600);
      particles.spawn("sakura", undefined, undefined, 7);
    }
  } else if (isVrm) {
    if (!vrmPlayer.isLoaded()) {
      await loadVrmModel(announce);
    } else {
      loadingCard.classList.add("is-hidden");
      if (announce) {
        speech.show("3D 诗织", "切回 AIRI 3D 质感模式啦～", 2400);
      }
    }
  } else {
    const p = ensureLive2dPlayer();
    if (!p.isLoaded()) {
      await loadModelForm(live2dForm, false);
    } else {
      loadingCard.classList.add("is-hidden");
      hitTester.maybeCapture(performance.now(), true);
    }
    if (announce) {
      speech.show("Live2D", "切回 2D Live2D 模式啦～", 2400);
    }
  }

  syncAiriDock();
}

if (!IS_STUDIO) {
  airiDock = new AiriDock(petRoot, {
    onToggleMode: () => {
      const next: PetMode = petMode === "vrm" ? "chibi" : "vrm";
      if (bridge.isNativeHost) {
        bridge.send({ type: "setMode", mode: next });
      }
      void applyPetMode(next, true);
    },
    onTriggerAction: () => {
      triggerVrmActionWithFx();
    },
    onToggleSecondary: () => {
      if (petMode === "chibi") {
        roamEnabled = !roamEnabled;
        if (bridge.isNativeHost) {
          bridge.send({ type: "toggleRoam" });
        }
        syncAiriDock();
        speech.show("Q版", roamEnabled ? "出发！在屏幕里自由漫步～" : "好呀，乖乖坐在这里陪你。", 2200);
      } else if (petMode === "vrm") {
        const nextFraming: FramingMode = vrmPlayer.getFraming() === "bust" ? "full" : "bust";
        if (bridge.isNativeHost) {
          bridge.send({ type: "setFraming", framing: nextFraming });
        } else {
          vrmPlayer.setFraming(nextFraming, true);
          syncAiriDock();
        }
      } else {
        const nextForm: ModelForm = (live2dPlayer?.getForm() ?? live2dForm) === "maiden" ? "petite" : "maiden";
        if (bridge.isNativeHost) {
          bridge.send({ type: "setForm", form: nextForm });
        } else {
          void loadModelForm(nextForm, true);
        }
      }
    },
    onToggleTertiary: () => {
      if (petMode === "chibi") {
        chibi.triggerLocalHappy(performance.now());
        particles.spawn("heart", chibiCanvas.clientWidth * 0.5, chibiCanvas.clientHeight * 0.32, 4);
        if (bridge.isNativeHost) {
          bridge.send({ type: "chibiHop" });
        }
        speech.show("开心", "嘿咻～蹦高高！", 2000);
      } else if (petMode === "vrm") {
        void cycleVrmSkin();
      } else {
        const nextFraming: FramingMode = (live2dPlayer?.getFraming() ?? live2dFraming) === "bust" ? "full" : "bust";
        if (bridge.isNativeHost) {
          bridge.send({ type: "setFraming", framing: nextFraming });
        } else {
          live2dFraming = nextFraming;
          live2dPlayer?.setFraming(nextFraming, true);
          syncAiriDock();
        }
      }
    },
    onToggleFade: () => {
      if (bridge.isNativeHost) {
        bridge.send({ type: "toggleFadeOnHover" });
      } else {
        fadeOnHover = !fadeOnHover;
        syncAiriDock();
        updateHoverVisuals(performance.now());
      }
    },
    onOpenMenu: (screenX, screenY) => {
      if (bridge.isNativeHost) {
        bridge.send({ type: "contextMenu", x: screenX, y: screenY });
      }
    },
  });
  syncAiriDock();

  agyHud = new AgyCopilotHud(petRoot, {
    onPlayMotion: (vrmaFile, tag, line, particleKind) => {
      const now = performance.now();
      fsm.markActivity(now);
      nextIdleVrmActionMs = now + 28000;
      if (petMode === "vrm" && vrmPlayer.isLoaded()) {
        void vrmPlayer.playVrmaFile(vrmaFile, now);
      } else if (petMode === "chibi") {
        chibi.triggerLocalHappy(now);
      }
      if (particleKind) {
        particles.spawn(
          particleKind,
          (vrmCanvas.clientWidth || 280) * 0.5,
          (vrmCanvas.clientHeight || 380) * 0.32,
          particleKind === "heart" ? 6 : 8,
        );
      }
      speech.show(tag, line, 4200);
    },
    onSpeechOnly: (tag, line, durationMs) => {
      speech.show(tag, line, durationMs ?? 2600);
    },
    onChime: (kind) => {
      if (kind === "done") softChime.playTaskDone();
      else if (kind === "error") softChime.playTaskError();
      else softChime.playGentlePing();
    },
    onOpenConsole: () => {
      if (bridge.isNativeHost) {
        bridge.send({ type: "openPair" });
      } else {
        window.open("/pair.html", "_blank");
      }
    },
  });

  // In standalone browser / --web preview mode, poll live AGY state from local Go server
  if (!bridge.isNativeHost) {
    const pollBrowserAgy = async () => {
      try {
        const resp = await fetch("/api/agy/state", { cache: "no-store" });
        if (resp.ok) {
          const snap = (await resp.json()) as AgySnapshot;
          agyHud?.applySnapshot(snap, performance.now());
        }
      } catch {
        // Ignore when running Vite dev server without Go host
      }
    };
    void pollBrowserAgy();
    window.setInterval(() => void pollBrowserAgy(), 2000);
  }
}

const fsm = new PetFsm({
  onStateChange: (next) => {
    bridge.send({
      type: "stateChange",
      state: next,
      fps: fsm.getTargetFps(live2dPlayer?.isViewTransitioning(performance.now()) ?? false, IS_STUDIO),
    });
  },
  onSpeech: (tag, text, durationMs) => {
    speech.show(tag, text, durationMs);
  },
  onExpression: (candidates) => {
    if (!live2dPlayer) return;
    if (!candidates) {
      live2dPlayer.stopExpression();
    } else {
      live2dPlayer.playExpression(candidates);
    }
  },
  onReactionOverlay: (overlay) => {
    live2dPlayer?.setReactionOverlay(overlay);
  },
  onParticles: (kind, x, y, count) => {
    particles.spawn(kind, x, y, count);
  },
  onAffectionChange: (affection) => {
    bridge.send({ type: "affection", value: affection });
    try {
      localStorage.setItem("shiori_affection", String(affection));
    } catch {
      // Ignore storage restrictions
    }
  },
  onBadgeChange: (text) => {
    if (text) {
      badgeEl.textContent = text;
      badgeEl.classList.add("is-visible");
    } else {
      badgeEl.classList.remove("is-visible");
    }
  },
});

try {
  const savedAff = Number(localStorage.getItem("shiori_affection") ?? "0");
  if (Number.isFinite(savedAff) && savedAff > 0) fsm.setAffection(savedAff);
} catch {
  // Ignore
}

async function loadModelForm(form: ModelForm, announce = false): Promise<void> {
  live2dForm = form;
  const p = ensureLive2dPlayer();
  if (petMode === "live2d") {
    loadingCard.classList.remove("is-hidden");
  }
  loadingTitle.textContent = form === "maiden" ? "正在加载少女形态..." : "正在加载娇小形态...";
  loadingDesc.textContent = `正在读取 /models/shiori-${form}.iki`;

  const status = await p.loadForm(form);
  if (status.loaded) {
    loadingCard.classList.add("is-hidden");
    hitTester.maybeCapture(performance.now(), true);
    studioPanel?.syncToolbar(p.getForm(), p.getFraming());
    studioPanel?.rebuildInspector(p.getCatalog());
    syncAiriDock();
    if (announce && petMode === "live2d") {
      speech.show(
        form === "maiden" ? "少女形态" : "娇小形态",
        form === "maiden" ? "切换回少女形态啦，今天也一起加油吧！" : "变成娇小形态了！是不是更轻盈可爱了呀？",
        3000,
      );
      particles.spawn("sakura", undefined, undefined, 6);
    }
  } else {
    loadingTitle.textContent = "等待 Shiori 模型就绪";
    loadingDesc.textContent =
      status.error ??
      "请确认 assets/models/shiori-maiden.iki 或 shiori-petite.iki 已生成。";
    studioPanel?.rebuildInspector(null);
  }
}

loadingBtn.onclick = () => {
  if (petMode === "vrm") void loadVrmModel(false);
  else void loadModelForm(live2dForm, false);
};

if (IS_STUDIO) {
  const studioLive2d = ensureLive2dPlayer();
  studioPanel = new StudioPanel(appRoot, studioLive2d, {
    onFormSwitch: async (form) => {
      await loadModelForm(form, true);
    },
    onFramingSwitch: (framing) => {
      live2dFraming = framing;
      studioLive2d.setFraming(framing, true);
    },
    onChristmasToggle: (enabled) => {
      particles.setChristmasSnow(enabled);
      fsm.setChristmasMode(enabled, performance.now(), true);
    },
    onDropModelJson: async (raw) => {
      const status = await studioLive2d.loadModelObject(raw, studioLive2d.getForm());
      if (status.loaded) {
        loadingCard.classList.add("is-hidden");
        hitTester.maybeCapture(performance.now(), true);
        studioPanel?.rebuildInspector(studioLive2d.getCatalog());
        speech.show("模型导入", `已加载 ${status.modelName}`, 2800);
      }
    },
    onSimulateHeadpat: () => {
      const w = stageCanvas.clientWidth || 220;
      const h = stageCanvas.clientHeight || 300;
      fsm.onHeadpatMilestone(w * 0.5, h * 0.24, performance.now());
    },
  });
  studioPanel.viewportEl.appendChild(petRoot);
} else {
  appRoot.appendChild(petRoot);
}

// ==================== POINTER & INTERACTION WIRING ====================
let pointerDown = false;
let pointerStartX = 0;
let pointerStartY = 0;
let dragStartedFromPointer = false;
let headpatLeanX = 0;
let lastHeadpatEventMs = 0;

function activeCanvasEl(): HTMLCanvasElement {
  if (petMode === "chibi") return chibiCanvas;
  if (petMode === "vrm") return vrmCanvas;
  return stageCanvas;
}

function handleLocalHoverAndStroke(lx: number, ly: number, nowMs: number): void {
  const activeReady =
    petMode === "chibi"
      ? true
      : petMode === "vrm"
        ? vrmPlayer.isLoaded()
        : (live2dPlayer?.isLoaded() ?? false);
  if (!activeReady && !loadingCard.classList.contains("is-hidden")) {
    const r = loadingCard.getBoundingClientRect();
    const overCard = lx >= r.left && lx <= r.right && ly >= r.top && ly <= r.bottom;
    if (!IS_STUDIO) {
      bridge.reportHitIfChanged(overCard && !ghostMode && !fadeOnHover, overCard ? "body" : "none");
    }
    return;
  }

  const hit = unifiedHitTest(lx, ly, false);
  if (hit.opaque) {
    lastDockKeepAliveMs = nowMs;
  }

  if (!IS_STUDIO) {
    bridge.reportHitIfChanged(hit.opaque && !ghostMode && !fadeOnHover, hit.zone);
  }

  const canvas = activeCanvasEl();
  const interactable = hit.opaque && hit.zone !== "dock" && !ghostMode && !fadeOnHover && !locked;
  canvas.classList.toggle("is-interactive", interactable);
  canvas.classList.toggle("is-headpat", hit.opaque && hit.zone === "head" && !ghostMode && !fadeOnHover);

  if (petMode !== "chibi" && !ghostMode && !fadeOnHover && !pointerDown && hit.zone !== "dock") {
    const stroke = hitTester.feedStroke(lx, ly, hit.zone, nowMs, fsm.getState() === "Drag");
    if (stroke) {
      headpatLeanX = stroke.leanX;
      lastHeadpatEventMs = nowMs;
      if (petMode === "vrm") {
        if (stroke.type === "pat_milestone") {
          void vrmPlayer.playAction("pat", nowMs);
          nextIdleVrmActionMs = nowMs + 22000;
          particles.spawn("heart", stroke.x, stroke.y, 6);
          speech.show("摸摸头", "唔嗯～被温柔摸头感觉好安心呀！", 2600);
          bridge.send({ type: "headpat" });
        } else if (stroke.type === "gentle_pat") {
          vrmPlayer.triggerReaction(nowMs, 0.5);
        }
      } else {
        if (stroke.type === "pat_milestone") {
          fsm.onHeadpatMilestone(stroke.x, stroke.y, nowMs);
          bridge.send({ type: "headpat" });
        } else if (stroke.type === "gentle_pat") {
          fsm.onHeadpatGentle(stroke.x, stroke.y, stroke.patMeter, nowMs);
        } else if (stroke.type === "rough_swipe") {
          fsm.onRoughSwipe(stroke.x, stroke.y, nowMs);
        }
      }
    }
  }
}

function attachCanvasPointerHandlers(canvas: HTMLCanvasElement): void {
  canvas.addEventListener("pointermove", (e) => {
    const nowMs = performance.now();
    const rect = canvas.getBoundingClientRect();
    const lx = e.clientX - rect.left;
    const ly = e.clientY - rect.top;

    if (!bridge.isNativeHost) {
      cursorInsideWindow = true;
      updateHoverVisuals(nowMs);
      gazePhysics.onLocalPointer(lx, ly, rect.width, rect.height, nowMs);
      fsm.markActivity(nowMs);
    }

    if (pointerDown && !dragStartedFromPointer) {
      const dist = Math.hypot(e.clientX - pointerStartX, e.clientY - pointerStartY);
      if (dist > 5 && !locked && !ghostMode && !fadeOnHover) {
        dragStartedFromPointer = true;
        canvas.classList.add("is-dragging");
        airiDock?.setVisible(false);
        if (bridge.isNativeHost) {
          bridge.send({ type: "dragStart" });
        }
      }
    }

    handleLocalHoverAndStroke(lx, ly, nowMs);
  });

  canvas.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || ghostMode || fadeOnHover) return;
    const rect = canvas.getBoundingClientRect();
    const lx = e.clientX - rect.left;
    const ly = e.clientY - rect.top;
    const hit = unifiedHitTest(lx, ly, false);
    if (!hit.opaque || hit.zone === "dock") return;

    pointerDown = true;
    dragStartedFromPointer = false;
    pointerStartX = e.clientX;
    pointerStartY = e.clientY;
  });

  canvas.addEventListener("contextmenu", (e) => {
    if (IS_STUDIO) return;
    e.preventDefault();
    if (bridge.isNativeHost) {
      bridge.send({ type: "contextMenu", x: Math.round(e.screenX), y: Math.round(e.screenY) });
    }
  });
}

attachCanvasPointerHandlers(stageCanvas);
attachCanvasPointerHandlers(vrmCanvas);
attachCanvasPointerHandlers(chibiCanvas);

if (!bridge.isNativeHost) {
  petRoot.addEventListener("pointerleave", () => {
    cursorInsideWindow = false;
    updateHoverVisuals(performance.now());
  });
}

window.addEventListener("pointerup", (e) => {
  if (!pointerDown) return;
  const wasDrag = dragStartedFromPointer;
  pointerDown = false;
  dragStartedFromPointer = false;
  stageCanvas.classList.remove("is-dragging");
  vrmCanvas.classList.remove("is-dragging");
  chibiCanvas.classList.remove("is-dragging");

  if (!wasDrag && e.button === 0 && !ghostMode && !fadeOnHover) {
    const canvas = activeCanvasEl();
    const rect = canvas.getBoundingClientRect();
    const lx = e.clientX - rect.left;
    const ly = e.clientY - rect.top;
    const hit = unifiedHitTest(lx, ly, true);
    if (hit.opaque && hit.zone !== "dock") {
      fsm.markActivity(performance.now());
      if (petMode === "chibi") {
        chibi.triggerLocalHappy(performance.now());
        particles.spawn(hit.zone === "head" ? "heart" : "sakura", lx, ly - 10, 5);
        if (bridge.isNativeHost) {
          bridge.send({ type: "chibiHop" });
        }
        const line = CHIBI_POKE_LINES[chibiLineIdx++ % CHIBI_POKE_LINES.length];
        speech.show(hit.zone === "head" ? "摸摸头" : "小诗织", line, 2400);
      } else if (petMode === "vrm") {
        const now = performance.now();
        vrmLineIdx++;
        let actionId: VrmActionId = "wave";
        if (hit.zone === "head") actionId = "pat";
        else if (hit.zone === "face") actionId = vrmLineIdx % 2 === 0 ? "wink" : "shy";
        else if (hit.zone === "ribbon" || hit.zone === "braid") actionId = vrmLineIdx % 2 === 0 ? "heart" : "cheer";
        else actionId = vrmLineIdx % 2 === 0 ? "wave" : "spin";
        nextIdleVrmActionMs = now + 22000;
        const zoneSnapshot = hit.zone;
        const idxSnapshot = vrmLineIdx;
        void vrmPlayer.playAction(actionId, now).then((meta) => {
          particles.spawn(zoneSnapshot === "head" || zoneSnapshot === "face" || actionId === "heart" ? "heart" : "sakura", lx, ly - 8, 6);
          const pool = VRM_POKE_LINES[zoneSnapshot] ?? VRM_POKE_LINES.body;
          const line = idxSnapshot % 2 === 0 ? meta.line : pool[idxSnapshot % pool.length];
          speech.show(meta.tag, line, 2600);
        });
      } else {
        fsm.onPoke(hit.zone, lx, ly, performance.now());
      }
    }
  }
});

// ==================== NATIVE HOST MESSAGE DISPATCH ====================
bridge.onMessage((msg) => {
  const nowMs = performance.now();
  switch (msg.type) {
    case "cursor": {
      const c = msg.data;
      cursorInsideWindow = c.insideWindow;
      updateHoverVisuals(nowMs);
      const activeInSquare = gazePhysics.onCursorTelemetry(c, nowMs);
      if (activeInSquare || c.insideWindow || gazePhysics.isGazeActive(nowMs)) {
        fsm.markActivity(nowMs);
      }
      if (c.insideWindow) {
        handleLocalHoverAndStroke(c.lx, c.ly, nowMs);
      } else {
        bridge.reportHitIfChanged(false, "none");
      }
      break;
    }
    case "drag":
      gazePhysics.onDragTelemetry(msg.data);
      chibi.onDragTelemetry(msg.data);
      if (petMode === "chibi") {
        if (msg.data.active) {
          speech.show("拎起", "哇哇～要被拎飞起来啦！", 1600);
        }
      } else {
        fsm.onDragChanged(msg.data.active, Boolean(msg.data.snapped), nowMs);
      }
      stageCanvas.classList.toggle("is-dragging", msg.data.active);
      vrmCanvas.classList.toggle("is-dragging", msg.data.active);
      chibiCanvas.classList.toggle("is-dragging", msg.data.active);
      break;
    case "chibiState":
      chibi.applyTelemetry(msg.data);
      break;
    case "fullscreen":
      particles.setQuietDimmed(msg.active);
      fsm.setFullscreenQuiet(msg.active, nowMs);
      if (msg.autoHide !== undefined) autoHideFullscreen = msg.autoHide;
      petRoot.classList.toggle("is-fullscreen-hidden", msg.active && autoHideFullscreen);
      break;
    case "config":
      if (msg.data.affection !== undefined) fsm.setAffection(msg.data.affection);
      if (msg.data.locked !== undefined) locked = msg.data.locked;
      if (msg.data.roamEnabled !== undefined) roamEnabled = msg.data.roamEnabled;
      if (msg.data.autoHideFullscreen !== undefined) {
        autoHideFullscreen = msg.data.autoHideFullscreen;
        if (!autoHideFullscreen) petRoot.classList.remove("is-fullscreen-hidden");
      }
      if (msg.data.chimeEnabled !== undefined) softChime.setEnabled(msg.data.chimeEnabled);
      if (msg.data.fadeOnHover !== undefined) {
        const changed = msg.data.fadeOnHover !== fadeOnHover;
        fadeOnHover = msg.data.fadeOnHover;
        if (fadeOnHover) bridge.reportHitIfChanged(false, "none");
        if (changed && !IS_STUDIO) {
          speech.show(
            "AIRI 避让",
            fadeOnHover
              ? "已开启悬停半透避让（按 Shift+Alt+I 随时恢复互动）"
              : "已恢复正常互动模式～",
            2800,
          );
        }
      }
      if (msg.data.ghostMode !== undefined) {
        ghostMode = msg.data.ghostMode;
        if (ghostMode) bridge.reportHitIfChanged(false, "none");
      }
      if (msg.data.christmasMode !== undefined) {
        particles.setChristmasSnow(msg.data.christmasMode);
        fsm.setChristmasMode(msg.data.christmasMode, nowMs, false);
      }
      if (msg.data.framing !== undefined) {
        live2dFraming = msg.data.framing;
        live2dPlayer?.setFraming(msg.data.framing, false);
        vrmPlayer.setFraming(msg.data.framing, false);
      }
      if (msg.data.vrmFile !== undefined && msg.data.vrmFile !== preferredVrmFile) {
        preferredVrmFile = msg.data.vrmFile;
        if (petMode === "vrm" && vrmPlayer.getModelName().toLowerCase() !== preferredVrmFile.toLowerCase()) {
          void loadVrmModel(false, preferredVrmFile);
        }
      }
      if (msg.data.form !== undefined && msg.data.form !== live2dForm) {
        live2dForm = msg.data.form;
        if (petMode === "live2d") {
          void loadModelForm(msg.data.form, false);
        }
      }
      if (!IS_STUDIO && msg.data.mode !== undefined && msg.data.mode !== petMode) {
        void applyPetMode(msg.data.mode, false);
      }
      syncAiriDock();
      updateHoverVisuals(nowMs);
      break;
    case "setForm":
      void loadModelForm(msg.form, true);
      break;
    case "setVrmFile":
      void loadVrmModel(true, msg.file).then(() => {
        if (msg.reason) {
          speech.show("时光换装", `${msg.reason}～`, 3200);
        }
      });
      break;
    case "setFraming":
      live2dFraming = msg.framing;
      live2dPlayer?.setFraming(msg.framing, true);
      vrmPlayer.setFraming(msg.framing, true);
      syncAiriDock();
      speech.show(
        "构图切换",
        msg.framing === "bust" ? "拉近一点看，这样交流更有临场感呢～" : "切换到全身手办视角啦！",
        2400,
      );
      break;
    case "setChristmas":
      particles.setChristmasSnow(msg.enabled);
      fsm.setChristmasMode(msg.enabled, nowMs, true);
      break;
    case "pomodoro":
      if (msg.action === "start") {
        fsm.startPomodoro(msg.minutes ?? 25, nowMs);
      } else {
        fsm.stopPomodoro(nowMs, true);
      }
      break;
    case "expression":
      live2dPlayer?.playExpression(msg.id);
      break;
    case "vrmAction":
      void triggerVrmActionWithFx(msg.id as VrmActionId, false);
      break;
    case "vrmMotion":
      void triggerVrmaFileWithFx(msg.file, false);
      break;
    case "agyState":
      agyHud?.applySnapshot(msg.data, nowMs);
      break;
    case "sceneState":
      currentScene = msg.data;
      break;
    case "sceneEvent": {
      const ev = msg.data;
      nextIdleVrmActionMs = nowMs + 35000;
      if (ev.motion && petMode === "vrm" && vrmPlayer.isLoaded()) {
        void vrmPlayer.playVrmaFile(ev.motion, nowMs);
      }
      softChime.playGentlePing();
      speech.show(ev.title, ev.message, 4600);
      break;
    }
    case "diaryState":
      if (msg.data.affection > 0) {
        fsm.setAffection(msg.data.affection);
      }
      break;
    case "say":
      speech.show(msg.tag ?? "诗织", msg.text, 3400);
      break;
    case "resetPosition":
      speech.show("归位", "回到任务栏右下角熟悉的位置啦～", 2400);
      break;
  }
});

// ==================== HIGH-REFRESH 120FPS RENDER LOOP ====================
let lastFrameMs = 0;
let fpsFrames = 0;
let fpsWindowStart = performance.now();
let measuredFps = 120;
let lastStudioUiMs = 0;

function tick(nowMs: number): void {
  requestAnimationFrame(tick);

  const isTransition =
    petMode === "vrm"
      ? vrmPlayer.isViewTransitioning(nowMs)
      : (live2dPlayer?.isViewTransitioning(nowMs) ?? false);
  const targetFps =
    petMode === "chibi" ? 120 : fsm.getTargetFps(isTransition, IS_STUDIO);
  // Zero artificial frame-skipping at 120FPS so 120Hz+ VSync runs locked & jitter-free!
  if (targetFps < 120) {
    const minIntervalMs = 1000 / targetFps;
    if (lastFrameMs !== 0 && nowMs - lastFrameMs < minIntervalMs - 1.0) {
      return;
    }
  }
  const dtSec = lastFrameMs === 0 ? 1 / 120 : (nowMs - lastFrameMs) / 1000;
  lastFrameMs = nowMs;

  fpsFrames++;
  if (nowMs - fpsWindowStart >= 500) {
    measuredFps = (fpsFrames * 1000) / (nowMs - fpsWindowStart);
    fpsFrames = 0;
    fpsWindowStart = nowMs;
  }

  updateHoverVisuals(nowMs);

  if (petMode === "chibi") {
    chibi.render(nowMs, dtSec);
    particles.render(nowMs);
    return;
  }

  hitTester.decayPatMeter(dtSec);
  const headpatActive = nowMs - lastHeadpatEventMs < 1100 && hitTester.getPatMeter() > 0.15;
  gazePhysics.setMoodModifiers({
    headpatActive,
    headpatLeanX: headpatLeanX,
    doze: fsm.isDoze(),
    quiet: fsm.isQuiet(),
  });

  const gazeActive = gazePhysics.isGazeActive(nowMs);
  fsm.tick(nowMs, gazeActive);

  if (petMode === "vrm") {
    // Organic idle autonomy: perform a gentle ambient gesture every ~22–36s when awake & not fullscreen
    if (
      !IS_STUDIO &&
      vrmPlayer.isLoaded() &&
      !fsm.isDoze() &&
      !fsm.isQuiet() &&
      !vrmPlayer.isActionActive(nowMs) &&
      nowMs >= nextIdleVrmActionMs
    ) {
      void triggerAmbientVrmMotion();
    }
    vrmPlayer.stepAndRender(nowMs, dtSec, fsm.isDoze(), cursorInsideWindow || pointerDown);
    particles.render(nowMs);
    return;
  }

  const activeLive2d = ensureLive2dPlayer();
  const snap = activeLive2d.stepAndRender(nowMs, fsm.isDoze());

  // Immediately sample 128x128 alpha map right after WebGL2 draw (throttled to 10Hz)
  if (activeLive2d.isLoaded() && (cursorInsideWindow || pointerDown)) {
    hitTester.maybeCapture(nowMs);
  }

  particles.render(nowMs);

  if (studioPanel && nowMs - lastStudioUiMs >= 66) {
    lastStudioUiMs = nowMs;
    studioPanel.updateTelemetry(measuredFps, fsm.getState(), snap);
  }
}

// ==================== BOOT ====================
vrmPlayer.setFraming(INITIAL_FRAMING, false);
void applyPetMode(INITIAL_MODE, false).then(() => {
  if (IS_STUDIO) return;
  if (INITIAL_MODE === "chibi") {
    speech.show("诗织", "哒哒哒～满屏陪你啦！", 2800);
  } else if (INITIAL_MODE === "vrm" && vrmPlayer.isLoaded()) {
    void vrmPlayer.playAction("wave", performance.now());
    speech.show("3D 诗织", "嗨嗨～120Hz 丝滑轻量化模式上线啦！", 3200);
  } else if (INITIAL_MODE === "live2d" && live2dPlayer?.isLoaded()) {
    speech.show("栞", "早安～悬停可切 3D / Q 版哟", 3200);
  }
});
bridge.send({ type: "ready" });
requestAnimationFrame(tick);
