import * as QRCode from "qrcode";
import "./companion.css";
import type { AgySnapshot, CompanionDiaryData, SceneSnapshot } from "./bridge/hostBridge";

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
}

const MOOD_TEXT: Record<string, string> = {
  energetic: "元气满满",
  focused: "专注陪伴",
  proud: "为你骄傲",
  sleepy: "深夜困倦",
  cozy: "温馨恬静",
};

const root = document.getElementById("pair-app")!;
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

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function fmtTime(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

let lastQrUrl = "";
let cachedQrSvg = "";

function renderQrSvgSync(text: string): string {
  if (!text) return "";
  if (text === lastQrUrl && cachedQrSvg) return cachedQrSvg;
  try {
    const mod = (QRCode as unknown as { default?: typeof QRCode }).default ?? QRCode;
    const qr = mod.create(text, { errorCorrectionLevel: "M" });
    const size = qr.modules.size;
    const data = qr.modules.data;
    const margin = 2;
    const view = size + margin * 2;
    const parts: string[] = [];
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (data[y * size + x]) {
          parts.push(`M${x + margin},${y + margin}h1v1h-1z`);
        }
      }
    }
    cachedQrSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${view} ${view}" shape-rendering="crispEdges"><rect width="${view}" height="${view}" fill="#ffffff"/><path d="${parts.join("")}" fill="#3f3530"/></svg>`;
    lastQrUrl = text;
    return cachedQrSvg;
  } catch (err) {
    console.error("QR render error:", err);
    return "";
  }
}

async function postCommand(action: string, value: string): Promise<void> {
  const resp = await fetch("/api/remote/command", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, value }),
  });
  if (resp.ok) {
    showToast("指令已执行");
    void refresh();
  }
}

function render(snap: CompanionSnapshot): void {
  const qrTarget = snap.pet.lanURL || `${window.location.origin}/mobile.html`;
  const qrSvg = renderQrSvgSync(qrTarget);

  const diaryEntries =
    snap.diary.entries && snap.diary.entries.length > 0
      ? snap.diary.entries
          .slice(0, 12)
          .map(
            (e) => `
              <div class="cp-item">
                <div class="cp-item-main">
                  <div class="cp-item-title">${esc(e.title)}</div>
                  <div class="cp-item-sub">${esc(e.detail || "")}</div>
                </div>
                <div class="cp-item-time">${fmtTime(e.time)}</div>
              </div>
            `,
          )
          .join("")
      : `<div class="cp-empty">今天还没有新的陪伴日记。完成一次 Antigravity 任务、摸摸 Shiori 的头或连续编码 30 分钟后会自动记录在这里。</div>`;

  const agy = snap.agy;
  const primary = agy.primary;

  root.innerHTML = `
    <div class="cp-wrap">
      <div class="cp-header">
        <div class="cp-brand">
          <div class="cp-avatar-dot">栞</div>
          <div>
            <div class="cp-title">Shiori 专属陪伴手账 · 手机配对控制台</div>
            <div class="cp-subtitle">Antigravity 实时任务副驾驶 · 纯本地隐私守护 · 离线二维码直连</div>
          </div>
        </div>
        <div class="cp-pill-row">
          <span class="cp-badge ${agy.workspaceHookInstalled ? "is-ok" : "is-warn"}">工作区 Hook：${agy.workspaceHookInstalled ? "已接管" : "未安装"}</span>
          <span class="cp-badge ${agy.globalHookInstalled ? "is-ok" : ""}">全局 Hook：${agy.globalHookInstalled ? "已开启" : "仅工作区"}</span>
          <a class="cp-btn" href="./mobile.html" target="_blank" style="text-decoration:none">打开手机版预览</a>
        </div>
      </div>

      <div class="cp-grid-2">
        <div class="cp-stack">
          <section class="cp-card">
            <div class="cp-card-head">
              <div class="cp-card-title">手机局域网进度看板配对</div>
              <span class="cp-badge ${snap.pet.lanEnabled ? "is-ok" : "is-warn"}">${snap.pet.lanEnabled ? `已开放 :${snap.pet.lanPort}` : "仅本机监听"}</span>
            </div>

            <div class="cp-qr-box">
              <div class="cp-qr-svg">${qrSvg || "<span>QR</span>"}</div>
              <div class="cp-qr-info">
                <div style="font-size:13px;font-weight:700;margin-bottom:4px">离开电脑时，用手机扫码实时看进度</div>
                <div style="font-size:12px;color:var(--ink-muted)">
                  ${
                    snap.pet.lanEnabled
                      ? "确保手机与本机在同一 Wi-Fi 下，扫码即可直接登录，无需手动输口令。"
                      : "当前处于仅本机安全模式。请在托盘菜单 →「手机进度看板与陪伴手账」→「开启手机局域网进度看板」后扫码。"
                  }
                </div>
                <div class="cp-code-box">${esc(qrTarget)}</div>
                <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                  <span style="font-size:12px;color:var(--ink-muted)">安全口令 PIN：</span>
                  <span class="cp-pin-chip">${esc(snap.pet.lanToken)}</span>
                  <button id="copy-lan-url" class="cp-btn" type="button">复制链接</button>
                </div>
              </div>
            </div>
          </section>

          <section class="cp-card">
            <div class="cp-card-head">
              <div class="cp-card-title">Antigravity 实时状态与联调测试</div>
              <span class="cp-card-meta">状态：${esc(agy.primaryStatus)}</span>
            </div>
            <div class="cp-hero-task" style="margin-bottom:12px">
              <div class="cp-task-name">${esc(primary?.title || "当前无运行中的 Antigravity 任务")}</div>
              <div class="cp-task-detail">${esc(primary ? `${primary.currentToolLabel} · ${primary.currentDetail || primary.modelName}` : "在 E:\\Gemini 中发一条消息给 Antigravity，Shiori 就会自动切换思考/干活/完工庆祝动捕。")}</div>
            </div>
            <div class="cp-btn-grid">
              <button class="cp-btn" data-sim="thinking" type="button">测试：思考中</button>
              <button class="cp-btn" data-sim="tool" type="button">测试：运行终端</button>
              <button class="cp-btn" data-sim="error" type="button">测试：工具报错</button>
              <button class="cp-btn" data-sim="context_high" type="button">测试：上下文提醒</button>
              <button class="cp-btn is-primary" data-sim="done" type="button">测试：任务完工庆祝</button>
            </div>
          </section>

          <section class="cp-card">
            <div class="cp-card-head">
              <div class="cp-card-title">场景守护与时光换装计划</div>
              <span class="cp-card-meta">${esc(snap.scene.label)}${snap.scene.appName ? ` (${esc(snap.scene.appName)})` : ""}</span>
            </div>
            <div class="cp-wardrobe-row" style="margin-bottom:10px">
              <div class="cp-wardrobe-slot"><strong>06:00 早安</strong>樱粉双丸子·水手服</div>
              <div class="cp-wardrobe-slot"><strong>12:00 午后</strong>魔法学院 / 水手风衣</div>
              <div class="cp-wardrobe-slot"><strong>18:00 傍晚</strong>樱粉呆毛·炼金洋装</div>
              <div class="cp-wardrobe-slot"><strong>22:00 深夜</strong>樱粉猫耳·经典女仆</div>
            </div>
            <div class="cp-btn-grid">
              <button class="cp-btn ${snap.pet.autoOutfitByTime ? "is-active" : ""}" data-act="autoOutfit" type="button">时光自动换装：${snap.pet.autoOutfitByTime ? "开" : "关"}</button>
              <button class="cp-btn ${snap.pet.chimeEnabled ? "is-active" : ""}" data-act="chime" type="button">完工提示音：${snap.pet.chimeEnabled ? "开" : "关"}</button>
              <button class="cp-btn ${snap.pet.fadeOnHover ? "is-active" : ""}" data-act="fade" type="button">悬停避让：${snap.pet.fadeOnHover ? "开" : "关"}</button>
            </div>
          </section>
        </div>

        <div class="cp-stack">
          <section class="cp-card">
            <div class="cp-card-head">
              <div class="cp-card-title">Shiori 专属羁绊档案</div>
              <span class="cp-badge is-run">Lv.${snap.diary.bondLevel} · ${esc(snap.diary.bondTitle)}</span>
            </div>
            <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;font-size:12.5px;color:var(--ink-muted)">
              <span>当前着装：<strong style="color:var(--ink)">${esc(snap.pet.vrmLabel)}</strong></span>
              <span>今日心情：<strong style="color:var(--accent-deep)">${esc(MOOD_TEXT[snap.diary.mood] || "恬静")}</strong> · 连续陪伴 ${snap.diary.streakDays} 天</span>
            </div>
            <div class="cp-stat-grid">
              <div class="cp-stat">
                <div class="cp-stat-val">${snap.diary.tasksCompletedToday} / ${snap.diary.tasksCompletedTotal}</div>
                <div class="cp-stat-lbl">今日/累计完工</div>
              </div>
              <div class="cp-stat">
                <div class="cp-stat-val">${snap.diary.focusMinutesToday}m</div>
                <div class="cp-stat-lbl">今日专注时长</div>
              </div>
              <div class="cp-stat">
                <div class="cp-stat-val">${snap.diary.headpatsToday}</div>
                <div class="cp-stat-lbl">今日摸头次数</div>
              </div>
              <div class="cp-stat">
                <div class="cp-stat-val">${snap.diary.affection}</div>
                <div class="cp-stat-lbl">羁绊好感度</div>
              </div>
            </div>
          </section>

          <section class="cp-card">
            <div class="cp-card-head">
              <div class="cp-card-title">陪伴手账记录</div>
              <span class="cp-card-meta">本地离线持久化</span>
            </div>
            <div class="cp-list">${diaryEntries}</div>
          </section>
        </div>
      </div>
    </div>
  `;

  const copyBtn = document.getElementById("copy-lan-url");
  if (copyBtn) {
    copyBtn.onclick = async () => {
      try {
        await navigator.clipboard.writeText(qrTarget);
        showToast("已复制手机看板链接");
      } catch {
        showToast("请手动选中上方链接复制");
      }
    };
  }

  root.querySelectorAll<HTMLButtonElement>("[data-sim]").forEach((btn) => {
    btn.onclick = () => void postCommand("simulate", btn.dataset.sim || "done");
  });

  root.querySelectorAll<HTMLButtonElement>("[data-act]").forEach((btn) => {
    btn.onclick = () => void postCommand(btn.dataset.act || "", "");
  });
}

async function refresh(): Promise<void> {
  try {
    const resp = await fetch("/api/companion/snapshot", { cache: "no-store" });
    if (!resp.ok) {
      root.innerHTML = `<div class="cp-wrap"><div class="cp-card">加载状态失败 (HTTP ${resp.status})</div></div>`;
      return;
    }
    const snap = (await resp.json()) as CompanionSnapshot;
    render(snap);
  } catch (err) {
    console.error("pair console refresh error:", err);
    root.innerHTML = `<div class="cp-wrap"><div class="cp-card">正在等待 Shiori 桌面端连接…</div></div>`;
  }
}

void refresh();
window.setInterval(() => void refresh(), 2500);
