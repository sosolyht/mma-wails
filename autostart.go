package main

import (
	"encoding/binary"
	"encoding/xml"
	"os"
	"os/user"
	"path/filepath"
	"strings"
	"sync"
	"unicode/utf16"
)

// autostartTask is the Windows scheduled task that starts 병무청 at logon.
// The installer (project.nsi) uses the same ASCII name.
const autostartTask = "MmaApp"

const minimizedFlag = "--minimized"

// startMinimized reports whether the program was started with --minimized
// (args[0] is the program itself and never counts).
func startMinimized(args []string) bool {
	for _, a := range args[min(1, len(args)):] {
		if a == minimizedFlag {
			return true
		}
	}
	return false
}

// autostartMarkerVersion is part of the marker content: tasks made by an
// older task format (plain schtasks args, 72 h limit) are recreated silently.
const autostartMarkerVersion = "v2"

// autostartArgs are the schtasks arguments (without "schtasks") that create
// the logon task from an XML file. The exe path lives in the file, not on a
// command line, so spaces and Korean in it need no quoting.
func autostartArgs(xmlPath string) []string {
	return []string{"/Create", "/TN", autostartTask, "/XML", xmlPath, "/F"}
}

type taskLogonTrigger struct {
	Enabled bool   `xml:"Enabled"`
	UserID  string `xml:"UserId"`
}

type taskPrincipal struct {
	ID        string `xml:"id,attr"`
	UserID    string `xml:"UserId"`
	LogonType string `xml:"LogonType"`
	RunLevel  string `xml:"RunLevel"`
}

type taskSettings struct {
	MultipleInstancesPolicy    string `xml:"MultipleInstancesPolicy"`
	DisallowStartIfOnBatteries bool   `xml:"DisallowStartIfOnBatteries"`
	StopIfGoingOnBatteries     bool   `xml:"StopIfGoingOnBatteries"`
	StartWhenAvailable         bool   `xml:"StartWhenAvailable"`
	AllowStartOnDemand         bool   `xml:"AllowStartOnDemand"`
	Enabled                    bool   `xml:"Enabled"`
	Hidden                     bool   `xml:"Hidden"`
	ExecutionTimeLimit         string `xml:"ExecutionTimeLimit"`
}

type taskExec struct {
	Command   string `xml:"Command"`
	Arguments string `xml:"Arguments"`
}

type taskDoc struct {
	XMLName xml.Name `xml:"Task"`
	Xmlns   string   `xml:"xmlns,attr"`
	Version string   `xml:"version,attr"`
	Trigger struct {
		Logon taskLogonTrigger `xml:"LogonTrigger"`
	} `xml:"Triggers"`
	Principals struct {
		Principal taskPrincipal `xml:"Principal"`
	} `xml:"Principals"`
	Settings taskSettings `xml:"Settings"`
	Actions  struct {
		Context string   `xml:"Context,attr"`
		Exec    taskExec `xml:"Exec"`
	} `xml:"Actions"`
}

// autostartXML is the task definition: logon of this user, highest rights,
// no 72 h execution limit, runs on battery. Returned as UTF-16 LE with BOM,
// the encoding schtasks expects for /XML.
func autostartXML(userName, exe string) ([]byte, error) {
	var d taskDoc
	d.Xmlns = "http://schemas.microsoft.com/windows/2004/02/mit/task"
	d.Version = "1.2"
	d.Trigger.Logon = taskLogonTrigger{Enabled: true, UserID: userName}
	d.Principals.Principal = taskPrincipal{ID: "Author", UserID: userName, LogonType: "InteractiveToken", RunLevel: "HighestAvailable"}
	d.Settings = taskSettings{MultipleInstancesPolicy: "IgnoreNew", StartWhenAvailable: true,
		AllowStartOnDemand: true, Enabled: true, ExecutionTimeLimit: "PT0S"}
	d.Actions.Context = "Author"
	d.Actions.Exec = taskExec{Command: exe, Arguments: minimizedFlag}
	body, err := xml.MarshalIndent(d, "", "  ")
	if err != nil {
		return nil, err
	}
	text := `<?xml version="1.0" encoding="UTF-16"?>` + "\r\n" + string(body)
	u := utf16.Encode([]rune(text))
	out := make([]byte, 2, 2+2*len(u))
	out[0], out[1] = 0xFF, 0xFE
	for _, c := range u {
		out = binary.LittleEndian.AppendUint16(out, c)
	}
	return out, nil
}

func currentUser() (string, error) {
	u, err := user.Current()
	if err != nil {
		return "", err
	}
	return u.Username, nil
}

// autostart keeps the logon task in step with the setting and the exe path.
// All process spawning goes through run, so tests never touch the real task.
//
// The path the task points at is remembered in a marker file instead of being
// parsed back from `schtasks /Query /XML`: that output is in the console
// codepage, so a Korean folder name would not compare reliably. The marker is
// only trusted together with a successful /Query (a task deleted by hand is
// recreated).
type autostart struct {
	run    func(args ...string) (string, error)
	exe    func() (string, error)
	marker string
	log    func(string)
	user   func() (string, error) // DOMAIN\user
	tmpDir string                 // where the temporary task XML is written

	mu     sync.Mutex
	warned bool
}

func newAutostart(log func(string)) *autostart {
	return &autostart{
		run:    runSchtasks,
		exe:    currentExe,
		marker: filepath.Join(appDir(), "autostart.path"),
		user:   currentUser,
		tmpDir: os.TempDir(),
		log:    log,
	}
}

func currentExe() (string, error) {
	exe, err := os.Executable()
	if err != nil {
		return "", err
	}
	return filepath.EvalSymlinks(exe)
}

func (s *autostart) exists() bool {
	_, err := s.run("/Query", "/TN", autostartTask)
	return err == nil
}

func (s *autostart) markedPath() string {
	data, err := os.ReadFile(s.marker)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(data))
}

func markerFor(exe string) string { return autostartMarkerVersion + "|" + exe }

func (s *autostart) create() error {
	exe, err := s.exe()
	if err != nil {
		return err
	}
	name, err := s.user()
	if err != nil {
		return err
	}
	data, err := autostartXML(name, exe)
	if err != nil {
		return err
	}
	f, err := os.CreateTemp(s.tmpDir, "mma-task-*.xml")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name()) // also on failure
	_, werr := f.Write(data)
	if cerr := f.Close(); werr == nil {
		werr = cerr
	}
	if werr != nil {
		return werr
	}
	if _, err := s.run(autostartArgs(f.Name())...); err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(s.marker), 0o700); err == nil {
		_ = os.WriteFile(s.marker, []byte(markerFor(exe)), 0o600)
	}
	return nil
}

func (s *autostart) remove() error {
	_, err := s.run("/Delete", "/TN", autostartTask, "/F")
	_ = os.Remove(s.marker)
	return err
}

// ensure runs at startup. On: create the task when it is missing or points at
// another exe. Off: remove a leftover task. A failure is logged once and never
// stops the app.
func (s *autostart) ensure(on bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var err error
	if on {
		exe, e := s.exe()
		if e == nil && s.exists() && s.markedPath() == markerFor(exe) {
			return
		}
		err = s.create()
	} else if s.exists() {
		err = s.remove()
	}
	if err != nil && !s.warned {
		s.warned = true
		s.log("자동 실행 작업을 맞추지 못했습니다: " + err.Error())
	}
}

// set is the settings toggle: it reports the failure to the caller.
func (s *autostart) set(on bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if on {
		return s.create()
	}
	if !s.exists() {
		_ = os.Remove(s.marker)
		return nil
	}
	return s.remove()
}

// ensureAutostart 는 켤 때 작업을 맞춘다. 개발 빌드(wails dev, 버전 없는 빌드)는 건드리지
// 않는다: 개발자 PC 의 MmaApp 작업이 개발용 exe 를 가리키게 되면 안 된다.
func (a *App) ensureAutostart() {
	if !semver.MatchString(version) || a.auto == nil {
		return
	}
	a.auto.ensure(a.store.autostartOn())
}
