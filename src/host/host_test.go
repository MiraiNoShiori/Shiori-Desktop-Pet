package main

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"testing"
)

func TestScreenToLocalMapping(t *testing.T) {
	win := Rect{Left: 1000, Top: 500, Right: 1510, Bottom: 1190} // 510x690 physical at 150% DPI (340x460 CSS)

	// Center point at 150% DPI
	lx, ly, inside := ScreenToLocal(1255, 845, win, 1.5)
	if !inside {
		t.Fatalf("expected center point to be inside window")
	}
	if lx < 169.9 || lx > 170.1 || ly < 229.9 || ly > 230.1 {
		t.Fatalf("unexpected logical coords at 1.5x DPI: got (%.2f, %.2f), want (170, 230)", lx, ly)
	}

	// Outside left-above
	lx2, ly2, inside2 := ScreenToLocal(850, 350, win, 1.0)
	if inside2 {
		t.Fatalf("expected point outside window")
	}
	if lx2 != -150 || ly2 != -150 {
		t.Fatalf("unexpected negative relative coords: got (%.1f, %.1f)", lx2, ly2)
	}
}

func TestTaskbarDockAndSnapping(t *testing.T) {
	workArea := Rect{Left: 0, Top: 0, Right: 1920, Bottom: 1032}
	w, h := WindowSizeForScale(1.0, 1.0)
	if w != BaseWindowWidth || h != BaseWindowHeight {
		t.Fatalf("expected %dx%d at 1.0x, got %dx%d", BaseWindowWidth, BaseWindowHeight, w, h)
	}

	cw, ch := WindowSizeForMode("chibi", 1.0, 1.0)
	if cw != ChibiWindowWidth || ch != ChibiWindowHeight {
		t.Fatalf("expected chibi %dx%d at 1.0x, got %dx%d", ChibiWindowWidth, ChibiWindowHeight, cw, ch)
	}

	dx, dy := DefaultTaskbarDockPosition(workArea, w, h)
	if dx != 1920-w-18 || dy != 1032-h {
		t.Fatalf("unexpected default dock pos: (%d, %d)", dx, dy)
	}

	// Within 48px snap threshold of taskbar bottom -> snaps cleanly
	sx, sy, snapped := SnapToWorkArea(600, 1032-h-30, w, h, workArea, TaskbarSnapPx)
	if !snapped || sx != 600 || sy != 1032-h {
		t.Fatalf("expected snap to taskbar bottom, got (%d, %d, snapped=%v)", sx, sy, snapped)
	}

	// Far above taskbar -> stays free
	fx, fy, snapped2 := SnapToWorkArea(400, 200, w, h, workArea, TaskbarSnapPx)
	if snapped2 || fx != 400 || fy != 200 {
		t.Fatalf("expected free placement mid-screen, got (%d, %d, snapped=%v)", fx, fy, snapped2)
	}

	// Offscreen left & below taskbar -> clamped and snapped
	cx, cy, snapped3 := SnapToWorkArea(-200, 900, w, h, workArea, TaskbarSnapPx)
	if !snapped3 || cx != 0 || cy != 1032-h {
		t.Fatalf("expected clamped left & taskbar snap, got (%d, %d, snapped=%v)", cx, cy, snapped3)
	}
}

func TestConfigPersistenceRoundTrip(t *testing.T) {
	dir := t.TempDir()
	cfgPath := filepath.Join(dir, "data", "config.json")

	// Missing file returns sensible defaults
	def, err := LoadConfig(cfgPath)
	if err != nil {
		t.Fatalf("unexpected error loading missing config: %v", err)
	}
	if def.Form != "maiden" || def.Framing != "bust" || def.Scale != 1.0 {
		t.Fatalf("unexpected default config: %+v", def)
	}

	// Save & reload custom values
	want := PetConfig{
		X:                  1200,
		Y:                  512,
		HasPosition:        true,
		Scale:              1.25,
		Mode:               "chibi",
		Form:               "petite",
		Framing:            "full",
		FadeOnHover:        true,
		RoamEnabled:        true,
		ChristmasMode:      true,
		Locked:             true,
		GhostMode:          false,
		Affection:          42,
		AutoHideFullscreen: true,
		AutoOutfitByTime:   true,
		ChimeEnabled:       true,
		BreakReminderMin:   45,
		LanEnabled:         true,
		LanPort:            1225,
		LanToken:           "ABC234",
	}
	if err := SaveConfig(cfgPath, want); err != nil {
		t.Fatalf("SaveConfig failed: %v", err)
	}

	got, err := LoadConfig(cfgPath)
	if err != nil {
		t.Fatalf("LoadConfig failed: %v", err)
	}
	if got != want {
		t.Fatalf("config roundtrip mismatch:\ngot:  %+v\nwant: %+v", got, want)
	}

	// Invalid out-of-range values get normalized safely
	bad := PetConfig{Scale: 99, Form: "unknown", Framing: "weird", Affection: -5}
	norm := NormalizeConfig(bad)
	if norm.Scale != 1.0 || norm.Form != "maiden" || norm.Framing != "bust" || norm.Affection != 0 {
		t.Fatalf("NormalizeConfig failed: %+v", norm)
	}
}

func TestDragVelocitySmoother(t *testing.T) {
	s := NewVelocitySmoother()
	const t0 int64 = 1_000_000_000
	s.Reset(100, 100, t0)

	// Move +20px in 20ms -> raw +1000 px/s
	vx1, vy1 := s.Sample(120, 100, t0+20_000_000)
	if vx1 <= 300 || vx1 >= 400 || vy1 != 0 {
		t.Fatalf("expected smoothed vx around 350 px/s, got (%.2f, %.2f)", vx1, vy1)
	}

	// Sustained steady drag converges toward 1000 px/s
	var vx float64
	for i := 2; i <= 12; i++ {
		vx, _ = s.Sample(int32(100+20*i), 100, t0+int64(i)*20_000_000)
	}
	if vx < 950 || vx > 1010 {
		t.Fatalf("expected convergence near 1000 px/s, got %.2f", vx)
	}

	// Extreme teleport spike is clamped to maxSpeed (2400)
	s.Reset(0, 0, t0)
	vxSpike, _ := s.Sample(50000, 0, t0+10_000_000)
	if vxSpike > 2400 {
		t.Fatalf("expected clamped velocity <= 2400, got %.2f", vxSpike)
	}
}

func TestFullscreenDetectionAndIconDIB(t *testing.T) {
	mon := Rect{Left: 0, Top: 0, Right: 2560, Bottom: 1440}
	if !IsRectCoveringMonitor(Rect{0, 0, 2560, 1440}, mon) {
		t.Fatalf("expected exact fullscreen rect to match")
	}
	if IsRectCoveringMonitor(Rect{100, 100, 1900, 1000}, mon) {
		t.Fatalf("expected windowed app not to trigger fullscreen")
	}

	dib := buildShioriTrayIconDIB()
	expectedLen := 40 + 32*32*4 + (32/8)*32
	if len(dib) != expectedLen {
		t.Fatalf("unexpected DIB icon size: got %d, want %d", len(dib), expectedLen)
	}
}

func TestLocalServerEndpoints(t *testing.T) {
	modelsDir := t.TempDir()
	dummyModel := filepath.Join(modelsDir, "shiori-maiden.iki")
	if err := os.WriteFile(dummyModel, []byte(`{"version":1}`), 0o644); err != nil {
		t.Fatalf("write dummy model: %v", err)
	}

	srv, err := StartLocalServer(modelsDir, 0, nil)
	if err != nil {
		t.Fatalf("StartLocalServer failed: %v", err)
	}
	defer srv.Close()

	// Check embedded index.html
	resp, err := http.Get(srv.URL() + "/")
	if err != nil {
		t.Fatalf("GET / failed: %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("GET / status = %d, want 200", resp.StatusCode)
	}

	// Check /models/shiori-maiden.iki served from disk
	resp2, err := http.Get(srv.URL() + "/models/shiori-maiden.iki")
	if err != nil {
		t.Fatalf("GET /models/shiori-maiden.iki failed: %v", err)
	}
	resp2.Body.Close()
	if resp2.StatusCode != http.StatusOK {
		t.Fatalf("GET /models/shiori-maiden.iki status = %d, want 200", resp2.StatusCode)
	}

	// Check /api/health
	resp3, err := http.Get(srv.URL() + "/api/health")
	if err != nil {
		t.Fatalf("GET /api/health failed: %v", err)
	}
	defer resp3.Body.Close()
	var body struct {
		Status string   `json:"status"`
		Models []string `json:"models"`
	}
	if err := json.NewDecoder(resp3.Body).Decode(&body); err != nil {
		t.Fatalf("decode /api/health: %v", err)
	}
	if body.Status != "ok" || len(body.Models) != 1 || body.Models[0] != "shiori-maiden.iki" {
		t.Fatalf("unexpected /api/health payload: %+v", body)
	}
}

func TestChibiRoamEnginePhysicsAndGravity(t *testing.T) {
	workArea := Rect{Left: 0, Top: 0, Right: 1920, Bottom: 1032}
	const winW, winH int32 = ChibiWindowWidth, ChibiWindowHeight

	e := NewChibiRoamEngine(900, 1032-winH, 42)
	e.BeginDrag()
	if e.Action != ChibiDrag || e.OnGround {
		t.Fatalf("expected drag airborne state, got %+v", e.Telemetry())
	}

	// Release mid-air with rightward throw -> falls cleanly onto taskbar
	e.EndDrag(900, 400, 320, -180, workArea, winW, winH)
	if e.OnGround || e.Action != ChibiFall {
		t.Fatalf("expected airborne fall after mid-air release, got %+v", e.Telemetry())
	}

	landed := false
	for i := 0; i < 180; i++ {
		x, y, _ := e.Step(1.0/60.0, workArea, winW, winH, true, false)
		if x < workArea.Left || x > workArea.Right-winW {
			t.Fatalf("chibi escaped horizontal bounds: x=%d", x)
		}
		if y > workArea.Bottom-winH {
			t.Fatalf("chibi fell below taskbar: y=%d", y)
		}
		if e.OnGround {
			landed = true
			break
		}
	}
	if !landed {
		t.Fatalf("expected chibi to land on taskbar within 3 seconds")
	}

	// Verify autonomous roaming changes position across the desktop
	startX := e.X
	moved := false
	for i := 0; i < 600; i++ {
		e.Step(1.0/60.0, workArea, winW, winH, true, false)
		if e.X != startX {
			moved = true
			break
		}
	}
	if !moved {
		t.Fatalf("expected autonomous chibi roaming to move horizontally")
	}
}
