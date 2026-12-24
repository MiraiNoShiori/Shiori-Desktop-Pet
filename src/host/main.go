package main

import (
	"flag"
	"fmt"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"syscall"
	"time"
)

func main() {
	runtime.LockOSThread()

	webMode := flag.Bool("web", false, "run embedded local HTTP server without native desktop pet window")
	studioMode := flag.Bool("studio", false, "run local HTTP server and open Live2D Studio in default browser")
	pairMode := flag.Bool("pair", false, "open companion diary & mobile QR pairing console in browser")
	lanFlag := flag.Bool("lan", false, "enable LAN mobile dashboard listener on startup")
	noOpen := flag.Bool("no-open", false, "do not auto-launch browser in --studio/--web mode")
	port := flag.Int("port", 0, "preferred local HTTP port (defaults to 1224 in --studio/--web mode, random in pet mode)")
	debug := flag.Bool("debug", false, "enable WebView2 DevTools for debugging")
	flag.Parse()

	if *webMode || *studioMode || *pairMode {
		attachParentConsole()
	}

	exePath, err := os.Executable()
	if err != nil {
		exePath = "."
	}
	baseDir, modelsDir, configPath, webViewDataDir := ResolveAppPaths(exePath)
	cfg, _ := LoadConfig(configPath)
	if *lanFlag {
		cfg.LanEnabled = true
	}
	_ = SaveConfig(configPath, cfg)

	diaryPath := filepath.Join(baseDir, "data", "companion_diary.json")
	diary := NewCompanionDiary(diaryPath, cfg.Affection, time.Now())
	hub := NewCompanionHub(baseDir, modelsDir, cfg, diary)
	defer hub.Close()

	preferredPort := *port
	if (*webMode || *studioMode || *pairMode) && preferredPort == 0 {
		preferredPort = 1224
	}

	server, err := StartLocalServer(modelsDir, preferredPort, hub)
	if err != nil {
		fmt.Fprintf(os.Stderr, "shiori-pet: failed to start local server: %v\n", err)
		os.Exit(1)
	}
	defer server.Close()
	hub.UpdatePetConfig(cfg, server.URL())
	if cfg.LanEnabled {
		_ = hub.SyncLanServer(true, cfg.LanPort)
	}

	if *webMode || *studioMode || *pairMode {
		targetURL := server.URL()
		if *studioMode {
			targetURL = server.StudioURL(cfg.Form, cfg.Framing)
		} else if *pairMode {
			targetURL = server.PairURL()
		}
		fmt.Printf("Shiori Local Server listening at %s\n", targetURL)
		fmt.Printf("Serving models from: %s\n", modelsDir)
		if cfg.LanEnabled {
			snap := hub.Snapshot()
			fmt.Printf("Mobile LAN Dashboard: %s (PIN: %s)\n", snap.Pet.LanURL, snap.Pet.LanToken)
		}
		if !*noOpen {
			openURLInBrowser(targetURL)
		}
		sigCh := make(chan os.Signal, 1)
		signal.Notify(sigCh, os.Interrupt, syscall.SIGTERM)
		<-sigCh
		return
	}

	if err := RunPetDesktopHost(server, hub, diary, configPath, webViewDataDir, *debug); err != nil {
		fmt.Fprintf(os.Stderr, "shiori-pet: host error: %v\n", err)
		os.Exit(1)
	}
}
