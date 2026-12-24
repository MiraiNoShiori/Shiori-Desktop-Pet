package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

type DiaryEntry struct {
	Time   int64  `json:"time"`
	Kind   string `json:"kind"` // "task" | "focus" | "outfit" | "pat" | "milestone"
	Title  string `json:"title"`
	Detail string `json:"detail"`
}

type CompanionDiaryData struct {
	LastActiveDate      string       `json:"lastActiveDate"`
	StreakDays          int          `json:"streakDays"`
	TasksCompletedToday int          `json:"tasksCompletedToday"`
	TasksCompletedTotal int          `json:"tasksCompletedTotal"`
	HeadpatsToday       int          `json:"headpatsToday"`
	HeadpatsTotal       int          `json:"headpatsTotal"`
	FocusMinutesToday   int          `json:"focusMinutesToday"`
	FocusMinutesTotal   int          `json:"focusMinutesTotal"`
	Affection           int          `json:"affection"`
	BondLevel           int          `json:"bondLevel"`
	BondTitle           string       `json:"bondTitle"`
	Mood                string       `json:"mood"`
	Entries             []DiaryEntry `json:"entries"`
}

type CompanionDiary struct {
	mu   sync.RWMutex
	path string
	data CompanionDiaryData
}

func NewCompanionDiary(path string, initialAffection int, now time.Time) *CompanionDiary {
	d := &CompanionDiary{
		path: path,
		data: CompanionDiaryData{
			Entries: make([]DiaryEntry, 0),
			Mood:    "cozy",
		},
	}
	d.load()
	if initialAffection > d.data.Affection {
		d.data.Affection = initialAffection
	}
	d.rolloverDateLocked(now)
	d.recomputeBondLocked(now)
	_ = d.saveLocked()
	return d
}

func (d *CompanionDiary) load() {
	raw, err := os.ReadFile(d.path)
	if err != nil {
		return
	}
	var loaded CompanionDiaryData
	if err := json.Unmarshal(raw, &loaded); err != nil {
		return
	}
	if loaded.Entries == nil {
		loaded.Entries = make([]DiaryEntry, 0)
	}
	d.data = loaded
}

func (d *CompanionDiary) saveLocked() error {
	if d.path == "" {
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(d.path), 0o755); err != nil {
		return err
	}
	b, err := json.MarshalIndent(d.data, "", "  ")
	if err != nil {
		return err
	}
	tmp := d.path + ".tmp"
	if err := os.WriteFile(tmp, b, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, d.path)
}

func (d *CompanionDiary) rolloverDateLocked(now time.Time) {
	today := now.Format("2006-01-02")
	if d.data.LastActiveDate == today {
		return
	}
	yesterday := now.AddDate(0, 0, -1).Format("2006-01-02")
	if d.data.LastActiveDate == yesterday {
		d.data.StreakDays++
	} else if d.data.LastActiveDate == "" {
		d.data.StreakDays = 1
	} else {
		d.data.StreakDays = 1
	}
	d.data.LastActiveDate = today
	d.data.TasksCompletedToday = 0
	d.data.HeadpatsToday = 0
	d.data.FocusMinutesToday = 0
}

func (d *CompanionDiary) recomputeBondLocked(now time.Time) {
	score := d.data.Affection + d.data.TasksCompletedTotal*5 + d.data.FocusMinutesTotal/5
	switch {
	case score >= 320:
		d.data.BondLevel = 5
		d.data.BondTitle = "专属搭档"
	case score >= 180:
		d.data.BondLevel = 4
		d.data.BondTitle = "灵感挚友"
	case score >= 90:
		d.data.BondLevel = 3
		d.data.BondTitle = "心有灵犀"
	case score >= 30:
		d.data.BondLevel = 2
		d.data.BondTitle = "桌角默契"
	default:
		d.data.BondLevel = 1
		d.data.BondTitle = "初遇樱影"
	}

	if IsLateNightTime(now) {
		d.data.Mood = "sleepy"
	} else if d.data.TasksCompletedToday >= 3 {
		d.data.Mood = "proud"
	} else if d.data.FocusMinutesToday >= 30 {
		d.data.Mood = "focused"
	} else if d.data.HeadpatsToday >= 3 {
		d.data.Mood = "energetic"
	} else {
		d.data.Mood = "cozy"
	}
}

func (d *CompanionDiary) appendEntryLocked(ev DiaryEntry) {
	d.data.Entries = append([]DiaryEntry{ev}, d.data.Entries...)
	if len(d.data.Entries) > 36 {
		d.data.Entries = d.data.Entries[:36]
	}
}

func (d *CompanionDiary) Snapshot() CompanionDiaryData {
	d.mu.RLock()
	defer d.mu.RUnlock()
	cp := d.data
	cp.Entries = append([]DiaryEntry(nil), d.data.Entries...)
	return cp
}

func (d *CompanionDiary) RecordTaskCompleted(title string, now time.Time) CompanionDiaryData {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.rolloverDateLocked(now)
	d.data.TasksCompletedToday++
	d.data.TasksCompletedTotal++
	d.data.Affection += 6
	if strings.TrimSpace(title) == "" {
		title = "Antigravity 任务"
	}
	d.appendEntryLocked(DiaryEntry{
		Time:   now.UnixMilli(),
		Kind:   "task",
		Title:  "陪你完成了 Antigravity 任务",
		Detail: title,
	})
	d.recomputeBondLocked(now)
	_ = d.saveLocked()
	cp := d.data
	cp.Entries = append([]DiaryEntry(nil), d.data.Entries...)
	return cp
}

func (d *CompanionDiary) RecordFocusMinute(now time.Time) CompanionDiaryData {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.rolloverDateLocked(now)
	d.data.FocusMinutesToday++
	d.data.FocusMinutesTotal++
	if d.data.FocusMinutesToday%15 == 0 {
		d.data.Affection += 2
	}
	if d.data.FocusMinutesToday == 30 || d.data.FocusMinutesToday == 60 || d.data.FocusMinutesToday == 120 {
		d.appendEntryLocked(DiaryEntry{
			Time:   now.UnixMilli(),
			Kind:   "focus",
			Title:  fmt.Sprintf("今日累计专注 %d 分钟", d.data.FocusMinutesToday),
			Detail: "在桌角一直陪你推进进度呢",
		})
	}
	d.recomputeBondLocked(now)
	_ = d.saveLocked()
	cp := d.data
	cp.Entries = append([]DiaryEntry(nil), d.data.Entries...)
	return cp
}

func (d *CompanionDiary) RecordHeadpat(now time.Time) CompanionDiaryData {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.rolloverDateLocked(now)
	d.data.HeadpatsToday++
	d.data.HeadpatsTotal++
	d.data.Affection += 2
	if d.data.HeadpatsToday == 1 || d.data.HeadpatsToday%5 == 0 {
		d.appendEntryLocked(DiaryEntry{
			Time:   now.UnixMilli(),
			Kind:   "pat",
			Title:  fmt.Sprintf("今天被温柔摸头 %d 次", d.data.HeadpatsToday),
			Detail: "樱花发丝都要被揉蓬松啦～",
		})
	}
	d.recomputeBondLocked(now)
	_ = d.saveLocked()
	cp := d.data
	cp.Entries = append([]DiaryEntry(nil), d.data.Entries...)
	return cp
}

func (d *CompanionDiary) RecordOutfitChange(label, reason string, now time.Time) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.rolloverDateLocked(now)
	d.appendEntryLocked(DiaryEntry{
		Time:   now.UnixMilli(),
		Kind:   "outfit",
		Title:  "换上了「" + label + "」",
		Detail: reason,
	})
	d.recomputeBondLocked(now)
	_ = d.saveLocked()
}

func (d *CompanionDiary) SyncAffection(aff int, now time.Time) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if aff > d.data.Affection {
		d.data.Affection = aff
		d.recomputeBondLocked(now)
		_ = d.saveLocked()
	}
}

// RecommendTimeSlotOutfit chooses a Shiori VRM outfit matched to the local time of day.
func RecommendTimeSlotOutfit(now time.Time, catalog []VrmCatalogEntry) (slot, file, reason string) {
	if len(catalog) == 0 {
		return "", "", ""
	}
	has := func(target string) string {
		tl := strings.ToLower(target)
		for _, c := range catalog {
			if strings.ToLower(c.Name) == tl {
				return c.Name
			}
		}
		return ""
	}

	h := now.Hour()
	switch {
	case h >= 6 && h < 12:
		slot = "morning"
		if f := has("shiori_01_sailor_twinbun.vrm"); f != "" {
			return slot, f, "早安时光 · 清新水手服"
		}
	case h >= 12 && h < 18:
		slot = "afternoon"
		if now.Day()%2 == 0 {
			if f := has("shiori_02_magic_academy.vrm"); f != "" {
				return slot, f, "午后专注 · 魔法学院制服"
			}
		}
		if f := has("shiori_04_sailor_coat.vrm"); f != "" {
			return slot, f, "午后微风 · 水手风衣造型"
		}
		if f := has("shiori_02_magic_academy.vrm"); f != "" {
			return slot, f, "午后专注 · 魔法学院制服"
		}
	case h >= 18 && h < 22:
		slot = "evening"
		if f := has("shiori_03_alchemy_dress.vrm"); f != "" {
			return slot, f, "傍晚灯光 · 优雅炼金洋装"
		}
	default:
		slot = "night"
		if f := has("shiori_05_neko_maid.vrm"); f != "" {
			return slot, f, "深夜陪伴 · 软萌猫耳女仆"
		}
	}
	return slot, catalog[0].Name, "默认时光穿搭"
}
