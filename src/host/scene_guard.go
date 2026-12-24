package main

import (
	"path/filepath"
	"strings"
	"time"
)

type SceneSnapshot struct {
	Category       string `json:"category"` // "coding" | "creative" | "browser" | "media" | "game" | "desktop" | "away"
	Label          string `json:"label"`
	AppName        string `json:"appName"`
	IsFullscreen   bool   `json:"isFullscreen"`
	UserIdleSec    int    `json:"userIdleSec"`
	FocusStreakMin int    `json:"focusStreakMin"`
	LateNight      bool   `json:"lateNight"`
}

type SceneEvent struct {
	Kind    string `json:"kind"` // "break_reminder" | "late_night" | "fullscreen_change"
	Title   string `json:"title"`
	Message string `json:"message"`
	Motion  string `json:"motion"`
	Minutes int    `json:"minutes"`
}

func ClassifyProcessScene(exeName string, isFullscreen bool) (category, label string) {
	base := strings.ToLower(strings.TrimSpace(filepath.Base(exeName)))
	if base == "" {
		if isFullscreen {
			return "game", "全屏沉浸"
		}
		return "desktop", "桌面待机"
	}

	switch base {
	case "code.exe", "cursor.exe", "antigravity.exe", "devenv.exe",
		"idea64.exe", "pycharm64.exe", "goland64.exe", "webstorm64.exe", "clion64.exe", "rider64.exe",
		"windowsterminal.exe", "wt.exe", "powershell.exe", "pwsh.exe", "cmd.exe",
		"sublime_text.exe", "notepad++.exe", "nvim.exe", "vim.exe", "zed.exe", "windsurf.exe":
		return "coding", "专注编码"

	case "blender.exe", "vroidstudio.exe", "photoshop.exe", "illustrator.exe",
		"figma.exe", "afterfx.exe", "premiere.exe", "obs64.exe", "unity.exe", "unrealeditor.exe",
		"krita.exe", "clipstudiopaint.exe", "sai2.exe":
		return "creative", "创意创作"

	case "chrome.exe", "msedge.exe", "firefox.exe", "brave.exe", "arc.exe", "opera.exe", "vivaldi.exe":
		if isFullscreen {
			return "media", "全屏影音"
		}
		return "browser", "浏览网页"

	case "potplayermini64.exe", "potplayer64.exe", "vlc.exe", "mpv.exe",
		"bilibili.exe", "cloudmusic.exe", "qqmusic.exe", "spotify.exe", "foobar2000.exe":
		return "media", "影音娱乐"

	case "explorer.exe", "shellexperiencehost.exe", "searchhost.exe", "lockapp.exe":
		return "desktop", "桌面待机"
	}

	if isFullscreen {
		return "game", "全屏沉浸"
	}
	if strings.Contains(base, "game") || strings.Contains(base, "genshin") ||
		strings.Contains(base, "starrail") || strings.Contains(base, "zenless") ||
		strings.Contains(base, "yuanshen") || strings.Contains(base, "steam") {
		return "game", "游戏娱乐"
	}
	return "desktop", "日常使用"
}

func IsLateNightTime(t time.Time) bool {
	h, m := t.Hour(), t.Minute()
	return (h == 23 && m >= 30) || h < 5
}

type SceneGuard struct {
	lastTick            time.Time
	focusStreakSec      float64
	focusCarrySec       float64
	lastBreakRemindAt   time.Time
	lastLateNightCareAt time.Time
	snapshot            SceneSnapshot
}

func NewSceneGuard(now time.Time) *SceneGuard {
	return &SceneGuard{
		lastTick: now,
		snapshot: SceneSnapshot{
			Category:  "desktop",
			Label:     "桌面待机",
			LateNight: IsLateNightTime(now),
		},
	}
}

func (g *SceneGuard) Snapshot() SceneSnapshot {
	return g.snapshot
}

// Tick advances scene tracking and returns (snapshot, optionalEvent, earnedFocusMinute).
func (g *SceneGuard) Tick(now time.Time, fgExe string, isFullscreen bool, idleMs uint32, breakIntervalMin int) (SceneSnapshot, *SceneEvent, bool) {
	dt := now.Sub(g.lastTick).Seconds()
	if dt < 0 || dt > 30 {
		dt = 2.0
	}
	g.lastTick = now

	idleSec := int(idleMs / 1000)
	cat, lbl := ClassifyProcessScene(fgExe, isFullscreen)
	if idleSec >= 300 {
		cat = "away"
		lbl = "暂时离开"
	}
	lateNight := IsLateNightTime(now)

	earnedMinute := false
	if (cat == "coding" || cat == "creative") && idleSec < 180 {
		g.focusStreakSec += dt
		g.focusCarrySec += dt
		if g.focusCarrySec >= 60 {
			g.focusCarrySec -= 60
			earnedMinute = true
		}
	} else if idleSec >= 180 {
		g.focusStreakSec = 0
		g.focusCarrySec = 0
	}

	g.snapshot = SceneSnapshot{
		Category:       cat,
		Label:          lbl,
		AppName:        filepath.Base(fgExe),
		IsFullscreen:   isFullscreen,
		UserIdleSec:    idleSec,
		FocusStreakMin: int(g.focusStreakSec / 60),
		LateNight:      lateNight,
	}

	var ev *SceneEvent
	if !isFullscreen && idleSec < 90 {
		// 1. Focus break reminder (e.g. every 45 min of uninterrupted coding/creative work)
		if breakIntervalMin > 0 && g.snapshot.FocusStreakMin >= breakIntervalMin {
			cooldown := time.Duration(breakIntervalMin) * time.Minute
			if g.lastBreakRemindAt.IsZero() || now.Sub(g.lastBreakRemindAt) >= cooldown {
				g.lastBreakRemindAt = now
				ev = &SceneEvent{
					Kind:    "break_reminder",
					Title:   "久坐关怀",
					Message: "已经连续专注 " + itoa(g.snapshot.FocusStreakMin) + " 分钟啦，站起来伸个懒腰喝口水吧～",
					Motion:  "daily_relax.vrma",
					Minutes: g.snapshot.FocusStreakMin,
				}
			}
		}

		// 2. Gentle late-night sleepy reminder (23:30–05:00, at most once per 45 min)
		if ev == nil && lateNight && (g.lastLateNightCareAt.IsZero() || now.Sub(g.lastLateNightCareAt) >= 45*time.Minute) {
			g.lastLateNightCareAt = now
			ev = &SceneEvent{
				Kind:    "late_night",
				Title:   "深夜陪伴",
				Message: "夜深啦，眼睛累了就早点休息哟，我会在角落静静守着你～",
				Motion:  "daily_sleepy.vrma",
			}
		}
	}

	return g.snapshot, ev, earnedMinute
}

func itoa(v int) string {
	if v == 0 {
		return "0"
	}
	neg := v < 0
	if neg {
		v = -v
	}
	var buf [20]byte
	i := len(buf)
	for v > 0 {
		i--
		buf[i] = byte('0' + v%10)
		v /= 10
	}
	if neg {
		i--
		buf[i] = '-'
	}
	return string(buf[i:])
}
