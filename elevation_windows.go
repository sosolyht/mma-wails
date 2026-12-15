package main

import (
	"errors"
	"os/exec"
	"syscall"

	"golang.org/x/sys/windows"
)

// isElevated reports whether 병무청 runs as administrator (it asks to, by its manifest).
func isElevated() bool {
	return windows.GetCurrentProcessToken().IsElevated()
}

// underShell makes cmd start as a child of the Windows shell, so it runs with
// the signed-in user's normal rights instead of 병무청's administrator rights.
//
// Chromium started as administrator relaunches itself as a normal user and the
// first process exits. The SDK takes that exit for a crash and launches again,
// and the browser already open turns the new launch into a second window.
// A browser started without administrator rights never relaunches.
//
// Call release once cmd has started.
func underShell(cmd *exec.Cmd, elevated bool) (release func(), err error) {
	release = func() {}
	if !elevated {
		return release, nil
	}
	var pid uint32
	if _, err := windows.GetWindowThreadProcessId(windows.GetShellWindow(), &pid); err != nil || pid == 0 {
		return release, errors.New("Windows 탐색기를 찾을 수 없습니다")
	}
	shell, err := windows.OpenProcess(
		windows.PROCESS_CREATE_PROCESS|windows.PROCESS_DUP_HANDLE|windows.PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
	if err != nil {
		return release, err
	}
	if cmd.SysProcAttr == nil {
		cmd.SysProcAttr = &syscall.SysProcAttr{}
	}
	cmd.SysProcAttr.ParentProcess = syscall.Handle(shell)
	return func() { windows.CloseHandle(shell) }, nil
}
