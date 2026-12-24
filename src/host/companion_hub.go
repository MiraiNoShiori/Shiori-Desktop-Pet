package main

import (
	"crypto/rand"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"shiori-pet/agystate"
)

type RemoteCommand struct {
	Action string `json:"action"` // "vrma" | "vrm" | "mode" | "framing" | "fade" | "say" | "chime" | "autoOutfit" | "simulate"
	Value  string `json:"value"`
	Tag    string `json:"tag"`
}

type CompanionPetState struct {
	Mode               string `json:"mode"`
	VrmFile            string `json:"vrmFile"`
	VrmLabel           string `json:"vrmLabel"`
	Framing            string `json:"framing"`
	FadeOnHover        bool   `json:"fadeOnHover"`
	AutoHideFullscreen bool   `json:"autoHideFullscreen"`
	AutoOutfitByTime   bool   `json:"autoOutfitByTime"`
	ChimeEnabled       bool   `json:"chimeEnabled"`
	BreakReminderMin   int    `json:"breakReminderMin"`
	LanEnabled         bool   `json:"lanEnabled"`
	LanPort            int    `json:"lanPort"`
	LanIP              string `json:"lanIP"`
	LanURL             string `json:"lanURL"`
	LanToken           string `json:"lanToken"`
	LocalURL           string `json:"localURL"`
}

type CompanionSnapshot struct {
	UpdatedAt int64                       `json:"updatedAt"`
	Agy       agystate.AggregatedSnapshot `json:"agy"`
	Scene     SceneSnapshot               `json:"scene"`
	Diary     CompanionDiaryData          `json:"diary"`
	Pet       CompanionPetState           `json:"pet"`
	VrmList   []VrmCatalogEntry           `json:"vrmList"`
	VrmaList  []VrmaCatalogEntry          `json:"vrmaList"`
}

type CompanionHub struct {
	mu sync.RWMutex

	baseDir          string
	vrmDir           string
	animDir          string
	assetsRoot       string
	agyStatePath     string
	hookExePath      string
	workspaceRoot    string
	diary            *CompanionDiary
	lastAgyModTime   time.Time
	lastAgySnap      agystate.AggregatedSnapshot
	lastSceneSnap    SceneSnapshot
	petState         CompanionPetState
	onRemoteCommand  func(RemoteCommand) error
	lastKnownDoneTot int
	doneInit         bool

	// Optional LAN server for mobile dashboard
	lanMu       sync.Mutex
	lanListener net.Listener
	lanServer   *http.Server
	lanPort     int
	lanToken    string
	lanHandler  http.Handler
}

func GeneratePinToken() string {
	const alphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"
	b := make([]byte, 6)
	_, err := rand.Read(b)
	if err != nil {
		return "SHIORI"
	}
	out := make([]byte, 6)
	for i := range b {
		out[i] = alphabet[int(b[i])%len(alphabet)]
	}
	return string(out)
}

func DetectBestLanIPv4() string {
	ifaces, err := net.Interfaces()
	if err != nil {
		return "127.0.0.1"
	}
	best := ""
	bestScore := -1
	for _, iface := range ifaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		nameLower := strings.ToLower(iface.Name)
		isVirtual := strings.Contains(nameLower, "vethernet") ||
			strings.Contains(nameLower, "wsl") ||
			strings.Contains(nameLower, "docker") ||
			strings.Contains(nameLower, "vmware") ||
			strings.Contains(nameLower, "virtual") ||
			strings.Contains(nameLower, "tailscale") ||
			strings.Contains(nameLower, "meta")

		addrs, err := iface.Addrs()
		if err != nil {
			continue
		}
		for _, a := range addrs {
			var ip net.IP
			switch v := a.(type) {
			case *net.IPNet:
				ip = v.IP
			case *net.IPAddr:
				ip = v.IP
			}
			ip4 := ip.To4()
			if ip4 == nil || ip4.IsLoopback() || ip4.IsLinkLocalUnicast() {
				continue
			}
			score := 10
			if ip4[0] == 192 && ip4[1] == 168 {
				score = 100
			} else if ip4[0] == 10 {
				score = 80
			} else if ip4[0] == 172 && ip4[1] >= 16 && ip4[1] <= 31 {
				score = 70
			}
			if isVirtual {
				score -= 60
			}
			if strings.Contains(nameLower, "wi-fi") || strings.Contains(nameLower, "wlan") || strings.Contains(nameLower, "ethernet") || strings.Contains(nameLower, "以太网") {
				score += 20
			}
			if score > bestScore {
				bestScore = score
				best = ip4.String()
			}
		}
	}
	if best == "" {
		return "127.0.0.1"
	}
	return best
}

func NewCompanionHub(baseDir, modelsDir string, cfg PetConfig, diary *CompanionDiary) *CompanionHub {
	assetsRoot := filepath.Dir(modelsDir)
	vrmDir := filepath.Join(assetsRoot, "vrm")
	animDir := filepath.Join(vrmDir, "animations")
	hookExe := filepath.Join(baseDir, "bin", "shiori-agy-hook.exe")
	wsRoot := filepath.Dir(baseDir)

	h := &CompanionHub{
		baseDir:       baseDir,
		vrmDir:        vrmDir,
		animDir:       animDir,
		assetsRoot:    assetsRoot,
		agyStatePath:  filepath.Join(baseDir, "data", "agy_state.json"),
		hookExePath:   hookExe,
		workspaceRoot: wsRoot,
		diary:         diary,
		lanToken:      cfg.LanToken,
		lanPort:       cfg.LanPort,
		lastSceneSnap: SceneSnapshot{
			Category:  "desktop",
			Label:     "桌面待机",
			LateNight: IsLateNightTime(time.Now()),
		},
	}
	h.UpdatePetConfig(cfg, "")
	_, _, _ = h.PollAgyState(time.Now(), true)
	return h
}

func (h *CompanionHub) SetRemoteCommandHandler(fn func(RemoteCommand) error) {
	h.mu.Lock()
	h.onRemoteCommand = fn
	h.mu.Unlock()
}

func (h *CompanionHub) UpdatePetConfig(cfg PetConfig, localURL string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if localURL != "" {
		h.petState.LocalURL = localURL
	}
	lanIP := DetectBestLanIPv4()
	lanPort := cfg.LanPort
	if lanPort <= 0 {
		lanPort = 1225
	}
	h.lanPort = lanPort
	h.lanToken = cfg.LanToken

	vrmFile := cfg.VrmFile
	if vrmFile == "" {
		vrms := ListVrmCatalog(h.vrmDir, h.assetsRoot)
		if len(vrms) > 0 {
			vrmFile = vrms[0].Name
		}
	}
	h.petState.Mode = cfg.Mode
	h.petState.VrmFile = vrmFile
	h.petState.VrmLabel = friendlyVrmMenuLabel(vrmFile)
	h.petState.Framing = cfg.Framing
	h.petState.FadeOnHover = cfg.FadeOnHover
	h.petState.AutoHideFullscreen = cfg.AutoHideFullscreen
	h.petState.AutoOutfitByTime = cfg.AutoOutfitByTime
	h.petState.ChimeEnabled = cfg.ChimeEnabled
	h.petState.BreakReminderMin = cfg.BreakReminderMin
	h.petState.LanEnabled = cfg.LanEnabled
	h.petState.LanPort = lanPort
	h.petState.LanIP = lanIP
	h.petState.LanToken = cfg.LanToken
	if cfg.LanEnabled {
		h.petState.LanURL = fmt.Sprintf("http://%s:%d/mobile.html?token=%s", lanIP, lanPort, cfg.LanToken)
	} else if h.petState.LocalURL != "" {
		h.petState.LanURL = fmt.Sprintf("%s/mobile.html", h.petState.LocalURL)
	}
}

func (h *CompanionHub) UpdateScene(snap SceneSnapshot) {
	h.mu.Lock()
	h.lastSceneSnap = snap
	h.mu.Unlock()
}

// PollAgyState reads data/agy_state.json when changed and returns (snapshot, changed, newlyCompletedTitle).
func (h *CompanionHub) PollAgyState(now time.Time, force bool) (agystate.AggregatedSnapshot, bool, string) {
	wsInstalled := agystate.IsHookInstalled(agystate.DefaultWorkspaceHooksPath(h.workspaceRoot))
	glInstalled := agystate.IsHookInstalled(agystate.DefaultGlobalHooksPath())

	info, err := os.Stat(h.agyStatePath)
	h.mu.RLock()
	prevMod := h.lastAgyModTime
	prevSnap := h.lastAgySnap
	h.mu.RUnlock()

	if !force && err == nil && info.ModTime().Equal(prevMod) &&
		prevSnap.WorkspaceHookInstalled == wsInstalled &&
		prevSnap.GlobalHookInstalled == glInstalled {
		return prevSnap, false, ""
	}
	if !force && err != nil && os.IsNotExist(err) &&
		prevSnap.UpdatedAt == 0 &&
		prevSnap.WorkspaceHookInstalled == wsInstalled &&
		prevSnap.GlobalHookInstalled == glInstalled {
		return prevSnap, false, ""
	}

	st, _ := agystate.LoadStore(h.agyStatePath)
	snap := agystate.BuildSnapshot(st, now, wsInstalled, glInstalled)

	var newlyCompletedTitle string
	h.mu.Lock()
	if err == nil {
		h.lastAgyModTime = info.ModTime()
	}
	if !h.doneInit {
		h.doneInit = true
		h.lastKnownDoneTot = snap.TotalCompleted
	} else if snap.TotalCompleted > h.lastKnownDoneTot {
		h.lastKnownDoneTot = snap.TotalCompleted
		if snap.Primary != nil {
			newlyCompletedTitle = snap.Primary.Title
		} else {
			newlyCompletedTitle = "Antigravity 任务"
		}
	}
	h.lastAgySnap = snap
	h.mu.Unlock()

	if newlyCompletedTitle != "" && h.diary != nil {
		h.diary.RecordTaskCompleted(newlyCompletedTitle, now)
	}
	return snap, true, newlyCompletedTitle
}

func (h *CompanionHub) Snapshot() CompanionSnapshot {
	h.mu.RLock()
	agy := h.lastAgySnap
	scene := h.lastSceneSnap
	pet := h.petState
	h.mu.RUnlock()

	var diaryData CompanionDiaryData
	if h.diary != nil {
		diaryData = h.diary.Snapshot()
	}
	return CompanionSnapshot{
		UpdatedAt: time.Now().UnixMilli(),
		Agy:       agy,
		Scene:     scene,
		Diary:     diaryData,
		Pet:       pet,
		VrmList:   ListVrmCatalog(h.vrmDir, h.assetsRoot),
		VrmaList:  ListVrmaCatalog(h.animDir),
	}
}

func (h *CompanionHub) InstallWorkspaceHook() error {
	return agystate.InstallHooksFile(agystate.DefaultWorkspaceHooksPath(h.workspaceRoot), h.hookExePath)
}

func (h *CompanionHub) InstallGlobalHook() error {
	return agystate.InstallHooksFile(agystate.DefaultGlobalHooksPath(), h.hookExePath)
}

func (h *CompanionHub) UninstallGlobalHook() error {
	return agystate.UninstallHooksFile(agystate.DefaultGlobalHooksPath())
}

func (h *CompanionHub) SimulateAgyEvent(mode string) (agystate.AggregatedSnapshot, error) {
	now := time.Now()
	p := agystate.HookPayload{
		ConversationID: "sim-shiori-demo",
		WorkspacePaths: []string{h.workspaceRoot},
		ModelName:      "Gemini Pro",
		LastUserInput:  "完善 Shiori 专属 Antigravity 联动与手机看板",
	}
	switch strings.ToLower(strings.TrimSpace(mode)) {
	case "thinking":
		p.HookEventName = "PreInvocation"
		p.InvocationNum = 0
		p.InitialNumSteps = 14
	case "tool":
		p.HookEventName = "PreToolUse"
		p.StepIdx = 18
		p.ToolCall = &agystate.ToolCallPayload{
			ID:   "sim_tool",
			Name: "run_command",
			Args: map[string]any{"toolSummary": "运行 Go 单元测试与前端打包"},
		}
	case "error":
		p.HookEventName = "PostToolUse"
		p.StepIdx = 19
		p.ToolCall = &agystate.ToolCallPayload{ID: "sim_tool", Name: "run_command"}
		p.Error = "exit status 1: mock verification failure"
	case "bg":
		p.HookEventName = "Stop"
		p.StepIdx = 22
		p.TerminationReason = "NO_TOOL_CALL"
		p.FullyIdle = false
	case "context_high":
		p.HookEventName = "PreInvocation"
		p.InvocationNum = 5
		p.InitialNumSteps = 132
	case "idle":
		p.HookEventName = "Stop"
		p.TerminationReason = "USER_CANCELED"
		p.FullyIdle = true
	default:
		p.HookEventName = "Stop"
		p.StepIdx = 24
		p.TerminationReason = "NO_TOOL_CALL"
		p.FullyIdle = true
	}
	if _, err := agystate.ApplyHookEvent(h.agyStatePath, p, now); err != nil {
		return agystate.AggregatedSnapshot{}, err
	}
	snap, _, _ := h.PollAgyState(now, true)
	return snap, nil
}

func isLoopbackRemote(remoteAddr string) bool {
	host, _, err := net.SplitHostPort(remoteAddr)
	if err != nil {
		host = remoteAddr
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

func (h *CompanionHub) authorizeRequest(r *http.Request) bool {
	if isLoopbackRemote(r.RemoteAddr) {
		return true
	}
	h.mu.RLock()
	expected := strings.TrimSpace(h.lanToken)
	h.mu.RUnlock()
	if expected == "" {
		return false
	}
	got := strings.TrimSpace(r.Header.Get("X-Shiori-Token"))
	if got == "" {
		got = strings.TrimSpace(r.URL.Query().Get("token"))
	}
	return strings.EqualFold(got, expected)
}

func (h *CompanionHub) RegisterRoutes(mux *http.ServeMux) {
	mux.HandleFunc("/api/companion/snapshot", func(w http.ResponseWriter, r *http.Request) {
		if !h.authorizeRequest(r) {
			http.Error(w, "invalid or missing token", http.StatusUnauthorized)
			return
		}
		// Refresh AGY file state on demand so web/mobile clients see fresh data immediately
		_, _, _ = h.PollAgyState(time.Now(), false)
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		_ = json.NewEncoder(w).Encode(h.Snapshot())
	})

	mux.HandleFunc("/api/agy/state", func(w http.ResponseWriter, r *http.Request) {
		if !h.authorizeRequest(r) {
			http.Error(w, "invalid or missing token", http.StatusUnauthorized)
			return
		}
		snap, _, _ := h.PollAgyState(time.Now(), false)
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		_ = json.NewEncoder(w).Encode(snap)
	})

	mux.HandleFunc("/api/agy/simulate", func(w http.ResponseWriter, r *http.Request) {
		if !h.authorizeRequest(r) {
			http.Error(w, "invalid or missing token", http.StatusUnauthorized)
			return
		}
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		mode := r.URL.Query().Get("mode")
		if mode == "" {
			var body struct {
				Mode string `json:"mode"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			mode = body.Mode
		}
		snap, err := h.SimulateAgyEvent(mode)
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "agy": snap})
	})

	mux.HandleFunc("/api/remote/command", func(w http.ResponseWriter, r *http.Request) {
		if !h.authorizeRequest(r) {
			http.Error(w, "invalid or missing token", http.StatusUnauthorized)
			return
		}
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		var cmd RemoteCommand
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192)).Decode(&cmd); err != nil {
			http.Error(w, "invalid json", http.StatusBadRequest)
			return
		}
		if cmd.Action == "simulate" {
			snap, err := h.SimulateAgyEvent(cmd.Value)
			if err != nil {
				http.Error(w, err.Error(), http.StatusInternalServerError)
				return
			}
			w.Header().Set("Content-Type", "application/json; charset=utf-8")
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "agy": snap})
			return
		}

		h.mu.RLock()
		handler := h.onRemoteCommand
		h.mu.RUnlock()
		if handler == nil {
			w.Header().Set("Content-Type", "application/json; charset=utf-8")
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "queued": false})
			return
		}
		if err := handler(cmd); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true})
	})
}

func (h *CompanionHub) SetLanHandler(handler http.Handler) {
	h.lanMu.Lock()
	h.lanHandler = handler
	h.lanMu.Unlock()
}

func (h *CompanionHub) SyncLanServer(enabled bool, port int) error {
	h.lanMu.Lock()
	defer h.lanMu.Unlock()

	if port <= 0 {
		port = 1225
	}
	if !enabled {
		if h.lanServer != nil {
			_ = h.lanServer.Close()
			h.lanServer = nil
			h.lanListener = nil
		}
		return nil
	}
	if h.lanServer != nil && h.lanPort == port {
		return nil
	}
	if h.lanServer != nil {
		_ = h.lanServer.Close()
		h.lanServer = nil
		h.lanListener = nil
	}
	if h.lanHandler == nil {
		return fmt.Errorf("lan handler not initialized")
	}

	ln, err := net.Listen("tcp", fmt.Sprintf("0.0.0.0:%d", port))
	if err != nil {
		return err
	}
	srv := &http.Server{
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			// Gate non-static LAN routes with PIN token; allow /mobile.html shell to load so user can type PIN if needed
			p := r.URL.Path
			if strings.HasPrefix(p, "/api/") && !h.authorizeRequest(r) {
				http.Error(w, "invalid or missing LAN PIN token", http.StatusUnauthorized)
				return
			}
			// Never expose raw VRM/model upload endpoints on LAN
			if p == "/api/vrm/upload" || p == "/api/vrm/animations/upload" {
				http.Error(w, "upload disabled over LAN", http.StatusForbidden)
				return
			}
			h.lanHandler.ServeHTTP(w, r)
		}),
	}
	h.lanListener = ln
	h.lanServer = srv
	h.lanPort = port
	go func() {
		_ = srv.Serve(ln)
	}()
	return nil
}

func (h *CompanionHub) Close() {
	_ = h.SyncLanServer(false, 0)
}
