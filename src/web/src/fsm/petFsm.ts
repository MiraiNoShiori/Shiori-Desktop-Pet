import type { HitZone } from "../bridge/hostBridge";

export type PetState =
  | "Idle"
  | "Gaze"
  | "Headpat"
  | "Poke"
  | "Drag"
  | "Doze"
  | "QuietCompanion"
  | "PomodoroFocus"
  | "ChristmasMode";

export interface PetFsmCallbacks {
  onStateChange: (next: PetState, prev: PetState) => void;
  onSpeech: (tag: string, text: string, durationMs?: number) => void;
  onExpression: (candidates: string[] | null) => void;
  onReactionOverlay: (overlay: { eyeSmile: number; cheek: number; mouthForm: number; mouthOpen: number }) => void;
  onParticles: (kind: "sakura" | "heart" | "sparkle" | "zzz", x?: number, y?: number, count?: number) => void;
  onAffectionChange: (affection: number) => void;
  onBadgeChange: (text: string | null) => void;
}

const DOZE_TIMEOUT_MS = 5 * 60 * 1000; // 5 minutes without cursor activity
const DEFAULT_POMODORO_MS = 25 * 60 * 1000;

function pick<T>(items: readonly T[]): T {
  return items[Math.floor(Math.random() * items.length)];
}

const LINES = {
  headpatWarm: [
    "嗯……再多摸一会儿也可以哦。",
    "手心暖暖的，感觉整个人都安心下来了呢。",
    "欸嘿嘿……这样轻轻摸头，最喜欢了。",
    "头发要被揉乱啦……不过是你的话，没关系。",
  ],
  headpatHighAffection: [
    "每次被你这样摸摸头，都会觉得今天是很棒的一天呢。",
    "好舒服……要不要再靠近一点点？",
    "有你在身边，连风都变得很温柔了呢。",
  ],
  roughSwipe: [
    "哇呀！太、太快啦，头发都要飞起来了！",
    "等一下呀，轻轻的才舒服嘛！",
  ],
  pokeFace: [
    "呜……脸颊被戳到了啦。",
    "别老是戳人家的脸嘛，会变红的……",
    "唔？是发现什么好玩的表情了吗？",
  ],
  pokeBraid: [
    "呀，麻花辫不可以随便扯哦，会松掉的。",
    "这条辫子可是我仔细编了很久的呢。",
  ],
  pokeRibbon: [
    "蝴蝶结歪了吗？帮我整理一下好不好？",
    "这个缎带很衬今天的衣服对吧～",
  ],
  pokeBody: [
    "嗯？叫我吗？我一直都在这里陪着你哦。",
    "稍微休息一下眼睛吧，别盯屏幕太久啦。",
  ],
  dragStart: [
    "哇——飘起来了！要带我去哪边呀？",
    "抓紧一点哦，别把我弄丢啦！",
  ],
  dragReleaseSnap: [
    "稳稳落回任务栏啦～",
    "这里视野真不错，就待在这儿陪你吧。",
  ],
  doze: [
    "唔……好像有点安静，稍微打个小盹……",
    "呼……有什么事随时叫醒我哦……",
  ],
  pomodoroStart: [
    "25 分钟专注开始！我会安安静静地陪着你一起加油。",
    "进入专注模式啦，这一段就让我们心无旁骛吧！",
  ],
  pomodoroDone: [
    "辛苦啦！25 分钟专注圆满达成，起来活动一下肩膀、喝口水吧！",
    "太棒了！这一轮番茄钟完成，给自己一个小小的休息奖励吧～",
  ],
  christmasOn: [
    "平安夜快乐！你看，桌面上下起温柔的初雪了呢。",
    "叮咚～圣诞氛围开启，愿这个冬夜温暖又明亮！",
  ],
};

/**
 * Priority interruptible FSM + Dynamic FPS Gate:
 * Priority order (high -> low):
 *   1. Drag (60 FPS)
 *   2. QuietCompanion (fullscreen game/video -> 10 FPS, dims fx)
 *   3. Headpat / Poke reaction (60 FPS)
 *   4. Doze (5 min idle -> 10 FPS)
 *   5. PomodoroFocus (30 FPS + countdown badge)
 *   6. ChristmasMode (30 FPS + snowfall)
 *   7. Gaze (30–45 FPS)
 *   8. Idle (30 FPS)
 */
export class PetFsm {
  private state: PetState = "Idle";
  private lastActivityMs = performance.now();

  private dragging = false;
  private fullscreenQuiet = false;
  private christmasMode = false;

  private headpatUntilMs = 0;
  private pokeUntilMs = 0;
  private lastZzzMs = 0;
  private lastHeadpatLineMs = 0;
  private lastDragLineMs = 0;

  private pomodoroEndMs: number | null = null;
  private lastBadgeUpdateSec = -1;

  private affection = 0;
  private talkPulseUntilMs = 0;

  constructor(private readonly cb: PetFsmCallbacks) {}

  getState(): PetState {
    return this.state;
  }

  getAffection(): number {
    return this.affection;
  }

  setAffection(val: number): void {
    this.affection = Math.max(0, Math.floor(val));
  }

  isDoze(): boolean {
    return this.state === "Doze";
  }

  isQuiet(): boolean {
    return this.fullscreenQuiet;
  }

  isChristmas(): boolean {
    return this.christmasMode;
  }

  isPomodoroRunning(): boolean {
    return this.pomodoroEndMs !== null;
  }

  markActivity(nowMs: number): void {
    this.lastActivityMs = nowMs;
    if (this.state === "Doze") {
      this.evaluateState(nowMs, true);
    }
  }

  forceDozeForTest(nowMs: number): void {
    this.lastActivityMs = nowMs - DOZE_TIMEOUT_MS - 1000;
    this.evaluateState(nowMs, false);
  }

  setFullscreenQuiet(active: boolean, nowMs: number): void {
    if (this.fullscreenQuiet === active) return;
    this.fullscreenQuiet = active;
    if (active) {
      this.cb.onExpression(null);
      this.cb.onReactionOverlay({ eyeSmile: 0, cheek: 0, mouthForm: 0, mouthOpen: 0 });
    }
    this.evaluateState(nowMs, false);
  }

  setChristmasMode(enabled: boolean, nowMs: number, announce = true): void {
    this.christmasMode = enabled;
    if (enabled && announce) {
      this.speak("平安夜", pick(LINES.christmasOn), 4200, nowMs);
      this.cb.onExpression(["happy", "smile"]);
    } else if (!enabled && announce) {
      this.speak("冬雪散去", "初雪停啦，恢复清爽的日常陪伴～", 2600, nowMs);
    }
    this.evaluateState(nowMs, false);
  }

  startPomodoro(minutes: number, nowMs: number): void {
    const dur = Math.max(1, minutes) * 60 * 1000;
    this.pomodoroEndMs = nowMs + (minutes ? dur : DEFAULT_POMODORO_MS);
    this.lastActivityMs = nowMs;
    this.speak("番茄钟", pick(LINES.pomodoroStart), 3800, nowMs);
    this.cb.onExpression(["focus", "calm", "neutral"]);
    this.evaluateState(nowMs, false);
  }

  stopPomodoro(nowMs: number, announce = true): void {
    if (this.pomodoroEndMs === null) return;
    this.pomodoroEndMs = null;
    this.cb.onBadgeChange(null);
    if (announce) {
      this.speak("番茄钟", "本次专注已结束，放松一下吧。", 2600, nowMs);
    }
    this.evaluateState(nowMs, false);
  }

  onDragChanged(active: boolean, snapped: boolean, nowMs: number): void {
    this.lastActivityMs = nowMs;
    const wasDragging = this.dragging;
    this.dragging = active;

    if (active && !wasDragging) {
      this.cb.onExpression(["surprised", "shock", "shy"]);
      this.cb.onReactionOverlay({ eyeSmile: 0, cheek: 0.25, mouthForm: -0.1, mouthOpen: 0.35 });
      if (nowMs - this.lastDragLineMs > 4500) {
        this.lastDragLineMs = nowMs;
        this.speak("拎起来了", pick(LINES.dragStart), 2600, nowMs);
      }
    } else if (!active && wasDragging) {
      this.cb.onExpression(["happy", "smile"]);
      this.cb.onReactionOverlay({ eyeSmile: 0.3, cheek: 0.15, mouthForm: 0.25, mouthOpen: 0 });
      if (snapped) {
        this.speak("落座", pick(LINES.dragReleaseSnap), 2600, nowMs);
      }
      this.pokeUntilMs = nowMs + 950;
    }

    this.evaluateState(nowMs, false);
  }

  onHeadpatGentle(x: number, y: number, patMeter: number, nowMs: number): void {
    if (this.fullscreenQuiet || this.dragging) return;
    this.lastActivityMs = nowMs;
    this.headpatUntilMs = nowMs + 1400;
    this.cb.onExpression(["happy", "shy", "smile"]);
    this.cb.onReactionOverlay({
      eyeSmile: Math.min(1, 0.45 + patMeter * 0.55),
      cheek: Math.min(1, 0.35 + patMeter * 0.55),
      mouthForm: 0.55,
      mouthOpen: 0,
    });
    if (Math.random() < 0.28) {
      this.cb.onParticles("sakura", x, y, 1);
    }
    this.evaluateState(nowMs, true);
  }

  onHeadpatMilestone(x: number, y: number, nowMs: number): void {
    if (this.fullscreenQuiet || this.dragging) return;
    this.lastActivityMs = nowMs;
    this.headpatUntilMs = nowMs + 2800;
    this.affection += 1;
    this.cb.onAffectionChange(this.affection);

    this.cb.onExpression(["happy", "shy", "smile"]);
    this.cb.onReactionOverlay({ eyeSmile: 0.95, cheek: 0.85, mouthForm: 0.75, mouthOpen: 0.12 });
    this.cb.onParticles("heart", x, y, 4);
    this.cb.onParticles("sakura", x, y, 6);

    if (nowMs - this.lastHeadpatLineMs > 2800) {
      this.lastHeadpatLineMs = nowMs;
      const pool = this.affection >= 10 ? LINES.headpatHighAffection : LINES.headpatWarm;
      this.speak(`好感 ♥ ${this.affection}`, pick(pool), 3800, nowMs);
    }
    this.evaluateState(nowMs, true);
  }

  onRoughSwipe(x: number, y: number, nowMs: number): void {
    if (this.fullscreenQuiet || this.dragging) return;
    this.lastActivityMs = nowMs;
    this.pokeUntilMs = nowMs + 2000;
    this.cb.onExpression(["surprised", "shock"]);
    this.cb.onReactionOverlay({ eyeSmile: 0, cheek: 0.4, mouthForm: -0.25, mouthOpen: 0.5 });
    this.cb.onParticles("sparkle", x, y, 3);
    this.speak("呀！", pick(LINES.roughSwipe), 3200, nowMs);
    this.evaluateState(nowMs, true);
  }

  onPoke(zone: HitZone, x: number, y: number, nowMs: number): void {
    if (this.fullscreenQuiet || this.dragging || zone === "none") return;
    this.lastActivityMs = nowMs;
    this.pokeUntilMs = nowMs + 2100;

    switch (zone) {
      case "face":
        this.cb.onExpression(["shy", "blush", "embarrassed"]);
        this.cb.onReactionOverlay({ eyeSmile: 0.25, cheek: 0.9, mouthForm: 0.15, mouthOpen: 0.1 });
        this.cb.onParticles("heart", x, y, 2);
        this.speak("戳脸颊", pick(LINES.pokeFace), 3200, nowMs);
        break;
      case "braid":
        this.cb.onExpression(["surprised", "shy"]);
        this.cb.onReactionOverlay({ eyeSmile: 0, cheek: 0.45, mouthForm: -0.1, mouthOpen: 0.25 });
        this.cb.onParticles("sakura", x, y, 3);
        this.speak("麻花辫", pick(LINES.pokeBraid), 3200, nowMs);
        break;
      case "ribbon":
        this.cb.onExpression(["happy", "shy", "smile"]);
        this.cb.onReactionOverlay({ eyeSmile: 0.5, cheek: 0.55, mouthForm: 0.45, mouthOpen: 0.1 });
        this.cb.onParticles("sparkle", x, y, 4);
        this.speak("蝴蝶结", pick(LINES.pokeRibbon), 3200, nowMs);
        break;
      case "head":
        this.cb.onExpression(["happy", "smile"]);
        this.cb.onReactionOverlay({ eyeSmile: 0.7, cheek: 0.5, mouthForm: 0.5, mouthOpen: 0 });
        this.cb.onParticles("sakura", x, y, 3);
        this.speak("摸头", "轻轻来回摸摸的话，会更开心哦～", 3000, nowMs);
        break;
      case "body":
      default:
        this.cb.onExpression(["happy", "smile"]);
        this.cb.onReactionOverlay({ eyeSmile: 0.35, cheek: 0.2, mouthForm: 0.35, mouthOpen: 0.15 });
        this.speak("栞", pick(LINES.pokeBody), 3000, nowMs);
        break;
    }

    this.evaluateState(nowMs, true);
  }

  private speak(tag: string, text: string, durationMs: number, nowMs: number): void {
    this.talkPulseUntilMs = nowMs + Math.min(1400, durationMs * 0.45);
    this.cb.onSpeech(tag, text, durationMs);
  }

  tick(nowMs: number, gazeActive: boolean): void {
    // Pomodoro countdown check
    if (this.pomodoroEndMs !== null) {
      const remMs = this.pomodoroEndMs - nowMs;
      if (remMs <= 0) {
        this.pomodoroEndMs = null;
        this.cb.onBadgeChange(null);
        this.cb.onExpression(["happy", "smile"]);
        this.cb.onParticles("sakura", undefined, undefined, 10);
        this.cb.onParticles("heart", undefined, undefined, 5);
        this.speak("专注达成", pick(LINES.pomodoroDone), 5500, nowMs);
        this.pokeUntilMs = nowMs + 3200;
      } else {
        const remSec = Math.ceil(remMs / 1000);
        if (remSec !== this.lastBadgeUpdateSec) {
          this.lastBadgeUpdateSec = remSec;
          const mm = String(Math.floor(remSec / 60)).padStart(2, "0");
          const ss = String(remSec % 60).padStart(2, "0");
          this.cb.onBadgeChange(`🍅 专注中 ${mm}:${ss}`);
        }
      }
    }

    // Subtle lip-sync pulse while speaking
    if (nowMs < this.talkPulseUntilMs && !this.fullscreenQuiet) {
      const mouthWave = Math.abs(Math.sin(nowMs * 0.018)) * 0.38;
      this.cb.onReactionOverlay({
        eyeSmile: this.state === "Headpat" ? 0.8 : 0.25,
        cheek: this.state === "Headpat" || this.state === "Poke" ? 0.55 : 0.12,
        mouthForm: 0.3,
        mouthOpen: mouthWave,
      });
    } else if (nowMs > this.headpatUntilMs && nowMs > this.pokeUntilMs && !this.dragging) {
      // Relax reaction overlays back to neutral
      this.cb.onReactionOverlay({ eyeSmile: 0, cheek: 0, mouthForm: 0, mouthOpen: 0 });
    }

    // Doze Zzz particles
    if (this.state === "Doze" && nowMs - this.lastZzzMs > 2400) {
      this.lastZzzMs = nowMs;
      this.cb.onParticles("zzz", undefined, undefined, 1);
    }

    this.evaluateState(nowMs, gazeActive);
  }

  private evaluateState(nowMs: number, gazeActive: boolean): void {
    let next: PetState;
    if (this.dragging) {
      next = "Drag";
    } else if (this.fullscreenQuiet) {
      next = "QuietCompanion";
    } else if (nowMs < this.headpatUntilMs) {
      next = "Headpat";
    } else if (nowMs < this.pokeUntilMs) {
      next = "Poke";
    } else if (this.pomodoroEndMs !== null) {
      next = "PomodoroFocus";
    } else if (nowMs - this.lastActivityMs >= DOZE_TIMEOUT_MS) {
      next = "Doze";
    } else if (this.christmasMode) {
      next = "ChristmasMode";
    } else if (gazeActive) {
      next = "Gaze";
    } else {
      next = "Idle";
    }

    if (next !== this.state) {
      const prev = this.state;
      this.state = next;

      if (next === "Doze") {
        this.cb.onExpression(["sleepy", "doze", "tired"]);
        this.cb.onSpeech("打盹", pick(LINES.doze), 3500);
      } else if (prev === "Doze" && next !== "QuietCompanion") {
        this.cb.onExpression(null);
      } else if (next === "Idle" || next === "Gaze") {
        if (prev === "Headpat" || prev === "Poke" || prev === "Drag") {
          this.cb.onExpression(null);
        }
      }

      this.cb.onStateChange(next, prev);
    }
  }

  /**
   * High-Refresh Dynamic FPS Gate (120 FPS default for ultra-smooth 120Hz+ monitors):
   * - 120 FPS across all active / idle / gaze / drag / motion states
   * - 60 FPS during Doze (smooth drowsy breathing without PPT stutter)
   * - 15 FPS only during fullscreen hidden QuietCompanion
   */
  getTargetFps(_viewTransitioning: boolean, studioMode: boolean): number {
    if (studioMode) return 120;
    if (this.state === "QuietCompanion") return 15;
    if (this.state === "Doze") return 60;
    return 120;
  }
}
