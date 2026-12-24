export type PetMode = "vrm" | "live2d" | "chibi";
export type ModelForm = "maiden" | "petite";
export type FramingMode = "bust" | "full";
export type HitZone = "none" | "head" | "face" | "braid" | "ribbon" | "body" | "dock";

export type ChibiAction =
  | "idle"
  | "walk"
  | "run"
  | "jump"
  | "fall"
  | "sit"
  | "sleep"
  | "climb"
  | "drag"
  | "happy";

export interface ChibiTelemetry {
  action: ChibiAction;
  facing: number; // 1 = right, -1 = left
  vx: number;
  vy: number;
  onGround: boolean;
  wallSide: "" | "left" | "right";
  landingImpact: number;
}

export interface HitResult {
  opaque: boolean;
  zone: HitZone;
  partId?: string;
}

export interface HostConfigPayload {
  mode: PetMode;
  vrmFile: string;
  form: ModelForm;
  framing: FramingMode;
  scale: number;
  fadeOnHover: boolean;
  roamEnabled: boolean;
  christmasMode: boolean;
  locked: boolean;
  ghostMode: boolean;
  affection: number;
  autoHideFullscreen: boolean;
  autoOutfitByTime: boolean;
  chimeEnabled: boolean;
  breakReminderMin: number;
  lanEnabled: boolean;
}

export interface AgySessionRecord {
  conversationId: string;
  title: string;
  workspace: string;
  modelName: string;
  status: "idle" | "thinking" | "running_tool" | "bg_running" | "error" | "completed";
  lastEvent: string;
  currentTool: string;
  currentToolLabel: string;
  currentDetail: string;
  lastError: string;
  stepIdx: number;
  invocationNum: number;
  toolCount: number;
  errorCount: number;
  fullyIdle: boolean;
  terminationReason: string;
  transcriptBytes: number;
  contextPct: number;
  contextLevel: "ok" | "warm" | "high" | "critical";
  startedAt: number;
  updatedAt: number;
  finishedAt: number;
}

export interface AgyTimelineEvent {
  time: number;
  conversationId: string;
  kind: string;
  label: string;
  detail: string;
}

export interface AgySnapshot {
  connected: boolean;
  workspaceHookInstalled: boolean;
  globalHookInstalled: boolean;
  activeCount: number;
  runningCount: number;
  primaryStatus: "idle" | "thinking" | "running_tool" | "bg_running" | "error" | "completed";
  primary?: AgySessionRecord;
  sessions: AgySessionRecord[];
  recentEvents: AgyTimelineEvent[];
  totalCompleted: number;
  totalToolCalls: number;
  updatedAt: number;
}

export interface SceneSnapshot {
  category: "coding" | "creative" | "browser" | "media" | "game" | "desktop" | "away";
  label: string;
  appName: string;
  isFullscreen: boolean;
  userIdleSec: number;
  focusStreakMin: number;
  lateNight: boolean;
}

export interface SceneEvent {
  kind: "break_reminder" | "late_night" | "fullscreen_change";
  title: string;
  message: string;
  motion: string;
  minutes?: number;
}

export interface DiaryEntry {
  time: number;
  kind: string;
  title: string;
  detail: string;
}

export interface CompanionDiaryData {
  lastActiveDate: string;
  streakDays: number;
  tasksCompletedToday: number;
  tasksCompletedTotal: number;
  headpatsToday: number;
  headpatsTotal: number;
  focusMinutesToday: number;
  focusMinutesTotal: number;
  affection: number;
  bondLevel: number;
  bondTitle: string;
  mood: string;
  entries: DiaryEntry[];
}

export interface CursorTelemetry {
  gx: number;
  gy: number;
  lx: number;
  ly: number;
  winW: number;
  winH: number;
  screenW: number;
  screenH: number;
  insideWindow: boolean;
}

export interface DragTelemetry {
  active: boolean;
  vx: number;
  vy: number;
  snapped?: boolean;
}

export type HostInboundMessage =
  | { type: "cursor"; data: CursorTelemetry }
  | { type: "drag"; data: DragTelemetry }
  | { type: "chibiState"; data: ChibiTelemetry }
  | { type: "fullscreen"; active: boolean; autoHide?: boolean }
  | { type: "config"; data: Partial<HostConfigPayload> }
  | { type: "setForm"; form: ModelForm }
  | { type: "setVrmFile"; file: string; reason?: string }
  | { type: "setFraming"; framing: FramingMode }
  | { type: "setChristmas"; enabled: boolean }
  | { type: "pomodoro"; action: "start" | "stop"; minutes?: number }
  | { type: "expression"; id: string }
  | { type: "vrmAction"; id: string }
  | { type: "vrmMotion"; file: string }
  | { type: "agyState"; data: AgySnapshot }
  | { type: "sceneState"; data: SceneSnapshot }
  | { type: "sceneEvent"; data: SceneEvent }
  | { type: "diaryState"; data: CompanionDiaryData }
  | { type: "say"; tag?: string; text: string }
  | { type: "resetPosition" };

export type HostOutboundMessage =
  | { type: "ready" }
  | { type: "hit"; opaque: boolean; zone: HitZone }
  | { type: "dragStart" }
  | { type: "contextMenu"; x: number; y: number }
  | { type: "setMode"; mode: PetMode }
  | { type: "setVrmFile"; file: string }
  | { type: "setForm"; form: ModelForm }
  | { type: "setFraming"; framing: FramingMode }
  | { type: "toggleFadeOnHover" }
  | { type: "toggleRoam" }
  | { type: "chibiHop" }
  | { type: "openStudio" }
  | { type: "openPair" }
  | { type: "headpat" }
  | { type: "affection"; value: number }
  | { type: "stateChange"; state: string; fps: number }
  | { type: "log"; level: "info" | "warn" | "error"; text: string };

interface WebView2Chrome {
  webview?: {
    postMessage: (msg: unknown) => void;
  };
}

declare global {
  interface Window {
    chrome?: WebView2Chrome;
    __shioriHitTest?: (lx: number, ly: number) => HitResult;
    __shioriReceive?: (msg: HostInboundMessage) => void;
  }
}

export class HostBridge {
  private listeners = new Set<(msg: HostInboundMessage) => void>();
  private lastSentOpaque: boolean | null = null;
  private lastSentZone: HitZone = "none";

  readonly isNativeHost: boolean;

  constructor() {
    this.isNativeHost = typeof window.chrome?.webview?.postMessage === "function";

    window.__shioriReceive = (msg: HostInboundMessage) => {
      for (const listener of this.listeners) {
        listener(msg);
      }
    };
  }

  onMessage(listener: (msg: HostInboundMessage) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  send(msg: HostOutboundMessage): void {
    if (this.isNativeHost) {
      try {
        window.chrome?.webview?.postMessage(JSON.stringify(msg));
      } catch {
        // Ignore transient host teardown errors
      }
    }
  }

  reportHitIfChanged(opaque: boolean, zone: HitZone): void {
    if (opaque === this.lastSentOpaque && zone === this.lastSentZone) return;
    this.lastSentOpaque = opaque;
    this.lastSentZone = zone;
    this.send({ type: "hit", opaque, zone });
  }

  registerHitTester(fn: (lx: number, ly: number) => HitResult): void {
    window.__shioriHitTest = fn;
  }
}
