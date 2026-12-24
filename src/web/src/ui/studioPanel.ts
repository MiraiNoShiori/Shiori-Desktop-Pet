import { StandardParameter } from "@ikijs/format";
import type { FramingMode, ModelForm } from "../bridge/hostBridge";
import type { GazePhysicsSnapshot } from "../engine/gazePhysics";
import type { ModelCatalog, ShioriPlayer } from "../engine/shioriPlayer";

type StudioBg = "checker" | "light" | "dark" | "night";

export interface StudioCallbacks {
  onFormSwitch: (form: ModelForm) => Promise<void>;
  onFramingSwitch: (framing: FramingMode) => void;
  onChristmasToggle: (enabled: boolean) => void;
  onDropModelJson: (raw: unknown) => Promise<void>;
  onSimulateHeadpat: () => void;
}

interface ParamBindingUi {
  id: string;
  input: HTMLInputElement;
  valEl: HTMLSpanElement;
  nameEl: HTMLSpanElement;
  dragging: boolean;
}

interface PhysicsMeterUi {
  id: string;
  min: number;
  max: number;
  fillEl: HTMLDivElement;
  valEl: HTMLSpanElement;
}

/**
 * Split-screen Shiori Live2D Studio (?studio=1):
 * - Left: live WebGL2 stage + background switcher + framing/form/mode toolbar + telemetry bar
 * - Right: expressions, motions, loops, physics visualization, and real-time sliders for all parameters
 */
export class StudioPanel {
  readonly viewportEl: HTMLDivElement;
  private readonly inspectorEl: HTMLDivElement;
  private readonly telemetryFpsEl: HTMLElement;
  private readonly telemetryStateEl: HTMLElement;
  private readonly telemetryMemEl: HTMLElement;
  private readonly telemetryPartsEl: HTMLElement;

  private readonly formBtns = new Map<ModelForm, HTMLButtonElement>();
  private readonly framingBtns = new Map<FramingMode, HTMLButtonElement>();
  private readonly bgBtns = new Map<StudioBg, HTMLButtonElement>();
  private snowBtn!: HTMLButtonElement;

  private paramBindings: ParamBindingUi[] = [];
  private physicsMeters: PhysicsMeterUi[] = [];
  private currentBg: StudioBg = "checker";
  private snowEnabled = false;

  constructor(
    container: HTMLElement,
    private readonly player: ShioriPlayer,
    private readonly cb: StudioCallbacks,
  ) {
    document.body.classList.add("studio-mode");
    const shell = document.createElement("div");
    shell.className = "studio-shell";

    // === LEFT PANE ===
    const stagePane = document.createElement("div");
    stagePane.className = "studio-stage-pane";

    const toolbar = document.createElement("div");
    toolbar.className = "studio-stage-toolbar";

    const brand = document.createElement("div");
    brand.className = "studio-brand";
    brand.innerHTML = `<span class="studio-brand-dot"></span><span class="studio-brand-title">Shiori Live2D Studio</span><span class="studio-brand-sub">WebGL2 参数调试台</span>`;

    const controls = document.createElement("div");
    controls.className = "studio-btn-group";

    // Form buttons
    const addFormBtn = (form: ModelForm, label: string) => {
      const btn = document.createElement("button");
      btn.className = "studio-btn";
      btn.textContent = label;
      btn.onclick = () => void this.cb.onFormSwitch(form);
      this.formBtns.set(form, btn);
      controls.appendChild(btn);
    };
    addFormBtn("maiden", "少女形态");
    addFormBtn("petite", "娇小形态");

    // Framing buttons
    const addFramingBtn = (framing: FramingMode, label: string) => {
      const btn = document.createElement("button");
      btn.className = "studio-btn";
      btn.textContent = label;
      btn.onclick = () => {
        this.cb.onFramingSwitch(framing);
        this.syncToolbar(this.player.getForm(), framing);
      };
      this.framingBtns.set(framing, btn);
      controls.appendChild(btn);
    };
    addFramingBtn("bust", "半身近景");
    addFramingBtn("full", "全身立绘");

    // Background buttons
    const bgs: [StudioBg, string][] = [
      ["checker", "透明网格"],
      ["light", "浅米色"],
      ["dark", "深炭色"],
      ["night", "冬夜"],
    ];
    for (const [bg, label] of bgs) {
      const btn = document.createElement("button");
      btn.className = "studio-btn";
      btn.textContent = label;
      btn.onclick = () => this.setBackground(bg);
      this.bgBtns.set(bg, btn);
      controls.appendChild(btn);
    }

    this.snowBtn = document.createElement("button");
    this.snowBtn.className = "studio-btn";
    this.snowBtn.textContent = "初雪";
    this.snowBtn.onclick = () => {
      this.snowEnabled = !this.snowEnabled;
      this.snowBtn.classList.toggle("is-active", this.snowEnabled);
      this.cb.onChristmasToggle(this.snowEnabled);
    };
    controls.appendChild(this.snowBtn);

    toolbar.append(brand, controls);

    this.viewportEl = document.createElement("div");
    this.viewportEl.className = "studio-viewport bg-checker";

    // Drag & drop .iki support inside Studio viewport
    this.viewportEl.addEventListener("dragover", (e) => {
      e.preventDefault();
    });
    this.viewportEl.addEventListener("drop", async (e) => {
      e.preventDefault();
      const file = e.dataTransfer?.files?.[0];
      if (!file || !file.name.endsWith(".iki")) return;
      try {
        const text = await file.text();
        await this.cb.onDropModelJson(JSON.parse(text));
      } catch {
        // Handled by caller load status
      }
    });

    const telemetry = document.createElement("div");
    telemetry.className = "studio-telemetry-bar";
    telemetry.innerHTML = `
      <span>FPS: <strong id="st-fps">--</strong></span>
      <span>状态: <strong id="st-state">Idle</strong></span>
      <span>网格/物理: <strong id="st-parts">--</strong></span>
      <span>内存: <strong id="st-mem">--</strong></span>
    `;

    stagePane.append(toolbar, this.viewportEl, telemetry);

    // === RIGHT PANE ===
    this.inspectorEl = document.createElement("div");
    this.inspectorEl.className = "studio-inspector";

    shell.append(stagePane, this.inspectorEl);
    container.appendChild(shell);

    this.telemetryFpsEl = telemetry.querySelector("#st-fps")!;
    this.telemetryStateEl = telemetry.querySelector("#st-state")!;
    this.telemetryPartsEl = telemetry.querySelector("#st-parts")!;
    this.telemetryMemEl = telemetry.querySelector("#st-mem")!;

    this.setBackground("checker");
    this.syncToolbar(this.player.getForm(), this.player.getFraming());
  }

  setBackground(bg: StudioBg): void {
    this.currentBg = bg;
    this.viewportEl.className = `studio-viewport bg-${bg}`;
    for (const [key, btn] of this.bgBtns) {
      btn.classList.toggle("is-active", key === bg);
    }
  }

  syncToolbar(form: ModelForm, framing: FramingMode): void {
    for (const [k, btn] of this.formBtns) btn.classList.toggle("is-active", k === form);
    for (const [k, btn] of this.framingBtns) btn.classList.toggle("is-active", k === framing);
    for (const [k, btn] of this.bgBtns) btn.classList.toggle("is-active", k === this.currentBg);
  }

  rebuildInspector(catalog: ModelCatalog | null): void {
    this.inspectorEl.replaceChildren();
    this.paramBindings = [];
    this.physicsMeters = [];

    if (!catalog) {
      const empty = document.createElement("div");
      empty.className = "studio-section";
      empty.innerHTML = `<div class="studio-section-title">尚未加载模型</div><p class="studio-drop-hint">可将本地 .iki 文件直接拖入左侧画布预览，或等待 shiori-maiden.iki / shiori-petite.iki 生成后点击重试。</p>`;
      this.inspectorEl.appendChild(empty);
      return;
    }

    this.telemetryPartsEl.textContent = `${catalog.partCount} parts / ${catalog.physicsCount} phys / ${catalog.chainCount} chains`;

    // 1. Expressions & Quick Interactions
    const exprSec = this.makeSection("表情与互动触发 (Expressions & Actions)");
    const exprRow = document.createElement("div");
    exprRow.className = "studio-chip-row";

    const resetExprBtn = document.createElement("button");
    resetExprBtn.className = "studio-btn";
    resetExprBtn.textContent = "默认表情";
    resetExprBtn.onclick = () => this.player.stopExpression();
    exprRow.appendChild(resetExprBtn);

    const patBtn = document.createElement("button");
    patBtn.className = "studio-btn";
    patBtn.textContent = "模拟摸头 ♥";
    patBtn.onclick = () => this.cb.onSimulateHeadpat();
    exprRow.appendChild(patBtn);

    for (const exp of catalog.expressions) {
      const btn = document.createElement("button");
      btn.className = "studio-btn";
      btn.textContent = exp;
      btn.onclick = () => this.player.playExpression(exp);
      exprRow.appendChild(btn);
    }
    exprSec.appendChild(exprRow);
    this.inspectorEl.appendChild(exprSec);

    // 2. Motions & Loops
    if (catalog.motions.length > 0 || catalog.loops.length > 0) {
      const motSec = this.makeSection("动作与循环 (Motions & Loops)");
      const motRow = document.createElement("div");
      motRow.className = "studio-chip-row";

      for (const loop of catalog.loops) {
        const btn = document.createElement("button");
        btn.className = "studio-btn";
        btn.textContent = `Loop: ${loop}`;
        btn.onclick = () => this.player.setLoop(loop);
        motRow.appendChild(btn);
      }

      for (const grp of catalog.motions) {
        for (let idx = 0; idx < grp.count; idx++) {
          const btn = document.createElement("button");
          btn.className = "studio-btn";
          btn.textContent = grp.count > 1 ? `${grp.group}[${idx}]` : grp.group;
          btn.onclick = () => this.player.playMotion(grp.group, idx);
          motRow.appendChild(btn);
        }
      }
      motSec.appendChild(motRow);
      this.inspectorEl.appendChild(motSec);
    }

    // 3. Real-time Physics & Inertia Visualization
    const physSec = this.makeSection("物理与三层视线惯性 (Physics & Inertia)");
    const physGrid = document.createElement("div");
    physGrid.className = "studio-physics-grid";

    const meterSpecs = [
      { id: StandardParameter.AngleX, label: "Head X", min: -30, max: 30 },
      { id: StandardParameter.AngleZ, label: "Head Z (Tilt)", min: -30, max: 30 },
      { id: StandardParameter.BodyAngleZ, label: "Body Z", min: -10, max: 10 },
      { id: StandardParameter.HairSwayX, label: "Hair Sway X", min: -1, max: 1 },
      { id: StandardParameter.HairSwayZ, label: "Hair Sway Z", min: -1, max: 1 },
      { id: StandardParameter.HairBackSway, label: "Back Hair", min: -1, max: 1 },
    ];

    const paramRangeMap = new Map(catalog.parameters.map((p) => [p.id, { min: p.min, max: p.max }]));

    for (const spec of meterSpecs) {
      const actualRange = paramRangeMap.get(spec.id);
      const min = actualRange?.min ?? spec.min;
      const max = actualRange?.max ?? spec.max;

      const box = document.createElement("div");
      box.className = "physics-meter";
      const header = document.createElement("div");
      header.className = "physics-meter-label";
      const lbl = document.createElement("span");
      lbl.textContent = spec.label;
      const valEl = document.createElement("span");
      valEl.textContent = "0.00";
      header.append(lbl, valEl);

      const track = document.createElement("div");
      track.className = "physics-meter-track";
      const fillEl = document.createElement("div");
      fillEl.className = "physics-meter-fill";
      fillEl.style.left = "50%";
      fillEl.style.width = "0%";
      track.appendChild(fillEl);

      box.append(header, track);
      physGrid.appendChild(box);
      this.physicsMeters.push({ id: spec.id, min, max, fillEl, valEl });
    }
    physSec.appendChild(physGrid);
    this.inspectorEl.appendChild(physSec);

    // 4. All Live2D Parameters
    const paramSec = this.makeSection(`实时参数滑块 (${catalog.parameters.length} Parameters)`);
    const header = paramSec.querySelector(".studio-section-header")!;
    const clearBtn = document.createElement("button");
    clearBtn.className = "studio-btn";
    clearBtn.textContent = "释放全部锁定";
    clearBtn.onclick = () => {
      this.player.clearAllManualOverrides();
      for (const b of this.paramBindings) b.nameEl.classList.remove("is-overridden");
    };
    header.appendChild(clearBtn);

    const list = document.createElement("div");
    list.className = "param-list";

    for (const p of catalog.parameters) {
      const row = document.createElement("div");
      row.className = "param-row";

      const nameEl = document.createElement("span");
      nameEl.className = "param-name";
      nameEl.textContent = p.name ? `${p.id}` : p.id;
      nameEl.title = `${p.id} [${p.min} .. ${p.max}] (双击释放锁定)`;
      nameEl.ondblclick = () => {
        this.player.clearManualOverride(p.id);
        nameEl.classList.remove("is-overridden");
      };

      const input = document.createElement("input");
      input.type = "range";
      input.className = "param-slider";
      input.min = String(p.min);
      input.max = String(p.max);
      input.step = String((p.max - p.min) / 200);
      input.value = String(this.player.getParameter(p.id));

      const valEl = document.createElement("span");
      valEl.className = "param-val";
      valEl.textContent = this.player.getParameter(p.id).toFixed(2);

      const binding: ParamBindingUi = { id: p.id, input, valEl, nameEl, dragging: false };

      input.addEventListener("pointerdown", () => {
        binding.dragging = true;
      });
      input.addEventListener("pointerup", () => {
        binding.dragging = false;
      });
      input.addEventListener("input", () => {
        const v = Number.parseFloat(input.value);
        this.player.setManualOverride(p.id, v);
        valEl.textContent = v.toFixed(2);
        nameEl.classList.add("is-overridden");
      });

      row.append(nameEl, input, valEl);
      list.appendChild(row);
      this.paramBindings.push(binding);
    }

    paramSec.appendChild(list);
    const hint = document.createElement("div");
    hint.className = "studio-drop-hint";
    hint.textContent = "提示：拖动滑块会锁定该参数以便精细检查；双击参数名或点击“释放全部锁定”恢复自动动画。支持拖入 .iki 文件。";
    paramSec.appendChild(hint);

    this.inspectorEl.appendChild(paramSec);
  }

  private makeSection(title: string): HTMLDivElement {
    const sec = document.createElement("div");
    sec.className = "studio-section";
    const header = document.createElement("div");
    header.className = "studio-section-header";
    const h = document.createElement("div");
    h.className = "studio-section-title";
    h.textContent = title;
    header.appendChild(h);
    sec.appendChild(header);
    return sec;
  }

  updateTelemetry(fps: number, state: string, _snap: GazePhysicsSnapshot): void {
    this.telemetryFpsEl.textContent = `${fps.toFixed(0)} fps`;
    this.telemetryStateEl.textContent = state;

    const perfMem = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
    if (perfMem) {
      this.telemetryMemEl.textContent = `${(perfMem.usedJSHeapSize / (1024 * 1024)).toFixed(1)} MB`;
    } else {
      this.telemetryMemEl.textContent = "WebGL2 OK";
    }

    for (const m of this.physicsMeters) {
      const v = this.player.getParameter(m.id);
      m.valEl.textContent = v.toFixed(2);
      const norm = Math.max(-1, Math.min(1, v / Math.max(1e-4, Math.max(Math.abs(m.min), Math.abs(m.max)))));
      const pct = Math.abs(norm) * 50;
      m.fillEl.style.left = norm >= 0 ? "50%" : `${50 - pct}%`;
      m.fillEl.style.width = `${pct}%`;
    }

    for (const b of this.paramBindings) {
      if (b.dragging) continue;
      const v = this.player.getParameter(b.id);
      b.input.value = String(v);
      b.valEl.textContent = v.toFixed(2);
    }
  }
}
