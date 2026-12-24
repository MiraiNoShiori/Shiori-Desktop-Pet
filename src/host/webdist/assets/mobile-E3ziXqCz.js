import"./modulepreload-polyfill-B5Qt9EMX.js";/* empty css                  */const A=[{file:"daily_goodbye.vrma",label:"挥手打招呼"},{file:"daily_clapping.vrma",label:"开心鼓掌"},{file:"vrma_03_peace.vrma",label:"比耶 Wink"},{file:"vrma_04_shoot.vrma",label:"心动射击"},{file:"vrma_05_spin.vrma",label:"转圈展示"},{file:"daily_relax.vrma",label:"伸展放松"},{file:"daily_thinking.vrma",label:"歪头思考"},{file:"daily_sleepy.vrma",label:"困倦打盹"}],M={"shiori_01_sailor_twinbun.vrm":"水手服","shiori_02_magic_academy.vrm":"魔法学院","shiori_03_alchemy_dress.vrm":"炼金洋装","shiori_04_sailor_coat.vrm":"水手风衣","shiori_05_neko_maid.vrm":"猫耳女仆"},p={thinking:{text:"思考推理中",cls:"is-run",pulse:!0},running_tool:{text:"执行工具中",cls:"is-run",pulse:!0},bg_running:{text:"后台任务中",cls:"is-warn",pulse:!0},error:{text:"报错待排查",cls:"is-err"},completed:{text:"任务已完工",cls:"is-ok"},idle:{text:"待机守候中",cls:""}},u=document.getElementById("mobile-app"),v=document.createElement("div");v.className="cp-toast";document.body.appendChild(v);let h=null;function b(t){v.textContent=t,v.classList.add("is-visible"),h!==null&&window.clearTimeout(h),h=window.setTimeout(()=>v.classList.remove("is-visible"),2200)}const B=new URLSearchParams(window.location.search);let d=(B.get("token")||sessionStorage.getItem("shiori_lan_token")||"").trim().toUpperCase();d&&sessionStorage.setItem("shiori_lan_token",d);function P(){const t={"Content-Type":"application/json"};return d&&(t["X-Shiori-Token"]=d),t}function D(t){if(!t)return"--:--";const e=new Date(t);return`${String(e.getHours()).padStart(2,"0")}:${String(e.getMinutes()).padStart(2,"0")}:${String(e.getSeconds()).padStart(2,"0")}`}function H(t){if(!t)return"尚无记录";const e=Math.max(0,Math.floor((Date.now()-t)/1e3));if(e<10)return"刚刚";if(e<60)return`${e} 秒前`;const l=Math.floor(e/60);return l<60?`${l} 分钟前`:`${Math.floor(l/60)} 小时前`}function s(t){return t.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;")}let y=!1,x=null,m="";async function k(t,e,l){try{const a=await fetch("/api/remote/command",{method:"POST",headers:P(),body:JSON.stringify({action:t,value:e,tag:l})});if(a.status===401){y=!0,w("口令 PIN 无效，请重新输入");return}if(!a.ok){b(`发送失败 (${a.status})`);return}b("已同步到桌面 Shiori"),f()}catch{b("连接桌面端失败，请确认在同一局域网")}}function w(t=""){u.innerHTML=`
    <div class="cp-wrap is-mobile">
      <div class="cp-card cp-pin-gate">
        <div class="cp-avatar-dot" style="margin: 0 auto 12px">栞</div>
        <div class="cp-title">Shiori 手机进度看板</div>
        <div class="cp-subtitle" style="margin-top:4px">请输入桌面端配对页显示的 6 位安全口令 PIN</div>
        <div class="cp-input-row" style="margin-top:16px">
          <input id="pin-input" class="cp-input" maxlength="8" placeholder="例如 AB23CD" value="${s(d)}" style="text-transform:uppercase;text-align:center;font-family:var(--font-mono);letter-spacing:0.15em" />
          <button id="pin-submit" class="cp-btn is-primary" type="button">连接</button>
        </div>
        ${t?`<div style="margin-top:10px;font-size:12px;color:var(--err)">${s(t)}</div>`:""}
      </div>
    </div>
  `;const e=document.getElementById("pin-input"),l=document.getElementById("pin-submit"),a=()=>{d=e.value.trim().toUpperCase(),sessionStorage.setItem("shiori_lan_token",d),y=!1,f()};l.onclick=a,e.onkeydown=c=>{c.key==="Enter"&&a()}}function j(t){const e=document.activeElement,l=e?.id==="say-input";l&&e&&(m=e.value);const a=t.agy,c=a.primary,r=p[a.primaryStatus]||p.idle,g=c?.contextPct??0,L=c?.contextLevel?`is-${c.contextLevel}`:"",T=a.sessions&&a.sessions.length>0?a.sessions.map(i=>{const o=p[i.status]||p.idle;return`
              <div class="cp-item">
                <div class="cp-item-main">
                  <div class="cp-item-title">${s(i.title)}</div>
                  <div class="cp-item-sub">${s(i.currentToolLabel||o.text)}${i.currentDetail?" · "+s(i.currentDetail):""}</div>
                </div>
                <div class="cp-item-time">${s(o.text)}</div>
              </div>
            `}).join(""):'<div class="cp-empty">当前还没有捕获到 Antigravity 活动会话。发送一条指令或点击下方联调测试即可实时刷新。</div>',I=a.recentEvents&&a.recentEvents.length>0?a.recentEvents.slice(0,8).map(i=>`
              <div class="cp-item">
                <div class="cp-item-main">
                  <div class="cp-item-title">${s(i.label)}</div>
                  <div class="cp-item-sub">${s(i.detail||"")}</div>
                </div>
                <div class="cp-item-time">${D(i.time)}</div>
              </div>
            `).join(""):'<div class="cp-empty">暂无最近事件记录。</div>',E=(t.vrmList||[]).slice(0,6).map(i=>{const o=M[i.name.toLowerCase()]||i.name.replace(/\.(vrm|glb)$/i,"");return`<button class="cp-btn ${t.pet.vrmFile.toLowerCase()===i.name.toLowerCase()?"is-active":""}" data-cmd="vrm" data-val="${s(i.name)}" type="button">${s(o)}</button>`}).join(""),C=A.map(i=>`<button class="cp-btn" data-cmd="vrma" data-val="${s(i.file)}" type="button">${s(i.label)}</button>`).join("");u.innerHTML=`
    <div class="cp-wrap is-mobile">
      <div class="cp-header">
        <div class="cp-brand">
          <div class="cp-avatar-dot">栞</div>
          <div>
            <div class="cp-title">Shiori 实时进度看板</div>
            <div class="cp-subtitle">桌面伴侣 · ${s(t.pet.vrmLabel)} · ${s(t.scene.label)}</div>
          </div>
        </div>
        <span class="cp-badge ${r.cls}">
          <span class="cp-dot ${r.pulse?"is-pulse":""}"></span>
          ${s(r.text)}
        </span>
      </div>

      <div class="cp-stack">
        <section class="cp-card">
          <div class="cp-card-head">
            <div class="cp-card-title">Antigravity 当前任务</div>
            <div class="cp-card-meta">${c?H(c.updatedAt):"空闲"}</div>
          </div>

          <div class="cp-hero-task">
            <div class="cp-hero-line">
              <span class="cp-badge ${r.cls}">${s(c?.currentToolLabel||r.text)}</span>
              <span class="cp-card-meta">${s(c?.modelName||"Antigravity")}${c?.stepIdx?` · Step #${c.stepIdx}`:""}${a.runningCount>1?` · ${a.runningCount} 并发`:""}</span>
            </div>
            <div class="cp-task-name">${s(c?.title||"等待下一次 Antigravity 任务启动")}</div>
            <div class="cp-task-detail">${s(c?.lastError||c?.currentDetail||"桌面端 Shiori 会在任务完工或报错时立刻提醒你")}</div>

            <div class="cp-ctx-bar">
              <div class="cp-ctx-label">
                <span>上下文体量估算</span>
                <span>${g}%${c?.contextLevel==="high"||c?.contextLevel==="critical"?" · 建议 /compact":""}</span>
              </div>
              <div class="cp-track">
                <div class="cp-fill ${L}" style="width:${g}%"></div>
              </div>
            </div>
          </div>
        </section>

        <section class="cp-card">
          <div class="cp-card-head">
            <div class="cp-card-title">今日陪伴与专注</div>
            <div class="cp-card-meta">Lv.${t.diary.bondLevel} ${s(t.diary.bondTitle)}</div>
          </div>
          <div class="cp-stat-grid">
            <div class="cp-stat">
              <div class="cp-stat-val">${t.diary.tasksCompletedToday}</div>
              <div class="cp-stat-lbl">今日完工</div>
            </div>
            <div class="cp-stat">
              <div class="cp-stat-val">${t.diary.focusMinutesToday}m</div>
              <div class="cp-stat-lbl">今日专注</div>
            </div>
            <div class="cp-stat">
              <div class="cp-stat-val">${t.scene.focusStreakMin}m</div>
              <div class="cp-stat-lbl">连续编码</div>
            </div>
            <div class="cp-stat">
              <div class="cp-stat-val">${t.diary.affection}</div>
              <div class="cp-stat-lbl">亲密羁绊</div>
            </div>
          </div>
        </section>

        <section class="cp-card">
          <div class="cp-card-head">
            <div class="cp-card-title">远程互动 Shiori</div>
            <div class="cp-card-meta">实时推送至桌面</div>
          </div>
          <div class="cp-btn-grid">${C}</div>
          <div class="cp-btn-grid" style="margin-top:9px">${E}</div>
          <div class="cp-input-row">
            <input id="say-input" class="cp-input" placeholder="给桌面上的 Shiori 传句话…" value="${s(m)}" />
            <button id="say-send" class="cp-btn is-primary" type="button">发送</button>
          </div>
        </section>

        <section class="cp-card">
          <div class="cp-card-head">
            <div class="cp-card-title">活跃会话 (${a.sessions?.length||0})</div>
            <div class="cp-card-meta">累计完工 ${a.totalCompleted}</div>
          </div>
          <div class="cp-list">${T}</div>
        </section>

        <section class="cp-card">
          <div class="cp-card-head">
            <div class="cp-card-title">最近执行时间线</div>
            <div class="cp-card-meta">每 2 秒自动同步</div>
          </div>
          <div class="cp-list">${I}</div>
        </section>
      </div>
    </div>
  `,u.querySelectorAll("[data-cmd]").forEach(i=>{i.onclick=()=>{const o=i.dataset.cmd||"",S=i.dataset.val||"";k(o,S)}});const n=document.getElementById("say-input"),$=document.getElementById("say-send");n&&l&&(n.focus(),n.setSelectionRange(n.value.length,n.value.length));const _=()=>{if(!n)return;const i=n.value.trim();i&&(m="",n.value="",k("say",i,"手机传话"))};$&&($.onclick=_),n&&(n.oninput=()=>{m=n.value},n.onkeydown=i=>{i.key==="Enter"&&_()})}async function f(){if(!y)try{const t=await fetch("/api/companion/snapshot",{cache:"no-store",headers:d?{"X-Shiori-Token":d}:void 0});if(t.status===401){y=!0,w();return}if(!t.ok)return;const e=await t.json();x=e,j(e)}catch{x||(u.innerHTML='<div class="cp-wrap is-mobile"><div class="cp-card">正在连接 Shiori 桌面端…</div></div>')}}f();window.setInterval(()=>void f(),2e3);
