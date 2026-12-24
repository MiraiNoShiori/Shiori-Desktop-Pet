package main

import (
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestSceneGuardClassificationAndFocusBreak(t *testing.T) {
	t0 := time.Date(2026, 12, 24, 14, 0, 0, 0, time.Local)
	g := NewSceneGuard(t0)

	cat, _ := ClassifyProcessScene("Code.exe", false)
	if cat != "coding" {
		t.Fatalf("expected coding for Code.exe, got %s", cat)
	}
	cat, _ = ClassifyProcessScene("blender.exe", false)
	if cat != "creative" {
		t.Fatalf("expected creative for blender.exe, got %s", cat)
	}
	cat, _ = ClassifyProcessScene("unknown.exe", true)
	if cat != "game" {
		t.Fatalf("expected game for fullscreen unknown app, got %s", cat)
	}

	// Advance 45 minutes in 25s steps (within 30s dt clamp)
	var breakEv *SceneEvent
	earned := 0
	cur := t0
	for i := 0; i < 110; i++ {
		cur = cur.Add(25 * time.Second)
		_, ev, minEarned := g.Tick(cur, "Code.exe", false, 5000, 45)
		if minEarned {
			earned++
		}
		if ev != nil && ev.Kind == "break_reminder" {
			breakEv = ev
		}
	}
	if earned < 44 {
		t.Fatalf("expected >=44 earned focus minutes, got %d", earned)
	}
	if breakEv == nil || breakEv.Motion != "daily_relax.vrma" {
		t.Fatalf("expected break_reminder with daily_relax.vrma, got %+v", breakEv)
	}
}

func TestCompanionDiaryAndTimeOutfit(t *testing.T) {
	dir := t.TempDir()
	now := time.Date(2026, 12, 24, 22, 30, 0, 0, time.Local)
	diary := NewCompanionDiary(filepath.Join(dir, "diary.json"), 10, now)

	snap := diary.RecordTaskCompleted("升级 Antigravity 绑定", now)
	if snap.TasksCompletedToday != 1 || snap.TasksCompletedTotal != 1 || snap.Affection < 16 {
		t.Fatalf("unexpected diary after task: %+v", snap)
	}
	snap = diary.RecordHeadpat(now)
	if snap.HeadpatsToday != 1 {
		t.Fatalf("expected headpats=1, got %d", snap.HeadpatsToday)
	}

	catalog := []VrmCatalogEntry{
		{Name: "shiori_01_sailor_twinbun.vrm"},
		{Name: "shiori_02_magic_academy.vrm"},
		{Name: "shiori_03_alchemy_dress.vrm"},
		{Name: "shiori_04_sailor_coat.vrm"},
		{Name: "shiori_05_neko_maid.vrm"},
	}
	slot, file, _ := RecommendTimeSlotOutfit(now, catalog)
	if slot != "night" || file != "shiori_05_neko_maid.vrm" {
		t.Fatalf("expected night neko maid, got slot=%s file=%s", slot, file)
	}
	slotM, fileM, _ := RecommendTimeSlotOutfit(time.Date(2026, 12, 24, 9, 0, 0, 0, time.Local), catalog)
	if slotM != "morning" || fileM != "shiori_01_sailor_twinbun.vrm" {
		t.Fatalf("expected morning sailor, got slot=%s file=%s", slotM, fileM)
	}
}

func TestCompanionHubTokenAuth(t *testing.T) {
	dir := t.TempDir()
	modelsDir := filepath.Join(dir, "assets", "models")
	cfg := DefaultConfig()
	cfg.LanToken = "ABC234"
	diary := NewCompanionDiary(filepath.Join(dir, "data", "diary.json"), 0, time.Now())
	hub := NewCompanionHub(dir, modelsDir, cfg, diary)

	mux := http.NewServeMux()
	hub.RegisterRoutes(mux)

	// Remote LAN IP without token -> 401
	req1 := httptest.NewRequest(http.MethodGet, "/api/companion/snapshot", nil)
	req1.RemoteAddr = "192.168.1.88:54321"
	w1 := httptest.NewRecorder()
	mux.ServeHTTP(w1, req1)
	if w1.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 without token from LAN, got %d", w1.Code)
	}

	// Remote LAN IP with valid token -> 200
	req2 := httptest.NewRequest(http.MethodGet, "/api/companion/snapshot?token=ABC234", nil)
	req2.RemoteAddr = "192.168.1.88:54321"
	w2 := httptest.NewRecorder()
	mux.ServeHTTP(w2, req2)
	if w2.Code != http.StatusOK || !strings.Contains(w2.Body.String(), `"bondLevel"`) {
		t.Fatalf("expected 200 with valid token, got %d body=%s", w2.Code, w2.Body.String())
	}

	// Localhost without token -> 200
	req3 := httptest.NewRequest(http.MethodGet, "/api/companion/snapshot", nil)
	req3.RemoteAddr = "127.0.0.1:54321"
	w3 := httptest.NewRecorder()
	mux.ServeHTTP(w3, req3)
	if w3.Code != http.StatusOK {
		t.Fatalf("expected 200 from loopback, got %d", w3.Code)
	}
}
