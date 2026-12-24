package agystate

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
)

const HookKeyName = "shiori-desktop-pet"

func BuildHookEntry(hookExePath string) map[string]any {
	absExe, err := filepath.Abs(hookExePath)
	if err == nil {
		hookExePath = absExe
	}
	cmd := fmt.Sprintf(`"%s"`, hookExePath)
	handler := map[string]any{
		"type":    "command",
		"command": cmd,
		"timeout": 5,
	}
	return map[string]any{
		"enabled":      true,
		"SessionStart": []any{handler},
		"PreInvocation": []any{handler},
		"PreToolUse": []any{
			map[string]any{
				"matcher": "*",
				"hooks":   []any{handler},
			},
		},
		"PostToolUse": []any{
			map[string]any{
				"matcher": "*",
				"hooks":   []any{handler},
			},
		},
		"Stop": []any{handler},
	}
}

func DefaultGlobalHooksPath() string {
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return ""
	}
	return filepath.Join(home, ".gemini", "config", "hooks.json")
}

func DefaultWorkspaceHooksPath(workspaceRoot string) string {
	if workspaceRoot == "" {
		return ""
	}
	return filepath.Join(workspaceRoot, ".agents", "hooks.json")
}

func readHooksMap(hooksJSONPath string) (map[string]any, error) {
	out := make(map[string]any)
	raw, err := os.ReadFile(hooksJSONPath)
	if err != nil {
		if os.IsNotExist(err) {
			return out, nil
		}
		return nil, err
	}
	if len(raw) == 0 {
		return out, nil
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, err
	}
	return out, nil
}

func writeHooksMap(hooksJSONPath string, m map[string]any) error {
	if err := os.MkdirAll(filepath.Dir(hooksJSONPath), 0o755); err != nil {
		return err
	}
	data, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		return err
	}
	data = append(data, '\n')
	tmp := hooksJSONPath + ".tmp"
	if err := os.WriteFile(tmp, data, 0o644); err != nil {
		return err
	}
	if err := os.Rename(tmp, hooksJSONPath); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	return nil
}

// InstallHooksFile merges the shiori-desktop-pet hook entry into hooks.json without removing existing hooks.
func InstallHooksFile(hooksJSONPath, hookExePath string) error {
	if hooksJSONPath == "" {
		return fmt.Errorf("empty hooks.json path")
	}
	m, err := readHooksMap(hooksJSONPath)
	if err != nil {
		return fmt.Errorf("parse existing %s: %w", hooksJSONPath, err)
	}
	m[HookKeyName] = BuildHookEntry(hookExePath)
	return writeHooksMap(hooksJSONPath, m)
}

func UninstallHooksFile(hooksJSONPath string) error {
	if hooksJSONPath == "" {
		return nil
	}
	m, err := readHooksMap(hooksJSONPath)
	if err != nil {
		return err
	}
	if _, ok := m[HookKeyName]; !ok {
		return nil
	}
	delete(m, HookKeyName)
	return writeHooksMap(hooksJSONPath, m)
}

func IsHookInstalled(hooksJSONPath string) bool {
	if hooksJSONPath == "" {
		return false
	}
	m, err := readHooksMap(hooksJSONPath)
	if err != nil {
		return false
	}
	entry, ok := m[HookKeyName].(map[string]any)
	if !ok {
		return false
	}
	if enabled, ok := entry["enabled"].(bool); ok && !enabled {
		return false
	}
	return true
}
