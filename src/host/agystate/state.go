package agystate

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode/utf8"
)

const (
	StatusIdle        = "idle"
	StatusThinking    = "thinking"
	StatusRunningTool = "running_tool"
	StatusBgRunning   = "bg_running"
	StatusError       = "error"
	StatusCompleted   = "completed"
)

type ToolCallPayload struct {
	ID   string         `json:"id"`
	Name string         `json:"name"`
	Args map[string]any `json:"args"`
}

// HookPayload matches the camelCase protojson contract in Antigravity hooks.json.
type HookPayload struct {
	ConversationID        string           `json:"conversationId"`
	WorkspacePaths        []string         `json:"workspacePaths"`
	TranscriptPath        string           `json:"transcriptPath"`
	ArtifactDirectoryPath string           `json:"artifactDirectoryPath"`
	ModelName             string           `json:"modelName"`
	LastUserInput         string           `json:"lastUserInput"`
	HookEventName         string           `json:"hookEventName"`
	Cwd                   string           `json:"cwd"`
	ToolCall              *ToolCallPayload `json:"toolCall,omitempty"`
	StepIdx               int              `json:"stepIdx"`
	Error                 string           `json:"error"`
	InvocationNum         int              `json:"invocationNum"`
	InitialNumSteps       int              `json:"initialNumSteps"`
	ExecutionNum          int              `json:"executionNum"`
	TerminationReason     string           `json:"terminationReason"`
	FullyIdle             bool             `json:"fullyIdle"`
	ContinuationActive    bool             `json:"continuationActive"`
}

type SessionRecord struct {
	ConversationID    string `json:"conversationId"`
	Title             string `json:"title"`
	Workspace         string `json:"workspace"`
	ModelName         string `json:"modelName"`
	Status            string `json:"status"`
	LastEvent         string `json:"lastEvent"`
	CurrentTool       string `json:"currentTool"`
	CurrentToolLabel  string `json:"currentToolLabel"`
	CurrentDetail     string `json:"currentDetail"`
	LastError         string `json:"lastError"`
	StepIdx           int    `json:"stepIdx"`
	InvocationNum     int    `json:"invocationNum"`
	ToolCount         int    `json:"toolCount"`
	ErrorCount        int    `json:"errorCount"`
	FullyIdle         bool   `json:"fullyIdle"`
	TerminationReason string `json:"terminationReason"`
	TranscriptBytes   int64  `json:"transcriptBytes"`
	ContextPct        int    `json:"contextPct"`
	ContextLevel      string `json:"contextLevel"` // "ok" | "warm" | "high" | "critical"
	StartedAt         int64  `json:"startedAt"`
	UpdatedAt         int64  `json:"updatedAt"`
	FinishedAt        int64  `json:"finishedAt"`
}

type TimelineEvent struct {
	Time           int64  `json:"time"`
	ConversationID string `json:"conversationId"`
	Kind           string `json:"kind"` // "start" | "think" | "tool" | "error" | "done" | "bg" | "context"
	Label          string `json:"label"`
	Detail         string `json:"detail"`
}

type StateStore struct {
	Version        int                       `json:"version"`
	UpdatedAt      int64                     `json:"updatedAt"`
	TotalCompleted int                       `json:"totalCompleted"`
	TotalToolCalls int                       `json:"totalToolCalls"`
	Sessions       map[string]*SessionRecord `json:"sessions"`
	RecentEvents   []TimelineEvent           `json:"recentEvents"`
}

type AggregatedSnapshot struct {
	Connected              bool             `json:"connected"`
	WorkspaceHookInstalled bool             `json:"workspaceHookInstalled"`
	GlobalHookInstalled    bool             `json:"globalHookInstalled"`
	ActiveCount            int              `json:"activeCount"`
	RunningCount           int              `json:"runningCount"`
	PrimaryStatus          string           `json:"primaryStatus"`
	Primary                *SessionRecord   `json:"primary,omitempty"`
	Sessions               []*SessionRecord `json:"sessions"`
	RecentEvents           []TimelineEvent  `json:"recentEvents"`
	TotalCompleted         int              `json:"totalCompleted"`
	TotalToolCalls         int              `json:"totalToolCalls"`
	UpdatedAt              int64            `json:"updatedAt"`
}

var secretPattern = regexp.MustCompile(`(?i)(bearer\s+[a-z0-9._\-]+|sk-[a-z0-9]{12,}|ghp_[a-z0-9]{12,}|aiza[0-9a-z\-_]{16,}|(api[_-]?key|token|password|secret)\s*[:=]\s*[^\s,'"]+)`)

func SanitizeSnippet(raw string, maxRunes int) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	s = strings.ReplaceAll(s, "\r", " ")
	s = strings.ReplaceAll(s, "\n", " ")
	s = strings.Join(strings.Fields(s), " ")
	s = secretPattern.ReplaceAllString(s, "[已脱敏]")
	if maxRunes <= 0 || utf8.RuneCountInString(s) <= maxRunes {
		return s
	}
	runes := []rune(s)
	return string(runes[:maxRunes-1]) + "…"
}

func FriendlyToolLabel(toolName string) string {
	lower := strings.ToLower(strings.TrimSpace(toolName))
	switch {
	case lower == "run_command":
		return "运行终端"
	case lower == "edit_file" || lower == "write_file" || lower == "multi_replace_file_content":
		return "编写代码"
	case lower == "read_file" || lower == "view_file" || lower == "grep_search" || lower == "find_by_name":
		return "查阅文件"
	case lower == "search_web":
		return "检索资料"
	case lower == "invoke_subagent" || lower == "send_message" || lower == "run_workflow":
		return "子代理协作"
	case lower == "update_steps" || lower == "update_focus":
		return "更新进度"
	case strings.Contains(lower, "browser"):
		return "浏览器操作"
	case strings.Contains(lower, "mcp"):
		return "调用 MCP"
	case lower == "":
		return "执行步骤"
	default:
		return SanitizeSnippet(toolName, 20)
	}
}

func ExtractToolDetail(tc *ToolCallPayload) string {
	if tc == nil {
		return ""
	}
	if tc.Args == nil {
		return FriendlyToolLabel(tc.Name)
	}
	if s, ok := tc.Args["toolSummary"].(string); ok && strings.TrimSpace(s) != "" {
		return SanitizeSnippet(s, 48)
	}
	for _, key := range []string{"Path", "path", "TargetFile", "file"} {
		if p, ok := tc.Args[key].(string); ok && strings.TrimSpace(p) != "" {
			return SanitizeSnippet(filepath.Base(p), 44)
		}
	}
	if role, ok := tc.Args["Role"].(string); ok && strings.TrimSpace(role) != "" {
		return SanitizeSnippet(role, 40)
	}
	if focus, ok := tc.Args["focus"].(string); ok && strings.TrimSpace(focus) != "" {
		return SanitizeSnippet(focus, 48)
	}
	if query, ok := tc.Args["query"].(string); ok && strings.TrimSpace(query) != "" {
		return SanitizeSnippet(query, 44)
	}
	if cmd, ok := tc.Args["CommandLine"].(string); ok && strings.TrimSpace(cmd) != "" {
		// Show only the leading executable/verb to avoid exposing long arguments or secrets
		fields := strings.Fields(cmd)
		if len(fields) > 0 {
			head := filepath.Base(fields[0])
			if len(fields) > 1 && !strings.HasPrefix(fields[1], "-") {
				head += " " + fields[1]
			}
			return SanitizeSnippet(head, 40)
		}
	}
	return FriendlyToolLabel(tc.Name)
}

func EstimateContext(transcriptPath string, stepIdx, initialNumSteps int) (int64, int, string) {
	var size int64
	if strings.TrimSpace(transcriptPath) != "" {
		if info, err := os.Stat(transcriptPath); err == nil && !info.IsDir() {
			size = info.Size()
		}
	}
	bytePct := int(size * 100 / 3_600_000)
	steps := stepIdx
	if initialNumSteps > steps {
		steps = initialNumSteps
	}
	stepPct := steps * 100 / 260
	pct := bytePct
	if stepPct > pct {
		pct = stepPct
	}
	if pct < 0 {
		pct = 0
	}
	if pct > 100 {
		pct = 100
	}
	level := "ok"
	switch {
	case pct >= 85:
		level = "critical"
	case pct >= 68:
		level = "high"
	case pct >= 45:
		level = "warm"
	}
	return size, pct, level
}

func NewEmptyStore() *StateStore {
	return &StateStore{
		Version:      1,
		Sessions:     make(map[string]*SessionRecord),
		RecentEvents: make([]TimelineEvent, 0),
	}
}

func LoadStore(statePath string) (*StateStore, error) {
	raw, err := os.ReadFile(statePath)
	if err != nil {
		if os.IsNotExist(err) {
			return NewEmptyStore(), nil
		}
		return NewEmptyStore(), err
	}
	st := NewEmptyStore()
	if err := json.Unmarshal(raw, st); err != nil {
		return NewEmptyStore(), err
	}
	if st.Sessions == nil {
		st.Sessions = make(map[string]*SessionRecord)
	}
	if st.RecentEvents == nil {
		st.RecentEvents = make([]TimelineEvent, 0)
	}
	return st, nil
}

func acquireFileLock(lockPath string) (*os.File, error) {
	_ = os.MkdirAll(filepath.Dir(lockPath), 0o755)
	for i := 0; i < 16; i++ {
		f, err := os.OpenFile(lockPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o644)
		if err == nil {
			return f, nil
		}
		// Break stale lock older than 3s
		if info, statErr := os.Stat(lockPath); statErr == nil {
			if time.Since(info.ModTime()) > 3*time.Second {
				_ = os.Remove(lockPath)
				continue
			}
		}
		time.Sleep(8 * time.Millisecond)
	}
	return nil, fmt.Errorf("lock timeout")
}

func saveStoreAtomic(statePath string, st *StateStore) error {
	if err := os.MkdirAll(filepath.Dir(statePath), 0o755); err != nil {
		return err
	}
	data, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return err
	}
	tmp := fmt.Sprintf("%s.%d.tmp", statePath, os.Getpid())
	if err := os.WriteFile(tmp, data, 0o644); err != nil {
		return err
	}
	if err := os.Rename(tmp, statePath); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return nil
}

func appendEvent(st *StateStore, ev TimelineEvent) {
	st.RecentEvents = append([]TimelineEvent{ev}, st.RecentEvents...)
	if len(st.RecentEvents) > 24 {
		st.RecentEvents = st.RecentEvents[:24]
	}
}

func ApplyHookEvent(statePath string, payload HookPayload, now time.Time) (*StateStore, error) {
	lockPath := statePath + ".lock"
	lockFile, lockErr := acquireFileLock(lockPath)
	if lockErr == nil {
		defer func() {
			_ = lockFile.Close()
			_ = os.Remove(lockPath)
		}()
	}

	st, _ := LoadStore(statePath)
	nowMs := now.UnixMilli()

	convID := strings.TrimSpace(payload.ConversationID)
	if convID == "" {
		convID = "default-session"
	}

	rec, exists := st.Sessions[convID]
	if !exists || rec == nil {
		rec = &SessionRecord{
			ConversationID: convID,
			Status:         StatusIdle,
			ContextLevel:   "ok",
			StartedAt:      nowMs,
		}
		st.Sessions[convID] = rec
	}

	if len(payload.WorkspacePaths) > 0 && strings.TrimSpace(payload.WorkspacePaths[0]) != "" {
		rec.Workspace = filepath.Base(payload.WorkspacePaths[0])
	} else if strings.TrimSpace(payload.Cwd) != "" && rec.Workspace == "" {
		rec.Workspace = filepath.Base(payload.Cwd)
	}
	if strings.TrimSpace(payload.ModelName) != "" {
		rec.ModelName = SanitizeSnippet(payload.ModelName, 32)
	}
	if strings.TrimSpace(payload.LastUserInput) != "" {
		rec.Title = SanitizeSnippet(payload.LastUserInput, 56)
	}
	if rec.Title == "" {
		rec.Title = "Antigravity 会话"
	}

	if payload.StepIdx > rec.StepIdx {
		rec.StepIdx = payload.StepIdx
	}
	if payload.InitialNumSteps > rec.StepIdx {
		rec.StepIdx = payload.InitialNumSteps
	}
	if payload.InvocationNum > 0 || payload.HookEventName == "PreInvocation" {
		rec.InvocationNum = payload.InvocationNum
	}

	prevCtxLevel := rec.ContextLevel
	if payload.TranscriptPath != "" || rec.StepIdx > 0 {
		bytes, pct, lvl := EstimateContext(payload.TranscriptPath, rec.StepIdx, payload.InitialNumSteps)
		if bytes > 0 {
			rec.TranscriptBytes = bytes
		}
		if pct > 0 || rec.ContextPct == 0 {
			rec.ContextPct = pct
			rec.ContextLevel = lvl
		}
	}

	rec.LastEvent = payload.HookEventName
	rec.UpdatedAt = nowMs

	switch payload.HookEventName {
	case "SessionStart":
		rec.Status = StatusThinking
		rec.CurrentTool = ""
		rec.CurrentToolLabel = "会话启动"
		rec.CurrentDetail = rec.Workspace
		rec.LastError = ""
		rec.FinishedAt = 0
		appendEvent(st, TimelineEvent{
			Time:           nowMs,
			ConversationID: convID,
			Kind:           "start",
			Label:          "新会话开始",
			Detail:         rec.Workspace,
		})

	case "PreInvocation":
		rec.Status = StatusThinking
		rec.CurrentTool = ""
		rec.CurrentToolLabel = fmt.Sprintf("思考中 · 第 %d 轮", payload.InvocationNum+1)
		rec.CurrentDetail = rec.Title
		rec.LastError = ""
		rec.FinishedAt = 0
		if payload.InvocationNum == 0 {
			appendEvent(st, TimelineEvent{
				Time:           nowMs,
				ConversationID: convID,
				Kind:           "think",
				Label:          "开始处理请求",
				Detail:         rec.Title,
			})
		}

	case "PreToolUse":
		rec.Status = StatusRunningTool
		rec.ToolCount++
		st.TotalToolCalls++
		toolName := ""
		if payload.ToolCall != nil {
			toolName = payload.ToolCall.Name
		}
		rec.CurrentTool = toolName
		rec.CurrentToolLabel = FriendlyToolLabel(toolName)
		rec.CurrentDetail = ExtractToolDetail(payload.ToolCall)
		rec.LastError = ""
		rec.FinishedAt = 0
		appendEvent(st, TimelineEvent{
			Time:           nowMs,
			ConversationID: convID,
			Kind:           "tool",
			Label:          rec.CurrentToolLabel,
			Detail:         rec.CurrentDetail,
		})

	case "PostToolUse":
		toolName := rec.CurrentTool
		if payload.ToolCall != nil && payload.ToolCall.Name != "" {
			toolName = payload.ToolCall.Name
		}
		if strings.TrimSpace(payload.Error) != "" {
			rec.Status = StatusError
			rec.ErrorCount++
			rec.LastError = SanitizeSnippet(payload.Error, 110)
			rec.CurrentTool = toolName
			rec.CurrentToolLabel = FriendlyToolLabel(toolName) + " 报错"
			rec.CurrentDetail = rec.LastError
			appendEvent(st, TimelineEvent{
				Time:           nowMs,
				ConversationID: convID,
				Kind:           "error",
				Label:          FriendlyToolLabel(toolName) + " 报错",
				Detail:         rec.LastError,
			})
		} else {
			rec.Status = StatusThinking
			rec.CurrentToolLabel = "整理工具结果"
			rec.LastError = ""
		}

	case "PostInvocation":
		if rec.Status != StatusError && rec.Status != StatusCompleted {
			rec.Status = StatusThinking
		}

	case "Stop":
		rec.FullyIdle = payload.FullyIdle
		rec.TerminationReason = payload.TerminationReason
		rec.CurrentTool = ""
		reason := strings.ToUpper(strings.TrimSpace(payload.TerminationReason))
		if strings.TrimSpace(payload.Error) != "" || reason == "ERROR" || reason == "MAX_TOKEN_BUDGET_EXCEEDED" {
			rec.Status = StatusError
			rec.ErrorCount++
			if strings.TrimSpace(payload.Error) != "" {
				rec.LastError = SanitizeSnippet(payload.Error, 110)
			} else if reason == "MAX_TOKEN_BUDGET_EXCEEDED" {
				rec.LastError = "触发上下文预算上限，建议执行 /compact"
			} else {
				rec.LastError = "执行异常终止"
			}
			rec.CurrentToolLabel = "任务中断"
			rec.CurrentDetail = rec.LastError
			rec.FinishedAt = nowMs
			appendEvent(st, TimelineEvent{
				Time:           nowMs,
				ConversationID: convID,
				Kind:           "error",
				Label:          "任务异常停止",
				Detail:         rec.LastError,
			})
		} else if reason == "USER_CANCELED" {
			rec.Status = StatusIdle
			rec.CurrentToolLabel = "已取消"
			rec.CurrentDetail = rec.Title
			rec.FinishedAt = nowMs
		} else if !payload.FullyIdle {
			rec.Status = StatusBgRunning
			rec.CurrentToolLabel = "后台任务运行中"
			rec.CurrentDetail = rec.Title
			appendEvent(st, TimelineEvent{
				Time:           nowMs,
				ConversationID: convID,
				Kind:           "bg",
				Label:          "后台子任务进行中",
				Detail:         rec.Title,
			})
		} else {
			rec.Status = StatusCompleted
			rec.CurrentToolLabel = "任务已完成"
			rec.CurrentDetail = rec.Title
			rec.LastError = ""
			rec.FinishedAt = nowMs
			st.TotalCompleted++
			appendEvent(st, TimelineEvent{
				Time:           nowMs,
				ConversationID: convID,
				Kind:           "done",
				Label:          "任务全部完工",
				Detail:         rec.Title,
			})
		}
	}

	if (rec.ContextLevel == "high" || rec.ContextLevel == "critical") && rec.ContextLevel != prevCtxLevel {
		appendEvent(st, TimelineEvent{
			Time:           nowMs,
			ConversationID: convID,
			Kind:           "context",
			Label:          fmt.Sprintf("上下文水位 %d%%", rec.ContextPct),
			Detail:         "建议适时 /compact 保持流畅",
		})
	}

	// Prune stale sessions older than 2 hours
	cutoff := nowMs - int64((2 * time.Hour).Milliseconds())
	for id, s := range st.Sessions {
		if s == nil || s.UpdatedAt < cutoff {
			delete(st.Sessions, id)
		}
	}

	st.UpdatedAt = nowMs
	if err := saveStoreAtomic(statePath, st); err != nil {
		return st, err
	}
	return st, nil
}

func statusPriority(status string) int {
	switch status {
	case StatusError:
		return 5
	case StatusRunningTool:
		return 4
	case StatusThinking:
		return 3
	case StatusBgRunning:
		return 2
	case StatusCompleted:
		return 1
	default:
		return 0
	}
}

func BuildSnapshot(st *StateStore, now time.Time, wsInstalled, globalInstalled bool) AggregatedSnapshot {
	snap := AggregatedSnapshot{
		Connected:              wsInstalled || globalInstalled || (st != nil && st.UpdatedAt > 0),
		WorkspaceHookInstalled: wsInstalled,
		GlobalHookInstalled:    globalInstalled,
		PrimaryStatus:          StatusIdle,
		Sessions:               make([]*SessionRecord, 0),
		RecentEvents:           make([]TimelineEvent, 0),
	}
	if st == nil {
		return snap
	}

	snap.TotalCompleted = st.TotalCompleted
	snap.TotalToolCalls = st.TotalToolCalls
	snap.UpdatedAt = st.UpdatedAt
	if len(st.RecentEvents) > 0 {
		snap.RecentEvents = append(snap.RecentEvents, st.RecentEvents...)
	}

	nowMs := now.UnixMilli()
	runningTimeoutMs := int64((12 * time.Minute).Milliseconds())
	recentDoneWindowMs := int64((15 * time.Minute).Milliseconds())

	list := make([]*SessionRecord, 0, len(st.Sessions))
	for _, s := range st.Sessions {
		if s == nil {
			continue
		}
		cp := *s
		age := nowMs - cp.UpdatedAt
		// Downgrade abandoned thinking/tool sessions after 12 min without any hook heartbeat
		if (cp.Status == StatusThinking || cp.Status == StatusRunningTool || cp.Status == StatusBgRunning) && age > runningTimeoutMs {
			cp.Status = StatusIdle
		}
		// Completed sessions stay highlighted for 15 min, then cool down to idle
		if cp.Status == StatusCompleted && age > recentDoneWindowMs {
			cp.Status = StatusIdle
		}
		list = append(list, &cp)
	}

	sort.Slice(list, func(i, j int) bool {
		if list[i].UpdatedAt != list[j].UpdatedAt {
			return list[i].UpdatedAt > list[j].UpdatedAt
		}
		return list[i].ConversationID < list[j].ConversationID
	})

	if len(list) > 8 {
		list = list[:8]
	}
	snap.Sessions = list

	var best *SessionRecord
	for _, s := range list {
		if s.Status != StatusIdle {
			snap.ActiveCount++
		}
		if s.Status == StatusThinking || s.Status == StatusRunningTool || s.Status == StatusBgRunning {
			snap.RunningCount++
		}
		if best == nil {
			best = s
			continue
		}
		pCur := statusPriority(s.Status)
		pBest := statusPriority(best.Status)
		if pCur > pBest || (pCur == pBest && s.UpdatedAt > best.UpdatedAt) {
			best = s
		}
	}

	if best != nil {
		snap.Primary = best
		snap.PrimaryStatus = best.Status
	}
	return snap
}
