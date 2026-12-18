package main

import (
	"os"
	"path/filepath"
	"strings"
	"sync"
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

// autostartArgs are the schtasks arguments (without "schtasks") that create
// the logon task. They are passed as separate args via exec.Command, never
// through a shell string, so spaces and Korean in the path survive; the /TR
// value carries its own quotes around the exe path.
func autostartArgs(exe string) []string {
	return []string{"/Create", "/TN", autostartTask, "/TR", `"` + exe + `" ` + minimizedFlag,
		"/SC", "ONLOGON", "/RL", "HIGHEST", "/F"}
}

func autostartCommand(exe string) []string {
	return append([]string{"schtasks"}, autostartArgs(exe)...)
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

	mu     sync.Mutex
	warned bool
}

func newAutostart(log func(string)) *autostart {
	return &autostart{
		run:    runSchtasks,
		exe:    currentExe,
		marker: filepath.Join(appDir(), "autostart.path"),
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

func (s *autostart) create() error {
	exe, err := s.exe()
	if err != nil {
		return err
	}
	if _, err := s.run(autostartArgs(exe)...); err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(s.marker), 0o700); err == nil {
		_ = os.WriteFile(s.marker, []byte(exe), 0o600)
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
		if e == nil && s.exists() && s.markedPath() == exe {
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
