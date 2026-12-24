import { IkiMotion, IkiPlayer, type IkiView } from "@ikijs/engine";
import { parseIkiModel, StandardParameter, type IkiModel, type IkiParameter } from "@ikijs/format";
import type { FramingMode, ModelForm } from "../bridge/hostBridge";
import type { GazePhysics, GazePhysicsSnapshot } from "./gazePhysics";

export interface ModelCatalog {
  name: string;
  parameters: IkiParameter[];
  expressions: string[];
  motions: { group: string; count: number }[];
  loops: string[];
  physicsCount: number;
  chainCount: number;
  partCount: number;
}

export interface ShioriLoadStatus {
  loaded: boolean;
  form: ModelForm;
  modelName: string;
  failedTextures: number[];
  error?: string;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function easeOutCubic(t: number): number {
  const u = 1 - Math.min(Math.max(t, 0), 1);
  return 1 - u * u * u;
}

/**
 * High-craft WebGL2 Live2D player wrapper for Shiori:
 * - Drives IkiPlayer + IkiMotion on a transparent premultiplied-alpha WebGL2 canvas
 * - Smooth animated camera framing transitions between `bust` (waist-up) and `full` (head-to-shoes)
 * - Clean maiden <-> petite switching via atomic IkiPlayer.load() resource cleanup
 * - Intercepts IkiMotion sink so 3-tier GazePhysics + Drag Inertia drive native hair/ribbon physics
 */
export class ShioriPlayer {
  readonly canvas: HTMLCanvasElement;
  readonly player: IkiPlayer;

  private model?: IkiModel;
  private motion?: IkiMotion;
  private form: ModelForm = "maiden";
  private framing: FramingMode = "bust";

  // Smooth view transition state
  private fullView?: IkiView;
  private bustView?: IkiView;
  private currentView?: IkiView;
  private viewFrom?: IkiView;
  private viewTo?: IkiView;
  private viewAnimStartMs = 0;
  private readonly viewAnimDurationMs = 380;

  // Manual Studio parameter overrides
  private readonly manualOverrides = new Map<string, number>();

  // Reaction overlays (e.g., headpat smile squint, shy blush)
  private overlayEyeSmile = 0;
  private overlayCheek = 0;
  private overlayMouthForm = 0;
  private overlayMouthOpen = 0;

  private activeExpressionId: string | null = null;

  constructor(canvas: HTMLCanvasElement, private readonly gazePhysics: GazePhysics) {
    this.canvas = canvas;
    this.player = new IkiPlayer(canvas);
  }

  getForm(): ModelForm {
    return this.form;
  }

  getFraming(): FramingMode {
    return this.framing;
  }

  isLoaded(): boolean {
    return this.model !== undefined;
  }

  isViewTransitioning(nowMs: number): boolean {
    if (!this.viewFrom || !this.viewTo) return false;
    return nowMs - this.viewAnimStartMs < this.viewAnimDurationMs;
  }

  getCatalog(): ModelCatalog | null {
    if (!this.model) return null;
    const motions: { group: string; count: number }[] = [];
    if (this.model.motions) {
      for (const [group, clips] of Object.entries(this.model.motions)) {
        motions.push({ group, count: clips.length });
      }
    }
    const loops = ["Idle", ...Object.keys(this.model.loops ?? {}).filter((k) => k !== "Idle")];
    return {
      name: this.model.name,
      parameters: this.player.getParameters(),
      expressions: (this.model.expressions ?? []).map((e) => e.id),
      motions,
      loops,
      physicsCount: this.model.physics?.length ?? 0,
      chainCount: this.model.physicsChains?.length ?? 0,
      partCount: this.model.parts.length,
    };
  }

  async loadForm(form: ModelForm, bustDefault?: FramingMode): Promise<ShioriLoadStatus> {
    this.form = form;
    if (bustDefault) this.framing = bustDefault;
    const url = `/models/shiori-${form}.iki`;

    try {
      const resp = await fetch(url, { cache: "no-cache" });
      if (!resp.ok) {
        return {
          loaded: false,
          form,
          modelName: "",
          failedTextures: [],
          error: `尚未找到模型文件 (${url}, HTTP ${resp.status})`,
        };
      }
      const rawJson: unknown = await resp.json();
      return await this.loadModelObject(rawJson, form);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        loaded: false,
        form,
        modelName: "",
        failedTextures: [],
        error: `加载模型失败: ${msg}`,
      };
    }
  }

  async loadModelObject(rawJson: unknown, form: ModelForm = this.form): Promise<ShioriLoadStatus> {
    try {
      const parsed = parseIkiModel(rawJson);
      const res = await this.player.load(parsed);
      if (res.superseded) {
        return { loaded: false, form, modelName: parsed.name, failedTextures: [] };
      }

      this.model = parsed;
      this.form = form;
      this.manualOverrides.clear();
      this.activeExpressionId = null;

      // Compute exact drawn bounds at rest pose to derive crisp `full` & `bust` framing
      this.player.setView(undefined);
      const bounds = this.player.getContentBounds() ?? {
        x: 0,
        y: 0,
        width: parsed.canvas.width,
        height: parsed.canvas.height,
      };

      const padFull = 1.12;
      this.fullView = {
        x: bounds.x,
        y: bounds.y + bounds.height * 0.03,
        width: bounds.width * padFull,
        height: bounds.height * padFull,
      };

      // Bust framing: zoomed comfortably on upper body/waist-up (+y is UP in model space)
      // Leave clean headroom above Shiori's crown so speech bubbles never overlap her hair
      const topY = bounds.y + bounds.height * 0.5;
      const bustHeight = bounds.height * 0.60;
      const bustWidth = Math.max(bounds.width * 0.82, bustHeight * 0.72);
      this.bustView = {
        x: bounds.x,
        y: topY - bustHeight * 0.33,
        width: bustWidth,
        height: bustHeight,
      };

      const target = this.framing === "bust" ? this.bustView : this.fullView;
      this.currentView = { ...target };
      this.viewFrom = undefined;
      this.viewTo = undefined;
      this.player.setView(this.currentView);

      // Build IkiMotion with intercepted sink so GazePhysics & Drag Inertia feed native physics!
      let latestSnap: GazePhysicsSnapshot = this.gazePhysics.update(performance.now());
      let dozeActive = false;

      const writeParam = (id: string, value: number): void => {
        if (this.manualOverrides.has(id)) {
          this.player.setParameter(id, this.manualOverrides.get(id)!);
          return;
        }
        const composed = this.gazePhysics.composeParameter(id, value, latestSnap, dozeActive);
        this.player.setParameter(id, composed);
      };

      this.motion = new IkiMotion(
        parsed,
        (id) => this.player.getParameter(id),
        writeParam,
      );

      // Store update hook helper on instance
      this.setMotionRuntimeContext = (snap: GazePhysicsSnapshot, doze: boolean) => {
        latestSnap = snap;
        dozeActive = doze;
      };

      this.player.renderFrame();
      return {
        loaded: true,
        form,
        modelName: parsed.name,
        failedTextures: res.failedTextures,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        loaded: false,
        form,
        modelName: "",
        failedTextures: [],
        error: `解析 .iki 模型失败: ${msg}`,
      };
    }
  }

  private setMotionRuntimeContext: (snap: GazePhysicsSnapshot, doze: boolean) => void = () => {};

  setFraming(mode: FramingMode, animate = true): void {
    this.framing = mode;
    const target = mode === "bust" ? this.bustView : this.fullView;
    if (!target) return;

    if (!animate || !this.currentView) {
      this.currentView = { ...target };
      this.viewFrom = undefined;
      this.viewTo = undefined;
      this.player.setView(this.currentView);
      return;
    }

    this.viewFrom = { ...this.currentView };
    this.viewTo = { ...target };
    this.viewAnimStartMs = performance.now();
  }

  /**
   * Plays a matching expression if declared on the model (supports fuzzy alias lookup
   * so both `happy`/`smile` or `shy`/`blush` work seamlessly).
   */
  playExpression(preferredIds: string | string[]): string | null {
    if (!this.motion || !this.model?.expressions?.length) return null;
    const list = Array.isArray(preferredIds) ? preferredIds : [preferredIds];
    const available = this.model.expressions.map((e) => e.id);

    for (const candidate of list) {
      const exact = available.find((id) => id.toLowerCase() === candidate.toLowerCase());
      if (exact && this.motion.playExpression(exact)) {
        this.activeExpressionId = exact;
        return exact;
      }
    }
    for (const candidate of list) {
      const partial = available.find((id) => id.toLowerCase().includes(candidate.toLowerCase()));
      if (partial && this.motion.playExpression(partial)) {
        this.activeExpressionId = partial;
        return partial;
      }
    }
    return null;
  }

  stopExpression(): void {
    this.motion?.stopExpression();
    this.activeExpressionId = null;
  }

  getActiveExpression(): string | null {
    return this.activeExpressionId;
  }

  playMotion(group: string, index = 0): boolean {
    if (!this.motion) return false;
    return this.motion.playMotion(group, index);
  }

  setLoop(group: string): boolean {
    if (!this.motion) return false;
    return this.motion.setLoop(group);
  }

  getActiveLoop(): string {
    return this.motion?.activeLoop() ?? "Idle";
  }

  setReactionOverlay(opts: {
    eyeSmile?: number;
    cheek?: number;
    mouthForm?: number;
    mouthOpen?: number;
  }): void {
    if (opts.eyeSmile !== undefined) this.overlayEyeSmile = opts.eyeSmile;
    if (opts.cheek !== undefined) this.overlayCheek = opts.cheek;
    if (opts.mouthForm !== undefined) this.overlayMouthForm = opts.mouthForm;
    if (opts.mouthOpen !== undefined) this.overlayMouthOpen = opts.mouthOpen;
  }

  setManualOverride(id: string, value: number): void {
    this.manualOverrides.set(id, value);
    this.player.setParameter(id, value);
  }

  clearManualOverride(id: string): void {
    this.manualOverrides.delete(id);
  }

  clearAllManualOverrides(): void {
    this.manualOverrides.clear();
  }

  hasManualOverride(id: string): boolean {
    return this.manualOverrides.has(id);
  }

  getParameter(id: string): number {
    return this.player.getParameter(id);
  }

  hitTestPart(lx: number, ly: number): string | undefined {
    return this.player.hitTest(lx, ly);
  }

  /**
   * Advances camera lerp, gaze/drag physics, IkiMotion (idle + expressions + clips + hair physics),
   * reaction overlays, and renders a single WebGL2 frame.
   */
  stepAndRender(nowMs: number, dozeMode: boolean): GazePhysicsSnapshot {
    const snap = this.gazePhysics.update(nowMs);

    // Smooth camera view lerp
    if (this.viewFrom && this.viewTo) {
      const progress = (nowMs - this.viewAnimStartMs) / this.viewAnimDurationMs;
      const t = easeOutCubic(progress);
      this.currentView = {
        x: lerp(this.viewFrom.x, this.viewTo.x, t),
        y: lerp(this.viewFrom.y, this.viewTo.y, t),
        width: lerp(this.viewFrom.width, this.viewTo.width, t),
        height: lerp(this.viewFrom.height, this.viewTo.height, t),
      };
      this.player.setView(this.currentView);
      if (progress >= 1) {
        this.viewFrom = undefined;
        this.viewTo = undefined;
      }
    }

    if (this.motion && this.model) {
      this.setMotionRuntimeContext(snap, dozeMode);

      // Push Tier-3 body inertia BEFORE motion.update so physics rigs reading BodyAngleX/Z react
      if (!this.manualOverrides.has(StandardParameter.BodyAngleX)) {
        this.player.setParameter(StandardParameter.BodyAngleX, snap.bodyX);
      }
      if (!this.manualOverrides.has(StandardParameter.BodyAngleY)) {
        this.player.setParameter(StandardParameter.BodyAngleY, snap.bodyY);
      }
      if (!this.manualOverrides.has(StandardParameter.BodyAngleZ)) {
        this.player.setParameter(StandardParameter.BodyAngleZ, snap.bodyZ);
      }

      this.motion.update(nowMs);

      // Apply subtle reaction overlays (headpat squint smile, blush, talk lip pulse)
      if (this.overlayEyeSmile > 0.01) {
        if (!this.manualOverrides.has(StandardParameter.EyeSmileLeft)) {
          this.player.setParameter(
            StandardParameter.EyeSmileLeft,
            Math.max(this.player.getParameter(StandardParameter.EyeSmileLeft), this.overlayEyeSmile),
          );
        }
        if (!this.manualOverrides.has(StandardParameter.EyeSmileRight)) {
          this.player.setParameter(
            StandardParameter.EyeSmileRight,
            Math.max(this.player.getParameter(StandardParameter.EyeSmileRight), this.overlayEyeSmile),
          );
        }
      }
      if (this.overlayCheek > 0.01 && !this.manualOverrides.has(StandardParameter.Cheek)) {
        this.player.setParameter(
          StandardParameter.Cheek,
          Math.max(this.player.getParameter(StandardParameter.Cheek), this.overlayCheek),
        );
      }
      if (Math.abs(this.overlayMouthForm) > 0.01 && !this.manualOverrides.has(StandardParameter.MouthForm)) {
        this.player.setParameter(
          StandardParameter.MouthForm,
          this.player.getParameter(StandardParameter.MouthForm) + this.overlayMouthForm,
        );
      }
      if (this.overlayMouthOpen > 0.01 && !this.manualOverrides.has(StandardParameter.MouthOpen)) {
        this.player.setParameter(
          StandardParameter.MouthOpen,
          Math.max(this.player.getParameter(StandardParameter.MouthOpen), this.overlayMouthOpen),
        );
      }

      // Re-apply any Studio manual overrides (including physics outputs) last so sliders always win
      for (const [id, val] of this.manualOverrides) {
        this.player.setParameter(id, val);
      }
    }

    this.player.renderFrame();
    return snap;
  }

  destroy(): void {
    this.player.destroy();
  }
}
