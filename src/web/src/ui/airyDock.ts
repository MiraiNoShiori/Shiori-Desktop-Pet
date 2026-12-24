import type { FramingMode, ModelForm, PetMode } from "../bridge/hostBridge";

export interface AiriDockCallbacks {
  onToggleMode: () => void;
  onTriggerAction: () => void;
  onToggleSecondary: () => void;
  onToggleTertiary: () => void;
  onToggleFade: () => void;
  onOpenMenu: (screenX: number, screenY: number) => void;
}

export interface AiriDockState {
  mode: PetMode;
  form: ModelForm;
  framing: FramingMode;
  roamEnabled: boolean;
  fadeOnHover: boolean;
}

/**
 * AIRI-inspired ultra-minimal floating pill dock.
 * Hidden completely when idle so Shiori floats cleanly over the desktop;
 * smoothly fades in on hover with crisp soft-porcelain styling (zero backdrop-filter).
 */
export class AiriDock {
  readonly element: HTMLDivElement;
  private readonly modeBtn: HTMLButtonElement;
  private readonly actBtn: HTMLButtonElement;
  private readonly secBtn: HTMLButtonElement;
  private readonly terBtn: HTMLButtonElement;
  private readonly fadeBtn: HTMLButtonElement;
  private readonly menuBtn: HTMLButtonElement;

  constructor(parent: HTMLElement, callbacks: AiriDockCallbacks) {
    this.element = document.createElement("div");
    this.element.className = "airi-dock";

    this.modeBtn = this.makeBtn("Q版", "切换 3D AIRI / Q版全屏漫游", callbacks.onToggleMode);
    this.actBtn = this.makeBtn("动作", "播放下一段 3D 真人动捕动作（也可直接拖入 .vrma 文件）", callbacks.onTriggerAction);
    this.secBtn = this.makeBtn("近景", "切换半身 / 全身构图", callbacks.onToggleSecondary);
    this.terBtn = this.makeBtn("换装", "一键切换下一套 Shiori 3D 服装", callbacks.onToggleTertiary);
    this.fadeBtn = this.makeBtn("避让", "AIRI 悬停半透避让 (Shift+Alt+I)", callbacks.onToggleFade);
    this.menuBtn = this.makeBtn("⋯", "打开更多菜单", () => {});
    this.menuBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      callbacks.onOpenMenu(Math.round(e.screenX), Math.round(e.screenY));
    });

    this.element.append(this.modeBtn, this.actBtn, this.secBtn, this.terBtn, this.fadeBtn, this.menuBtn);
    parent.appendChild(this.element);
  }

  private makeBtn(label: string, title: string, onClick: () => void): HTMLButtonElement {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "airi-dock-btn";
    btn.textContent = label;
    btn.title = title;
    btn.addEventListener("pointerdown", (e) => e.stopPropagation());
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      onClick();
    });
    return btn;
  }

  sync(state: AiriDockState): void {
    const isChibi = state.mode === "chibi";
    const isVrm = state.mode === "vrm";

    if (isChibi) {
      this.actBtn.style.display = "none";
      this.modeBtn.textContent = "3D";
      this.modeBtn.title = "切回 AIRI 3D 模式";
      this.modeBtn.classList.add("is-accent");

      this.secBtn.textContent = state.roamEnabled ? "跑" : "坐";
      this.secBtn.title = state.roamEnabled ? "暂停全屏跑跳" : "恢复全屏跑跳";
      this.secBtn.classList.toggle("is-active", state.roamEnabled);

      this.terBtn.textContent = "跳";
      this.terBtn.title = "让 Q 版 Shiori 开心跳一下";
      this.terBtn.classList.remove("is-active");

      this.fadeBtn.textContent = "隐";
    } else if (isVrm) {
      this.actBtn.style.display = "";
      this.modeBtn.textContent = "Q版";
      this.modeBtn.title = "切换到 Q 版全屏漫游";
      this.modeBtn.classList.remove("is-accent");

      this.secBtn.textContent = state.framing === "bust" ? "近景" : "全身";
      this.secBtn.title = "切换 3D 半身近景 / 全身手办视角";
      this.secBtn.classList.toggle("is-active", state.framing === "full");

      this.terBtn.textContent = "换装";
      this.terBtn.title = "一键切换下一套 Shiori 3D 服装（也可直接拖入 .vrm 文件）";
      this.terBtn.classList.remove("is-active");

      this.fadeBtn.textContent = "避让";
    } else {
      this.actBtn.style.display = "none";
      this.modeBtn.textContent = "3D";
      this.modeBtn.title = "切换到 AIRI 3D 模式";
      this.modeBtn.classList.remove("is-accent");

      this.secBtn.textContent = state.form === "maiden" ? "少女" : "娇小";
      this.secBtn.title = "切换少女 / 娇小 Live2D 形态";
      this.secBtn.classList.toggle("is-active", state.form === "petite");

      this.terBtn.textContent = state.framing === "bust" ? "近景" : "全身";
      this.terBtn.title = "切换半身近景 / 全身立绘";
      this.terBtn.classList.toggle("is-active", state.framing === "full");

      this.fadeBtn.textContent = "避让";
    }

    this.fadeBtn.classList.toggle("is-active", state.fadeOnHover);
  }

  setVisible(visible: boolean): void {
    this.element.classList.toggle("is-visible", visible);
  }

  containsPoint(lx: number, ly: number): boolean {
    if (!this.element.classList.contains("is-visible")) return false;
    const r = this.element.getBoundingClientRect();
    return lx >= r.left && lx <= r.right && ly >= r.top && ly <= r.bottom;
  }
}
