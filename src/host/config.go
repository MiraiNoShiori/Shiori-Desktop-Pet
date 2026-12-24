package main

import (
	"encoding/json"
	"os"
	"path/filepath"
)

type PetConfig struct {
	X                  int32   `json:"x"`
	Y                  int32   `json:"y"`
	HasPosition        bool    `json:"hasPosition"`
	Scale              float64 `json:"scale"`
	Mode               string  `json:"mode"` // "vrm" | "live2d" | "chibi"
	VrmFile            string  `json:"vrmFile"`
	Form               string  `json:"form"`
	Framing            string  `json:"framing"`
	FadeOnHover        bool    `json:"fadeOnHover"`
	RoamEnabled        bool    `json:"roamEnabled"`
	ChristmasMode      bool    `json:"christmasMode"`
	Locked             bool    `json:"locked"`
	GhostMode          bool    `json:"ghostMode"`
	Affection          int     `json:"affection"`
	AutoHideFullscreen bool    `json:"autoHideFullscreen"`
	AutoOutfitByTime   bool    `json:"autoOutfitByTime"`
	ChimeEnabled       bool    `json:"chimeEnabled"`
	BreakReminderMin   int     `json:"breakReminderMin"`
	LanEnabled         bool    `json:"lanEnabled"`
	LanPort            int     `json:"lanPort"`
	LanToken           string  `json:"lanToken"`
}

func DefaultConfig() PetConfig {
	return PetConfig{
		Scale:              1.0,
		Mode:               "vrm",
		Form:               "maiden",
		Framing:            "bust",
		FadeOnHover:        false,
		RoamEnabled:        true,
		AutoHideFullscreen: true,
		AutoOutfitByTime:   false,
		ChimeEnabled:       true,
		BreakReminderMin:   45,
		LanEnabled:         false,
		LanPort:            1225,
	}
}

func NormalizeConfig(cfg PetConfig) PetConfig {
	if cfg.Scale < 0.5 || cfg.Scale > 2.0 {
		cfg.Scale = 1.0
	}
	if cfg.Mode != "vrm" && cfg.Mode != "live2d" && cfg.Mode != "chibi" {
		cfg.Mode = "vrm"
	}
	if cfg.Form != "maiden" && cfg.Form != "petite" {
		cfg.Form = "maiden"
	}
	if cfg.Framing != "bust" && cfg.Framing != "full" {
		cfg.Framing = "bust"
	}
	if cfg.Affection < 0 {
		cfg.Affection = 0
	}
	if cfg.BreakReminderMin < 0 || cfg.BreakReminderMin > 240 {
		cfg.BreakReminderMin = 45
	}
	if cfg.LanPort < 1024 || cfg.LanPort > 65535 {
		cfg.LanPort = 1225
	}
	if cfg.LanToken == "" {
		cfg.LanToken = GeneratePinToken()
	}
	return cfg
}

// ResolveAppPaths locates modelsDir and configPath relative to the executable.
// Supports both standalone layout (<exe>/assets/models, <exe>/data/config.json)
// and E:\Gemini\<Project>\bin\shiori-pet.exe layout (../assets/models, ../data/config.json).
func ResolveAppPaths(exePath string) (baseDir, modelsDir, configPath, webViewDataDir string) {
	exeDir := filepath.Dir(exePath)
	baseDir = exeDir

	// Check if assets/models sits next to the binary
	directModels := filepath.Join(exeDir, "assets", "models")
	parentDir := filepath.Dir(exeDir)
	parentModels := filepath.Join(parentDir, "assets", "models")
	parentAssets := filepath.Join(parentDir, "assets")

	if dirExists(directModels) {
		modelsDir = directModels
		baseDir = exeDir
	} else if dirExists(parentModels) {
		modelsDir = parentModels
		baseDir = parentDir
	} else if filepath.Base(exeDir) == "bin" && dirExists(parentAssets) {
		modelsDir = parentModels
		baseDir = parentDir
	} else if dirExists(filepath.Join(parentDir, "..", "assets")) {
		// Dev run from src/host/
		rootDir := filepath.Clean(filepath.Join(exeDir, "..", ".."))
		baseDir = rootDir
		modelsDir = filepath.Join(rootDir, "assets", "models")
	} else {
		modelsDir = directModels
		baseDir = exeDir
	}

	dataDir := filepath.Join(baseDir, "data")
	configPath = filepath.Join(dataDir, "config.json")
	webViewDataDir = filepath.Join(dataDir, "webview2-cache")
	return baseDir, modelsDir, configPath, webViewDataDir
}

func dirExists(p string) bool {
	info, err := os.Stat(p)
	return err == nil && info.IsDir()
}

func LoadConfig(path string) (PetConfig, error) {
	cfg := DefaultConfig()
	raw, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			return cfg, nil
		}
		return cfg, err
	}
	if err := json.Unmarshal(raw, &cfg); err != nil {
		return DefaultConfig(), err
	}
	return NormalizeConfig(cfg), nil
}

func SaveConfig(path string, cfg PetConfig) error {
	cfg = NormalizeConfig(cfg)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	data, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}
