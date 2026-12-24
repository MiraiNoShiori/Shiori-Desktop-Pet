package main

import (
	"math"
)

type Rect struct {
	Left   int32
	Top    int32
	Right  int32
	Bottom int32
}

func (r Rect) Width() int32  { return r.Right - r.Left }
func (r Rect) Height() int32 { return r.Bottom - r.Top }

const (
	// High-definition AIRI 3D VRM default footprint (crisp on 2K/4K displays at 100%)
	VrmWindowWidth    = 300
	VrmWindowHeight   = 400
	// Compact 2D Live2D footprint
	BaseWindowWidth   = 230
	BaseWindowHeight  = 310
	// Compact chibi full-screen roaming sprite window
	ChibiWindowWidth  = 152
	ChibiWindowHeight = 176
	TaskbarSnapPx     = 48
)

// WindowSizeForMode returns physical pixel dimensions for "vrm", "live2d", or "chibi" mode.
func WindowSizeForMode(mode string, scale float64, dpiScale float64) (int32, int32) {
	if scale < 0.5 {
		scale = 0.5
	} else if scale > 2.0 {
		scale = 2.0
	}
	if dpiScale <= 0 {
		dpiScale = 1.0
	}
	baseW := float64(BaseWindowWidth)
	baseH := float64(BaseWindowHeight)
	if mode == "vrm" {
		baseW = float64(VrmWindowWidth)
		baseH = float64(VrmWindowHeight)
	} else if mode == "chibi" {
		baseW = float64(ChibiWindowWidth)
		baseH = float64(ChibiWindowHeight)
	}
	w := int32(math.Round(baseW * scale * dpiScale))
	h := int32(math.Round(baseH * scale * dpiScale))
	return w, h
}

// WindowSizeForScale returns physical pixel dimensions for default Live2D mode.
func WindowSizeForScale(scale float64, dpiScale float64) (int32, int32) {
	return WindowSizeForMode("live2d", scale, dpiScale)
}

// DefaultTaskbarDockPosition places Shiori neatly in the bottom-right corner above the taskbar.
func DefaultTaskbarDockPosition(workArea Rect, winW, winH int32) (int32, int32) {
	marginRight := int32(18)
	x := workArea.Right - winW - marginRight
	y := workArea.Bottom - winH
	if x < workArea.Left {
		x = workArea.Left
	}
	if y < workArea.Top {
		y = workArea.Top
	}
	return x, y
}

// SnapToWorkArea clamps window coordinates inside the visible monitor work area and
// gently snaps the bottom edge onto the Windows taskbar when released nearby.
func SnapToWorkArea(x, y, winW, winH int32, workArea Rect, snapThreshold int32) (int32, int32, bool) {
	outX := x
	outY := y
	snapped := false

	// Keep window horizontally reachable inside work area
	minX := workArea.Left - winW/4
	maxX := workArea.Right - (winW*3)/4
	if workArea.Width() >= winW {
		minX = workArea.Left
		maxX = workArea.Right - winW
	}
	if outX < minX {
		outX = minX
	} else if outX > maxX {
		outX = maxX
	}

	if outY < workArea.Top {
		outY = workArea.Top
	}

	bottomEdge := outY + winH
	distToTaskbar := workArea.Bottom - bottomEdge
	if distToTaskbar <= snapThreshold {
		outY = workArea.Bottom - winH
		snapped = true
	}

	return outX, outY, snapped
}

// ScreenToLocal converts global Win32 physical screen coordinates to CSS logical coordinates
// inside the WebView2 client viewport.
func ScreenToLocal(gx, gy int32, winRect Rect, dpiScale float64) (lx, ly float64, inside bool) {
	if dpiScale <= 0 {
		dpiScale = 1.0
	}
	inside = gx >= winRect.Left && gx < winRect.Right && gy >= winRect.Top && gy < winRect.Bottom
	lx = float64(gx-winRect.Left) / dpiScale
	ly = float64(gy-winRect.Top) / dpiScale
	return lx, ly, inside
}

// IsRectCoveringMonitor reports whether a foreground window fills the entire monitor
// (e.g., borderless fullscreen game or fullscreen video player).
func IsRectCoveringMonitor(fgRect, monitorRect Rect) bool {
	if monitorRect.Width() <= 0 || monitorRect.Height() <= 0 {
		return false
	}
	const tol int32 = 4
	return fgRect.Left <= monitorRect.Left+tol &&
		fgRect.Top <= monitorRect.Top+tol &&
		fgRect.Right >= monitorRect.Right-tol &&
		fgRect.Bottom >= monitorRect.Bottom-tol
}

// VelocitySmoother computes smoothed drag velocity (px/sec) using exponential smoothing
// so Live2D head/body tilt and hair physics respond smoothly without spike jitter.
type VelocitySmoother struct {
	initialized bool
	lastX       int32
	lastY       int32
	lastTimeNs  int64
	vx          float64
	vy          float64
	alpha       float64
	maxSpeed    float64
}

func NewVelocitySmoother() *VelocitySmoother {
	return &VelocitySmoother{
		alpha:    0.35,
		maxSpeed: 2400.0,
	}
}

func (v *VelocitySmoother) Reset(x, y int32, nowNs int64) {
	v.initialized = true
	v.lastX = x
	v.lastY = y
	v.lastTimeNs = nowNs
	v.vx = 0
	v.vy = 0
}

func (v *VelocitySmoother) Sample(x, y int32, nowNs int64) (float64, float64) {
	if !v.initialized {
		v.Reset(x, y, nowNs)
		return 0, 0
	}
	dtSec := float64(nowNs-v.lastTimeNs) / 1e9
	if dtSec < 0.002 {
		return v.vx, v.vy
	}
	if dtSec > 0.25 {
		dtSec = 0.25
	}

	rawVx := float64(x-v.lastX) / dtSec
	rawVy := float64(y-v.lastY) / dtSec
	rawVx = clampFloat(rawVx, -v.maxSpeed, v.maxSpeed)
	rawVy = clampFloat(rawVy, -v.maxSpeed, v.maxSpeed)

	v.vx = v.vx*(1-v.alpha) + rawVx*v.alpha
	v.vy = v.vy*(1-v.alpha) + rawVy*v.alpha
	v.lastX = x
	v.lastY = y
	v.lastTimeNs = nowNs
	return v.vx, v.vy
}

func clampFloat(val, lo, hi float64) float64 {
	if val < lo {
		return lo
	}
	if val > hi {
		return hi
	}
	return val
}
