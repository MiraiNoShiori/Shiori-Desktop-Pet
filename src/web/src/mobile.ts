import "./companion.css";
import type { AgySnapshot, CompanionDiaryData, SceneSnapshot } from "./bridge/hostBridge";

interface VrmItem {
  name: string;
  url: string;
}

interface CompanionSnapshot {
  updatedAt: number;
  agy: AgySnapshot;
  scene: SceneSnapshot;
  diary: CompanionDiaryData;
  pet: {
    mode: string;
    vrmFile: string;
    vrmLabel: string;
    framing: string;
    fadeOnHover: boolean;
    autoHideFullscreen: boolean;
    autoOutfitByTime: boolean;
    chimeEnabled: boolean;
    breakReminderMin: number;
    lanEnabled: boolean;
    lanPort: number;
    lanIP: string;
    lanURL: string;
    lanToken: string;
    localURL: string;
  };
  vrmList: VrmItem[];
}

const QUICK_MOTIONS: Array<{ file: string; label: string }> = [
  { file: "daily_goodbye.vrma", label: "挥手打招呼" },
  { file: "daily_clapping.vrma", label: "开心鼓掌" },
  { file: "vrma_03_peace.vrma", label: "比耶 Wink" },
  { file: "vrma_04_shoot.vrma", label: "心动射击" },
  { file: "vrma_05_spin.vrma", label: "转圈展示" },
  { file: "daily_relax.vrma", label: "伸展放松" },
  { file: "daily_thinking.vrma", label: "歪头思考" },
  { file: "daily_sleepy.vrma", label: "困倦打盹" },
];

const VRM_LABELS: Record<string, string> = {
  "shiori_01_sailor_twinbun.vrm": "水手服",
  "shiori_02_magic_academy.vrm": "魔法学院",
  "shiori_03_alchemy_dress.vrm": "炼金洋装",
  "shiori_04_sailor_coat.vrm": "水手风衣",
  "shiori_05_neko_maid.vrm": "猫耳女仆",
};

const STATUS_LABEL: Record<string, { text: string; cls: string; pulse?: boolean }> = {
  thinking: { text: "思考推理中", cls: "is-run", pulse: true },
  running_tool: { text: "执行工具中", cls: "is-run", pulse: true },
  bg_running: { text: "后台任务中", cls: "is-warn", pulse: true },
  error: { text: "报错待排查", cls: "is-err" },
  completed: { text: "任务已完工", cls: "is-ok" },
  idle: { text: "待机守候中", cls: "" },
};

const root = document.getElementById("mobile-app")!;
const toastEl = document.createElement("div");
toastEl.className = "cp-toast";
document.body.appendChild(toastEl);

let toastTimer: number | null = null;
function showToast(msg: string): void {
  toastEl.textContent = msg;
  toastEl.classList.add("is-visible");
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toastEl.classList.remove("is-visible"), 2200);
}

const urlParams = new URLSearchParams(window.location.search);
let pinToken = (urlParams.get("token") || sessionStorage.getItem("shiori_lan_token") || "").trim().toUpperCase();
if (pinToken) {
  sessionStorage.setItem("shiori_lan_token", pinToken);
}

function authHeaders(): Record<string, string> {
  const h: Record<string, string> = { "Content-Type": "application/json" };
  if (pinToken) h["X-Shiori-Token"] = pinToken;
  return h;
}

function fmtTime(ms: number): string {
  if (!ms) return "--:--";
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
}

function fmtAgo(ms: number): string {
  if (!ms) return "尚无记录";
  const sec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (sec < 10) return "刚刚";
  if (sec < 60) return `${sec} 秒前`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} 分钟前`;
  return `${Math.floor(min / 60)} 小时前`;
}

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

let needsPin = false;
let lastSnap: CompanionSnapshot | null = null;
let sayDraft = "";

async function sendCommand(action: string, value: string, tag?: string): Promise<void> {
  try {
    const resp = await fetch("/api/remote/command", {
      method: "POST",
      headers: authHeaders(),
      body: JSON.stringify({ action, value, tag }),
    });
    if (resp.status === 401) {
      needsPin = true;
      renderPinGate("口令 PIN 无效，请重新输入");
      return;
    }
    if (!resp.ok) {
      showToast(`发送失败 (${resp.status})`);
      return;
    }
    showToast("已同步到桌面 Shiori");
    void fetchSnapshot();
  } catch {
    showToast("连接桌面端失败，请确认在同一局域网");
  }
}

function renderPinGate(errMsg = ""): void {
  root.innerHTML = `
    <div class="cp-wrap is-mobile">
      <div class="cp-card cp-pin-gate">
        <div class="cp-avatar-dot" style="margin: 0 auto 12px">栞</div>
        <div class="cp-title">Shiori 手机进度看板</div>
        <div class="cp-subtitle" style="margin-top:4px">请输入桌面端配对页显示的 6 位安全口令 PIN</div>
        <div class="cp-input-row" style="margin-top:16px">
          <input id="pin-input" class="cp-input" maxlength="8" placeholder="例如 AB23CD" value="${esc(pinToken)}" style="text-transform:uppercase;text-align:center;font-family:var(--font-mono);letter-spacing:0.15em" />
          <button id="pin-submit" class="cp-btn is-primary" type="button">连接</button>
        </div>
        ${errMsg ? `<div style="margin-top:10px;font-size:12px;color:var(--err)">${esc(errMsg)}</div>` : ""}
      </div>
    </div>
  `;
  const input = document.getElementById("pin-input") as HTMLInputElement;
  const submit = document.getElementById("pin-submit") as HTMLButtonElement;
  const go = () => {
    pinToken = input.value.trim().toUpperCase();
    sessionStorage.setItem("shiori_lan_token", pinToken);
    needsPin = false;
    void fetchSnapshot();
  };
  submit.onclick = go;
  input.onkeydown = (e) => {
    if (e.key === "Enter") go();
  };
}

function renderDashboard(snap: CompanionSnapshot): void {
  const activeInput = document.activeElement as HTMLInputElement | null;
  const keepSayFocus = activeInput?.id === "say-input";
  if (keepSayFocus && activeInput) {
    sayDraft = activeInput.value;
  }

  const agy = snap.agy;
  const primary = agy.primary;
  const stInfo = STATUS_LABEL[agy.primaryStatus] || STATUS_LABEL.idle;
  const ctxPct = primary?.contextPct ?? 0;
  const ctxCls = primary?.contextLevel ? `is-${primary.contextLevel}` : "";

  const sessionsHtml =
    agy.sessions && agy.sessions.length > 0
      ? agy.sessions
          .map((s) => {
            const info = STATUS_LABEL[s.status] || STATUS_LABEL.idle;
            return `
              <div class="cp-item">
                <div class="cp-item-main">
                  <div class="cp-item-title">${esc(s.title)}</div>
                  <div class="cp-item-sub">${esc(s.currentToolLabel || info.text)}${s.currentDetail ? " · " + esc(s.currentDetail) : ""}</div>
                </div>
                <div class="cp-item-time">${esc(info.text)}</div>
              </div>
            `;
          })
          .join("")
      : `<div class="cp-empty">当前还没有捕获到 Antigravity 活动会话。发送一条指令或点击下方联调测试即可实时刷新。</div>`;

  const timelineHtml =
    agy.recentEvents && agy.recentEvents.length > 0
      ? agy.recentEvents
          .slice(0, 8)
          .map(
            (ev) => `
              <div class="cp-item">
                <div class="cp-item-main">
                  <div class="cp-item-title">${esc(ev.label)}</div>
                  <div class="cp-item-sub">${esc(ev.detail || "")}</div>
                </div>
                <div class="cp-item-time">${fmtTime(ev.time)}</div>
              </div>
            `,
          )
          .join("")
      : `<div class="cp-empty">暂无最近事件记录。</div>`;

  const vrmButtons = (snap.vrmList || [])
    .slice(0, 6)
    .map((m) => {
      const lbl = VRM_LABELS[m.name.toLowerCase()] || m.name.replace(/\.(vrm|glb)$/i, "");
      const active = snap.pet.vrmFile.toLowerCase() === m.name.toLowerCase();
      return `<button class="cp-btn ${active ? "is-active" : ""}" data-cmd="vrm" data-val="${esc(m.name)}" type="button">${esc(lbl)}</button>`;
    })
    .join("");

  const motionButtons = QUICK_MOTIONS.map(
    (m) =>
      `<button class="cp-btn" data-cmd="vrma" data-val="${esc(m.file)}" type="button">${esc(m.label)}</button>`,
  ).join("");

  root.innerHTML = `
    <div class="cp-wrap is-mobile">
      <div class="cp-header">
        <div class="cp-brand">
          <div class="cp-avatar-dot">栞</div>
          <div>
            <div class="cp-title">Shiori 实时进度看板</div>
            <div class="cp-subtitle">桌面伴侣 · ${esc(snap.pet.vrmLabel)} · ${esc(snap.scene.label)}</div>
          </div>
        </div>
        <span class="cp-badge ${stInfo.cls}">
          <span class="cp-dot ${stInfo.pulse ? "is-pulse" : ""}"></span>
          ${esc(stInfo.text)}
        </span>
      </div>

      <div class="cp-stack">
        <section class="cp-card">
          <div class="cp-card-head">
            <div class="cp-card-title">Antigravity 当前任务</div>
            <div class="cp-card-meta">${primary ? fmtAgo(primary.updatedAt) : "空闲"}</div>
          </div>

          <div class="cp-hero-task">
            <div class="cp-hero-line">
              <span class="cp-badge ${stInfo.cls}">${esc(primary?.currentToolLabel || stInfo.text)}</span>
              <span class="cp-card-meta">${esc(primary?.modelName || "Antigravity")}${primary?.stepIdx ? ` · Step #${primary.stepIdx}` : ""}${agy.runningCount > 1 ? ` · ${agy.runningCount} 并发` : ""}</span>
            </div>
            <div class="cp-task-name">${esc(primary?.title || "等待下一次 Antigravity 任务启动")}</div>
            <div class="cp-task-detail">${esc(primary?.lastError || primary?.currentDetail || "桌面端 Shiori 会在任务完工或报错时立刻提醒你")}</div>

            <div class="cp-ctx-bar">
              <div class="cp-ctx-label">
                <span>上下文体量估算</span>
                <span>${ctxPct}%${primary?.contextLevel === "high" || primary?.contextLevel === "critical" ? " · 建议 /compact" : ""}</span>
              </div>
              <div class="cp-track">
                <div class="cp-fill ${ctxCls}" style="width:${ctxPct}%"></div>
              </div>
            </div>
          </div>
        </section>

        <section class="cp-card">
          <div class="cp-card-head">
            <div class="cp-card-title">今日陪伴与专注</div>
            <div class="cp-card-meta">Lv.${snap.diary.bondLevel} ${esc(snap.diary.bondTitle)}</div>
          </div>
          <div class="cp-stat-grid">
            <div class="cp-stat">
              <div class="cp-stat-val">${snap.diary.tasksCompletedToday}</div>
              <div class="cp-stat-lbl">今日完工</div>
            </div>
            <div class="cp-stat">
              <div class="cp-stat-val">${snap.diary.focusMinutesToday}m</div>
              <div class="cp-stat-lbl">今日专注</div>
            </div>
            <div class="cp-stat">
              <div class="cp-stat-val">${snap.scene.focusStreakMin}m</div>
              <div class="cp-stat-lbl">连续编码</div>
            </div>
            <div class="cp-stat">
              <div class="cp-stat-val">${snap.diary.affection}</div>
              <div class="cp-stat-lbl">亲密羁绊</div>
            </div>
          </div>
        </section>

        <section class="cp-card">
          <div class="cp-card-head">
            <div class="cp-card-title">远程互动 Shiori</div>
            <div class="cp-card-meta">实时推送至桌面</div>
          </div>
          <div class="cp-btn-grid">${motionButtons}</div>
          <div class="cp-btn-grid" style="margin-top:9px">${vrmButtons}</div>
          <div class="cp-input-row">
            <input id="say-input" class="cp-input" placeholder="给桌面上的 Shiori 传句话…" value="${esc(sayDraft)}" />
            <button id="say-send" class="cp-btn is-primary" type="button">发送</button>
          </div>
        </section>

        <section class="cp-card">
          <div class="cp-card-head">
            <div class="cp-card-title">活跃会话 (${agy.sessions?.length || 0})</div>
            <div class="cp-card-meta">累计完工 ${agy.totalCompleted}</div>
          </div>
          <div class="cp-list">${sessionsHtml}</div>
        </section>

        <section class="cp-card">
          <div class="cp-card-head">
            <div class="cp-card-title">最近执行时间线</div>
            <div class="cp-card-meta">每 2 秒自动同步</div>
          </div>
          <div class="cp-list">${timelineHtml}</div>
        </section>
      </div>
    </div>
  `;

  root.querySelectorAll<HTMLButtonElement>("[data-cmd]").forEach((btn) => {
    btn.onclick = () => {
      const action = btn.dataset.cmd || "";
      const val = btn.dataset.val || "";
      void sendCommand(action, val);
    };
  });

  const sayInput = document.getElementById("say-input") as HTMLInputElement | null;
  const saySend = document.getElementById("say-send") as HTMLButtonElement | null;
  if (sayInput && keepSayFocus) {
    sayInput.focus();
    sayInput.setSelectionRange(sayInput.value.length, sayInput.value.length);
  }
  const doSay = () => {
    if (!sayInput) return;
    const text = sayInput.value.trim();
    if (!text) return;
    sayDraft = "";
    sayInput.value = "";
    void sendCommand("say", text, "手机传话");
  };
  if (saySend) saySend.onclick = doSay;
  if (sayInput) {
    sayInput.oninput = () => {
      sayDraft = sayInput.value;
    };
    sayInput.onkeydown = (e) => {
      if (e.key === "Enter") doSay();
    };
  }
}

async function fetchSnapshot(): Promise<void> {
  if (needsPin) return;
  try {
    const resp = await fetch("/api/companion/snapshot", {
      cache: "no-store",
      headers: pinToken ? { "X-Shiori-Token": pinToken } : undefined,
    });
    if (resp.status === 401) {
      needsPin = true;
      renderPinGate();
      return;
    }
    if (!resp.ok) return;
    const snap = (await resp.json()) as CompanionSnapshot;
    lastSnap = snap;
    renderDashboard(snap);
  } catch {
    if (!lastSnap) {
      root.innerHTML = `<div class="cp-wrap is-mobile"><div class="cp-card">正在连接 Shiori 桌面端…</div></div>`;
    }
  }
}

void fetchSnapshot();
window.setInterval(() => void fetchSnapshot(), 2000);
