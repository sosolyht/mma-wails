package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestAppDirIsMma(t *testing.T) {
	base := t.TempDir()
	if got := appDirIn(base); got != filepath.Join(base, "mma") {
		t.Fatal(got)
	}
}

func TestAppDirTakesOverTheOldGnarFolder(t *testing.T) {
	base := t.TempDir()
	old := filepath.Join(base, "gnar")
	os.MkdirAll(old, 0o700)
	os.WriteFile(filepath.Join(old, "state.json"), []byte(`{"a":1}`), 0o600)

	dir := appDirIn(base)
	if data, err := os.ReadFile(filepath.Join(dir, "state.json")); err != nil || string(data) != `{"a":1}` {
		t.Fatal(string(data), err)
	}
	if _, err := os.Stat(old); err == nil {
		t.Fatal("the old folder is still there")
	}
}

func TestAppDirKeepsTheNewFolderWhenBothExist(t *testing.T) {
	base := t.TempDir()
	os.MkdirAll(filepath.Join(base, "gnar"), 0o700)
	os.MkdirAll(filepath.Join(base, "mma"), 0o700)
	os.WriteFile(filepath.Join(base, "mma", "state.json"), []byte("new"), 0o600)
	dir := appDirIn(base)
	if data, _ := os.ReadFile(filepath.Join(dir, "state.json")); string(data) != "new" {
		t.Fatal(string(data))
	}
	if _, err := os.Stat(filepath.Join(base, "gnar")); err != nil {
		t.Fatal("the old folder was touched")
	}
}
