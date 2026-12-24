import type { AgySnapshot } from "../bridge/hostBridge";

export interface AgyReactionCallbacks {
  onPlayMotion: (vrmaFile: string, tag: string, line: string, particles?: "heart" | "sakura") => void;
  onSpeechOnly: (tag: string, line: string, durationMs?: number) => void;
  onChime: (kind: "done" | "error" | "ping") => void;
  onOpenConsole: () => void;
}

const CELEBRATION_MOTIONS = [
  "daily_clapping.vrma",
  "vrma_03_peace.vrma",
  "daily_jump.vrma",
];

/**
 * Compact porcelain Antigravity status capsule + event-driven Shiori mocap reaction coordinator.
 * Stays hidden when Antigravity is idle so the desktop remains completely clean;
 * surfaces live state, tool label, concurrency count, and context watermark while active.
 */
export class AgyCopilotHud {
  readonly element: HTMLButtonElement;
  private readonly dotEl: HTMLSpanElement;
  private readonly textEl: HTMLSpanElement;
  private readonly metaEl: HTMLSpanElement;

  private readonly cb: AgyReactionCallbacks;
  private initialized = false;
  private lastStatus = "idle";
  private lastEventStamp = 0;
  private lastCompletedTotal = 0;
  private lastDoneFinishedAt = 0;
  private lastMotionReactMs = 0;
  private celebrateIdx = 0;
  private warnedContextKey = "";
  private hideTimer: number | null = null;

  constructor(parent: HTMLElement, callbacks: AgyReactionCallbacks) {
    this.cb = callbacks;

    this.element = document.createElement("button");
    this.element.type = "button";
    this.element.className = "agy-pill";
    this.element.title = "点击打开 Shiori 陪伴手账与手机进度看板";

    this.dotEl = document.createElement("span");
    this.dotEl.className = "agy-pill-dot";

    this.textEl = document.createElement("span");
    this.textEl.className = "agy-pill-text";

    this.metaEl = document.createElement("span");
    this.metaEl.className = "agy-pill-meta";

    this.element.append(this.dotEl, this.textEl, this.metaEl);
    this.element.addEventListener("pointerdown", (e) => e.stopPropagation());
    this.element.addEventListener("click", (e) => {
      e.stopPropagation();
      this.cb.onOpenConsole();
    });

    parent.appendChild(this.element);
  }

  containsPoint(lx: number, ly: number): boolean {
    if (!this.element.classList.contains("is-visible")) return false;
    const r = this.element.getBoundingClientRect();
    return lx >= r.left && lx <= r.right && ly >= r.top && ly <= r.bottom;
  }

  applySnapshot(snap: AgySnapshot, nowMs = performance.now()): void {
    const status = snap.primaryStatus || "idle";
    const primary = snap.primary;
    const eventStamp = snap.updatedAt || 0;

    // Render compact capsule UI
    this.renderCapsule(snap);

    // First snapshot on startup establishes baseline without firing stale celebration or context yawn
    if (!this.initialized) {
      this.initialized = true;
      this.lastStatus = status;
      this.lastEventStamp = eventStamp;
      this.lastCompletedTotal = snap.totalCompleted || 0;
      this.lastDoneFinishedAt = primary?.finishedAt || 0;
      if (primary && (primary.contextLevel === "high" || primary.contextLevel === "critical")) {
        this.warnedContextKey = `${primary.conversationId}:${primary.contextLevel}`;
      }
      return;
    }

    const isFreshUpdate = eventStamp > this.lastEventStamp || status !== this.lastStatus;
    if (!isFreshUpdate) return;

    const prevStatus = this.lastStatus;
    this.lastStatus = status;
    this.lastEventStamp = eventStamp;

    // 1. High/critical context watermark reminder (once per session + level)
    if (
      primary &&
      (primary.contextLevel === "high" || primary.contextLevel === "critical")
    ) {
      const warnKey = `${primary.conversationId}:${primary.contextLevel}`;
      if (warnKey !== this.warnedContextKey) {
        this.warnedContextKey = warnKey;
        this.cb.onChime("ping");
        this.cb.onPlayMotion(
          "daily_sleepy.vrma",
          "上下文提醒",
          `当前会话上下文已约 ${primary.contextPct}%，记得找时机 /compact 保持流畅哟～`,
        );
        this.lastMotionReactMs = nowMs;
        return;
      }
    }

    // 2. Task completed celebration!
    const completedAdvanced =
      status === "completed" &&
      ((snap.totalCompleted || 0) > this.lastCompletedTotal ||
        (primary?.finishedAt || 0) > this.lastDoneFinishedAt ||
        prevStatus !== "completed");

    if (completedAdvanced) {
      this.lastCompletedTotal = snap.totalCompleted || this.lastCompletedTotal;
      this.lastDoneFinishedAt = primary?.finishedAt || this.lastDoneFinishedAt;
      const motion = CELEBRATION_MOTIONS[this.celebrateIdx++ % CELEBRATION_MOTIONS.length];
      const title = primary?.title ? `「${this.clip(primary.title, 20)}」` : "Antigravity 任务";
      this.cb.onChime("done");
      this.cb.onPlayMotion(motion, "任务完工", `${title} 跑完啦，快回来看看验收吧！`, "sakura");
      this.lastMotionReactMs = nowMs;
      return;
    }

    // 3. Tool or execution error alert
    if (status === "error" && (prevStatus !== "error" || nowMs - this.lastMotionReactMs > 6000)) {
      const detail = primary?.lastError ? this.clip(primary.lastError, 32) : "工具执行遇到异常";
      this.cb.onChime("error");
      this.cb.onPlayMotion("daily_blush.vrma", "任务异常", `呀，遇到报错了：${detail}`);
      this.lastMotionReactMs = nowMs;
      return;
    }

    // 4. Background tasks still running after main reply
    if (status === "bg_running" && prevStatus !== "bg_running") {
      this.cb.onPlayMotion(
        "daily_look_around.vrma",
        "后台运行",
        "主回复已结束，后台还有子任务在跑，我帮你盯着～",
      );
      this.lastMotionReactMs = nowMs;
      return;
    }

    // 5. Started thinking on a new request
    if (status === "thinking" && (prevStatus === "idle" || prevStatus === "completed" || prevStatus === "error")) {
      const title = primary?.title ? this.clip(primary.title, 22) : "新任务";
      this.cb.onPlayMotion("daily_thinking.vrma", "思考中", `正在处理：${title}`);
      this.lastMotionReactMs = nowMs;
      return;
    }

    // 6. Active tool execution (debounced so rapid tool calls don't spam animations)
    if (status === "running_tool" && nowMs - this.lastMotionReactMs > 16000) {
      const label = primary?.currentToolLabel || "执行步骤";
      const detail = primary?.currentDetail ? ` · ${this.clip(primary.currentDetail, 18)}` : "";
      this.cb.onSpeechOnly("Antigravity", `${label}${detail}`, 2400);
      this.lastMotionReactMs = nowMs;
    }
  }

  private renderCapsule(snap: AgySnapshot): void {
    if (this.hideTimer !== null) {
      window.clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }

    const status = snap.primaryStatus || "idle";
    const primary = snap.primary;

    this.element.dataset.status = status;

    if (status === "idle" || !primary) {
      this.element.classList.remove("is-visible");
      return;
    }

    let text = "AGY 运行中";
    switch (status) {
      case "thinking":
        text = primary.currentToolLabel || "AGY 思考中";
        break;
      case "running_tool":
        text = primary.currentToolLabel || "AGY 执行工具";
        break;
      case "bg_running":
        text = "AGY 后台任务中";
        break;
      case "error":
        text = primary.currentToolLabel || "AGY 报错排查";
        break;
      case "completed":
        text = "AGY 任务完工";
        break;
    }

    const metaParts: string[] = [];
    if (snap.runningCount > 1) {
      metaParts.push(`${snap.runningCount}并发`);
    }
    if (primary.contextPct >= 68) {
      metaParts.push(`CTX ${primary.contextPct}%`);
    } else if (primary.stepIdx > 0 && status !== "completed") {
      metaParts.push(`#${primary.stepIdx}`);
    }

    this.textEl.textContent = text;
    this.metaEl.textContent = metaParts.join(" · ");
    this.metaEl.style.display = metaParts.length > 0 ? "" : "none";
    this.element.classList.add("is-visible");

    // Gracefully tuck away the "completed" capsule after 28s so desktop stays pristine
    if (status === "completed") {
      this.hideTimer = window.setTimeout(() => {
        if (this.lastStatus === "completed") {
          this.element.classList.remove("is-visible");
        }
      }, 28000);
    }
  }

  private clip(s: string, max: number): string {
    const trimmed = s.trim();
    if (trimmed.length <= max) return trimmed;
    return `${trimmed.slice(0, max - 1)}…`;
  }
}
