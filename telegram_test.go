package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

type fakeTelegram struct {
	mu       sync.Mutex
	sent     []string
	chats    []string
	updates  string
	failSend bool
}

// start serves a pretend Telegram and opens a telegram whose file holds body.
func (f *fakeTelegram) start(t *testing.T, body string) *telegram {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()
		switch {
		case strings.HasSuffix(r.URL.Path, "/sendMessage"):
			if f.failSend {
				http.Error(w, `{"ok":false,"description":"nope"}`, 400)
				return
			}
			r.ParseForm()
			f.sent = append(f.sent, r.Form.Get("text"))
			f.chats = append(f.chats, r.Form.Get("chat_id"))
			w.Write([]byte(`{"ok":true}`))
		case strings.HasSuffix(r.URL.Path, "/getUpdates"):
			w.Write([]byte(f.updates))
		}
	}))
	t.Cleanup(srv.Close)
	path := filepath.Join(t.TempDir(), "telegram.json")
	os.WriteFile(path, []byte(body), 0o600)
	tg := openTelegram(path)
	tg.api = srv.URL
	return tg
}

const withChat = `{"token":"123:SECRET","chatId":"77"}`

func TestTelegramSendsOnlyErrors(t *testing.T) {
	f := &fakeTelegram{}
	tg := f.start(t, withChat)
	if err := tg.notify(LogEntry{Message: "켜짐"}, "인스타01"); err != nil {
		t.Fatal(err)
	}
	if err := tg.notify(LogEntry{Message: "프록시 연결 실패: 203.0.113.5:80", Error: true}, "인스타01"); err != nil {
		t.Fatal(err)
	}
	if len(f.sent) != 1 || !strings.Contains(f.sent[0], "인스타01") || !strings.Contains(f.sent[0], "프록시 연결 실패") || f.chats[0] != "77" {
		t.Fatalf("%q %q", f.sent, f.chats)
	}
}

func TestTelegramSendsTheSameErrorOnceAMinute(t *testing.T) {
	f := &fakeTelegram{}
	tg := f.start(t, withChat)
	now := time.Now()
	tg.now = func() time.Time { return now }
	e := LogEntry{Message: "브리지 종료", Error: true}
	tg.notify(e, "")
	tg.notify(e, "")
	now = now.Add(61 * time.Second)
	tg.notify(e, "")
	if len(f.sent) != 2 {
		t.Fatalf("%q", f.sent)
	}
}

func TestTelegramFindsTheChatAndKeepsIt(t *testing.T) {
	f := &fakeTelegram{updates: `{"ok":true,"result":[{"message":{"chat":{"id":4242}}}]}`}
	tg := f.start(t, `{"token":"123:SECRET"}`)
	if err := tg.notify(LogEntry{Message: "x", Error: true}, ""); err != nil {
		t.Fatal(err)
	}
	if len(f.chats) != 1 || f.chats[0] != "4242" {
		t.Fatalf("%q", f.chats)
	}
	if again := openTelegram(tg.path); again.chat != "4242" {
		t.Fatal(again.chat)
	}
}

func TestTelegramWithoutATokenDoesNothing(t *testing.T) {
	f := &fakeTelegram{}
	tg := f.start(t, `{}`)
	if err := tg.notify(LogEntry{Message: "x", Error: true}, ""); err != nil || len(f.sent) != 0 {
		t.Fatal(err, f.sent)
	}
}

func TestTelegramErrorsNeverShowTheToken(t *testing.T) {
	f := &fakeTelegram{failSend: true}
	tg := f.start(t, withChat)
	err := tg.notify(LogEntry{Message: "x", Error: true}, "")
	if err == nil || strings.Contains(err.Error(), "SECRET") {
		t.Fatal(err)
	}
}
