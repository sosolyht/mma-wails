package main

import (
	"strings"
	"sync"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	getWindowText = windows.NewLazySystemDLL("user32.dll").NewProc("GetWindowTextW")

	// The callback is created once because Go can only make a limited number of them.
	searchMu    sync.Mutex
	searchPID   uint32
	searchTitle string
	searchProc  = windows.NewCallback(func(h windows.HWND, _ uintptr) uintptr {
		var pid uint32
		windows.GetWindowThreadProcessId(h, &pid)
		if pid != searchPID || !windows.IsWindowVisible(h) {
			return 1
		}
		var buf [512]uint16
		n, _, _ := getWindowText.Call(uintptr(h), uintptr(unsafe.Pointer(&buf[0])), uintptr(len(buf)))
		title := windows.UTF16ToString(buf[:n])
		if !strings.HasSuffix(title, " - Octium") {
			return 1
		}
		searchTitle = title
		return 0 // stop
	})
)

// windowTitle returns the title of the Octium window owned by pid, or "".
func windowTitle(pid int) string {
	if pid <= 0 {
		return ""
	}
	searchMu.Lock()
	defer searchMu.Unlock()
	searchPID, searchTitle = uint32(pid), ""
	_ = windows.EnumWindows(searchProc, nil) // reports an error when the callback stops early
	return searchTitle
}
