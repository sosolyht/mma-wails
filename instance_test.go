package main

import (
	"errors"
	"slices"
	"testing"
	"time"
)

// fakeLock is a named mutex shared by "processes": held until release().
type fakeLock struct {
	held     bool
	tries    int
	freeAt   int // tryLock call number that finds it released (0 = never)
	err      error
	acquired bool
}

func (f *fakeLock) tryLock() (bool, error) {
	f.tries++
	if f.err != nil {
		return false, f.err
	}
	if f.held && f.freeAt > 0 && f.tries >= f.freeAt {
		f.held = false
	}
	if f.held {
		return false, nil
	}
	f.held, f.acquired = true, true
	return true, nil
}

func TestInstanceFirstHolderRuns(t *testing.T) {
	l := &fakeLock{}
	if !acquireInstance(l, false, func(time.Duration) { t.Fatal("slept") }) {
		t.Fatal("first instance refused")
	}
}

func TestInstanceSecondExitsAtOnce(t *testing.T) {
	l := &fakeLock{held: true}
	slept := 0
	if acquireInstance(l, false, func(time.Duration) { slept++ }) {
		t.Fatal("second instance allowed")
	}
	if slept != 0 || l.tries != 1 {
		t.Fatalf("waited: slept=%d tries=%d", slept, l.tries)
	}
}

// After an update the new exe starts while the old one is still closing.
func TestInstanceRelaunchWaitsForOld(t *testing.T) {
	l := &fakeLock{held: true, freeAt: 5}
	var waited time.Duration
	if !acquireInstance(l, true, func(d time.Duration) { waited += d }) {
		t.Fatal("relaunch gave up")
	}
	if !l.acquired || waited == 0 || waited > relaunchWait {
		t.Fatalf("acquired=%v waited=%v", l.acquired, waited)
	}
}

func TestInstanceRelaunchTimesOut(t *testing.T) {
	l := &fakeLock{held: true}
	var waited time.Duration
	if acquireInstance(l, true, func(d time.Duration) { waited += d }) {
		t.Fatal("ran beside the old instance")
	}
	if waited < relaunchWait || waited > relaunchWait+time.Second {
		t.Fatalf("waited %v", waited)
	}
}

// A lock that cannot be made at all must not leave the PC with no app.
func TestInstanceLockErrorStillRuns(t *testing.T) {
	if !acquireInstance(&fakeLock{err: errors.New("access denied")}, false, func(time.Duration) {}) {
		t.Fatal("refused on a lock error")
	}
}

func TestRelaunchArgsMarkRelaunch(t *testing.T) {
	got := relaunchArgs([]string{"C:/x/병무청.exe", "--minimized", relaunchFlag})
	if !slices.Equal(got, []string{"--minimized", relaunchFlag}) {
		t.Fatalf("args %v", got)
	}
	if got := relaunchArgs([]string{"C:/x/병무청.exe"}); !slices.Equal(got, []string{relaunchFlag}) {
		t.Fatalf("args %v", got)
	}
	if !hasFlag([]string{"x", relaunchFlag}, relaunchFlag) || hasFlag([]string{relaunchFlag}, relaunchFlag) {
		t.Fatal("hasFlag must skip argv[0]")
	}
}

func TestInstanceNameDevSeparate(t *testing.T) {
	if instanceName("dev") == instanceName("1.0.0") || instanceName("1.0.0") != instanceName("1.2.0") {
		t.Fatal("dev must use its own mutex; releases share one")
	}
}
