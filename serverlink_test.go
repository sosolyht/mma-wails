package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
)

func testLink(t *testing.T, srv *httptest.Server, key string) (*serverLink, string) {
	t.Helper()
	dir := t.TempDir()
	return newServerLink(dir, srv.Client(), srv.URL, func() string { return key }, "1.2.3"), dir
}

func writeErr(w http.ResponseWriter, status int, code string) {
	w.WriteHeader(status)
	json.NewEncoder(w).Encode(map[string]string{"code": code, "message": "x"})
}

func TestRegisterStoresTokenOnce(t *testing.T) {
	var regs int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/pcs/register" || r.Method != http.MethodPost || r.Header.Get("Authorization") != "Bearer KEY" {
			writeErr(w, 401, "INVALID_TOKEN")
			return
		}
		var body map[string]string
		json.NewDecoder(r.Body).Decode(&body)
		if body["version"] != "1.2.3" || body["name"] == "" {
			writeErr(w, 400, "BAD_REQUEST")
			return
		}
		atomic.AddInt32(&regs, 1)
		json.NewEncoder(w).Encode(map[string]string{"token": "tok-1", "status": "approved"})
	}))
	defer srv.Close()
	l, dir := testLink(t, srv, "KEY")
	for i := 0; i < 2; i++ {
		if err := l.ensureToken(context.Background()); err != nil {
			t.Fatal(err)
		}
	}
	if regs != 1 {
		t.Fatalf("등록 %d회", regs)
	}
	data, err := os.ReadFile(filepath.Join(dir, "server.json"))
	if err != nil || !strings.Contains(string(data), "tok-1") {
		t.Fatalf("server.json: %v %s", err, data)
	}
	if runtime.GOOS != "windows" {
		if st, _ := os.Stat(filepath.Join(dir, "server.json")); st.Mode().Perm() != 0o600 {
			t.Fatalf("권한 %v", st.Mode().Perm())
		}
	}
	// 새 인스턴스도 파일에서 토큰을 읽어 등록하지 않는다
	l2 := newServerLink(dir, srv.Client(), srv.URL, func() string { return "KEY" }, "1.2.3")
	if err := l2.ensureToken(context.Background()); err != nil || regs != 1 {
		t.Fatalf("재등록 %v %d", err, regs)
	}
}

func TestInvalidTokenReRegistersOnce(t *testing.T) {
	var regs, calls int32
	good := "tok-2"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/pcs/register" {
			n := atomic.AddInt32(&regs, 1)
			json.NewEncoder(w).Encode(map[string]string{"token": fmt.Sprintf("tok-%d", n+1), "status": "approved"})
			return
		}
		atomic.AddInt32(&calls, 1)
		if r.Header.Get("Authorization") != "Bearer "+good {
			writeErr(w, 401, "INVALID_TOKEN")
			return
		}
		w.Write([]byte(`{"ok":true}`))
	}))
	defer srv.Close()
	l, dir := testLink(t, srv, "KEY")
	os.WriteFile(filepath.Join(dir, "server.json"), []byte(`{"token":"old"}`), 0o600)
	var out struct{ OK bool }
	if err := l.do(context.Background(), "GET", "/me", nil, &out); err != nil || !out.OK {
		t.Fatalf("do: %v %+v", err, out)
	}
	if regs != 1 || calls != 2 {
		t.Fatalf("regs=%d calls=%d", regs, calls)
	}
	// 계속 401 이면 에러 (재등록은 한 번만)
	good = "never"
	regs, calls = 0, 0
	err := l.do(context.Background(), "GET", "/me", nil, nil)
	if err == nil || regs != 1 || calls != 2 {
		t.Fatalf("err=%v regs=%d calls=%d", err, regs, calls)
	}
	if strings.Contains(err.Error(), "tok-") || strings.Contains(err.Error(), "KEY") {
		t.Fatalf("에러에 비밀: %v", err)
	}
}

func TestBlockedPC(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		writeErr(w, 403, "PC_BLOCKED")
	}))
	defer srv.Close()
	l, _ := testLink(t, srv, "KEY")
	if err := l.ensureToken(context.Background()); !errors.Is(err, errBlocked) {
		t.Fatalf("등록: %v", err)
	}
	// 토큰이 있는데 401 PC_BLOCKED
	srv2 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		writeErr(w, 401, "PC_BLOCKED")
	}))
	defer srv2.Close()
	l2, dir := testLink(t, srv2, "KEY")
	os.WriteFile(filepath.Join(dir, "server.json"), []byte(`{"token":"t"}`), 0o600)
	if err := l2.do(context.Background(), "GET", "/me", nil, nil); !errors.Is(err, errBlocked) {
		t.Fatalf("do: %v", err)
	}
}

func TestExecutedKeepsLast100(t *testing.T) {
	dir := t.TempDir()
	l := newServerLink(dir, http.DefaultClient, "http://unused", func() string { return "" }, "dev")
	for i := 0; i < 150; i++ {
		l.markExecuted(fmt.Sprintf("c%d", i))
	}
	if l.wasExecuted("c49") || !l.wasExecuted("c50") || !l.wasExecuted("c149") {
		t.Fatal("최근 100개만 남아야 한다")
	}
	l2 := newServerLink(dir, http.DefaultClient, "http://unused", func() string { return "" }, "dev")
	if !l2.wasExecuted("c149") || l2.wasExecuted("c0") {
		t.Fatal("파일에 남아야 한다")
	}
}

// 공용 키가 없어도 등록한다: Authorization 헤더 없이 보낸다.
func TestRegisterWithoutAPIKeySendsNoAuth(t *testing.T) {
	var auth string
	var hits int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		atomic.AddInt32(&hits, 1)
		auth = r.Header.Get("Authorization")
		_, _ = w.Write([]byte(`{"token":"t1","status":"approved"}`))
	}))
	defer srv.Close()
	l, _ := testLink(t, srv, "")
	if err := l.ensureToken(context.Background()); err != nil {
		t.Fatalf("err=%v", err)
	}
	if hits != 1 || auth != "" {
		t.Fatalf("hits=%d auth=%q", hits, auth)
	}
}

func TestMarkExecutedReportsSaveFailure(t *testing.T) {
	base := t.TempDir()
	blocker := filepath.Join(base, "file")
	os.WriteFile(blocker, []byte("x"), 0o600)
	// 디렉터리 자리에 파일이 있어 저장할 수 없다
	l := newServerLink(filepath.Join(blocker, "sub"), http.DefaultClient, "http://unused", func() string { return "" }, "dev")
	if err := l.markExecuted("c1"); err == nil {
		t.Fatal("저장 실패가 보고돼야 한다")
	}
	if !l.wasExecuted("c1") {
		t.Fatal("메모리에는 남아야 한다")
	}
}
