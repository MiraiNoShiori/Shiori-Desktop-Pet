package main

import (
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"

	"github.com/wailsapp/go-webview2/pkg/edge"
)

const (
	timerCursorID     = 1
	timerFullscreenID = 2
	timerDragID       = 3
	timerRoamID       = 4
	timerCompanionID  = 5
	hotkeyFadeID      = 9001
)

type webInboundMsg struct {
	Type    string `json:"type"`
	Opaque  bool   `json:"opaque"`
	Zone    string `json:"zone"`
	Value   int    `json:"value"`
	Mode    string `json:"mode"`
	File    string `json:"file"`
	Form    string `json:"form"`
	Framing string `json:"framing"`
	Enabled bool   `json:"enabled"`
}

type PetApp struct {
	hwnd           uintptr
	hIcon          uintptr
	chromium       *edge.Chromium
	tray           *TrayController
	server         *LocalServer
	hub            *CompanionHub
	diary          *CompanionDiary
	sceneGuard     *SceneGuard
	configPath     string
	webViewDataDir string
	debug          bool

	cfg            PetConfig
	pomodoroActive bool
	passThrough    bool
	webReady       bool

	// Drag state
	dragActive     bool
	dragStartCur   point
	dragStartWin   Rect
	dragSmoother   *VelocitySmoother
	lastFullscreen bool

	// Chibi full-screen roaming physics
	roam           *ChibiRoamEngine
	roamTimerOn    bool
	lastRoamTickNs int64
	lastRoamPushNs int64
	lastWinX       int32
	lastWinY       int32

	lastSentCursorX int32
	lastSentCursorY int32
	lastCursorInWin bool
	lastCursorInSq  bool

	// Companion & Remote control queue (marshalled onto Win32 STA UI thread)
	remoteMu       sync.Mutex
	remoteQueue    []RemoteCommand
	lastOutfitSlot string
	lastOutfitChk  time.Time
}

var activePetApp *PetApp

func RunPetDesktopHost(server *LocalServer, hub *CompanionHub, diary *CompanionDiary, configPath, webViewDataDir string, debug bool) error {
	// Ensure COM STA is initialized for WebView2
	_, _, _ = procCoInitializeEx.Call(0, coinitApartmentThreaded)
	enablePerMonitorDpiAwareness()

	// Prevent even a 1-frame white flash before PutDefaultBackgroundColor takes effect
	_ = os.Setenv("WEBVIEW2_DEFAULT_BACKGROUND_COLOR", "0")
	// Lean WebView2 runtime flags: disable unused browser background services & cap V8 old-space to curb RAM growth
	if os.Getenv("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS") == "" {
		_ = os.Setenv(
			"WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
			"--disable-background-networking --disable-component-update --disable-extensions --disable-sync --disable-features=msSmartScreenProtection,Translate,OptimizationHints --js-flags=--max-old-space-size=192",
		)
	}

	cfg, _ := LoadConfig(configPath)
	app := &PetApp{
		server:          server,
		hub:             hub,
		diary:           diary,
		sceneGuard:      NewSceneGuard(time.Now()),
		configPath:      configPath,
		webViewDataDir:  webViewDataDir,
		debug:           debug,
		cfg:             cfg,
		dragSmoother:    NewVelocitySmoother(),
		lastSentCursorX: -99999,
		lastSentCursorY: -99999,
	}
	activePetApp = app
	if hub != nil {
		hub.SetRemoteCommandHandler(app.enqueueRemoteCommand)
	}

	hInst, _, _ := procGetModuleHandleW.Call(0)
	app.hIcon = createShioriIcon()
	if app.hIcon != 0 {
		defer procDestroyIcon.Call(app.hIcon)
	}

	hCursor, _, _ := procLoadCursorW.Call(0, idcArrow)
	className := utf16Ptr("ShioriDesktopPetWindowClass")

	wc := wndClassExW{
		CbSize:        uint32(unsafe.Sizeof(wndClassExW{})),
		LpfnWndProc:   syscall.NewCallback(petWndProc),
		HInstance:     hInst,
		HIcon:         app.hIcon,
		HIconSm:       app.hIcon,
		HCursor:       hCursor,
		HbrBackground: 0,
		LpszClassName: className,
	}
	_, _, _ = procRegisterClassExW.Call(uintptr(unsafe.Pointer(&wc)))

	workArea := getPrimaryWorkArea()
	winW, winH := WindowSizeForMode(app.cfg.Mode, app.cfg.Scale, 1.0)
	var posX, posY int32
	if app.cfg.HasPosition {
		posX, posY, _ = SnapToWorkArea(app.cfg.X, app.cfg.Y, winW, winH, workArea, 0)
	} else {
		posX, posY = DefaultTaskbarDockPosition(workArea, winW, winH)
	}
	app.roam = NewChibiRoamEngine(posX, posY, time.Now().UnixNano())
	app.lastWinX = posX
	app.lastWinY = posY

	exStyle := uintptr(wsExLayered | wsExToolWindow | wsExTopmost)
	style := uintptr(wsPopup | wsVisible)

	hwnd, _, err := procCreateWindowExW.Call(
		exStyle,
		uintptr(unsafe.Pointer(className)),
		uintptr(unsafe.Pointer(utf16Ptr("Shiori Desktop Pet"))),
		style,
		uintptr(posX),
		uintptr(posY),
		uintptr(winW),
		uintptr(winH),
		0,
		0,
		hInst,
		0,
	)
	if hwnd == 0 {
		return fmt.Errorf("CreateWindowExW failed: %v", err)
	}
	app.hwnd = hwnd

	// Apply monitor DPI scaling right after HWND exists
	dpiScale := getWindowDpiScale(hwnd)
	if dpiScale != 1.0 {
		scaledW, scaledH := WindowSizeForMode(app.cfg.Mode, app.cfg.Scale, dpiScale)
		if !app.cfg.HasPosition {
			posX, posY = DefaultTaskbarDockPosition(workArea, scaledW, scaledH)
		}
		_, _, _ = procSetWindowPos.Call(
			hwnd, hwndTopmost,
			uintptr(posX), uintptr(posY),
			uintptr(scaledW), uintptr(scaledH),
			swpNoActivate,
		)
		app.roam.SetPosition(posX, posY, workArea, scaledH)
		app.lastWinX = posX
		app.lastWinY = posY
	}

	// Register AIRI-style Shift+Alt+I global hotkey to toggle Fade-on-Hover / click-through
	_, _, _ = procRegisterHotKey.Call(hwnd, hotkeyFadeID, modAlt|modShift|modNoRepeat, vkKeyI)

	enableTransparentGlassFrame(hwnd)
	_, _, _ = procShowWindow.Call(hwnd, swShowNoActivate)
	_, _, _ = procUpdateWindow.Call(hwnd)

	// Setup native Win32 system tray icon
	app.tray = NewTrayController(hwnd, app.hIcon)
	app.tray.Add("Shiori 桌宠 (右键打开菜单)")
	defer app.tray.Remove()

	// Embed native Microsoft Edge WebView2
	_ = os.MkdirAll(webViewDataDir, 0o755)
	chromium := edge.NewChromium()
	chromium.Debug = debug
	chromium.DataPath = webViewDataDir
	chromium.MessageCallback = app.onWebMessage
	chromium.NavigationCompletedCallback = func(_ *edge.ICoreWebView2, _ *edge.ICoreWebView2NavigationCompletedEventArgs) {
		app.webReady = true
		app.pushConfigToWeb()
	}

	if ok := chromium.Embed(hwnd); !ok {
		return fmt.Errorf("failed to embed WebView2 runtime")
	}
	app.chromium = chromium

	// Configure transparent WebView2 background & clean pet UX settings
	chromium.SetBackgroundColour(0, 0, 0, 0)
	if settings, err := chromium.GetSettings(); err == nil && settings != nil {
		_ = settings.PutAreDefaultContextMenusEnabled(false)
		_ = settings.PutIsStatusBarEnabled(false)
		_ = settings.PutIsZoomControlEnabled(false)
		_ = settings.PutAreDevToolsEnabled(debug)
	}
	chromium.Resize()

	// Start in click-through mode until cursor hovers opaque Shiori pixels
	app.setClickThrough(true)

	startURL := fmt.Sprintf(
		"%s/?mode=%s&form=%s&framing=%s&vrm=%s",
		server.URL(),
		app.cfg.Mode,
		app.cfg.Form,
		app.cfg.Framing,
		url.QueryEscape(app.cfg.VrmFile),
	)
	chromium.Navigate(startURL)

	// Start high-refresh lightweight timers: 8ms (~120Hz) cursor/gaze poll + 2000ms scene/fullscreen guard + 400ms AGY hook poll
	_, _, _ = procSetTimer.Call(hwnd, timerCursorID, 8, 0)
	_, _, _ = procSetTimer.Call(hwnd, timerFullscreenID, 2000, 0)
	_, _, _ = procSetTimer.Call(hwnd, timerCompanionID, 400, 0)
	app.syncRoamTimer()

	// Main Win32 message loop
	var msg winMsg
	for {
		ret, _, _ := procGetMessageW.Call(uintptr(unsafe.Pointer(&msg)), 0, 0, 0)
		if int32(ret) <= 0 {
			break
		}
		_, _, _ = procTranslateMessage.Call(uintptr(unsafe.Pointer(&msg)))
		_, _, _ = procDispatchMessageW.Call(uintptr(unsafe.Pointer(&msg)))
	}

	return nil
}

func petWndProc(hwnd uintptr, msg uint32, wParam, lParam uintptr) uintptr {
	app := activePetApp
	if app == nil {
		ret, _, _ := procDefWindowProcW.Call(hwnd, uintptr(msg), wParam, lParam)
		return ret
	}

	switch msg {
	case wmEraseBkgnd:
		// Prevent GDI from painting an opaque background brush
		return 1

	case wmSize:
		if app.chromium != nil {
			app.chromium.Resize()
		}
		return 0

	case wmDpiChanged:
		app.applyScaleAndResize()
		return 0

	case wmTimer:
		switch wParam {
		case timerCursorID:
			app.onCursorTimerTick()
		case timerDragID:
			app.onDragTimerTick()
		case timerFullscreenID:
			app.onFullscreenTimerTick()
		case timerRoamID:
			app.onRoamTimerTick()
		case timerCompanionID:
			app.onCompanionTimerTick()
		}
		return 0

	case wmAppRemoteCmd:
		app.drainRemoteCommands()
		return 0

	case wmHotkey:
		if wParam == hotkeyFadeID {
			app.toggleFadeOnHover()
		}
		return 0

	case wmAppTray:
		switch uint32(lParam) {
		case wmRButtonUp:
			app.openContextMenu()
		case wmLButtonUp:
			_, _, _ = procSetWindowPos.Call(hwnd, hwndTopmost, 0, 0, 0, 0, swpNoMove|swpNoSize|swpNoActivate)
		}
		return 0

	case wmAppShowMenu:
		app.openContextMenu()
		return 0

	case wmDestroy:
		_, _, _ = procUnregisterHotKey.Call(hwnd, hotkeyFadeID)
		_, _, _ = procKillTimer.Call(hwnd, timerCursorID)
		_, _, _ = procKillTimer.Call(hwnd, timerFullscreenID)
		_, _, _ = procKillTimer.Call(hwnd, timerDragID)
		_, _, _ = procKillTimer.Call(hwnd, timerRoamID)
		_, _, _ = procKillTimer.Call(hwnd, timerCompanionID)
		if app.tray != nil {
			app.tray.Remove()
		}
		_, _, _ = procPostQuitMessage.Call(0)
		return 0
	}

	ret, _, _ := procDefWindowProcW.Call(hwnd, uintptr(msg), wParam, lParam)
	return ret
}

func (a *PetApp) onWebMessage(raw string, _ *edge.ICoreWebView2, _ *edge.ICoreWebView2WebMessageReceivedEventArgs) {
	var msg webInboundMsg
	if err := json.Unmarshal([]byte(raw), &msg); err != nil {
		return
	}

	switch msg.Type {
	case "ready":
		a.webReady = true
		a.pushConfigToWeb()

	case "hit":
		if a.dragActive {
			return
		}
		wantPassThrough := a.cfg.GhostMode || a.cfg.FadeOnHover || !msg.Opaque
		a.setClickThrough(wantPassThrough)

	case "dragStart":
		if a.cfg.Locked || a.cfg.GhostMode || a.cfg.FadeOnHover || a.dragActive {
			return
		}
		a.beginNativeDrag()

	case "contextMenu":
		_, _, _ = procPostMessageW.Call(a.hwnd, wmAppShowMenu, 0, 0)

	case "setMode":
		if msg.Mode == "vrm" || msg.Mode == "live2d" || msg.Mode == "chibi" {
			a.switchMode(msg.Mode)
		}

	case "setVrmFile":
		clean := filepath.Base(msg.File)
		if clean != "" && clean != "." && clean != ".." {
			a.cfg.VrmFile = clean
			_ = SaveConfig(a.configPath, a.cfg)
		}

	case "setForm":
		if msg.Form == "maiden" || msg.Form == "petite" {
			a.cfg.Form = msg.Form
			_ = SaveConfig(a.configPath, a.cfg)
			a.sendToWeb(map[string]any{"type": "setForm", "form": msg.Form})
		}

	case "setFraming":
		if msg.Framing == "bust" || msg.Framing == "full" {
			a.cfg.Framing = msg.Framing
			_ = SaveConfig(a.configPath, a.cfg)
			a.sendToWeb(map[string]any{"type": "setFraming", "framing": msg.Framing})
		}

	case "toggleFadeOnHover":
		a.toggleFadeOnHover()

	case "toggleRoam":
		a.cfg.RoamEnabled = !a.cfg.RoamEnabled
		_ = SaveConfig(a.configPath, a.cfg)
		a.syncRoamTimer()
		a.pushConfigToWeb()

	case "chibiHop":
		if a.cfg.Mode == "chibi" && a.roam != nil {
			a.roam.WakeIfSleeping()
			a.roam.TriggerHappyHop()
			a.pushChibiState()
		}

	case "openStudio":
		openURLInBrowser(a.server.StudioURL(a.cfg.Form, a.cfg.Framing))

	case "openPair":
		openURLInBrowser(a.server.PairURL())

	case "headpat":
		if a.diary != nil {
			snap := a.diary.RecordHeadpat(time.Now())
			a.sendToWeb(map[string]any{"type": "diaryState", "data": snap})
		}

	case "affection":
		if msg.Value >= 0 && msg.Value != a.cfg.Affection {
			a.cfg.Affection = msg.Value
			_ = SaveConfig(a.configPath, a.cfg)
			if a.diary != nil {
				a.diary.SyncAffection(msg.Value, time.Now())
			}
		}
	}
}

func (a *PetApp) setClickThrough(passThrough bool) {
	if a.hwnd == 0 || a.passThrough == passThrough {
		return
	}
	a.passThrough = passThrough
	exStyle, _, _ := procGetWindowLongPtrW.Call(a.hwnd, gwlExStyle)
	if passThrough {
		exStyle |= wsExTransparent | wsExLayered
	} else {
		exStyle &^= wsExTransparent
		exStyle |= wsExLayered
	}
	_, _, _ = procSetWindowLongPtrW.Call(a.hwnd, gwlExStyle, exStyle)
}

func (a *PetApp) sendToWeb(payload any) {
	if !a.webReady || a.chromium == nil {
		return
	}
	b, err := json.Marshal(payload)
	if err != nil {
		return
	}
	script := fmt.Sprintf("window.__shioriReceive&&window.__shioriReceive(%s)", string(b))
	a.chromium.Eval(script)
}

func (a *PetApp) pushConfigToWeb() {
	if a.hub != nil {
		a.hub.UpdatePetConfig(a.cfg, a.server.URL())
	}
	a.sendToWeb(map[string]any{
		"type": "config",
		"data": map[string]any{
			"mode":               a.cfg.Mode,
			"vrmFile":            a.cfg.VrmFile,
			"form":               a.cfg.Form,
			"framing":            a.cfg.Framing,
			"scale":              a.cfg.Scale,
			"fadeOnHover":        a.cfg.FadeOnHover,
			"roamEnabled":        a.cfg.RoamEnabled,
			"christmasMode":      a.cfg.ChristmasMode,
			"locked":             a.cfg.Locked,
			"ghostMode":          a.cfg.GhostMode,
			"affection":          a.cfg.Affection,
			"autoHideFullscreen": a.cfg.AutoHideFullscreen,
			"autoOutfitByTime":   a.cfg.AutoOutfitByTime,
			"chimeEnabled":       a.cfg.ChimeEnabled,
			"breakReminderMin":   a.cfg.BreakReminderMin,
			"lanEnabled":         a.cfg.LanEnabled,
		},
	})
	if a.cfg.Mode == "chibi" && a.roam != nil {
		a.pushChibiState()
	}
	if a.hub != nil {
		snap := a.hub.Snapshot()
		a.sendToWeb(map[string]any{"type": "agyState", "data": snap.Agy})
		a.sendToWeb(map[string]any{"type": "sceneState", "data": snap.Scene})
		a.sendToWeb(map[string]any{"type": "diaryState", "data": snap.Diary})
	}
}

func (a *PetApp) pushChibiState() {
	if a.roam == nil {
		return
	}
	a.sendToWeb(map[string]any{
		"type": "chibiState",
		"data": a.roam.Telemetry(),
	})
}

func (a *PetApp) syncRoamTimer() {
	if a.hwnd == 0 {
		return
	}
	want := a.cfg.Mode == "chibi" && !a.dragActive
	if want && !a.roamTimerOn {
		a.roamTimerOn = true
		a.lastRoamTickNs = time.Now().UnixNano()
		_, _, _ = procSetTimer.Call(a.hwnd, timerRoamID, 8, 0)
	} else if !want && a.roamTimerOn {
		a.roamTimerOn = false
		_, _, _ = procKillTimer.Call(a.hwnd, timerRoamID)
	}
}

func (a *PetApp) toggleFadeOnHover() {
	a.cfg.FadeOnHover = !a.cfg.FadeOnHover
	if a.cfg.FadeOnHover {
		a.setClickThrough(true)
	} else if !a.cfg.GhostMode {
		a.setClickThrough(false)
	}
	_ = SaveConfig(a.configPath, a.cfg)
	a.pushConfigToWeb()
}

func (a *PetApp) switchMode(nextMode string) {
	if a.cfg.Mode == nextMode {
		return
	}
	a.cfg.Mode = nextMode
	a.applyScaleAndResize()
	if nextMode == "chibi" && a.roam != nil {
		if rect, ok := getWindowRect(a.hwnd); ok {
			workArea, _, _ := getMonitorInfoForWindow(a.hwnd)
			a.roam.SetPosition(rect.Left, rect.Top, workArea, rect.Height())
		}
	}
	a.syncRoamTimer()
	a.pushConfigToWeb()
}

func (a *PetApp) onRoamTimerTick() {
	if a.cfg.Mode != "chibi" || a.dragActive || a.roam == nil {
		return
	}
	nowNs := time.Now().UnixNano()
	dtSec := float64(nowNs-a.lastRoamTickNs) / 1e9
	a.lastRoamTickNs = nowNs

	rect, ok := getWindowRect(a.hwnd)
	if !ok {
		return
	}
	workArea, _, _ := getMonitorInfoForWindow(a.hwnd)
	roamActive := a.cfg.RoamEnabled && !a.cfg.Locked
	newX, newY, changed := a.roam.Step(dtSec, workArea, rect.Width(), rect.Height(), roamActive, a.lastFullscreen)

	if newX != a.lastWinX || newY != a.lastWinY {
		a.lastWinX = newX
		a.lastWinY = newY
		_, _, _ = procSetWindowPos.Call(
			a.hwnd,
			hwndTopmost,
			uintptr(newX),
			uintptr(newY),
			0,
			0,
			swpNoSize|swpNoActivate|swpNoZOrder,
		)
	}

	if changed || nowNs-a.lastRoamPushNs > 120_000_000 {
		a.lastRoamPushNs = nowNs
		a.pushChibiState()
	}
}

func (a *PetApp) onCursorTimerTick() {
	if a.dragActive || !a.webReady {
		return
	}
	pt, ok := getCursorPos()
	if !ok {
		return
	}
	winRect, ok := getWindowRect(a.hwnd)
	if !ok {
		return
	}

	dpi := getWindowDpiScale(a.hwnd)
	lx, ly, inside := ScreenToLocal(pt.X, pt.Y, winRect, dpi)
	if a.roam != nil {
		a.roam.UpdateCursor(pt.X, pt.Y)
	}

	// Always enforce pass-through when cursor is outside the pet window, in ghost mode, or in Fade-on-Hover mode
	if !inside || a.cfg.GhostMode || a.cfg.FadeOnHover {
		a.setClickThrough(true)
	}

	winWLog := float64(winRect.Width()) / dpi
	winHLog := float64(winRect.Height()) / dpi
	halfSq := winWLog
	if winHLog > halfSq {
		halfSq = winHLog
	}
	halfSq = halfSq*0.80 + 16 // Small hysteresis margin matching frontend square gaze zone
	dxSq := lx - winWLog*0.5
	if dxSq < 0 {
		dxSq = -dxSq
	}
	dySq := ly - winHLog*0.5
	if dySq < 0 {
		dySq = -dySq
	}
	inSquare := inside || (dxSq <= halfSq && dySq <= halfSq)

	// Skip redundant JS evals when cursor hasn't moved OR stays outside the active square tracking zone
	if !inSquare && !a.lastCursorInSq && inside == a.lastCursorInWin {
		return
	}
	if pt.X == a.lastSentCursorX && pt.Y == a.lastSentCursorY && inside == a.lastCursorInWin && inSquare == a.lastCursorInSq {
		return
	}
	a.lastSentCursorX = pt.X
	a.lastSentCursorY = pt.Y
	a.lastCursorInWin = inside
	a.lastCursorInSq = inSquare

	screenW, _, _ := procGetSystemMetrics.Call(smCxScreen)
	screenH, _, _ := procGetSystemMetrics.Call(smCyScreen)

	a.sendToWeb(map[string]any{
		"type": "cursor",
		"data": map[string]any{
			"gx":           float64(pt.X) / dpi,
			"gy":           float64(pt.Y) / dpi,
			"lx":           lx,
			"ly":           ly,
			"winW":         winWLog,
			"winH":         winHLog,
			"screenW":      float64(screenW) / dpi,
			"screenH":      float64(screenH) / dpi,
			"insideWindow": inside,
		},
	})
}

func (a *PetApp) beginNativeDrag() {
	pt, ok1 := getCursorPos()
	rect, ok2 := getWindowRect(a.hwnd)
	if !ok1 || !ok2 {
		return
	}
	a.dragActive = true
	a.dragStartCur = pt
	a.dragStartWin = rect
	a.dragSmoother.Reset(pt.X, pt.Y, time.Now().UnixNano())
	a.setClickThrough(false)
	if a.cfg.Mode == "chibi" && a.roam != nil {
		a.roam.BeginDrag()
		a.pushChibiState()
	}
	a.syncRoamTimer()

	a.sendToWeb(map[string]any{
		"type": "drag",
		"data": map[string]any{
			"active": true,
			"vx":     0,
			"vy":     0,
		},
	})

	// Run silky ~120Hz native drag updates while LMB is held
	_, _, _ = procSetTimer.Call(a.hwnd, timerDragID, 8, 0)
}

func (a *PetApp) onDragTimerTick() {
	if !a.dragActive {
		_, _, _ = procKillTimer.Call(a.hwnd, timerDragID)
		return
	}

	pt, ok := getCursorPos()
	if !ok {
		return
	}

	if !isLeftMouseDown() {
		a.endNativeDrag()
		return
	}

	targetX := a.dragStartWin.Left + (pt.X - a.dragStartCur.X)
	targetY := a.dragStartWin.Top + (pt.Y - a.dragStartCur.Y)
	_, _, _ = procSetWindowPos.Call(
		a.hwnd,
		hwndTopmost,
		uintptr(targetX),
		uintptr(targetY),
		0,
		0,
		swpNoSize|swpNoActivate|swpNoZOrder,
	)
	if a.chromium != nil {
		_ = a.chromium.NotifyParentWindowPositionChanged()
	}

	vx, vy := a.dragSmoother.Sample(pt.X, pt.Y, time.Now().UnixNano())
	a.sendToWeb(map[string]any{
		"type": "drag",
		"data": map[string]any{
			"active": true,
			"vx":     vx,
			"vy":     vy,
		},
	})
}

func (a *PetApp) endNativeDrag() {
	a.dragActive = false
	_, _, _ = procKillTimer.Call(a.hwnd, timerDragID)

	winRect, ok := getWindowRect(a.hwnd)
	snapped := false
	if ok {
		workArea, _, _ := getMonitorInfoForWindow(a.hwnd)
		if a.cfg.Mode == "chibi" && a.roam != nil {
			// Throw physics: let Chibi fall & bounce naturally with release velocity!
			a.roam.EndDrag(winRect.Left, winRect.Top, a.dragSmoother.vx, a.dragSmoother.vy, workArea, winRect.Width(), winRect.Height())
			a.lastWinX = winRect.Left
			a.lastWinY = winRect.Top
			a.cfg.X = winRect.Left
			a.cfg.Y = winRect.Top
			a.cfg.HasPosition = true
			_ = SaveConfig(a.configPath, a.cfg)
			a.syncRoamTimer()
			a.pushChibiState()
		} else {
			snapX, snapY, didSnap := SnapToWorkArea(
				winRect.Left,
				winRect.Top,
				winRect.Width(),
				winRect.Height(),
				workArea,
				TaskbarSnapPx,
			)
			snapped = didSnap
			if snapX != winRect.Left || snapY != winRect.Top {
				_, _, _ = procSetWindowPos.Call(
					a.hwnd,
					hwndTopmost,
					uintptr(snapX),
					uintptr(snapY),
					0,
					0,
					swpNoSize|swpNoActivate|swpNoZOrder,
				)
			}
			a.cfg.X = snapX
			a.cfg.Y = snapY
			a.cfg.HasPosition = true
			_ = SaveConfig(a.configPath, a.cfg)
		}
	}

	a.sendToWeb(map[string]any{
		"type": "drag",
		"data": map[string]any{
			"active":  false,
			"vx":      0,
			"vy":      0,
			"snapped": snapped,
		},
	})
}

func (a *PetApp) onFullscreenTimerTick() {
	fg, _, _ := procGetForegroundWindow.Call()
	isFull := false
	fgExe := ""

	if fg != 0 && fg != a.hwnd {
		fgExe = getWindowProcessExeName(fg)
		cls := getWindowClassName(fg)
		// Exclude Windows desktop shell / taskbar windows
		if cls != "Progman" && cls != "WorkerW" && cls != "Shell_TrayWnd" && cls != "Shell_SecondaryTrayWnd" {
			if fgRect, ok := getWindowRect(fg); ok {
				_, monRect, monOk := getMonitorInfoForWindow(fg)
				if monOk && IsRectCoveringMonitor(fgRect, monRect) {
					isFull = true
				}
			}
		}
	}

	if isFull != a.lastFullscreen {
		a.lastFullscreen = isFull
		if isFull && a.cfg.AutoHideFullscreen {
			a.setClickThrough(true)
		}
		a.sendToWeb(map[string]any{
			"type":     "fullscreen",
			"active":   isFull,
			"autoHide": a.cfg.AutoHideFullscreen,
		})
	}

	now := time.Now()
	if a.sceneGuard != nil {
		idleMs := getUserIdleMilliseconds()
		sceneSnap, ev, earnedMin := a.sceneGuard.Tick(now, fgExe, isFull, idleMs, a.cfg.BreakReminderMin)
		if a.hub != nil {
			a.hub.UpdateScene(sceneSnap)
		}
		a.sendToWeb(map[string]any{"type": "sceneState", "data": sceneSnap})
		if earnedMin && a.diary != nil {
			dSnap := a.diary.RecordFocusMinute(now)
			a.sendToWeb(map[string]any{"type": "diaryState", "data": dSnap})
		}
		if ev != nil {
			a.sendToWeb(map[string]any{"type": "sceneEvent", "data": ev})
		}
	}

	// Optional time-of-day wardrobe auto-switch (checked once per minute)
	if a.cfg.AutoOutfitByTime && a.cfg.Mode == "vrm" && now.Sub(a.lastOutfitChk) >= 30*time.Second {
		a.lastOutfitChk = now
		vrmDir := filepath.Join(filepath.Dir(a.server.modelsDir), "vrm")
		assetsRoot := filepath.Dir(a.server.modelsDir)
		catalog := ListVrmCatalog(vrmDir, assetsRoot)
		slot, targetFile, reason := RecommendTimeSlotOutfit(now, catalog)
		if slot != "" && slot != a.lastOutfitSlot && targetFile != "" {
			a.lastOutfitSlot = slot
			if !strings.EqualFold(a.cfg.VrmFile, targetFile) {
				a.cfg.VrmFile = targetFile
				_ = SaveConfig(a.configPath, a.cfg)
				if a.hub != nil {
					a.hub.UpdatePetConfig(a.cfg, a.server.URL())
				}
				if a.diary != nil {
					a.diary.RecordOutfitChange(friendlyVrmMenuLabel(targetFile), reason, now)
				}
				a.sendToWeb(map[string]any{"type": "setVrmFile", "file": targetFile, "reason": reason})
			}
		}
	}
}

func (a *PetApp) onCompanionTimerTick() {
	if a.hub == nil || !a.webReady {
		return
	}
	snap, changed, doneTitle := a.hub.PollAgyState(time.Now(), false)
	if changed {
		a.sendToWeb(map[string]any{"type": "agyState", "data": snap})
		if doneTitle != "" && a.diary != nil {
			a.sendToWeb(map[string]any{"type": "diaryState", "data": a.diary.Snapshot()})
		}
	}
}

func (a *PetApp) enqueueRemoteCommand(cmd RemoteCommand) error {
	a.remoteMu.Lock()
	a.remoteQueue = append(a.remoteQueue, cmd)
	a.remoteMu.Unlock()
	if a.hwnd != 0 {
		_, _, _ = procPostMessageW.Call(a.hwnd, wmAppRemoteCmd, 0, 0)
	}
	return nil
}

func (a *PetApp) drainRemoteCommands() {
	a.remoteMu.Lock()
	items := a.remoteQueue
	a.remoteQueue = nil
	a.remoteMu.Unlock()

	for _, cmd := range items {
		switch cmd.Action {
		case "vrma":
			if cmd.Value != "" {
				if a.cfg.Mode != "vrm" {
					a.switchMode("vrm")
				}
				a.sendToWeb(map[string]any{"type": "vrmMotion", "file": filepath.Base(cmd.Value)})
			}
		case "vrm":
			clean := filepath.Base(cmd.Value)
			if clean != "" && clean != "." && clean != ".." {
				a.cfg.VrmFile = clean
				if a.cfg.Mode != "vrm" {
					a.switchMode("vrm")
				} else {
					_ = SaveConfig(a.configPath, a.cfg)
				}
				if a.hub != nil {
					a.hub.UpdatePetConfig(a.cfg, a.server.URL())
				}
				a.sendToWeb(map[string]any{"type": "setVrmFile", "file": clean})
			}
		case "mode":
			if cmd.Value == "vrm" || cmd.Value == "chibi" || cmd.Value == "live2d" {
				a.switchMode(cmd.Value)
			}
		case "framing":
			if cmd.Value == "bust" || cmd.Value == "full" {
				a.cfg.Framing = cmd.Value
				_ = SaveConfig(a.configPath, a.cfg)
				if a.hub != nil {
					a.hub.UpdatePetConfig(a.cfg, a.server.URL())
				}
				a.sendToWeb(map[string]any{"type": "setFraming", "framing": cmd.Value})
			}
		case "fade":
			a.toggleFadeOnHover()
		case "chime":
			a.cfg.ChimeEnabled = !a.cfg.ChimeEnabled
			_ = SaveConfig(a.configPath, a.cfg)
			a.pushConfigToWeb()
		case "autoOutfit":
			a.cfg.AutoOutfitByTime = !a.cfg.AutoOutfitByTime
			a.lastOutfitSlot = ""
			a.lastOutfitChk = time.Time{}
			_ = SaveConfig(a.configPath, a.cfg)
			a.pushConfigToWeb()
		case "say":
			tag := strings.TrimSpace(cmd.Tag)
			if tag == "" {
				tag = "手机传话"
			}
			msg := strings.TrimSpace(cmd.Value)
			if msg != "" {
				a.sendToWeb(map[string]any{"type": "say", "tag": tag, "text": msg})
			}
		}
	}
}

func (a *PetApp) applyScaleAndResize() {
	dpi := getWindowDpiScale(a.hwnd)
	newW, newH := WindowSizeForMode(a.cfg.Mode, a.cfg.Scale, dpi)
	rect, ok := getWindowRect(a.hwnd)
	workArea, _, _ := getMonitorInfoForWindow(a.hwnd)

	var x, y int32
	if ok {
		// Anchor bottom-center so Shiori stays grounded on the taskbar when scaling!
		bottomCenterX := rect.Left + rect.Width()/2
		bottomY := rect.Bottom
		x = bottomCenterX - newW/2
		y = bottomY - newH
		x, y, _ = SnapToWorkArea(x, y, newW, newH, workArea, TaskbarSnapPx)
	} else {
		x, y = DefaultTaskbarDockPosition(workArea, newW, newH)
	}

	_, _, _ = procSetWindowPos.Call(
		a.hwnd,
		hwndTopmost,
		uintptr(x),
		uintptr(y),
		uintptr(newW),
		uintptr(newH),
		swpNoActivate,
	)
	if a.chromium != nil {
		a.chromium.Resize()
	}
	if a.roam != nil {
		a.roam.SetPosition(x, y, workArea, newH)
	}
	a.lastWinX = x
	a.lastWinY = y
	a.cfg.X = x
	a.cfg.Y = y
	a.cfg.HasPosition = true
	_ = SaveConfig(a.configPath, a.cfg)
}

func (a *PetApp) resetToTaskbarCorner() {
	dpi := getWindowDpiScale(a.hwnd)
	winW, winH := WindowSizeForMode(a.cfg.Mode, a.cfg.Scale, dpi)
	workArea := getPrimaryWorkArea()
	x, y := DefaultTaskbarDockPosition(workArea, winW, winH)

	_, _, _ = procSetWindowPos.Call(
		a.hwnd,
		hwndTopmost,
		uintptr(x),
		uintptr(y),
		uintptr(winW),
		uintptr(winH),
		swpNoActivate,
	)
	if a.roam != nil {
		a.roam.SetPosition(x, y, workArea, winH)
		a.roam.SetQuietRest(workArea, winW, winH)
	}
	a.lastWinX = x
	a.lastWinY = y
	a.cfg.X = x
	a.cfg.Y = y
	a.cfg.HasPosition = true
	_ = SaveConfig(a.configPath, a.cfg)
	a.sendToWeb(map[string]any{"type": "resetPosition"})
}

func (a *PetApp) openContextMenu() {
	if a.tray == nil {
		return
	}
	vrmDir := filepath.Join(filepath.Dir(a.server.modelsDir), "vrm")
	animDir := filepath.Join(vrmDir, "animations")
	assetsRoot := filepath.Dir(a.server.modelsDir)
	vrmList := ListVrmCatalog(vrmDir, assetsRoot)
	vrmaList := ListVrmaCatalog(animDir)
	wsHookOn := false
	globalHookOn := false
	if a.hub != nil {
		snap := a.hub.Snapshot()
		wsHookOn = snap.Agy.WorkspaceHookInstalled
		globalHookOn = snap.Agy.GlobalHookInstalled
	}

	cmd := a.tray.ShowContextMenu(a.cfg, a.pomodoroActive, vrmList, vrmaList, wsHookOn, globalHookOn)
	if cmd == 0 {
		return
	}

	if cmd >= cmdVrmBase && int(cmd-cmdVrmBase) < len(vrmList) {
		chosen := vrmList[int(cmd-cmdVrmBase)]
		a.cfg.VrmFile = chosen.Name
		if a.cfg.Mode != "vrm" {
			a.switchMode("vrm")
		} else {
			_ = SaveConfig(a.configPath, a.cfg)
		}
		if a.hub != nil {
			a.hub.UpdatePetConfig(a.cfg, a.server.URL())
		}
		if a.diary != nil {
			a.diary.RecordOutfitChange(friendlyVrmMenuLabel(chosen.Name), "手动换装", time.Now())
		}
		a.sendToWeb(map[string]any{"type": "setVrmFile", "file": chosen.Name})
		return
	}

	if cmd >= cmdVrmaBase && int(cmd-cmdVrmaBase) < len(vrmaList) {
		chosen := vrmaList[int(cmd-cmdVrmaBase)]
		if a.cfg.Mode != "vrm" {
			a.switchMode("vrm")
		}
		a.sendToWeb(map[string]any{"type": "vrmMotion", "file": chosen.Name})
		return
	}

	switch cmd {
	case cmdModeVRM:
		a.switchMode("vrm")

	case cmdModeLive2D:
		a.switchMode("live2d")

	case cmdModeChibi:
		a.switchMode("chibi")

	case cmdOpenVrmDir:
		vrmDir := filepath.Join(filepath.Dir(a.server.modelsDir), "vrm")
		_ = os.MkdirAll(vrmDir, 0o755)
		openURLInBrowser(vrmDir)

	case cmdOpenVrmaDir:
		animDir := filepath.Join(filepath.Dir(a.server.modelsDir), "vrm", "animations")
		_ = os.MkdirAll(animDir, 0o755)
		openURLInBrowser(animDir)

	case cmdToggleRoam:
		a.cfg.RoamEnabled = !a.cfg.RoamEnabled
		_ = SaveConfig(a.configPath, a.cfg)
		a.syncRoamTimer()
		a.pushConfigToWeb()

	case cmdFormMaiden:
		a.cfg.Form = "maiden"
		_ = SaveConfig(a.configPath, a.cfg)
		a.sendToWeb(map[string]any{"type": "setForm", "form": "maiden"})

	case cmdFormPetite:
		a.cfg.Form = "petite"
		_ = SaveConfig(a.configPath, a.cfg)
		a.sendToWeb(map[string]any{"type": "setForm", "form": "petite"})

	case cmdFrameBust:
		a.cfg.Framing = "bust"
		_ = SaveConfig(a.configPath, a.cfg)
		a.sendToWeb(map[string]any{"type": "setFraming", "framing": "bust"})

	case cmdFrameFull:
		a.cfg.Framing = "full"
		_ = SaveConfig(a.configPath, a.cfg)
		a.sendToWeb(map[string]any{"type": "setFraming", "framing": "full"})

	case cmdScale65:
		a.cfg.Scale = 0.65
		a.applyScaleAndResize()
	case cmdScale85:
		a.cfg.Scale = 0.85
		a.applyScaleAndResize()
	case cmdScale100:
		a.cfg.Scale = 1.0
		a.applyScaleAndResize()
	case cmdScale125:
		a.cfg.Scale = 1.25
		a.applyScaleAndResize()
	case cmdScale150:
		a.cfg.Scale = 1.5
		a.applyScaleAndResize()

	case cmdToggleFade:
		a.toggleFadeOnHover()

	case cmdChristmas:
		a.cfg.ChristmasMode = !a.cfg.ChristmasMode
		_ = SaveConfig(a.configPath, a.cfg)
		a.sendToWeb(map[string]any{"type": "setChristmas", "enabled": a.cfg.ChristmasMode})

	case cmdPomodoroStart:
		a.pomodoroActive = true
		a.sendToWeb(map[string]any{"type": "pomodoro", "action": "start", "minutes": 25})

	case cmdPomodoroStop:
		a.pomodoroActive = false
		a.sendToWeb(map[string]any{"type": "pomodoro", "action": "stop"})

	case cmdToggleLock:
		a.cfg.Locked = !a.cfg.Locked
		_ = SaveConfig(a.configPath, a.cfg)
		a.pushConfigToWeb()

	case cmdToggleGhost:
		a.cfg.GhostMode = !a.cfg.GhostMode
		_ = SaveConfig(a.configPath, a.cfg)
		if a.cfg.GhostMode {
			a.setClickThrough(true)
		}
		a.pushConfigToWeb()

	case cmdOpenStudio:
		openURLInBrowser(a.server.StudioURL(a.cfg.Form, a.cfg.Framing))

	case cmdAgyInstallWs:
		if a.hub != nil {
			if err := a.hub.InstallWorkspaceHook(); err == nil {
				snap, _, _ := a.hub.PollAgyState(time.Now(), true)
				a.sendToWeb(map[string]any{"type": "agyState", "data": snap})
				a.sendToWeb(map[string]any{"type": "say", "tag": "Antigravity", "text": "已绑定 E:\\Gemini 工作区 Hook，实时任务联动就绪！"})
			}
		}

	case cmdAgyInstallGlobal:
		if a.hub != nil {
			snap := a.hub.Snapshot()
			if snap.Agy.GlobalHookInstalled {
				_ = a.hub.UninstallGlobalHook()
				s2, _, _ := a.hub.PollAgyState(time.Now(), true)
				a.sendToWeb(map[string]any{"type": "agyState", "data": s2})
				a.sendToWeb(map[string]any{"type": "say", "tag": "Antigravity", "text": "已移除全局 Antigravity Hook（工作区 Hook 仍保留）"})
			} else if err := a.hub.InstallGlobalHook(); err == nil {
				s2, _, _ := a.hub.PollAgyState(time.Now(), true)
				a.sendToWeb(map[string]any{"type": "agyState", "data": s2})
				a.sendToWeb(map[string]any{"type": "say", "tag": "Antigravity", "text": "已安装全局 Hook！以后所有项目的 Antigravity 任务我都能实时陪跑啦～"})
			}
		}

	case cmdAgySimThink:
		if a.hub != nil {
			if snap, err := a.hub.SimulateAgyEvent("thinking"); err == nil {
				a.sendToWeb(map[string]any{"type": "agyState", "data": snap})
			}
		}

	case cmdAgySimDone:
		if a.hub != nil {
			if snap, err := a.hub.SimulateAgyEvent("done"); err == nil {
				a.sendToWeb(map[string]any{"type": "agyState", "data": snap})
				if a.diary != nil {
					a.sendToWeb(map[string]any{"type": "diaryState", "data": a.diary.Snapshot()})
				}
			}
		}

	case cmdAgySimError:
		if a.hub != nil {
			if snap, err := a.hub.SimulateAgyEvent("error"); err == nil {
				a.sendToWeb(map[string]any{"type": "agyState", "data": snap})
			}
		}

	case cmdToggleLan:
		a.cfg.LanEnabled = !a.cfg.LanEnabled
		_ = SaveConfig(a.configPath, a.cfg)
		if a.hub != nil {
			if err := a.hub.SyncLanServer(a.cfg.LanEnabled, a.cfg.LanPort); err != nil {
				a.cfg.LanEnabled = false
				_ = SaveConfig(a.configPath, a.cfg)
				a.sendToWeb(map[string]any{"type": "say", "tag": "局域网看板", "text": "开启局域网端口失败：" + err.Error()})
			} else {
				a.hub.UpdatePetConfig(a.cfg, a.server.URL())
				if a.cfg.LanEnabled {
					openURLInBrowser(a.server.PairURL())
					a.sendToWeb(map[string]any{"type": "say", "tag": "手机看板", "text": "局域网进度看板已开启，扫码即可在手机实时看进度！"})
				} else {
					a.sendToWeb(map[string]any{"type": "say", "tag": "手机看板", "text": "已关闭局域网端口，仅本机访问。"})
				}
			}
		}
		a.pushConfigToWeb()

	case cmdOpenPair:
		openURLInBrowser(a.server.PairURL())

	case cmdRotateLanPin:
		a.cfg.LanToken = GeneratePinToken()
		_ = SaveConfig(a.configPath, a.cfg)
		if a.hub != nil {
			a.hub.UpdatePetConfig(a.cfg, a.server.URL())
		}
		a.sendToWeb(map[string]any{"type": "say", "tag": "安全口令", "text": "已刷新局域网口令 PIN：" + a.cfg.LanToken})

	case cmdToggleAutoHide:
		a.cfg.AutoHideFullscreen = !a.cfg.AutoHideFullscreen
		_ = SaveConfig(a.configPath, a.cfg)
		a.pushConfigToWeb()

	case cmdToggleBreak:
		if a.cfg.BreakReminderMin > 0 {
			a.cfg.BreakReminderMin = 0
		} else {
			a.cfg.BreakReminderMin = 45
		}
		_ = SaveConfig(a.configPath, a.cfg)
		a.pushConfigToWeb()

	case cmdToggleChime:
		a.cfg.ChimeEnabled = !a.cfg.ChimeEnabled
		_ = SaveConfig(a.configPath, a.cfg)
		a.pushConfigToWeb()

	case cmdToggleAutoOutfit:
		a.cfg.AutoOutfitByTime = !a.cfg.AutoOutfitByTime
		a.lastOutfitSlot = ""
		a.lastOutfitChk = time.Time{}
		_ = SaveConfig(a.configPath, a.cfg)
		a.pushConfigToWeb()
		a.sendToWeb(map[string]any{
			"type": "say",
			"tag":  "时光换装",
			"text": func() string {
				if a.cfg.AutoOutfitByTime {
					return "已开启早/午/晚/深夜自动换装～"
				}
				return "已切回手动换装模式"
			}(),
		})

	case cmdActionHeart:
		a.sendToWeb(map[string]any{"type": "vrmAction", "id": "heart"})
	case cmdActionWave:
		a.sendToWeb(map[string]any{"type": "vrmAction", "id": "wave"})
	case cmdActionWink:
		a.sendToWeb(map[string]any{"type": "vrmAction", "id": "wink"})
	case cmdActionSpin:
		a.sendToWeb(map[string]any{"type": "vrmAction", "id": "spin"})
	case cmdActionCheer:
		a.sendToWeb(map[string]any{"type": "vrmAction", "id": "cheer"})
	case cmdActionShy:
		a.sendToWeb(map[string]any{"type": "vrmAction", "id": "shy"})
	case cmdActionStretch:
		a.sendToWeb(map[string]any{"type": "vrmAction", "id": "stretch"})

	case cmdResetPos:
		a.resetToTaskbarCorner()

	case cmdExit:
		_, _, _ = procDestroyWindow.Call(a.hwnd)
	}
}
