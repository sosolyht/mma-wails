package main

import "testing"

func TestCPUPercent(t *testing.T) {
	// kernel time includes idle time, as GetSystemTimes reports it
	prev := cpuTimes{idle: 100, kernel: 200, user: 100}
	for name, tc := range map[string]struct {
		cur  cpuTimes
		want int
	}{
		"quarter busy":   {cpuTimes{idle: 175, kernel: 280, user: 120}, 25},
		"all idle":       {cpuTimes{idle: 200, kernel: 300, user: 100}, 0},
		"no time passed": {prev, -1},
	} {
		if got := cpuPercent(prev, tc.cur); got != tc.want {
			t.Errorf("%s: got %d, want %d", name, got, tc.want)
		}
	}
}

func TestSystemUsageReadsThisMachine(t *testing.T) {
	m := &usageMeter{}
	first := m.read()
	if first.CPU != -1 {
		t.Errorf("first sample has no interval yet, got %d", first.CPU)
	}
	if first.MemTotal == 0 || first.MemUsed == 0 || first.MemUsed > first.MemTotal {
		t.Errorf("memory %d / %d", first.MemUsed, first.MemTotal)
	}
}
