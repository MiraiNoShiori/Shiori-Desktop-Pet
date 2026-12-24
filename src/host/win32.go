package main

import (
	"os"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	modUser32   = windows.NewLazySystemDLL("user32.dll")
	modKernel32 = windows.NewLazySystemDLL("kernel32.dll")
	modDwmapi   = windows.NewLazySystemDLL("dwmapi.dll")
	modShell32  = windows.NewLazySystemDLL("shell32.dll")
	modOle32    = windows.NewLazySystemDLL("ole32.dll")

	procSetProcessDpiAwarenessContext = modUser32.NewProc("SetProcessDpiAwarenessContext")
	procGetDpiForWindow               = modUser32.NewProc("GetDpiForWindow")
	procRegisterClassExW              = modUser32.NewProc("RegisterClassExW")
	procCreateWindowExW               = modUser32.NewProc("CreateWindowExW")
	procDefWindowProcW                = modUser32.NewProc("DefWindowProcW")
	procDestroyWindow                 = modUser32.NewProc("DestroyWindow")
	procGetMessageW                   = modUser32.NewProc("GetMessageW")
	procTranslateMessage              = modUser32.NewProc("TranslateMessage")
	procDispatchMessageW              = modUser32.NewProc("DispatchMessageW")
	procPostQuitMessage               = modUser32.NewProc("PostQuitMessage")
	procShowWindow                    = modUser32.NewProc("ShowWindow")
	procUpdateWindow                  = modUser32.NewProc("UpdateWindow")
	procSetWindowPos                  = modUser32.NewProc("SetWindowPos")
	procGetWindowRect                 = modUser32.NewProc("GetWindowRect")
	procGetWindowLongPtrW             = modUser32.NewProc("GetWindowLongPtrW")
	procSetWindowLongPtrW             = modUser32.NewProc("SetWindowLongPtrW")
	procSetLayeredWindowAttributes    = modUser32.NewProc("SetLayeredWindowAttributes")
	procSetTimer                      = modUser32.NewProc("SetTimer")
	procKillTimer                     = modUser32.NewProc("KillTimer")
	procGetCursorPos                  = modUser32.NewProc("GetCursorPos")
	procGetAsyncKeyState              = modUser32.NewProc("GetAsyncKeyState")
	procGetForegroundWindow           = modUser32.NewProc("GetForegroundWindow")
	procGetClassNameW                 = modUser32.NewProc("GetClassNameW")
	procMonitorFromWindow             = modUser32.NewProc("MonitorFromWindow")
	procMonitorFromPoint              = modUser32.NewProc("MonitorFromPoint")
	procGetMonitorInfoW               = modUser32.NewProc("GetMonitorInfoW")
	procSystemParametersInfoW         = modUser32.NewProc("SystemParametersInfoW")
	procGetSystemMetrics              = modUser32.NewProc("GetSystemMetrics")
	procCreatePopupMenu               = modUser32.NewProc("CreatePopupMenu")
	procAppendMenuW                   = modUser32.NewProc("AppendMenuW")
	procTrackPopupMenu                = modUser32.NewProc("TrackPopupMenu")
	procDestroyMenu                   = modUser32.NewProc("DestroyMenu")
	procSetForegroundWindow           = modUser32.NewProc("SetForegroundWindow")
	procPostMessageW                  = modUser32.NewProc("PostMessageW")
	procCreateIconFromResourceEx      = modUser32.NewProc("CreateIconFromResourceEx")
	procDestroyIcon                   = modUser32.NewProc("DestroyIcon")
	procLoadCursorW                   = modUser32.NewProc("LoadCursorW")
	procRegisterHotKey                = modUser32.NewProc("RegisterHotKey")
	procUnregisterHotKey              = modUser32.NewProc("UnregisterHotKey")
	procGetWindowThreadProcessId      = modUser32.NewProc("GetWindowThreadProcessId")
	procGetLastInputInfo              = modUser32.NewProc("GetLastInputInfo")

	procGetModuleHandleW           = modKernel32.NewProc("GetModuleHandleW")
	procAttachConsole              = modKernel32.NewProc("AttachConsole")
	procOpenProcess                = modKernel32.NewProc("OpenProcess")
	procQueryFullProcessImageNameW = modKernel32.NewProc("QueryFullProcessImageNameW")
	procCloseHandle                = modKernel32.NewProc("CloseHandle")
	procGetTickCount64             = modKernel32.NewProc("GetTickCount64")

	procDwmExtendFrameIntoClientArea = modDwmapi.NewProc("DwmExtendFrameIntoClientArea")
	procDwmSetWindowAttribute        = modDwmapi.NewProc("DwmSetWindowAttribute")

	procShellNotifyIconW = modShell32.NewProc("Shell_NotifyIconW")
	procShellExecuteW    = modShell32.NewProc("ShellExecuteW")

	procCoInitializeEx = modOle32.NewProc("CoInitializeEx")
)

const (
	wsPopup   = 0x80000000
	wsVisible = 0x10000000

	wsExTopmost     = 0x00000008
	wsExTransparent = 0x00000020
	wsExToolWindow  = 0x00000080
	wsExLayered     = 0x00080000

	gwlExStyle = ^uintptr(19) // -20 in uintptr

	lwaAlpha = 0x00000002

	swShowNoActivate = 4
	swShow           = 5

	hwndTopmost    = ^uintptr(0) // -1
	swpNoSize      = 0x0001
	swpNoMove      = 0x0002
	swpNoZOrder    = 0x0004
	swpNoActivate  = 0x0010
	swpFrameChange = 0x0020

	wmDestroy      = 0x0002
	wmSize         = 0x0005
	wmEraseBkgnd   = 0x0014
	wmCommand      = 0x0111
	wmTimer        = 0x0113
	wmLButtonUp    = 0x0202
	wmRButtonUp    = 0x0205
	wmDpiChanged   = 0x02E0
	wmHotkey       = 0x0312
	wmAppTray      = 0x8000 + 1
	wmAppShowMenu  = 0x8000 + 2
	wmAppRemoteCmd = 0x8000 + 3

	processQueryLimitedInformation = 0x1000

	modAlt      = 0x0001
	modShift    = 0x0004
	modNoRepeat = 0x4000
	vkKeyI      = 0x49

	vkLButton = 0x01

	spiGetWorkArea       = 0x0030
	smCxScreen           = 0
	smCyScreen           = 1
	monitorDefaultToNear = 2

	dwmwaWindowCornerPreference = 33
	dwmwcpDoNotRound            = 1

	nimAdd    = 0x00000000
	nimModify = 0x00000001
	nimDelete = 0x00000002

	nifMessage = 0x00000001
	nifIcon    = 0x00000002
	nifTip     = 0x00000004

	mfString    = 0x00000000
	mfChecked   = 0x00000008
	mfPopup     = 0x00000010
	mfSeparator = 0x00000800

	tpmRightButton = 0x0002
	tpmBottomAlign = 0x0020
	tpmReturnCmd   = 0x0100

	idcArrow = 32512

	coinitApartmentThreaded = 0x2
)

type point struct {
	X int32
	Y int32
}

type winMsg struct {
	Hwnd    uintptr
	Message uint32
	WParam  uintptr
	LParam  uintptr
	Time    uint32
	Pt      point
}

type wndClassExW struct {
	CbSize        uint32
	Style         uint32
	LpfnWndProc   uintptr
	CbClsExtra    int32
	CbWndExtra    int32
	HInstance     uintptr
	HIcon         uintptr
	HCursor       uintptr
	HbrBackground uintptr
	LpszMenuName  *uint16
	LpszClassName *uint16
	HIconSm       uintptr
}

type margins struct {
	CxLeftWidth    int32
	CxRightWidth   int32
	CyTopHeight    int32
	CyBottomHeight int32
}

type monitorInfo struct {
	CbSize    uint32
	RcMonitor Rect
	RcWork    Rect
	DwFlags   uint32
}

type notifyIconDataW struct {
	CbSize           uint32
	HWnd             uintptr
	UID              uint32
	UFlags           uint32
	UCallbackMessage uint32
	HIcon            uintptr
	SzTip            [128]uint16
	DwState          uint32
	DwStateMask      uint32
	SzInfo           [256]uint16
	UVersion         uint32
	SzInfoTitle      [64]uint16
	DwInfoFlags      uint32
	GuidItem         windows.GUID
	HBalloonIcon     uintptr
}

func utf16Ptr(s string) *uint16 {
	p, _ := syscall.UTF16PtrFromString(s)
	return p
}

func enablePerMonitorDpiAwareness() {
	// DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = (DPI_AWARENESS_CONTEXT)-4
	const perMonitorAwareV2 = ^uintptr(3)
	if procSetProcessDpiAwarenessContext.Find() == nil {
		_, _, _ = procSetProcessDpiAwarenessContext.Call(perMonitorAwareV2)
	}
}

func getWindowDpiScale(hwnd uintptr) float64 {
	if procGetDpiForWindow.Find() == nil && hwnd != 0 {
		dpi, _, _ := procGetDpiForWindow.Call(hwnd)
		if dpi >= 96 {
			return float64(dpi) / 96.0
		}
	}
	return 1.0
}

func getPrimaryWorkArea() Rect {
	var r Rect
	ret, _, _ := procSystemParametersInfoW.Call(
		spiGetWorkArea,
		0,
		uintptr(unsafe.Pointer(&r)),
		0,
	)
	if ret == 0 || r.Width() <= 0 || r.Height() <= 0 {
		w, _, _ := procGetSystemMetrics.Call(smCxScreen)
		h, _, _ := procGetSystemMetrics.Call(smCyScreen)
		return Rect{Left: 0, Top: 0, Right: int32(w), Bottom: int32(h)}
	}
	return r
}

func getMonitorInfoForWindow(hwnd uintptr) (workArea, monitorArea Rect, ok bool) {
	hMon, _, _ := procMonitorFromWindow.Call(hwnd, monitorDefaultToNear)
	if hMon == 0 {
		wa := getPrimaryWorkArea()
		return wa, wa, false
	}
	var mi monitorInfo
	mi.CbSize = uint32(unsafe.Sizeof(mi))
	ret, _, _ := procGetMonitorInfoW.Call(hMon, uintptr(unsafe.Pointer(&mi)))
	if ret == 0 {
		wa := getPrimaryWorkArea()
		return wa, wa, false
	}
	return mi.RcWork, mi.RcMonitor, true
}

func getWindowRect(hwnd uintptr) (Rect, bool) {
	var r Rect
	ret, _, _ := procGetWindowRect.Call(hwnd, uintptr(unsafe.Pointer(&r)))
	return r, ret != 0
}

func getCursorPos() (point, bool) {
	var pt point
	ret, _, _ := procGetCursorPos.Call(uintptr(unsafe.Pointer(&pt)))
	return pt, ret != 0
}

func isLeftMouseDown() bool {
	state, _, _ := procGetAsyncKeyState.Call(vkLButton)
	return (state & 0x8000) != 0
}

func getWindowClassName(hwnd uintptr) string {
	var buf [128]uint16
	n, _, _ := procGetClassNameW.Call(hwnd, uintptr(unsafe.Pointer(&buf[0])), uintptr(len(buf)))
	if n == 0 {
		return ""
	}
	return windows.UTF16ToString(buf[:n])
}

type lastInputInfo struct {
	CbSize uint32
	DwTime uint32
}

func getWindowProcessExeName(hwnd uintptr) string {
	if hwnd == 0 {
		return ""
	}
	var pid uint32
	_, _, _ = procGetWindowThreadProcessId.Call(hwnd, uintptr(unsafe.Pointer(&pid)))
	if pid == 0 {
		return ""
	}
	hProc, _, _ := procOpenProcess.Call(processQueryLimitedInformation, 0, uintptr(pid))
	if hProc == 0 {
		return ""
	}
	defer procCloseHandle.Call(hProc)

	var buf [512]uint16
	size := uint32(len(buf))
	ret, _, _ := procQueryFullProcessImageNameW.Call(hProc, 0, uintptr(unsafe.Pointer(&buf[0])), uintptr(unsafe.Pointer(&size)))
	if ret == 0 || size == 0 {
		return ""
	}
	return windows.UTF16ToString(buf[:size])
}

func getUserIdleMilliseconds() uint32 {
	var info lastInputInfo
	info.CbSize = uint32(unsafe.Sizeof(info))
	ret, _, _ := procGetLastInputInfo.Call(uintptr(unsafe.Pointer(&info)))
	if ret == 0 {
		return 0
	}
	tick64, _, _ := procGetTickCount64.Call()
	now32 := uint32(tick64)
	return now32 - info.DwTime
}

func enableTransparentGlassFrame(hwnd uintptr) {
	// Ensure layered window is visible at full alpha so WebView2's DirectComposition swapchain controls per-pixel alpha
	_, _, _ = procSetLayeredWindowAttributes.Call(hwnd, 0, 255, lwaAlpha)

	// Extend DWM glass frame across the entire client area (zero border, zero shadow, per-pixel alpha)
	m := margins{CxLeftWidth: -1, CxRightWidth: -1, CyTopHeight: -1, CyBottomHeight: -1}
	_, _, _ = procDwmExtendFrameIntoClientArea.Call(hwnd, uintptr(unsafe.Pointer(&m)))

	// Prevent Windows 11 from adding rounded corners or subtle drop shadows to the popup
	pref := uint32(dwmwcpDoNotRound)
	_, _, _ = procDwmSetWindowAttribute.Call(
		hwnd,
		dwmwaWindowCornerPreference,
		uintptr(unsafe.Pointer(&pref)),
		unsafe.Sizeof(pref),
	)
}

func openURLInBrowser(rawURL string) {
	_, _, _ = procShellExecuteW.Call(
		0,
		uintptr(unsafe.Pointer(utf16Ptr("open"))),
		uintptr(unsafe.Pointer(utf16Ptr(rawURL))),
		0,
		0,
		swShow,
	)
}

func attachParentConsole() {
	const attachParentProcess = ^uintptr(0) // (DWORD)-1
	r, _, _ := procAttachConsole.Call(attachParentProcess)
	if r == 0 {
		return
	}
	if out, err := os.OpenFile("CONOUT$", os.O_WRONLY, 0); err == nil {
		os.Stdout = out
		os.Stderr = out
	}
}
