package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
)

func hbApp(t *testing.T, srv *httptest.Server) *App {
	t.Helper()
	dir := t.TempDir()
	return &App{
		log:  openActivity(filepath.Join(dir, "activity.log")),
		link: newServerLink(dir, srv.Client(), srv.URL, func() string { return "KEY" }, "1.2.3"),
	}
}

func hbServer(t *testing.T, hb http.HandlerFunc) *httptest.Server {
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/pcs/register" {
			json.NewEncoder(w).Encode(map[string]string{"token": "tok-secret", "status": "approved"})
			return
		}
		hb(w, r)
	}))
}

func TestHeartbeatSendsVersionAndWork(t *testing.T) {
	old := version
	version = "9.9.9"
	defer func() { version = old }()
	var got struct {
		Version string     `json:"version"`
		Work    workStatus `json:"work"`
	}
	srv := hbServer(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/heartbeat" || r.Method != http.MethodPost || r.Header.Get("Authorization") != "Bearer tok-secret" {
			writeErr(w, 404, "NOT_FOUND")
			return
		}
		json.NewDecoder(r.Body).Decode(&got)
		json.NewEncoder(w).Encode(map[string]any{"status": "approved", "regionsRev": 3})
	})
	defer srv.Close()
	a := hbApp(t, srv)
	a.warm.busy = true
	if err := a.heartbeatOnce(context.Background()); err != nil {
		t.Fatal(err)
	}
	if got.Version != "9.9.9" || got.Work.Phase != "running" || got.Work.Repeat {
		t.Fatalf("got %+v", got)
	}
	a.warm.busy = false
	a.heartbeatOnce(context.Background())
	if got.Work.Phase != "idle" {
		t.Fatalf("phase %q", got.Work.Phase)
	}
}

func TestHeartbeatBlockedStopsNewRuns(t *testing.T) {
	for _, mode := range []string{"status", "err"} {
		srv := hbServer(t, func(w http.ResponseWriter, r *http.Request) {
			if mode == "err" {
				writeErr(w, 403, "PC_BLOCKED")
				return
			}
			json.NewEncoder(w).Encode(map[string]any{"status": "blocked"})
		})
		a := hbApp(t, srv)
		a.warm.busy = true // 돌고 있는 건 그대로
		a.heartbeatOnce(context.Background())
		if !a.blocked.Load() {
			t.Fatalf("%s: blocked not set", mode)
		}
		if !a.warm.busy {
			t.Fatalf("%s: running warm touched", mode)
		}
		a.warm.busy = false
		if err := a.StartWarmup("*", nil); err == nil || !strings.Contains(err.Error(), "차단") {
			t.Fatalf("%s: StartWarmup err = %v", mode, err)
		}
		srv.Close()
	}
}

func TestHeartbeatFailureIsSilentAfterFirst(t *testing.T) {
	var fail atomic.Bool
	fail.Store(true)
	srv := hbServer(t, func(w http.ResponseWriter, r *http.Request) {
		if fail.Load() {
			writeErr(w, 500, "INTERNAL")
			return
		}
		json.NewEncoder(w).Encode(map[string]any{"status": "approved"})
	})
	defer srv.Close()
	a := hbApp(t, srv)
	for i := 0; i < 3; i++ {
		a.beat(context.Background())
	}
	count := func(s string) int {
		n := 0
		for _, e := range a.log.entries() {
			if strings.Contains(e.Message, s) {
				n++
			}
		}
		return n
	}
	if n := count("서버 연결 실패"); n != 1 {
		t.Fatalf("failure lines = %d", n)
	}
	fail.Store(false)
	a.beat(context.Background())
	a.beat(context.Background())
	if n := count("다시 연결됨"); n != 1 {
		t.Fatalf("recovered lines = %d", n)
	}
	for _, e := range a.log.entries() {
		if strings.Contains(e.Message, "tok-secret") || strings.Contains(e.Message, "KEY") {
			t.Fatalf("secret in log: %q", e.Message)
		}
	}
}

func TestHeartbeatDisabled(t *testing.T) {
	if hbEnabled("dev", "k", false) || hbEnabled("1.0.0", "", false) || !hbEnabled("1.0.0", "", true) || !hbEnabled("1.0.0", "k", false) {
		t.Fatal("hbEnabled wrong")
	}
}

// No MMA_API_KEY and no saved token: the heartbeat stays off and says so once
// (never the key itself).
func TestHeartbeatDisabledLogsOnce(t *testing.T) {
	setVersion(t, "1.0.0")
	dir := t.TempDir()
	a := &App{log: openActivity(filepath.Join(dir, "activity.log"))}
	a.link = newServerLink(dir, nil, "http://127.0.0.1:1", func() string { return "" }, "1.0.0")
	a.hbKey = func() string { return "" }
	a.heartbeatLoop(context.Background())
	if n := countLog(a, "서버 연결 안 함: MMA_API_KEY 없음"); n != 1 {
		t.Fatalf("logged %d times: %+v", n, a.log.entries())
	}
	setVersion(t, "dev")
	b := &App{log: openActivity(filepath.Join(dir, "b.log")), link: a.link, hbKey: a.hbKey}
	b.heartbeatLoop(context.Background())
	if n := len(b.log.entries()); n != 0 {
		t.Fatalf("dev build logged %+v", b.log.entries())
	}
}
