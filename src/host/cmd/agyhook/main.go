package main

import (
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"

	"shiori-pet/agystate"
)

func resolvePaths() (baseDir, statePath, hookExe string) {
	exe, err := os.Executable()
	if err != nil {
		exe = "."
	}
	absExe, err := filepath.Abs(exe)
	if err == nil {
		exe = absExe
	}
	exeDir := filepath.Dir(exe)
	if strings.EqualFold(filepath.Base(exeDir), "bin") {
		baseDir = filepath.Dir(exeDir)
	} else {
		baseDir = exeDir
	}
	statePath = filepath.Join(baseDir, "data", "agy_state.json")
	return baseDir, statePath, exe
}

func main() {
	baseDir, statePath, hookExe := resolvePaths()

	if len(os.Args) > 1 {
		cmd := strings.ToLower(strings.TrimSpace(os.Args[1]))
		switch cmd {
		case "install-workspace":
			wsRoot := filepath.Dir(baseDir) // default E:\Gemini when baseDir is E:\Gemini\Shiori-Desktop-Pet
			if len(os.Args) > 2 && strings.TrimSpace(os.Args[2]) != "" {
				wsRoot = os.Args[2]
			}
			dst := agystate.DefaultWorkspaceHooksPath(wsRoot)
			if err := agystate.InstallHooksFile(dst, hookExe); err != nil {
				fmt.Fprintf(os.Stderr, "install-workspace error: %v\n", err)
				os.Exit(1)
			}
			fmt.Printf("Installed Shiori Antigravity hooks at %s\n", dst)
			return

		case "uninstall-workspace":
			wsRoot := filepath.Dir(baseDir)
			if len(os.Args) > 2 && strings.TrimSpace(os.Args[2]) != "" {
				wsRoot = os.Args[2]
			}
			dst := agystate.DefaultWorkspaceHooksPath(wsRoot)
			if err := agystate.UninstallHooksFile(dst); err != nil {
				fmt.Fprintf(os.Stderr, "uninstall-workspace error: %v\n", err)
				os.Exit(1)
			}
			fmt.Printf("Removed Shiori Antigravity hooks from %s\n", dst)
			return

		case "install-global":
			dst := agystate.DefaultGlobalHooksPath()
			if err := agystate.InstallHooksFile(dst, hookExe); err != nil {
				fmt.Fprintf(os.Stderr, "install-global error: %v\n", err)
				os.Exit(1)
			}
			fmt.Printf("Installed global Shiori Antigravity hooks at %s\n", dst)
			return

		case "uninstall-global":
			dst := agystate.DefaultGlobalHooksPath()
			if err := agystate.UninstallHooksFile(dst); err != nil {
				fmt.Fprintf(os.Stderr, "uninstall-global error: %v\n", err)
				os.Exit(1)
			}
			fmt.Printf("Removed global Shiori Antigravity hooks from %s\n", dst)
			return

		case "status":
			wsPath := agystate.DefaultWorkspaceHooksPath(filepath.Dir(baseDir))
			glPath := agystate.DefaultGlobalHooksPath()
			st, _ := agystate.LoadStore(statePath)
			snap := agystate.BuildSnapshot(st, time.Now(), agystate.IsHookInstalled(wsPath), agystate.IsHookInstalled(glPath))
			enc := json.NewEncoder(os.Stdout)
			enc.SetIndent("", "  ")
			_ = enc.Encode(snap)
			return

		case "simulate":
			mode := "done"
			if len(os.Args) > 2 {
				mode = strings.ToLower(strings.TrimSpace(os.Args[2]))
			}
			runSimulate(statePath, mode)
			return
		}
	}

	// Standard Antigravity lifecycle hook mode: read camelCase JSON from stdin, update state, emit {}
	raw, err := io.ReadAll(io.LimitReader(os.Stdin, 1<<20))
	if err == nil && len(raw) > 0 {
		var payload agystate.HookPayload
		if json.Unmarshal(raw, &payload) == nil && payload.HookEventName != "" {
			_, _ = agystate.ApplyHookEvent(statePath, payload, time.Now())
		}
	}

	// Strictly emit valid empty protojson object and exit 0 so we never block Antigravity
	_, _ = os.Stdout.WriteString("{}\n")
}

func runSimulate(statePath, mode string) {
	now := time.Now()
	conv := "sim-shiori-demo"
	var p agystate.HookPayload
	p.ConversationID = conv
	p.WorkspacePaths = []string{`E:\Gemini`}
	p.ModelName = "Gemini Pro"
	p.LastUserInput = "完善 Shiori 专属 Antigravity 联动与手机看板"

	switch mode {
	case "thinking":
		p.HookEventName = "PreInvocation"
		p.InvocationNum = 0
		p.InitialNumSteps = 14
	case "tool":
		p.HookEventName = "PreToolUse"
		p.StepIdx = 18
		p.ToolCall = &agystate.ToolCallPayload{
			ID:   "sim_01",
			Name: "run_command",
			Args: map[string]any{"toolSummary": "Go 单元测试与前端打包验证"},
		}
	case "error":
		p.HookEventName = "PostToolUse"
		p.StepIdx = 19
		p.ToolCall = &agystate.ToolCallPayload{ID: "sim_01", Name: "run_command"}
		p.Error = "exit status 1: test failed"
	case "bg":
		p.HookEventName = "Stop"
		p.StepIdx = 22
		p.TerminationReason = "NO_TOOL_CALL"
		p.FullyIdle = false
	case "context_high":
		p.HookEventName = "PreInvocation"
		p.InvocationNum = 4
		p.InitialNumSteps = 128
	case "idle":
		p.HookEventName = "Stop"
		p.TerminationReason = "USER_CANCELED"
		p.FullyIdle = true
	default: // "done"
		p.HookEventName = "Stop"
		p.StepIdx = 24
		p.TerminationReason = "NO_TOOL_CALL"
		p.FullyIdle = true
	}

	st, err := agystate.ApplyHookEvent(statePath, p, now)
	if err != nil {
		fmt.Fprintf(os.Stderr, "simulate error: %v\n", err)
		os.Exit(1)
	}
	fmt.Printf("Simulated %q event (sessions=%d, totalCompleted=%d)\n", mode, len(st.Sessions), st.TotalCompleted)
}
