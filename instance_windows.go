package main

import (
	"errors"
	"unsafe"

	"golang.org/x/sys/windows"
)

// windowClass 는 병무청 창의 클래스 이름 (main.go 의 Windows.WindowClassName).
// 두 번째로 켠 병무청이 먼저 켜진 창을 이 이름으로 찾는다.
const windowClass = "MmaWailsWindow"

// mutexLock 은 이름 있는 뮤텍스. 핸들은 프로세스가 끝날 때까지 닫지 않는다
// (끝나면 Windows 가 닫고, 마지막 핸들이 닫히면 이름도 사라진다).
type mutexLock struct {
	name string
	h    windows.Handle
}

func newInstanceLock(name string) instanceLock { return &mutexLock{name: name} }

func (m *mutexLock) tryLock() (bool, error) {
	if m.h != 0 {
		return true, nil
	}
	p, err := windows.UTF16PtrFromString(m.name)
	if err != nil {
		return false, err
	}
	h, err := windows.CreateMutex(nil, false, p)
	if errors.Is(err, windows.ERROR_ALREADY_EXISTS) {
		if h != 0 {
			windows.CloseHandle(h)
		}
		return false, nil
	}
	if err != nil {
		return false, err
	}
	m.h = h
	return true, nil
}

var (
	user32              = windows.NewLazySystemDLL("user32.dll")
	procFindWindowW     = user32.NewProc("FindWindowW")
	procShowWindow      = user32.NewProc("ShowWindow")
	procSetForeground   = user32.NewProc("SetForegroundWindow")
	procIsIconic        = user32.NewProc("IsIconic")
	procIsWindowVisible = user32.NewProc("IsWindowVisible")
)

const (
	swShow    = 5
	swRestore = 9
)

// focusExistingWindow 는 먼저 켜진 병무청 창을 (최소화돼 있으면 되살려) 앞으로 가져온다.
// 못 찾으면 아무것도 안 한다.
func focusExistingWindow() {
	cls, err := windows.UTF16PtrFromString(windowClass)
	if err != nil || procFindWindowW.Find() != nil {
		return
	}
	hwnd, _, _ := procFindWindowW.Call(uintptr(unsafe.Pointer(cls)), 0)
	if hwnd == 0 {
		return
	}
	if iconic, _, _ := procIsIconic.Call(hwnd); iconic != 0 {
		procShowWindow.Call(hwnd, swRestore)
	} else if visible, _, _ := procIsWindowVisible.Call(hwnd); visible == 0 {
		procShowWindow.Call(hwnd, swShow)
	}
	procSetForeground.Call(hwnd)
}
