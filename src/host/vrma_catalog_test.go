package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestListVrmaCatalogOrderAndFilter(t *testing.T) {
	dir := t.TempDir()
	files := []string{
		"README.txt",
		"custom_dance.vrma",
		"daily_blush.vrma",
		"idle_loop.vrma",
		"vrma_02_greeting.vrma",
		"ignore.glb",
	}
	for _, f := range files {
		if err := os.WriteFile(filepath.Join(dir, f), []byte("test"), 0o644); err != nil {
			t.Fatalf("write %s: %v", f, err)
		}
	}

	got := ListVrmaCatalog(dir)
	want := []string{
		"idle_loop.vrma",
		"daily_blush.vrma",
		"vrma_02_greeting.vrma",
		"custom_dance.vrma",
	}
	if len(got) != len(want) {
		t.Fatalf("expected %d entries, got %d (%+v)", len(want), len(got), got)
	}
	for i := range want {
		if got[i].Name != want[i] {
			t.Errorf("index %d: want %s, got %s", i, want[i], got[i].Name)
		}
		if got[i].URL != "/vrma/"+want[i] {
			t.Errorf("index %d url: want /vrma/%s, got %s", i, want[i], got[i].URL)
		}
	}
}
