package agystate

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestHookLifecycleAndRedaction(t *testing.T) {
	dir := t.TempDir()
	statePath := filepath.Join(dir, "agy_state.json")
	t0 := time.Date(2026, 12, 24, 21, 10, 0, 0, time.Local)

	// 1. PreInvocation
	_, err := ApplyHookEvent(statePath, HookPayload{
		ConversationID:  "conv-1",
		WorkspacePaths:  []string{`E:\Gemini`},
		ModelName:       "Gemini Pro",
		LastUserInput:   "帮我把 Antigravity 任务状态绑定到桌宠",
		HookEventName:   "PreInvocation",
		InvocationNum:   0,
		InitialNumSteps: 10,
	}, t0)
	if err != nil {
		t.Fatalf("PreInvocation failed: %v", err)
	}

	// 2. PreToolUse with sensitive token in args
	_, err = ApplyHookEvent(statePath, HookPayload{
		ConversationID: "conv-1",
		HookEventName:  "PreToolUse",
		StepIdx:        12,
		ToolCall: &ToolCallPayload{
			ID:   "t1",
			Name: "run_command",
			Args: map[string]any{
				"toolSummary": "Deploy with Bearer eyJhbGciOiJIUzI1NiJ9.secret",
			},
		},
	}, t0.Add(2*time.Second))
	if err != nil {
		t.Fatalf("PreToolUse failed: %v", err)
	}

	st, err := LoadStore(statePath)
	if err != nil {
		t.Fatalf("LoadStore failed: %v", err)
	}
	rec := st.Sessions["conv-1"]
	if rec == nil || rec.Status != StatusRunningTool {
		t.Fatalf("expected running_tool, got %+v", rec)
	}
	if strings.Contains(rec.CurrentDetail, "eyJhbGci") {
		t.Fatalf("expected secret redaction, got %q", rec.CurrentDetail)
	}

	// 3. PostToolUse error
	_, err = ApplyHookEvent(statePath, HookPayload{
		ConversationID: "conv-1",
		HookEventName:  "PostToolUse",
		StepIdx:        12,
		ToolCall:       &ToolCallPayload{ID: "t1", Name: "run_command"},
		Error:          "exit status 1: API_KEY=supersecret123",
	}, t0.Add(4*time.Second))
	if err != nil {
		t.Fatalf("PostToolUse failed: %v", err)
	}

	st, _ = LoadStore(statePath)
	if st.Sessions["conv-1"].Status != StatusError {
		t.Fatalf("expected error status, got %s", st.Sessions["conv-1"].Status)
	}
	if strings.Contains(st.Sessions["conv-1"].LastError, "supersecret123") {
		t.Fatalf("expected error redaction, got %q", st.Sessions["conv-1"].LastError)
	}

	// 4. Stop with fullyIdle=true
	st, err = ApplyHookEvent(statePath, HookPayload{
		ConversationID:    "conv-1",
		HookEventName:     "Stop",
		StepIdx:           16,
		TerminationReason: "NO_TOOL_CALL",
		FullyIdle:         true,
	}, t0.Add(10*time.Second))
	if err != nil {
		t.Fatalf("Stop failed: %v", err)
	}
	if st.TotalCompleted != 1 || st.Sessions["conv-1"].Status != StatusCompleted {
		t.Fatalf("expected completed=1, got total=%d status=%s", st.TotalCompleted, st.Sessions["conv-1"].Status)
	}

	// 5. Parallel second session running takes priority over completed first session
	st, err = ApplyHookEvent(statePath, HookPayload{
		ConversationID: "conv-2",
		WorkspacePaths: []string{`E:\Gemini`},
		LastUserInput:  "第二路并发任务",
		HookEventName:  "PreInvocation",
		InvocationNum:  0,
	}, t0.Add(12*time.Second))
	if err != nil {
		t.Fatalf("conv-2 failed: %v", err)
	}
	snap := BuildSnapshot(st, t0.Add(15*time.Second), true, false)
	if snap.PrimaryStatus != StatusThinking || snap.RunningCount != 1 || snap.ActiveCount != 2 {
		t.Fatalf("unexpected snapshot: status=%s running=%d active=%d", snap.PrimaryStatus, snap.RunningCount, snap.ActiveCount)
	}
}

func TestInstallAndUninstallHooksPreservesOthers(t *testing.T) {
	dir := t.TempDir()
	hooksPath := filepath.Join(dir, ".agents", "hooks.json")
	if err := os.MkdirAll(filepath.Dir(hooksPath), 0o755); err != nil {
		t.Fatal(err)
	}
	existing := `{"other-hook":{"enabled":true,"Stop":[{"type":"command","command":"echo hi"}]}}`
	if err := os.WriteFile(hooksPath, []byte(existing), 0o644); err != nil {
		t.Fatal(err)
	}

	if err := InstallHooksFile(hooksPath, `E:\Gemini\Shiori-Desktop-Pet\bin\shiori-agy-hook.exe`); err != nil {
		t.Fatalf("InstallHooksFile failed: %v", err)
	}
	if !IsHookInstalled(hooksPath) {
		t.Fatalf("expected IsHookInstalled=true")
	}

	m, err := readHooksMap(hooksPath)
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := m["other-hook"]; !ok {
		t.Fatalf("existing other-hook was clobbered")
	}

	if err := UninstallHooksFile(hooksPath); err != nil {
		t.Fatalf("UninstallHooksFile failed: %v", err)
	}
	if IsHookInstalled(hooksPath) {
		t.Fatalf("expected IsHookInstalled=false after uninstall")
	}
	m2, _ := readHooksMap(hooksPath)
	if _, ok := m2["other-hook"]; !ok {
		t.Fatalf("existing other-hook lost on uninstall")
	}
}
