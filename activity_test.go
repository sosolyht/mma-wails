package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func messages(entries []LogEntry) []string {
	out := []string{}
	for _, e := range entries {
		out = append(out, e.UUID+" "+e.Message)
	}
	return out
}

func TestActivityIsStillThereAfterRestart(t *testing.T) {
	path := filepath.Join(t.TempDir(), "sub", "activity.log")
	var sent []LogEntry
	a := openActivity(path)
	a.sink = func(e LogEntry) { sent = append(sent, e) }
	a.add("u1", "시작 요청")
	a.add("", "전체 시작\n2개")

	got := openActivity(path).entries()
	if !slices.Equal(messages(got), []string{"u1 시작 요청", " 전체 시작 2개"}) || got[0].Time == 0 {
		t.Fatalf("got %+v", got)
	}
	if len(sent) != 2 {
		t.Fatalf("sent %+v", sent)
	}
}

func TestActivityKeepsOnlyTheNewestAndRotatesTheFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "activity.log")
	a := openActivity(path)
	a.keep, a.maxBytes = 2, 10
	for _, m := range []string{"a", "b", "c"} {
		a.add("", m)
	}
	if got := messages(a.entries()); !slices.Equal(got, []string{" b", " c"}) {
		t.Fatal(got)
	}
	// a line is over 10 bytes, so every one but the last was set aside, and none is lost
	files, _ := filepath.Glob(filepath.Join(filepath.Dir(path), "activity*.log"))
	all := ""
	for _, f := range files {
		data, _ := os.ReadFile(f)
		all += string(data)
	}
	if len(files) != 3 || strings.Count(all, "\n") != 3 {
		t.Fatalf("files %v hold %q", files, all)
	}
}

func TestFailuresAreMarkedAlsoAfterRestartAndInOldFiles(t *testing.T) {
	path := filepath.Join(t.TempDir(), "activity.log")
	old := `{"time":1,"uuid":"u","message":"시작 실패: x"}` + "\n" + `{"time":2,"uuid":"","message":"전체 시작 끝, 실패 0개"}` + "\n"
	if err := os.WriteFile(path, []byte(old), 0o600); err != nil {
		t.Fatal(err)
	}
	a := openActivity(path)
	a.add("u", "켜짐")
	if err := errors.New("y"); a.failed("u", "배정", err) != err || a.failed("u", "배정", nil) != nil {
		t.Fatal("the error is not handed back")
	}
	marks := []bool{}
	for _, e := range openActivity(path).entries() {
		marks = append(marks, e.Error)
	}
	if !slices.Equal(marks, []bool{true, false, false, true}) {
		t.Fatal(marks)
	}
}

func TestActivityHoldsNoSecrets(t *testing.T) {
	a := openActivity(filepath.Join(t.TempDir(), "activity.log"))
	a.secret = func() string { return "key-123" }
	a.fail("", "x http://kim:pw@203.0.113.1:80 key-123 ws://127.0.0.1:9222/devtools/browser/id --remote-debugging-port=9222 end")
	want := "x http://***@203.0.113.1:80 *** ws://*** --remote-debugging-port=*** end"
	if got := a.entries()[0].Message; got != want {
		t.Fatal(got)
	}
}

func TestProxyChecksSayWhichProxyFailedAndWhy(t *testing.T) {
	var notes []string
	c := newAntibrowClient("", func() string { return "" })
	c.note = func(uuid, message string, failed bool) {
		notes = append(notes, fmt.Sprint(uuid, " ", message, " ", failed))
	}
	c.noteCheck("u", ProxyCheck{Host: "203.0.113.1:80", Error: "read ECONNRESET"})
	c.noteCheck("u", ProxyCheck{Host: "203.0.113.1:80", OK: true, IP: "203.0.113.9", CountryCode: "KR", LatencyMs: 12})
	c.noteCheck("", ProxyCheck{Error: "odd"})
	want := []string{
		"u 프록시 연결 실패: 203.0.113.1:80 · 프록시가 연결을 끊었습니다 (read ECONNRESET) true",
		"u 프록시 연결됨: 203.0.113.1:80 · 203.0.113.9 KR, 12ms false",
		" 프록시 연결 실패: odd true",
	}
	if !slices.Equal(notes, want) {
		t.Fatal(notes)
	}
}

func TestActivityNotesBrowsersTurningOnAndOff(t *testing.T) {
	a := openActivity(filepath.Join(t.TempDir(), "activity.log"))
	a.observe([]Profile{{UUID: "u1"}})
	a.observe([]Profile{{UUID: "u1"}, {UUID: "u2", IP: "1.2.3.4"}})
	a.observe([]Profile{{UUID: "u2", IP: "1.2.3.4"}})

	want := []string{"u2 켜짐 · IP 1.2.3.4", "u1 꺼짐"}
	if got := messages(a.entries()); !slices.Equal(got, want) {
		t.Fatal(got)
	}
}

func TestStartAndStopAreNoted(t *testing.T) {
	var notes []string
	c := newAntibrowClient("", func() string { return "" })
	c.note = func(uuid, message string, _ bool) { notes = append(notes, uuid+" "+message) }
	c.startFn = func(context.Context, string, bool) error { return nil }
	c.stopFn = func(context.Context, string) error { return errors.New("nope") }
	c.Start(context.Background(), "u1", false)
	c.Stop(context.Background(), "u1")

	want := []string{"u1 시작 요청", "u1 정지 요청", "u1 정지 실패: nope"}
	if !slices.Equal(notes, want) {
		t.Fatal(notes)
	}
}
