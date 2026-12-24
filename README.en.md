# Shiori 3D Desktop Pet 🎄

<p align="center">
  <a href="README.md">简体中文</a> | <strong>English</strong>
</p>

> *"Less of a serious, practical open-source utility — I'd rather think of it as a slightly clumsy, yet carefully wrapped Christmas gift."*

Merry Christmas Eve.

This little project started as a spontaneous whim before a weekly quota reset, and somehow spiraled way further than planned:
- Yes, Antigravity already has an official mobile app — and yes, I still couldn't resist reinventing a LAN mobile progress dashboard anyway;
- Spent a whole Christmas Eve ironing out tiny quirks: keeping her eyes from rolling back when looking up, making her applause feel soft instead of two wooden boards clapping, stopping her head from spinning into orbit after a mocap clip finishes;
- Even making sure she actually opens her eyes again after taking a nap was caught and fixed five minutes before packaging the release.

It may not be the most "practical" tool out there, and it definitely carries a bit of goofy self-indulgence. Still, if you're ever working late, shipping a build, or just spacing out, and there's a tiny companion sitting quietly in the bottom-right corner at 120 FPS — cheering when your task finishes and nudging you to stretch — then reinventing this wheel was completely worth it.

A lightweight, native transparent Windows 3D desktop companion built with **Go + Win32 + WebView2 + Three.js (`@pixiv/three-vrm`)**, featuring **120 FPS** skeletal mocap, **Antigravity lifecycle hooks**, a **LAN mobile progress dashboard**, and **pure-local scene awareness**.

<p align="center">
  <img src="docs/screenshots/preview-clap.png" alt="Clapping Motion Preview" width="240" />
  <img src="docs/screenshots/preview-sleepy.png" alt="Sleepy Doze Preview" width="240" />
  <img src="docs/screenshots/preview-mobile-dashboard.png" alt="LAN Mobile Dashboard" width="220" />
</p>

> **Preview Model Credits (no third-party non-redistributable models are bundled in this repo)**:
> - Left preview (twin-bun sailor outfit) base model: **フロウ (Flow)** by **柾木門(Kado)** (`@masakikado`) — Official page: [Kado購買部 (BOOTH)](https://masakikado.booth.pm/) / [Pixiv](https://www.pixiv.net/users/76637545) (custom personal palette tweak; excluded from this repository per the original VN3 license).
> - Center preview (neko maid outfit) base model: **ちっちゃい猫耳メイド_P** by **ヤクシン (Yakushin)** — Search `ちっちゃい猫耳メイド_P` on [VRoid Hub](https://hub.vroid.com/) or BOOTH (custom personal palette tweak; credited per author's terms and excluded from redistribution).
> - This repository bundles two legally redistributable starter 3D models — **Seed-san (VRM 1.0)** and the **Shiori 3D sample** — so everything works out of the box. Drop any `.vrm` you download directly onto the pet window to switch skins instantly.

## Highlights

- **Native Transparent Borderless 3D Stage (120 FPS)**
  - Native Win32 layered transparent window with per-pixel dynamic click-through (`WS_EX_TRANSPARENT`), edge snapping, and `Shift + Alt + I` hover-fade dodge mode.
  - Native **VRM 0.x / VRM 1.0** support (MToon shading, SpringBone hair/cloth physics, expression blending) plus cel-shaded `.glb` support; drag-and-drop hot-loading for both `.vrm` and `.vrma`.
  - Memory-lean design: lazy WebGL context creation, full `VRMUtils.deepDispose` texture recycling on skin swaps, LRU motion cache, and lightweight WebView2 flags.
- **Silky `.vrma` Motion Capture & Self-Calibrating Analytical IK**
  - Seamless `VRMC_vrm_animation` (`.vrma`) blending with 2-pass spherical Gaussian smoothing + Catmull-Rom 2× upsampling to eliminate 30fps jitter on 120Hz+ displays.
  - Finger-bone self-calibrating 2-bone analytical clapping IK with elliptical arc beats, wrist follow-through, softly curved fingers, and rhythmic torso/head bounce.
- **Restrained Local Square Eye-Tracking**
  - Smooth `120Hz` eye/head/neck/chest tracking scoped strictly to a centered square expanding half a ring around the pet window (with vertical eye clamping to prevent eye-roll).
  - Relaxes gently back to forward idle once your cursor leaves the square or rests for `4.5s` — never staring awkwardly across your whole monitor.
- **Antigravity Native Lifecycle Hooks & Context Watermark Guard**
  - Zero-stall native Go hook CLI (`shiori-agy-hook.exe`) reacting in real time to thinking, tool calls, task completion celebrations, errors, and high context watermarks.
- **LAN Mobile Progress Dashboard & Offline QR Pairing**
  - Opt-in tray toggle starts a PIN-protected LAN dashboard (default port `1225`, 6-char random PIN) with an offline SVG QR code so you can check task progress and trigger motions from your phone.
- **Pure-Local Scene Guardian & Companion Diary**
  - Local Win32 awareness for coding, creative work, media, and fullscreen games (auto-hide on fullscreen, 45-min focus stretch reminders, late-night care, and local companion diary).

## Bundled Out-of-the-Box 3D Assets

Ready to run immediately after cloning or downloading the Win64 Release zip:

- **Starter 3D Models** (`assets/vrm/`):
  - `sample_seed_san.vrm`: Official VRM Consortium VRM 1.0 reference character (52 bones + expressions + SpringBone)
  - `shiori-3d-sample.glb`: Original Shiori cel-shaded 3D sample model
- **Starter `.vrma` Motions** (`assets/vrm/animations/`, 9 clips):
  - `idle_loop.vrma`, `daily_goodbye.vrma`, `daily_clapping.vrma`, `daily_sleepy.vrma`, `daily_thinking.vrma`, `daily_jump.vrma`, `daily_blush.vrma`, `daily_relax.vrma`, `daily_look_around.vrma`
- **Bring Your Own Avatar**: Drag and drop any `.vrm` or `.vrma` file directly onto the pet window (or place it inside `assets/vrm/` / `assets/vrm/animations/`).

## Quick Start

### Option 1: Portable Windows Release (No Build Required)
Download `Shiori-Desktop-Pet-v1.0.0-win64.zip` from **Releases**, extract it, and double-click `启动 Shiori 桌宠.bat` (or `bin/shiori-pet.exe`).

### Option 2: Build from Source
Requirements: Windows 10/11 (with Edge WebView2 Runtime), Go 1.22+, Node.js 20+ (pre-built `src/host/webdist/` is included if you only want to compile Go).

```powershell
# 1. (Optional) Rebuild the web frontend
cd src/web
npm install
npm run build
Copy-Item -Recurse -Force dist/* ../host/webdist/

# 2. Build the desktop pet & Antigravity hook CLI
cd ../host
go test ./...
go build -ldflags="-H windowsgui -s -w" -o ../../bin/shiori-pet.exe .
go build -ldflags="-s -w" -o ../../bin/shiori-agy-hook.exe ./cmd/agyhook
```

## Project Layout

```text
Shiori-Desktop-Pet/
├── assets/
│   └── vrm/                  # 3D models (.vrm/.glb) & animations/ (.vrma)
├── docs/screenshots/         # README preview captures
├── src/
│   ├── host/                 # Go + Win32 + WebView2 host, scene guard, LAN hub & agyhook CLI
│   ├── web/                  # TypeScript + Three.js + @pixiv/three-vrm stage & mobile/pair UI
│   └── pipeline/             # 3D model/texture helper scripts
├── 启动 Shiori 桌宠.bat
├── 启动 Web 调试与参数台.bat
├── LICENSE
├── README.md
└── README.en.md
```

## Credits & License

- Codebase is licensed under the **MIT License** — see [LICENSE](LICENSE).
- Powered by [Three.js](https://threejs.org/), [@pixiv/three-vrm](https://github.com/pixiv/three-vrm), and [@pixiv/three-vrm-animation](https://github.com/pixiv/three-vrm-animation).
- Bundled `sample_seed_san.vrm` is provided under the [VRM Public License 1.0](https://vrm.dev/licenses/1.0/); starter `idle_loop.vrma` and `daily_*.vrma` clips originate from the open-source VRM community (AIRI / ChatVRM / tk256ailab/vrm-viewer).

---

*Merry Christmas. Whenever your screen is glowing late at night, may there always be a gentle little light keeping you company in the corner.*
