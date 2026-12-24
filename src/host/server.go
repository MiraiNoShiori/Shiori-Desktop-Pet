package main

import (
	"embed"
	"encoding/json"
	"fmt"
	"io/fs"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

type VrmCatalogEntry struct {
	Name string `json:"name"`
	URL  string `json:"url"`
	Kind string `json:"kind"` // "vrm" | "glb"
	Size int64  `json:"size"`
}

type VrmaCatalogEntry struct {
	Name string `json:"name"`
	URL  string `json:"url"`
	Size int64  `json:"size"`
}

func vrmaSortPriority(lower string) int {
	switch lower {
	case "idle_loop.vrma":
		return 0
	case "daily_goodbye.vrma":
		return 10
	case "daily_clapping.vrma":
		return 11
	case "vrma_03_peace.vrma":
		return 12
	case "daily_blush.vrma":
		return 13
	case "vrma_04_shoot.vrma":
		return 14
	case "daily_jump.vrma":
		return 15
	case "vrma_05_spin.vrma":
		return 16
	case "vrma_06_model_pose.vrma":
		return 17
	case "daily_look_around.vrma":
		return 18
	case "daily_relax.vrma":
		return 19
	case "daily_thinking.vrma":
		return 20
	case "daily_sleepy.vrma":
		return 21
	case "vrma_02_greeting.vrma":
		return 22
	case "vrma_01_showcase.vrma":
		return 23
	case "vrma_07_squat.vrma":
		return 24
	default:
		return 50
	}
}

func ListVrmaCatalog(animDir string) []VrmaCatalogEntry {
	items := make([]VrmaCatalogEntry, 0)
	entries, err := os.ReadDir(animDir)
	if err != nil {
		return items
	}
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		name := e.Name()
		if !strings.HasSuffix(strings.ToLower(name), ".vrma") {
			continue
		}
		info, err := e.Info()
		if err != nil {
			continue
		}
		items = append(items, VrmaCatalogEntry{
			Name: name,
			URL:  "/vrma/" + name,
			Size: info.Size(),
		})
	}
	sort.Slice(items, func(i, j int) bool {
		li := strings.ToLower(items[i].Name)
		lj := strings.ToLower(items[j].Name)
		pi := vrmaSortPriority(li)
		pj := vrmaSortPriority(lj)
		if pi != pj {
			return pi < pj
		}
		return li < lj
	})
	return items
}

func ListVrmCatalog(vrmDir, assetsRoot string) []VrmCatalogEntry {
	shioriVrms := make([]VrmCatalogEntry, 0)
	otherVrms := make([]VrmCatalogEntry, 0)
	glbs := make([]VrmCatalogEntry, 0)
	seen := make(map[string]bool)

	scanDir := func(dir string) {
		entries, _ := os.ReadDir(dir)
		for _, e := range entries {
			if e.IsDir() {
				continue
			}
			name := e.Name()
			lower := strings.ToLower(name)
			if seen[lower] {
				continue
			}
			info, err := e.Info()
			if err != nil {
				continue
			}
			if strings.HasSuffix(lower, ".vrm") {
				seen[lower] = true
				entry := VrmCatalogEntry{Name: name, URL: "/vrm/" + name, Kind: "vrm", Size: info.Size()}
				if strings.HasPrefix(lower, "shiori_") {
					shioriVrms = append(shioriVrms, entry)
				} else {
					otherVrms = append(otherVrms, entry)
				}
			} else if strings.HasSuffix(lower, ".glb") {
				seen[lower] = true
				glbs = append(glbs, VrmCatalogEntry{Name: name, URL: "/vrm/" + name, Kind: "glb", Size: info.Size()})
			}
		}
	}
	scanDir(vrmDir)
	if len(shioriVrms) == 0 && len(otherVrms) == 0 && len(glbs) == 0 && assetsRoot != "" {
		scanDir(assetsRoot)
	}

	sort.Slice(shioriVrms, func(i, j int) bool { return strings.ToLower(shioriVrms[i].Name) < strings.ToLower(shioriVrms[j].Name) })
	sort.Slice(otherVrms, func(i, j int) bool { return strings.ToLower(otherVrms[i].Name) < strings.ToLower(otherVrms[j].Name) })
	sort.Slice(glbs, func(i, j int) bool { return strings.ToLower(glbs[i].Name) < strings.ToLower(glbs[j].Name) })

	items := make([]VrmCatalogEntry, 0, len(shioriVrms)+len(otherVrms)+len(glbs))
	items = append(items, shioriVrms...)
	items = append(items, otherVrms...)
	items = append(items, glbs...)
	return items
}

//go:embed all:webdist
var embeddedWebDist embed.FS

type LocalServer struct {
	listener  net.Listener
	server    *http.Server
	baseURL   string
	modelsDir string
	hub       *CompanionHub
}

func StartLocalServer(modelsDir string, preferredPort int, hub *CompanionHub) (*LocalServer, error) {
	sub, err := fs.Sub(embeddedWebDist, "webdist")
	if err != nil {
		return nil, fmt.Errorf("embedded webdist error: %w", err)
	}

	chibiDir := filepath.Join(filepath.Dir(modelsDir), "chibi")
	vrmDir := filepath.Join(filepath.Dir(modelsDir), "vrm")
	animDir := filepath.Join(vrmDir, "animations")
	assetsRoot := filepath.Dir(modelsDir)
	_ = os.MkdirAll(animDir, 0o755)
	mux := http.NewServeMux()

	// Serve .iki models from disk with no-cache so live model updates take effect immediately
	mux.HandleFunc("/models/", func(w http.ResponseWriter, r *http.Request) {
		rel := strings.TrimPrefix(r.URL.Path, "/models/")
		clean := filepath.Clean(rel)
		if clean == "." || strings.Contains(clean, "..") || strings.ContainsAny(clean, `/\`) {
			http.Error(w, "invalid model path", http.StatusBadRequest)
			return
		}
		fullPath := filepath.Join(modelsDir, clean)
		if _, err := os.Stat(fullPath); err != nil {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Cache-Control", "no-store, no-cache, must-revalidate")
		if strings.HasSuffix(strings.ToLower(clean), ".iki") {
			w.Header().Set("Content-Type", "application/json; charset=utf-8")
		}
		http.ServeFile(w, r, fullPath)
	})

	// Serve sliced chibi sprites from assets/chibi
	mux.HandleFunc("/chibi/", func(w http.ResponseWriter, r *http.Request) {
		rel := strings.TrimPrefix(r.URL.Path, "/chibi/")
		clean := filepath.Clean(rel)
		if clean == "." || strings.Contains(clean, "..") || strings.ContainsAny(clean, `/\`) {
			http.Error(w, "invalid chibi asset path", http.StatusBadRequest)
			return
		}
		fullPath := filepath.Join(chibiDir, clean)
		if _, err := os.Stat(fullPath); err != nil {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Cache-Control", "no-store, no-cache, must-revalidate")
		lower := strings.ToLower(clean)
		if strings.HasSuffix(lower, ".webp") {
			w.Header().Set("Content-Type", "image/webp")
		} else if strings.HasSuffix(lower, ".png") {
			w.Header().Set("Content-Type", "image/png")
		} else if strings.HasSuffix(lower, ".json") {
			w.Header().Set("Content-Type", "application/json; charset=utf-8")
		}
		http.ServeFile(w, r, fullPath)
	})

	// Serve 3D VRM / GLB models from assets/vrm (with fallback to assets root)
	mux.HandleFunc("/vrm/", func(w http.ResponseWriter, r *http.Request) {
		rel := strings.TrimPrefix(r.URL.Path, "/vrm/")
		clean := filepath.Clean(rel)
		if clean == "." || strings.Contains(clean, "..") || strings.ContainsAny(clean, `/\`) {
			http.Error(w, "invalid 3D asset path", http.StatusBadRequest)
			return
		}
		fullPath := filepath.Join(vrmDir, clean)
		if _, err := os.Stat(fullPath); err != nil {
			fallback := filepath.Join(assetsRoot, clean)
			if _, err2 := os.Stat(fallback); err2 != nil {
				http.NotFound(w, r)
				return
			}
			fullPath = fallback
		}
		w.Header().Set("Cache-Control", "no-store, no-cache, must-revalidate")
		w.Header().Set("Content-Type", "model/gltf-binary")
		http.ServeFile(w, r, fullPath)
	})

	// Discover available 3D models (prioritize shiori_*.vrm, then other .vrm, then .glb)
	mux.HandleFunc("/api/vrm/list", func(w http.ResponseWriter, r *http.Request) {
		items := ListVrmCatalog(vrmDir, assetsRoot)
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"vrmDir": vrmDir,
			"models": items,
		})
	})

	// Persist a drag-and-dropped .vrm / .glb file into assets/vrm/
	mux.HandleFunc("/api/vrm/upload", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		rawName := filepath.Base(strings.TrimSpace(r.URL.Query().Get("name")))
		lower := strings.ToLower(rawName)
		if rawName == "" || rawName == "." || rawName == ".." || (!strings.HasSuffix(lower, ".vrm") && !strings.HasSuffix(lower, ".glb")) {
			http.Error(w, "only .vrm or .glb files are supported", http.StatusBadRequest)
			return
		}
		// Limit upload to 120MB local disk safety
		r.Body = http.MaxBytesReader(w, r.Body, 120<<20)
		dstPath := filepath.Join(vrmDir, rawName)
		tmpPath := dstPath + ".tmp"
		f, err := os.Create(tmpPath)
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		n, copyErr := f.ReadFrom(r.Body)
		closeErr := f.Close()
		if copyErr != nil || closeErr != nil {
			_ = os.Remove(tmpPath)
			http.Error(w, "failed to save 3D model", http.StatusInternalServerError)
			return
		}
		if err := os.Rename(tmpPath, dstPath); err != nil {
			_ = os.Remove(tmpPath)
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"ok":   true,
			"name": rawName,
			"url":  "/vrm/" + rawName,
			"size": n,
		})
	})

	// Serve .vrma motion-capture files from assets/vrm/animations
	mux.HandleFunc("/vrma/", func(w http.ResponseWriter, r *http.Request) {
		rel := strings.TrimPrefix(r.URL.Path, "/vrma/")
		clean := filepath.Clean(rel)
		if clean == "." || strings.Contains(clean, "..") || strings.ContainsAny(clean, `/\`) {
			http.Error(w, "invalid vrma path", http.StatusBadRequest)
			return
		}
		fullPath := filepath.Join(animDir, clean)
		if _, err := os.Stat(fullPath); err != nil {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Cache-Control", "no-store, no-cache, must-revalidate")
		w.Header().Set("Content-Type", "model/gltf-binary")
		http.ServeFile(w, r, fullPath)
	})

	// Discover available .vrma motion-capture animations
	mux.HandleFunc("/api/vrm/animations", func(w http.ResponseWriter, r *http.Request) {
		items := ListVrmaCatalog(animDir)
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"animDir":    animDir,
			"animations": items,
		})
	})

	// Persist a drag-and-dropped .vrma animation file into assets/vrm/animations/
	mux.HandleFunc("/api/vrm/animations/upload", func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		rawName := filepath.Base(strings.TrimSpace(r.URL.Query().Get("name")))
		lower := strings.ToLower(rawName)
		if rawName == "" || rawName == "." || rawName == ".." || !strings.HasSuffix(lower, ".vrma") {
			http.Error(w, "only .vrma files are supported", http.StatusBadRequest)
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, 40<<20)
		dstPath := filepath.Join(animDir, rawName)
		tmpPath := dstPath + ".tmp"
		f, err := os.Create(tmpPath)
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		n, copyErr := f.ReadFrom(r.Body)
		closeErr := f.Close()
		if copyErr != nil || closeErr != nil {
			_ = os.Remove(tmpPath)
			http.Error(w, "failed to save vrma file", http.StatusInternalServerError)
			return
		}
		if err := os.Rename(tmpPath, dstPath); err != nil {
			_ = os.Remove(tmpPath)
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"ok":   true,
			"name": rawName,
			"url":  "/vrma/" + rawName,
			"size": n,
		})
	})

	// Health & model discovery endpoint
	mux.HandleFunc("/api/health", func(w http.ResponseWriter, r *http.Request) {
		models := make([]string, 0)
		entries, _ := os.ReadDir(modelsDir)
		for _, e := range entries {
			if !e.IsDir() && strings.HasSuffix(strings.ToLower(e.Name()), ".iki") {
				models = append(models, e.Name())
			}
		}
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"status":    "ok",
			"modelsDir": modelsDir,
			"models":    models,
		})
	})

	if hub != nil {
		hub.RegisterRoutes(mux)
		hub.SetLanHandler(mux)
	}

	// Embedded WebGL2 frontend static files
	fileServer := http.FileServer(http.FS(sub))
	mux.Handle("/", fileServer)

	addr := fmt.Sprintf("127.0.0.1:%d", preferredPort)
	ln, err := net.Listen("tcp", addr)
	if err != nil && preferredPort != 0 {
		// Fall back to an ephemeral port if preferredPort is already bound
		ln, err = net.Listen("tcp", "127.0.0.1:0")
	}
	if err != nil {
		return nil, fmt.Errorf("listen local server: %w", err)
	}

	srv := &http.Server{Handler: mux}
	go func() {
		_ = srv.Serve(ln)
	}()

	return &LocalServer{
		listener:  ln,
		server:    srv,
		baseURL:   "http://" + ln.Addr().String(),
		modelsDir: modelsDir,
		hub:       hub,
	}, nil
}

func (s *LocalServer) URL() string {
	return s.baseURL
}

func (s *LocalServer) StudioURL(form, framing string) string {
	return fmt.Sprintf("%s/?studio=1&form=%s&framing=%s", s.baseURL, form, framing)
}

func (s *LocalServer) PairURL() string {
	return fmt.Sprintf("%s/pair.html", s.baseURL)
}

func (s *LocalServer) MobileURL() string {
	return fmt.Sprintf("%s/mobile.html", s.baseURL)
}

func (s *LocalServer) Close() {
	if s.server != nil {
		_ = s.server.Close()
	}
}
