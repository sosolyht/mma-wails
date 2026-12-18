package main

import (
	"encoding/binary"
	"encoding/xml"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"unicode/utf16"
)

type fakeSchtasks struct {
	calls   [][]string
	xmls    [][]byte // /XML 파일 내용 (Create 시점)
	xmlSeen []string
	exists  bool
	failOn  string // 첫 인자 뒤 동작 (/Create 등)
}

func (f *fakeSchtasks) run(args ...string) (string, error) {
	f.calls = append(f.calls, append([]string(nil), args...))
	switch args[0] {
	case "/Query":
		if !f.exists {
			return "", errors.New("not found")
		}
	case "/Create":
		for i, a := range args {
			if a == "/XML" {
				data, err := os.ReadFile(args[i+1])
				if err != nil {
					return "", err
				}
				f.xmls = append(f.xmls, data)
				f.xmlSeen = append(f.xmlSeen, args[i+1])
			}
		}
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
		user:   func() (string, error) { return `PC\sosol`, nil },
		tmpDir: t.TempDir(),
		log:    func(string) {},
	}
}

func TestAutostartArgs(t *testing.T) {
	got := autostartArgs(`C:\t\a.xml`)
	want := []string{"/Create", "/TN", "MmaApp", "/XML", `C:\t\a.xml`, "/F"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("args = %q", got)
	}
}

func decodeUTF16(t *testing.T, b []byte) string {
	t.Helper()
	if len(b) < 2 || b[0] != 0xFF || b[1] != 0xFE {
		t.Fatal("missing UTF-16 LE BOM")
	}
	u := make([]uint16, 0, len(b)/2)
	for i := 2; i+1 < len(b); i += 2 {
		u = append(u, binary.LittleEndian.Uint16(b[i:]))
	}
	return string(utf16.Decode(u))
}

func parseTask(t *testing.T, user, exe string) taskDoc {
	t.Helper()
	data, err := autostartXML(user, exe)
	if err != nil {
		t.Fatal(err)
	}
	text := decodeUTF16(t, data)
	text = strings.Replace(text, `encoding="UTF-16"`, `encoding="UTF-8"`, 1) // Go's decoder reads UTF-8 text
	var d taskDoc
	if err := xml.Unmarshal([]byte(text), &d); err != nil {
		t.Fatalf("xml: %v\n%s", err, text)
	}
	return d
}

func TestAutostartXMLSettings(t *testing.T) {
	exe := `C:\Program Files\병무청 앱\병무청.exe`
	d := parseTask(t, `DESKTOP\소솔`, exe)
	s := d.Settings
	if s.ExecutionTimeLimit != "PT0S" || s.DisallowStartIfOnBatteries || s.StopIfGoingOnBatteries {
		t.Fatalf("settings = %+v", s)
	}
	if s.MultipleInstancesPolicy != "IgnoreNew" || !s.StartWhenAvailable || !s.Enabled || !s.AllowStartOnDemand || s.Hidden {
		t.Fatalf("settings = %+v", s)
	}
	if p := d.Principals.Principal; p.RunLevel != "HighestAvailable" || p.LogonType != "InteractiveToken" || p.UserID != `DESKTOP\소솔` {
		t.Fatalf("principal = %+v", p)
	}
	if l := d.Trigger.Logon; !l.Enabled || l.UserID != `DESKTOP\소솔` {
		t.Fatalf("trigger = %+v", l)
	}
	if e := d.Actions.Exec; e.Command != exe || e.Arguments != "--minimized" {
		t.Fatalf("exec = %+v", e)
	}
}

func TestAutostartXMLEscapes(t *testing.T) {
	exe := `C:\R&D <x>\a.exe`
	user := `DOM&<>\u"'`
	data, _ := autostartXML(user, exe)
	raw := decodeUTF16(t, data)
	if strings.Contains(raw, "R&D") || strings.Contains(raw, "<x>") {
		t.Fatalf("not escaped:\n%s", raw)
	}
	d := parseTask(t, user, exe)
	if d.Actions.Exec.Command != exe || d.Principals.Principal.UserID != user {
		t.Fatalf("round trip lost data: %+v", d)
	}
}

func TestAutostartCreateWritesXMLThenDeletesIt(t *testing.T) {
	f := &fakeSchtasks{}
	a := newTestAutostart(t, `C:\a b\병무청.exe`, f)
	a.ensure(true)
	if len(f.xmls) != 1 {
		t.Fatalf("xmls = %d", len(f.xmls))
	}
	if !strings.Contains(decodeUTF16(t, f.xmls[0]), `a b\병무청.exe`) {
		t.Fatal("exe path missing from XML")
	}
	if _, err := os.Stat(f.xmlSeen[0]); err == nil {
		t.Fatal("temp XML not removed")
	}
	// removed on failure too
	f2 := &fakeSchtasks{failOn: "/Create"}
	b := newTestAutostart(t, `C:\a\x.exe`, f2)
	b.ensure(true)
	if _, err := os.Stat(f2.xmlSeen[0]); err == nil {
		t.Fatal("temp XML not removed after failure")
	}
}

func TestAutostartOldMarkerRecreates(t *testing.T) {
	f := &fakeSchtasks{exists: true}
	a := newTestAutostart(t, `C:\a\x.exe`, f)
	os.WriteFile(a.marker, []byte(`C:\a\x.exe`), 0o600) // v1: bare path
	a.ensure(true)
	if !reflect.DeepEqual(f.verbs(), []string{"/Query", "/Create"}) {
		t.Fatalf("calls = %v", f.calls)
	}
	if got := a.markedPath(); got != "v2|C:\\a\\x.exe" {
		t.Fatalf("marker = %q", got)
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
	if !strings.Contains(decodeUTF16(t, f.xmls[len(f.xmls)-1]), `D:\moved`) {
		t.Fatal("task action not updated")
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

// wails dev / unversioned builds must not repoint the real MmaApp task at a
// developer's dev binary.
func TestAutostartSkippedForDevBuild(t *testing.T) {
	for _, v := range []string{"dev", "1.0.0"} {
		t.Run(v, func(t *testing.T) {
			setVersion(t, v)
			f := &fakeSchtasks{}
			a := &App{auto: newTestAutostart(t, `C:\app\병무청.exe`, f), store: openStore(filepath.Join(t.TempDir(), "state.json"))}
			a.ensureAutostart()
			if v == "dev" && len(f.calls) != 0 {
				t.Fatalf("dev build touched schtasks: %v", f.verbs())
			}
			if v != "dev" && len(f.calls) == 0 {
				t.Fatal("release build did not ensure the task")
			}
		})
	}
}
