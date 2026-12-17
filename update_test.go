package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestNewerVersion(t *testing.T) {
	cases := []struct {
		cur, latest string
		want        bool
	}{
		{"1.0.0", "1.0.1", true},
		{"1.0.9", "1.1.0", true},
		{"1.9.9", "2.0.0", true},
		{"1.0.10", "1.0.9", false},
		{"1.0.0", "1.0.0", false},
		{"1.2.0", "1.1.9", false},
		{"dev", "9.9.9", false},   // wails dev never updates
		{"1.0.0", "", false},      // nothing published
		{"1.0.0", "1.0", false},   // broken manifest
		{"1.0.0", "v1.0.1", false}, // only plain x.y.z
	}
	for _, c := range cases {
		if got := newerVersion(c.cur, c.latest); got != c.want {
			t.Errorf("newerVersion(%q, %q) = %v, want %v", c.cur, c.latest, got, c.want)
		}
	}
}

func sum(b []byte) string {
	h := sha256.Sum256(b)
	return hex.EncodeToString(h[:])
}

func releaseServer(t *testing.T, manifest string, exe []byte) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/releases/latest.json":
			if manifest == "" {
				http.NotFound(w, r)
				return
			}
			w.Write([]byte(manifest))
		case "/releases/mma-1.0.1.exe":
			w.Write(exe)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)
	return srv
}

func TestFetchRelease(t *testing.T) {
	srv := releaseServer(t, `{"version":"1.0.1","file":"mma-1.0.1.exe","sha256":"ab"}`, nil)
	u := updater{base: srv.URL + "/releases/", client: srv.Client()}
	rel, err := u.latest(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if rel.Version != "1.0.1" || rel.File != "mma-1.0.1.exe" || rel.SHA256 != "ab" {
		t.Fatalf("got %+v", rel)
	}
}

func TestFetchReleaseNothingPublished(t *testing.T) {
	srv := releaseServer(t, "", nil)
	u := updater{base: srv.URL + "/releases/", client: srv.Client()}
	if _, err := u.latest(context.Background()); err == nil {
		t.Fatal("no error for a 404")
	}
}

func TestFetchReleaseRefusesAPathInFile(t *testing.T) {
	srv := releaseServer(t, `{"version":"1.0.1","file":"../x.exe","sha256":"ab"}`, nil)
	u := updater{base: srv.URL + "/releases/", client: srv.Client()}
	if _, err := u.latest(context.Background()); err == nil {
		t.Fatal("accepted a file name with a path")
	}
}

func TestDownloadChecksTheHash(t *testing.T) {
	exe := []byte("MZ new build")
	srv := releaseServer(t, "", exe)
	u := updater{base: srv.URL + "/releases/", client: srv.Client()}
	dir := t.TempDir()
	dst := filepath.Join(dir, "병무청.new.exe")

	err := u.download(context.Background(), release{Version: "1.0.1", File: "mma-1.0.1.exe", SHA256: sum([]byte("other"))}, dst, nil)
	if err == nil || !strings.Contains(err.Error(), "체크섬") {
		t.Fatalf("want a checksum error, got %v", err)
	}
	if _, err := os.Stat(dst); !os.IsNotExist(err) {
		t.Fatal("kept a file that failed the check")
	}
	if left, _ := filepath.Glob(filepath.Join(dir, "*")); len(left) != 0 {
		t.Fatalf("left files behind: %v", left)
	}

	var last int
	if err := u.download(context.Background(), release{Version: "1.0.1", File: "mma-1.0.1.exe", SHA256: strings.ToUpper(sum(exe))}, dst, func(p int) { last = p }); err != nil {
		t.Fatal(err)
	}
	got, _ := os.ReadFile(dst)
	if string(got) != string(exe) {
		t.Fatalf("got %q", got)
	}
	if last != 100 {
		t.Fatalf("last progress %d, want 100", last)
	}
}

func TestSwapExe(t *testing.T) {
	dir := t.TempDir()
	exe := filepath.Join(dir, "병무청.exe")
	fresh := filepath.Join(dir, "병무청.new.exe")
	os.WriteFile(exe, []byte("old"), 0o755)
	os.WriteFile(fresh, []byte("new"), 0o755)
	os.WriteFile(filepath.Join(dir, "병무청.old.exe"), []byte("older"), 0o755) // left by an earlier update

	if err := swapExe(exe, fresh); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(exe); string(b) != "new" {
		t.Fatalf("exe = %q", b)
	}
	if b, _ := os.ReadFile(filepath.Join(dir, "병무청.old.exe")); string(b) != "old" {
		t.Fatalf("old = %q", b)
	}
	if _, err := os.Stat(fresh); !os.IsNotExist(err) {
		t.Fatal("new file still there")
	}
}

func TestSwapExePutsTheOldOneBack(t *testing.T) {
	dir := t.TempDir()
	exe := filepath.Join(dir, "병무청.exe")
	os.WriteFile(exe, []byte("old"), 0o755)
	if err := swapExe(exe, filepath.Join(dir, "missing.exe")); err == nil {
		t.Fatal("no error without a new file")
	}
	if b, _ := os.ReadFile(exe); string(b) != "old" {
		t.Fatalf("exe = %q, want the old build back", b)
	}
}

func TestLeftoverPaths(t *testing.T) {
	exe := filepath.Join("C:\\x", "병무청.exe")
	got := leftovers(exe)
	want := []string{
		filepath.Join("C:\\x", "병무청.old.exe"),
		filepath.Join("C:\\x", "병무청.new.exe"),
		filepath.Join("C:\\x", "병무청.new.exe.part"),
	}
	if strings.Join(got, "|") != strings.Join(want, "|") {
		t.Fatalf("got %v", got)
	}
}
