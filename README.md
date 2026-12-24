# Shiori 3D Desktop Pet 🎄

<p align="center">
  <strong>简体中文</strong> | <a href="README.en.md">English</a>
</p>

> *“比起一个正儿八经、追求实用的开源项目，我更希望它是一份有点笨拙、但很认真准备过的圣诞礼物。”*

平安夜快乐。

这个小项目最初只是趁着周额度重置前的一次心血来潮，结果一路越改越上头：
- 明明 Antigravity 自己就有手机端，还是没忍住手痒造了个手机局域网进度看板的轮子；
- 为了不让她在抬头看光标时翻白眼、不让鼓掌像两块木板互拍、不让头在动捕结束时突然原地起飞，前前后后修了一整个平安夜；
- 连她打完盹之后记得睁开眼睛这件事，都是在打包发版前最后五分钟才抓出来修好的。

它或许不算多“实用”，甚至带着一点自娱自乐的笨拙。但如果偶尔加班、赶工或者发呆时，屏幕右下角有这么一个小家伙在 120 帧里安安静静陪着你、替你鼓掌、提醒你伸个懒腰，那这个轮子就造得很值了。

基于 **Go + Win32 + WebView2 + Three.js (`@pixiv/three-vrm`)** 打造的轻量级 Windows 原生透明 3D 桌面伴侣，内置 **120 FPS** 骨骼动捕、**Antigravity 原生任务联动**、**手机局域网进度看板** 与 **纯本地场景守护**。

<p align="center">
  <img src="docs/screenshots/preview-clap.png" alt="鼓掌动作实拍" width="240" />
  <img src="docs/screenshots/preview-sleepy.png" alt="困倦打盹实拍" width="240" />
  <img src="docs/screenshots/preview-mobile-dashboard.png" alt="手机局域网进度看板" width="220" />
</p>

> **预览图模型出处说明（本仓库不二次分发第三方付费/禁止再分发模型）**：
> - 左图（双丸子水手服）基础模型：**フロウ** — 作者：**柾木門(Kado)**（`@masakikado`），官方获取页：[Kado購買部 (BOOTH)](https://masakikado.booth.pm/) / [Pixiv](https://www.pixiv.net/users/76637545)（预览图为个人自用配色微调，遵循原 VN3 协议不随仓分发）。
> - 中图（猫耳女仆装）基础模型：**ちっちゃい猫耳メイド_P** — 作者：**ヤクシン**（可在 [VRoid Hub](https://hub.vroid.com/) 或 BOOTH 搜索模型名 `ちっちゃい猫耳メイド_P` 获取原版；预览图为个人自用配色微调，遵循原作者署名要求且不随仓分发）。
> - 本仓库已内置官方可合法公开分发的 **Seed-san（VRM 1.0）** 与 **Shiori 原创 3D 样例**，Clone 后直接可用；下载上述或任意其他 `.vrm` 后直接拖入桌宠窗口即可一键切换。

## 核心特性

- **原生透明无边框 3D 舞台（120 FPS）**
  - 原生 Win32 透明分层窗口 + 像素级动态点击穿透（`WS_EX_TRANSPARENT`），支持拖拽贴边与 `Shift + Alt + I` 一键悬停半透避让。
  - 原生兼容 **VRM 0.x / VRM 1.0**（MToon 卡通渲染、SpringBone 头发与服饰物理、表情融合）及通用 `.glb` 卡通着色升级，支持直接拖入 `.vrm` / `.vrma` 文件热加载。
  - 内存优化：惰性 WebGL 上下文初始化、换装 `VRMUtils.deepDispose` 全贴图显存回收、动捕 LRU 缓存与轻量化 WebView2 参数。
- **丝滑 `.vrma` 真人动捕与自校准解析 IK**
  - 支持标准 `VRMC_vrm_animation` (`.vrma`) 动捕无缝融合播放。
  - 内置 2 遍球面高斯平滑 + Catmull-Rom 2× 密插重采样，消除 30fps 原片在高刷屏下的微顿挫。
  - 自研手指骨骼自校准 2-Bone 鼓掌解析 IK（椭圆弧线节奏、手腕延迟甩动、梯度微曲手指与全身节拍律动）。
- **克制自然的局部鼠标视觉跟踪**
  - 仅在以显示区域为中心、四周外扩半圈的正方形内启用 `120Hz` 眼/头/颈/胸四级协同追随（抬头自动限幅防翻白眼）。
  - 光标离开互动正方形或静止 `4.5s` 后平滑回正自然待机，不打扰正常办公。
- **Antigravity 原生任务联动与上下文水位守卫**
  - 自带零阻塞超快原生 Hook CLI（`shiori-agy-hook.exe`），实时感知 Agent 思考、工具调用、完工庆祝、报错提醒与上下文高水位 `/compact` 提示。
- **手机局域网进度看板与离线二维码配对**
  - 托盘一键开启局域网看板（默认端口 `1225` + 6 位随机 PIN 鉴权），离开电脑时手机扫码即可查看任务进度与远程触发动作/换装。
- **纯本地场景守护与陪伴手账**
  - 本地 Win32 识别编码/创作/游戏/影音场景，支持全屏游戏视频自动隐身、连续专注 `45` 分钟拉伸提醒、深夜陪伴与本地陪伴手账记录。

## 开箱即用预制内容

本仓库已附带可合法公开分发的精简 3D 样例资产，拉取构建后无需额外配置即可直接运行：

- **预制 3D 模型**（`assets/vrm/`）：
  - `sample_seed_san.vrm`：VRM 联盟官方 VRM 1.0 示范角色（完整 52 骨骼 + 表情 + SpringBone）
  - `shiori-3d-sample.glb`：原创 Shiori 日系卡通着色 3D 样例模型
- **预制 3D 动捕动作**（`assets/vrm/animations/`，共 9 套）：
  - `idle_loop.vrma`（自然呼吸待机）
  - `daily_goodbye.vrma`（元气挥手）、`daily_clapping.vrma`（开心鼓掌）、`daily_sleepy.vrma`（困倦打盹）、`daily_thinking.vrma`（歪头思考）、`daily_jump.vrma`（开心小跳）、`daily_blush.vrma`（害羞）、`daily_relax.vrma`（伸展放松）、`daily_look_around.vrma`（东张西望）
- **自定义扩展**：将任意自己的 `.vrm` 或 `.vrma` 直接拖进桌宠窗口，或放入 `assets/vrm/`、`assets/vrm/animations/` 目录即可热加载。

## 快速开始（从源码构建）

环境要求：Windows 10/11（已内置 Edge WebView2 Runtime）、Go 1.22+、Node.js 20+（如仅直接编译 Go 宿主，仓库已包含预打包的 `src/host/webdist/`）。

```powershell
# 1. （可选）重新构建前端静态资源
cd src/web
npm install
npm run build
Copy-Item -Recurse -Force dist/* ../host/webdist/

# 2. 编译桌宠主程序与 Antigravity Hook CLI
cd ../host
go test ./...
go build -ldflags="-H windowsgui -s -w" -o ../../bin/shiori-pet.exe .
go build -ldflags="-s -w" -o ../../bin/shiori-agy-hook.exe ./cmd/agyhook
```

编译完成后，直接双击根目录的 `启动 Shiori 桌宠.bat` 即可运行，右键角色或右下角系统托盘图标可管理换装、动捕、Antigravity Hook 绑定、手机看板与场景守护。

## 目录结构

```text
Shiori-Desktop-Pet/
├── assets/
│   └── vrm/                  # 3D 模型 (.vrm/.glb) 与 animations/ (.vrma)
├── docs/screenshots/         # README 预览截图
├── src/
│   ├── host/                 # Go + Win32 + WebView2 原生宿主、场景守护、局域网看板与 agyhook CLI
│   ├── web/                  # TypeScript + Three.js + @pixiv/three-vrm 前端舞台与手机/配对端
│   └── pipeline/             # 3D 模型/贴图辅助处理脚本
├── 启动 Shiori 桌宠.bat
├── 启动 Web 调试与参数台.bat
├── LICENSE
└── README.md
```

## 开源致谢与许可

- 代码本体采用 **MIT License**，详见 [LICENSE](LICENSE)。
- 渲染与动捕基于 [Three.js](https://threejs.org/)、[@pixiv/three-vrm](https://github.com/pixiv/three-vrm) 与 [@pixiv/three-vrm-animation](https://github.com/pixiv/three-vrm-animation)。
- 示范模型 `sample_seed_san.vrm` 遵循 [VRM Public License 1.0](https://vrm.dev/licenses/1.0/)；预制 `idle_loop.vrma` 与 `daily_*.vrma` 源自开源社区（AIRI / ChatVRM / tk256ailab/vrm-viewer）。

---

*Merry Christmas. 愿屏幕亮着的时候，角落里总有一点温柔的光陪着你。*
