package main

import (
	"sync"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	kernel32             = windows.NewLazySystemDLL("kernel32.dll")
	getSystemTimes       = kernel32.NewProc("GetSystemTimes")
	globalMemoryStatusEx = kernel32.NewProc("GlobalMemoryStatusEx")
)

// Usage is the load of this computer. CPU is a percentage, or -1 when unknown.
type Usage struct {
	CPU      int    `json:"cpu"`
	MemUsed  uint64 `json:"memUsed"`
	MemTotal uint64 `json:"memTotal"`
}

type cpuTimes struct{ idle, kernel, user uint64 }

// cpuPercent is the busy share of the time between two samples. Kernel time includes idle time.
func cpuPercent(prev, cur cpuTimes) int {
	total := (cur.kernel - prev.kernel) + (cur.user - prev.user)
	if total == 0 {
		return -1
	}
	return int(100 * (total - (cur.idle - prev.idle)) / total)
}

// usageMeter keeps the previous CPU sample, since CPU load is measured over an interval.
type usageMeter struct {
	mu   sync.Mutex
	prev *cpuTimes
}

func (m *usageMeter) read() Usage {
	m.mu.Lock()
	defer m.mu.Unlock()

	u := Usage{CPU: -1}

	var idle, kernel, user windows.Filetime
	if ok, _, _ := getSystemTimes.Call(uintptr(unsafe.Pointer(&idle)), uintptr(unsafe.Pointer(&kernel)), uintptr(unsafe.Pointer(&user))); ok != 0 {
		ticks := func(f windows.Filetime) uint64 { return uint64(f.HighDateTime)<<32 | uint64(f.LowDateTime) }
		cur := cpuTimes{ticks(idle), ticks(kernel), ticks(user)}
		if m.prev != nil {
			u.CPU = cpuPercent(*m.prev, cur)
		}
		m.prev = &cur
	}

	// MEMORYSTATUSEX
	mem := struct {
		length, load                                                                     uint32
		totalPhys, availPhys, totalPage, availPage, totalVirtual, availVirtual, availExt uint64
	}{}
	mem.length = uint32(unsafe.Sizeof(mem))
	if ok, _, _ := globalMemoryStatusEx.Call(uintptr(unsafe.Pointer(&mem))); ok != 0 {
		u.MemTotal, u.MemUsed = mem.totalPhys, mem.totalPhys-mem.availPhys
	}
	return u
}
