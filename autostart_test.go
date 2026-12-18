package main

import (
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

type fakeSchtasks struct {
	calls  [][]string
	exists bool
	failOn string // 첫 인자 뒤 동작 (/Create 등)
}

func (f *fakeSchtasks) run(args ...string) (string, error) {
	f.calls = append(f.calls, append([]string(nil), args...))
	switch args[0] {
	case "/Query":
		if !f.exists {
			return "", errors.New("not found")
		}
	case "/Create":
		if f.failOn == "/Create" {
			return "", errors.New("denied")
		}
		f.exists = true
	case "/Delete":
		f.exists = false
	}
	return "", nil
}

func (f *fakeSchtasks) verbs() []string {
	var v []string
	for _, c := range f.calls {
		v = append(v, c[0])
	}
	return v
}

func newTestAutostart(t *testing.T, exe string, f *fakeSchtasks) *autostart {
	t.Helper()
	return &autostart{
		run:    f.run,
		exe:    func() (string, error) { return exe, nil },
		marker: filepath.Join(t.TempDir(), "autostart.path"),
		log:    func(string) {},
	}
}

func TestAutostartCommandQuotesPath(t *testing.T) {
	exe := `C:\Program Files\병무청 앱\병무청.exe`
	got := autostartArgs(exe)
	want := []string{"/Create", "/TN", "MmaApp", "/TR", `"` + exe + `" --minimized`, "/SC", "ONLOGON", "/RL", "HIGHEST", "/F"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("args = %q\nwant %q", got, want)
	}
	if !reflect.DeepEqual(autostartCommand(exe), append([]string{"schtasks"}, want...)) {
		t.Fatal("autostartCommand must be schtasks + args")
	}
}

func TestAutostartDefaultOnWhenMissing(t *testing.T) {
	f := &fakeSchtasks{}
	a := newTestAutostart(t, `C:\a\병무청.exe`, f)
	a.ensure(true)
	if !reflect.DeepEqual(f.verbs(), []string{"/Query", "/Create"}) {
		t.Fatalf("calls = %v", f.calls)
	}
}

func TestAutostartRecreatesWhenPathDiffers(t *testing.T) {
	f := &fakeSchtasks{}
	a := newTestAutostart(t, `C:\a\병무청.exe`, f)
	a.ensure(true)
	f.calls = nil
	a.exe = func() (string, error) { return `D:\moved\병무청.exe`, nil }
	a.ensure(true)
	if !reflect.DeepEqual(f.verbs(), []string{"/Query", "/Create"}) {
		t.Fatalf("calls = %v", f.calls)
	}
	if !strings.Contains(f.calls[1][4], `D:\moved`) {
		t.Fatalf("task action not updated: %v", f.calls[1])
	}
}

func TestAutostartLeavesAloneWhenEqual(t *testing.T) {
	f := &fakeSchtasks{}
	a := newTestAutostart(t, `C:\a\병무청.exe`, f)
	a.ensure(true)
	f.calls = nil
	a.ensure(true)
	if !reflect.DeepEqual(f.verbs(), []string{"/Query"}) {
		t.Fatalf("calls = %v", f.calls)
	}
}

func TestAutostartRecreatesWhenTaskDeletedOutside(t *testing.T) {
	f := &fakeSchtasks{}
	a := newTestAutostart(t, `C:\a\병무청.exe`, f)
	a.ensure(true)
	f.exists = false
	f.calls = nil
	a.ensure(true)
	if !reflect.DeepEqual(f.verbs(), []string{"/Query", "/Create"}) {
		t.Fatalf("calls = %v", f.calls)
	}
}

func TestAutostartRespectsOff(t *testing.T) {
	f := &fakeSchtasks{}
	a := newTestAutostart(t, `C:\a\병무청.exe`, f)
	a.ensure(false)
	for _, c := range f.calls {
		if c[0] == "/Create" {
			t.Fatalf("created while off: %v", f.calls)
		}
	}
	f.exists = true
	f.calls = nil
	a.ensure(false)
	if !reflect.DeepEqual(f.verbs(), []string{"/Query", "/Delete"}) {
		t.Fatalf("calls = %v", f.calls)
	}
}

func TestAutostartFailureLoggedOnceNoPanic(t *testing.T) {
	f := &fakeSchtasks{failOn: "/Create"}
	a := newTestAutostart(t, `C:\a\병무청.exe`, f)
	var logs []string
	a.log = func(s string) { logs = append(logs, s) }
	a.ensure(true)
	a.ensure(true)
	if len(logs) != 1 {
		t.Fatalf("logs = %v", logs)
	}
	if _, err := os.Stat(a.marker); err == nil {
		t.Fatal("marker written after failure")
	}
}

func TestAutostartSetDeletesAndCreates(t *testing.T) {
	f := &fakeSchtasks{}
	a := newTestAutostart(t, `C:\a\병무청.exe`, f)
	if err := a.set(true); err != nil || !f.exists {
		t.Fatalf("err=%v exists=%v", err, f.exists)
	}
	if err := a.set(false); err != nil || f.exists {
		t.Fatalf("err=%v exists=%v", err, f.exists)
	}
	if _, err := os.Stat(a.marker); err == nil {
		t.Fatal("marker should be removed")
	}
	f.failOn = "/Create"
	if err := a.set(true); err == nil {
		t.Fatal("want error")
	}
}

func TestMinimizedFlagParsed(t *testing.T) {
	cases := []struct {
		args []string
		want bool
	}{
		{[]string{"exe"}, false},
		{[]string{"exe", "--minimized"}, true},
		{[]string{"exe", "--other", "--minimized"}, true},
		{[]string{"--minimized"}, false}, // args[0] is the program
		{[]string{"exe", "--minimizedx"}, false},
	}
	for _, c := range cases {
		if got := startMinimized(c.args); got != c.want {
			t.Errorf("%v = %v", c.args, got)
		}
	}
}

func TestStoreAutostartDefaultOn(t *testing.T) {
	s := openStore(filepath.Join(t.TempDir(), "state.json"))
	if !s.autostartOn() {
		t.Fatal("default must be on")
	}
	if err := s.setAutostart(false); err != nil || s.autostartOn() {
		t.Fatalf("err=%v", err)
	}
	s2 := openStore(s.path)
	if s2.autostartOn() {
		t.Fatal("not persisted")
	}
}
