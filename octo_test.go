package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"
)

const oneActive = `[{"uuid":"be51f1da93c44c74a52e0987b196c747","state":"STARTED","start_time":1797241054,
"ws_endpoint":"ws://secret","connection_data":{"ip":"1.2.3.4","country":"South Korea"}}]`

func server(t *testing.T, h http.HandlerFunc) string {
	s := httptest.NewServer(h)
	t.Cleanup(s.Close)
	return s.URL
}

func reply(body string) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) { w.Write([]byte(body)) }
}

func list(t *testing.T, c *octoClient) []Profile {
	t.Helper()
	got, err := c.ActiveProfiles(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	return got
}

func TestActiveProfilesWithoutToken(t *testing.T) {
	public := server(t, func(http.ResponseWriter, *http.Request) { t.Error("public API called without token") })
	got := list(t, newOctoClient(server(t, reply(oneActive)), public, ""))
	want := Profile{UUID: "be51f1da93c44c74a52e0987b196c747", Name: "be51f1da", State: "STARTED",
		IP: "1.2.3.4", Country: "South Korea", StartTime: 1797241054, Running: true}
	if len(got) != 1 || got[0] != want {
		t.Fatalf("got %+v", got)
	}
}

func TestNameIsFetchedOnceAndCached(t *testing.T) {
	calls := 0
	public := server(t, func(w http.ResponseWriter, r *http.Request) {
		calls++
		if r.URL.Path != "/api/v2/automation/profiles/be51f1da93c44c74a52e0987b196c747" || r.Header.Get("X-Octo-Api-Token") != "tok" {
			t.Errorf("bad request %s", r.URL.Path)
		}
		w.Write([]byte(`{"success":true,"data":{"title":"naver_test"}}`))
	})
	c := newOctoClient(server(t, reply(oneActive)), public, "tok")
	list(t, c)
	if got := list(t, c); got[0].Name != "naver_test" || calls != 1 {
		t.Fatalf("name=%q calls=%d", got[0].Name, calls)
	}
}

func TestFailedLookupWaitsBeforeRetry(t *testing.T) {
	for name, tc := range map[string]struct {
		status     int
		retryAfter string
		wait       time.Duration
	}{
		"forbidden":    {403, "", time.Minute},
		"rate limited": {429, "120", 2 * time.Minute},
	} {
		t.Run(name, func(t *testing.T) {
			calls := 0
			public := server(t, func(w http.ResponseWriter, _ *http.Request) {
				calls++
				w.Header().Set("Retry-After", tc.retryAfter)
				w.WriteHeader(tc.status)
			})
			c := newOctoClient(server(t, reply(oneActive)), public, "tok")
			now := time.Unix(1000, 0)
			c.now = func() time.Time { return now }
			if got := list(t, c); got[0].Name != "be51f1da" {
				t.Fatalf("name=%q", got[0].Name)
			}
			now = now.Add(tc.wait - time.Second)
			list(t, c)
			if calls != 1 {
				t.Fatalf("retried too early: %d", calls)
			}
			now = now.Add(2 * time.Second)
			list(t, c)
			if calls != 2 {
				t.Fatalf("did not retry: %d", calls)
			}
		})
	}
}

func TestEmptyListIsNotNilAndMissingConnectionData(t *testing.T) {
	if got := list(t, newOctoClient(server(t, reply(`[]`)), "", "")); got == nil || len(got) != 0 {
		t.Fatalf("got %#v", got)
	}
	got := list(t, newOctoClient(server(t, reply(`[{"uuid":"ab","state":"STARTED"}]`)), "", ""))
	if len(got) != 1 || got[0].Name != "ab" || got[0].IP != "" {
		t.Fatalf("got %+v", got)
	}
}

func TestLocalAPIErrorIsReported(t *testing.T) {
	local := server(t, func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(500) })
	if _, err := newOctoClient(local, "", "").ActiveProfiles(context.Background()); err == nil {
		t.Fatal("want error")
	}
}

func TestLoadToken(t *testing.T) {
	empty, dir := t.TempDir(), t.TempDir()
	env := "\ufeff# comment\r\nOTHER=1\r\nOCTO_API_TOKEN = \"abc\"\r\n"
	if err := os.WriteFile(filepath.Join(dir, ".env"), []byte(env), 0o600); err != nil {
		t.Fatal(err)
	}
	if got := loadToken(empty, dir); got != "abc" {
		t.Fatalf("got %q", got)
	}
	if got := loadToken(empty); got != "" {
		t.Fatalf("got %q", got)
	}
}

const withPID = `[{"uuid":"be51f1da93c44c74a52e0987b196c747","state":"STARTED","browser_pid":4188}]`

func titles(title string) func(int) string {
	return func(pid int) string {
		if pid != 4188 {
			return ""
		}
		return title
	}
}

func TestNameComesFromWindowTitleWithoutToken(t *testing.T) {
	c := newOctoClient(server(t, reply(withPID)), "", "")
	c.title = titles("naver - test - Octium")
	if got := list(t, c); got[0].Name != "naver - test" {
		t.Fatalf("name=%q", got[0].Name)
	}
}

func TestUnrelatedWindowTitleIsIgnored(t *testing.T) {
	c := newOctoClient(server(t, reply(withPID)), "", "")
	c.title = titles("메모장")
	if got := list(t, c); got[0].Name != "be51f1da" {
		t.Fatalf("name=%q", got[0].Name)
	}
}

func TestAPINameWinsOverWindowTitle(t *testing.T) {
	public := server(t, reply(`{"success":true,"data":{"title":"from_api"}}`))
	c := newOctoClient(server(t, reply(withPID)), public, "tok")
	c.title = titles("from_window - Octium")
	if got := list(t, c); got[0].Name != "from_api" {
		t.Fatalf("name=%q", got[0].Name)
	}
}
