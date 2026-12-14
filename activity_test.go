package main

import (
	"context"
	"net/http"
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
	a.keep, a.maxBytes = 2, 60
	for _, m := range []string{"a", "b", "c"} {
		a.add("", m)
	}
	if got := messages(a.entries()); !slices.Equal(got, []string{" b", " c"}) {
		t.Fatal(got)
	}
	if _, err := os.Stat(path + ".1"); err != nil {
		t.Fatal("old file not set aside:", err)
	}
}

func TestActivityNotesBrowsersTurningOnAndOff(t *testing.T) {
	a := openActivity(filepath.Join(t.TempDir(), "activity.log"))
	// what is already running when 나르 opens is not news
	a.observe([]Profile{{UUID: "u1"}})
	a.observe([]Profile{{UUID: "u1"}, {UUID: "u2", IP: "1.2.3.4"}})
	a.observe([]Profile{{UUID: "u2", IP: "1.2.3.4"}})

	want := []string{"u2 켜짐 · IP 1.2.3.4", "u1 꺼짐"}
	if got := messages(a.entries()); !slices.Equal(got, want) {
		t.Fatal(got)
	}
}

func TestStartAndStopAreNoted(t *testing.T) {
	local := server(t, func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, "/stop") {
			w.WriteHeader(http.StatusBadRequest)
			w.Write([]byte(`{"error":"nope"}`))
		}
	})
	var notes []string
	c := newOctoClient(local, "", "")
	c.note = func(uuid, message string) { notes = append(notes, uuid+" "+message) }
	c.Start(context.Background(), "u1", false)
	c.Stop(context.Background(), "u1")

	want := []string{"u1 시작 요청", "u1 정지 요청", "u1 정지 실패: nope"}
	if !slices.Equal(notes, want) {
		t.Fatal(notes)
	}
}
