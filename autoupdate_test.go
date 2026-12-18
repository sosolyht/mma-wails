package main

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// setVersion swaps the build version for one test.
func setVersion(t *testing.T, v string) {
	t.Helper()
	old := version
	version = v
	t.Cleanup(func() { version = old })
}

// auRig is a fake release check + fake apply around an App. Nothing here
// downloads, replaces an exe or exits the process.
type auRig struct {
	mu      sync.Mutex
	checks  int
	rel     release
	err     error
	applied []string // versions handed to apply
	applyFn func(r release) error
	events  []string // "name:json"
	slept   []time.Duration
	sleepFn func(ctx context.Context, d time.Duration) error
	now     time.Time
	busy    bool
	repeat  bool
	resting bool
}

func newAURig(t *testing.T, a *App) *auRig {
	t.Helper()
	setVersion(t, "1.0.0")
	g := &auRig{rel: release{Version: "1.2.0", File: "mma-1.2.0.exe", SHA256: "ab"}, now: time.Date(2026, 12, 18, 12, 0, 0, 0, time.UTC)}
	a.au.latest = func(ctx context.Context) (release, error) {
		g.mu.Lock()
		defer g.mu.Unlock()
		g.checks++
		return g.rel, g.err
	}
	a.au.apply = func(r release) error {
		g.mu.Lock()
		g.applied = append(g.applied, r.Version)
		fn := g.applyFn
		g.mu.Unlock()
		if fn != nil {
			return fn(r)
		}
		return nil
	}
	a.au.emit = func(name string, data any) {
		b, _ := json.Marshal(data)
		g.mu.Lock()
		g.events = append(g.events, name+":"+string(b))
		g.mu.Unlock()
	}
	a.au.sleep = func(ctx context.Context, d time.Duration) error {
		g.mu.Lock()
		g.slept = append(g.slept, d)
		fn := g.sleepFn
		g.mu.Unlock()
		if fn != nil {
			return fn(ctx, d)
		}
		return ctx.Err()
	}
	a.au.now = func() time.Time { g.mu.Lock(); defer g.mu.Unlock(); return g.now }
	a.au.gate = func() (bool, bool, bool) { g.mu.Lock(); defer g.mu.Unlock(); return g.busy, g.repeat, g.resting }
	return g
}

func (g *auRig) set(busy, repeat, resting bool) {
	g.mu.Lock()
	g.busy, g.repeat, g.resting = busy, repeat, resting
	g.mu.Unlock()
}

func (g *auRig) appliedList() []string {
	g.mu.Lock()
	defer g.mu.Unlock()
	return append([]string(nil), g.applied...)
}

func (g *auRig) eventList() []string {
	g.mu.Lock()
	defer g.mu.Unlock()
	return append([]string(nil), g.events...)
}

func (g *auRig) checkCount() int {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.checks
}

func logApp(t *testing.T) *App {
	t.Helper()
	dir := t.TempDir()
	a := &App{log: openActivity(filepath.Join(dir, "activity.log"))}
	a.rep.path = filepath.Join(dir, "schedule.json")
	return a
}

func TestUpdateDecisionTable(t *testing.T) {
	cases := []struct {
		busy, repeating, resting bool
		want                     string
	}{
		{false, false, false, "now"},
		{true, false, false, "wait"},
		{false, true, false, "wait"}, // repeat starting / resuming
		{true, true, false, "wait"},  // repeat running a cycle
		{false, true, true, "at-rest"},
		{true, true, true, "wait"},  // resting, but a browser opened by hand would be closed
		{false, false, true, "now"}, // resting without a repeat cannot happen; nothing runs
		{true, false, true, "wait"},
	}
	for _, c := range cases {
		if got := updateDecision(c.busy, c.repeating, c.resting); got != c.want {
			t.Errorf("updateDecision(%v,%v,%v) = %q, want %q", c.busy, c.repeating, c.resting, got, c.want)
		}
	}
}

func TestPendingWhileRunningOnly(t *testing.T) {
	a := logApp(t)
	g := newAURig(t, a)
	g.set(true, true, false)
	a.updateTick(context.Background())
	if n := len(g.appliedList()); n != 0 {
		t.Fatalf("applied %d while a cycle runs", n)
	}
	w := a.currentWork()
	b, _ := json.Marshal(w)
	if !strings.Contains(string(b), `"updatePending":true`) || !strings.Contains(string(b), `"updateVersion":"1.2.0"`) {
		t.Fatalf("work = %s", b)
	}
}

// The repeat engine saves schedule.json as resting first; only then is the
// update applied (the new process resumes from that file).
func TestAppliesOnlyAfterRestSaved(t *testing.T) {
	rig := newRepeatRig(t, targetsOf("a", "b"))
	a := rig.a
	g := newAURig(t, a)
	a.au.gate = nil // the real repeat state decides
	phaseAtApply := make(chan string, 2)
	workAtApply := make(chan string, 2)
	g.applyFn = func(r release) error {
		s, _ := loadSchedule(rig.path)
		p := "<none>"
		if s != nil {
			p = s.Phase
		}
		phaseAtApply <- p
		workAtApply <- a.currentWork().Phase
		return nil
	}
	rig.clock.block = make(chan struct{}, 1)
	rig.runner.onRun = func([]string) {
		a.updateTick(context.Background()) // new version found mid-cycle
		if n := len(g.appliedList()); n != 0 {
			t.Errorf("applied mid-cycle")
		}
	}
	if err := a.StartRepeat("r1", 3, 5); err != nil {
		t.Fatal(err)
	}
	select {
	case p := <-phaseAtApply:
		if p != "resting" {
			t.Fatalf("schedule.json phase at apply = %q", p)
		}
		if w := <-workAtApply; w != "updating" {
			t.Fatalf("work phase at apply = %q", w)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("update not applied at rest")
	}
	<-rig.clock.block
	a.StopRepeat()
	rig.wait(t)
}

func TestIdleShowsCountdownThenApplies(t *testing.T) {
	a := logApp(t)
	g := newAURig(t, a)
	a.updateTick(context.Background())
	if got := g.appliedList(); len(got) != 1 || got[0] != "1.2.0" {
		t.Fatalf("applied %v", got)
	}
	ev := g.eventList()
	if len(ev) == 0 || ev[0] != `update:soon:{"version":"1.2.0","seconds":10}` {
		t.Fatalf("events %v", ev)
	}
	if len(g.slept) != 1 || g.slept[0] != 10*time.Second {
		t.Fatalf("countdown sleeps %v", g.slept)
	}
}

func TestUpdateNowSkipsCountdown(t *testing.T) {
	a := logApp(t)
	g := newAURig(t, a)
	g.sleepFn = func(ctx context.Context, d time.Duration) error {
		a.UpdateNow()
		<-ctx.Done() // the countdown must end on "지금", not the timer
		return ctx.Err()
	}
	done := make(chan struct{})
	go func() { a.updateTick(context.Background()); close(done) }()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("지금 did not end the countdown")
	}
	if got := g.appliedList(); len(got) != 1 {
		t.Fatalf("applied %v", got)
	}
}

func TestDeferSkipsOnce(t *testing.T) {
	a := logApp(t)
	g := newAURig(t, a)
	g.sleepFn = func(ctx context.Context, d time.Duration) error {
		a.DeferUpdate()
		<-ctx.Done()
		return ctx.Err()
	}
	a.updateTick(context.Background())
	if n := len(g.appliedList()); n != 0 {
		t.Fatal("applied after 나중에")
	}
	g.mu.Lock()
	g.sleepFn, g.events = nil, nil
	g.mu.Unlock()
	a.updateTick(context.Background()) // still idle: no new countdown
	if n := len(g.appliedList()); n != 0 || len(g.eventList()) != 0 {
		t.Fatalf("deferred but applied=%d events=%v", n, g.eventList())
	}
	g.set(true, false, false) // something ran
	a.updateTick(context.Background())
	g.set(false, false, false) // idle again: ask again
	a.updateTick(context.Background())
	if n := len(g.appliedList()); n != 1 {
		t.Fatalf("after the next run applied=%d", n)
	}
}

func TestDeferClearedAtRest(t *testing.T) {
	a := logApp(t)
	g := newAURig(t, a)
	a.DeferUpdate()
	g.set(false, true, true)
	a.updateTick(context.Background())
	if n := len(g.appliedList()); n != 1 {
		t.Fatalf("at rest applied=%d (나중에 lasts only until the next rest)", n)
	}
}

func TestRelaunchKeepsArgs(t *testing.T) {
	setVersion(t, "1.0.0")
	exeBytes := []byte("new exe")
	srv := releaseServer(t, `{"version":"1.0.1","file":"mma-1.0.1.exe","sha256":"`+sum(exeBytes)+`"}`, exeBytes)
	dir := t.TempDir()
	exe := filepath.Join(dir, "병무청.exe")
	os.WriteFile(exe, []byte("old exe"), 0o600)

	a := logApp(t)
	a.upd = updater{base: srv.URL + "/releases/", client: srv.Client()}
	var mu sync.Mutex
	var steps []string
	var gotPath string
	var gotArgs []string
	a.au.exe = func() (string, error) { return exe, nil }
	a.au.args = func() []string { return []string{"C:/x/병무청.exe", "--minimized"} }
	a.au.start = func(path string, args []string) error {
		mu.Lock()
		gotPath, gotArgs = path, args
		steps = append(steps, "start")
		mu.Unlock()
		return nil
	}
	a.au.flush = func() { mu.Lock(); steps = append(steps, "flush"); mu.Unlock() }
	a.au.quit = func() { mu.Lock(); steps = append(steps, "quit"); mu.Unlock() }

	r, err := a.upd.latest(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if err := a.applyUpdate(r, nil); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(exe); string(b) != "new exe" {
		t.Fatalf("exe = %q", b)
	}
	if b, _ := os.ReadFile(exeSibling(exe, ".old.exe")); string(b) != "old exe" {
		t.Fatalf("old = %q", b)
	}
	if gotPath != exe || strings.Join(gotArgs, " ") != "--minimized "+relaunchFlag {
		t.Fatalf("relaunch %q %v", gotPath, gotArgs)
	}
	if strings.Join(steps, ",") != "flush,start,quit" {
		t.Fatalf("steps %v", steps)
	}
	if !a.quitting.Load() {
		t.Fatal("quitting not set: the close dialog would ask")
	}
}

func TestDevBuildNeverChecks(t *testing.T) {
	a := logApp(t)
	g := newAURig(t, a)
	version = "dev"
	a.updateTick(context.Background())
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { a.updateLoop(ctx); close(done) }()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		cancel()
		t.Fatal("dev build started the update loop")
	}
	cancel()
	msg, err := a.requestUpdate()
	if g.checkCount() != 0 || len(g.appliedList()) != 0 {
		t.Fatalf("dev build checked %d times", g.checkCount())
	}
	if err == nil || !strings.Contains(err.Error(), "개발 빌드") {
		t.Fatalf("update command on dev = %q %v", msg, err)
	}
}

func TestUpdateLoopTicks(t *testing.T) {
	a := logApp(t)
	g := newAURig(t, a)
	g.set(true, true, false) // running: only remembers
	tick := make(chan time.Time)
	a.au.ticker = func(d time.Duration) (<-chan time.Time, func()) {
		if d != updateCheckEvery || updateCheckEvery != 30*time.Second {
			t.Errorf("ticker %v", d)
		}
		return tick, func() {}
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { a.updateLoop(ctx); close(done) }()
	tick <- time.Time{}
	tick <- time.Time{}
	cancel()
	<-done
	if n := g.checkCount(); n < 1 || n > 2 {
		t.Fatalf("checks %d", n)
	}
}

func TestCheckFailureIsSilent(t *testing.T) {
	a := logApp(t)
	g := newAURig(t, a)
	g.err = errors.New("dial tcp: no route")
	for i := 0; i < 3; i++ {
		a.updateTick(context.Background())
	}
	if n := countLog(a, "업데이트 확인 실패"); n != 1 {
		t.Fatalf("logged %d times, want 1", n)
	}
	if a.pendingUpdate.Load() != nil || len(g.appliedList()) != 0 {
		t.Fatal("acted on a failed check")
	}
}

func countLog(a *App, sub string) int {
	n := 0
	for _, e := range a.log.entries() {
		if strings.Contains(e.Message, sub) {
			n++
		}
	}
	return n
}

func TestFailedVersionBacksOff(t *testing.T) {
	a := logApp(t)
	g := newAURig(t, a)
	g.applyFn = func(release) error { return errors.New("받은 파일의 체크섬이 맞지 않습니다") }
	g.set(false, true, true) // resting: applies without a countdown
	a.updateTick(context.Background())
	a.updateTick(context.Background())
	if n := len(g.appliedList()); n != 1 {
		t.Fatalf("tried %d times right away", n)
	}
	if a.currentWork().Phase == "updating" {
		t.Fatal("still updating after a failure")
	}
	g.mu.Lock()
	g.now = g.now.Add(updateRetryAfter)
	g.mu.Unlock()
	a.updateTick(context.Background())
	if n := len(g.appliedList()); n != 2 {
		t.Fatalf("after back-off tried %d", n)
	}
	if n := countLog(a, "업데이트 실패"); n != 1 {
		t.Fatalf("failure logged %d times", n)
	}
}

// Startup: the splash's update check runs before resume. An update being
// applied means no resume here (the new process resumes).
func TestBootSkipsResumeWhenUpdating(t *testing.T) {
	rig := newRepeatRig(t, targetsOf("a"))
	g := newAURig(t, rig.a)
	now := rig.clock.now().UnixMilli()
	s := &schedule{RegionID: "r1", Cycles: 3, RestMin: 30, Cycle: 1, Phase: "resting", RestUntil: now - 60_000, RunCounts: map[string]int{}}
	if err := s.save(rig.path); err != nil {
		t.Fatal(err)
	}
	rig.a.au.loop = func(context.Context) {}
	rig.a.bootThenResume(context.Background())
	if len(g.appliedList()) != 1 {
		t.Fatalf("applied %v", g.appliedList())
	}
	if n := len(rig.runner.runs()); n != 0 || rig.a.repeatOn() {
		t.Fatalf("resumed before the update: runs=%d", n)
	}
	if got := rig.load(t); got == nil || got.Phase != "resting" {
		t.Fatalf("schedule.json changed: %+v", got)
	}
}

func TestBootResumesWhenCheckFails(t *testing.T) {
	for _, name := range []string{"offline", "apply fails"} {
		t.Run(name, func(t *testing.T) {
			rig := newRepeatRig(t, targetsOf("a"))
			g := newAURig(t, rig.a)
			if name == "offline" {
				g.err = errors.New("offline")
			} else {
				g.applyFn = func(release) error { return errors.New("HTTP 404") }
			}
			now := rig.clock.now().UnixMilli()
			s := &schedule{RegionID: "r1", Cycles: 2, RestMin: 30, Cycle: 1, Phase: "resting", RestUntil: now - 60_000, RunCounts: map[string]int{}}
			if err := s.save(rig.path); err != nil {
				t.Fatal(err)
			}
			var loops atomic.Int32
			rig.a.au.loop = func(context.Context) { loops.Add(1) }
			rig.a.bootThenResume(context.Background())
			rig.wait(t)
			if n := len(rig.runner.runs()); n != 1 {
				t.Fatalf("cycles = %d, want the resumed one", n)
			}
			deadline := time.Now().Add(5 * time.Second)
			for loops.Load() != 1 && time.Now().Before(deadline) {
				time.Sleep(time.Millisecond)
			}
			if loops.Load() != 1 {
				t.Fatal("update loop not started")
			}
		})
	}
}

// While an update is being applied, a rest that ends does not start a cycle.
func TestRestHeldWhileApplying(t *testing.T) {
	rig := newRepeatRig(t, targetsOf("a"))
	a := rig.a
	g := newAURig(t, a)
	a.au.gate = nil
	release1 := make(chan struct{})
	g.applyFn = func(release) error { <-release1; return errors.New("받기 실패") }
	now := rig.clock.now().UnixMilli()
	s := &schedule{RegionID: "r1", Cycles: 2, RestMin: 30, Cycle: 1, Phase: "resting", RestUntil: now + 60_000, RunCounts: map[string]int{}}
	if err := s.save(rig.path); err != nil {
		t.Fatal(err)
	}
	// rest sleep: start applying first, then the rest "ends"
	rig.clock.onRest = func() {
		go a.updateTick(context.Background())
		deadline := time.Now().Add(5 * time.Second)
		for a.currentWork().Phase != "updating" && time.Now().Before(deadline) {
			time.Sleep(time.Millisecond)
		}
	}
	a.resumeRepeat()
	time.Sleep(100 * time.Millisecond)
	if n := len(rig.runner.runs()); n != 0 {
		t.Fatalf("cycle started while updating")
	}
	close(release1)
	rig.wait(t)
	if n := len(rig.runner.runs()); n != 1 {
		t.Fatalf("after failed update cycles = %d", n)
	}
}

func TestUpdateCommandReplies(t *testing.T) {
	a, _ := cmdApp(t, t.TempDir())
	g := newAURig(t, a)
	a.cmd.hooks.update = nil

	g.set(true, true, false)
	deliver(a, remoteCommand{ID: "1", Kind: "update"})
	if acks := queued(a); len(acks) != 1 || !acks[0].OK || acks[0].Message != "업데이트 대기 중 1.2.0 (휴식 때 설치)" {
		t.Fatalf("running acks %+v", acks)
	}
	if n := len(g.appliedList()); n != 0 {
		t.Fatal("applied mid-cycle")
	}
	a.cmd.ackSent(a.cmd.pendingSeqs())

	g.mu.Lock()
	g.rel.Version = "1.0.0"
	g.mu.Unlock()
	deliver(a, remoteCommand{ID: "2", Kind: "update"})
	if acks := queued(a); len(acks) != 1 || !acks[0].OK || acks[0].Message != "이미 최신 버전" {
		t.Fatalf("latest acks %+v", acks)
	}
	a.cmd.ackSent(a.cmd.pendingSeqs())

	g.mu.Lock()
	g.err = errors.New("GET https://delivision.co.kr/mma/releases/latest.json?k=secret: timeout")
	g.mu.Unlock()
	deliver(a, remoteCommand{ID: "3", Kind: "update"})
	acks := queued(a)
	if len(acks) != 1 || acks[0].OK || strings.Contains(acks[0].Message, "secret") {
		t.Fatalf("error acks %+v (not redacted)", acks)
	}
}

// Remote update while resting: the ack "업데이트 설치 중" is queued and carried
// by one last heartbeat before the app exits.
func TestUpdateCommandAckBeforeExit(t *testing.T) {
	setVersion(t, "1.0.0")
	exeBytes := []byte("new exe")
	rel := releaseServer(t, `{"version":"1.0.1","file":"mma-1.0.1.exe","sha256":"`+sum(exeBytes)+`"}`, exeBytes)
	h := &hbCapture{}
	srv := hbServer(t, h.handler)
	defer srv.Close()
	a := hbApp(t, srv)
	a.upd = updater{base: rel.URL + "/releases/", client: rel.Client()}
	dir := t.TempDir()
	exe := filepath.Join(dir, "병무청.exe")
	os.WriteFile(exe, []byte("old"), 0o600)
	a.au.exe = func() (string, error) { return exe, nil }
	a.au.args = func() []string { return []string{exe} }
	a.au.start = func(string, []string) error { return nil }
	a.au.gate = func() (bool, bool, bool) { return false, true, true } // resting
	quit := make(chan int, 1)
	a.au.quit = func() {
		h.mu.Lock()
		n := len(h.bodies)
		h.mu.Unlock()
		quit <- n
	}
	deliver(a, remoteCommand{ID: "77", Kind: "update"})
	var beats int
	select {
	case beats = <-quit:
	case <-time.After(5 * time.Second):
		t.Fatal("did not exit")
	}
	if beats != 1 {
		t.Fatalf("beats before exit = %d", beats)
	}
	body, req := h.last(t)
	if len(req.Acks) != 1 || req.Acks[0].ID != "77" || !req.Acks[0].OK || req.Acks[0].Message != "업데이트 설치 중 1.0.1" {
		t.Fatalf("acks %+v", req.Acks)
	}
	if !strings.Contains(body, `"phase":"updating"`) {
		t.Fatalf("final beat %s", body)
	}
	if len(a.cmd.pendingSeqs()) != 0 {
		t.Fatal("ack still queued after the final beat")
	}
}

// The splash's ApplyUpdate after the boot install already failed does not try
// again: boot has resumed the repeat by then.
func TestSplashApplyAfterBootFailureDoesNotRetry(t *testing.T) {
	a := logApp(t)
	g := newAURig(t, a)
	g.applyFn = func(release) error { return errors.New("HTTP 404") }
	a.au.loop = func(context.Context) {}
	a.bootThenResume(context.Background())
	if err := a.ApplyUpdate(); err == nil || err.Error() != "HTTP 404" {
		t.Fatalf("ApplyUpdate = %v", err)
	}
	if n := len(g.appliedList()); n != 1 {
		t.Fatalf("applied %d times", n)
	}
	if info := a.CheckUpdate(); !info.Available || info.Latest != "1.2.0" {
		t.Fatalf("CheckUpdate = %+v (must reuse the boot check)", info)
	}
	if g.checkCount() != 1 {
		t.Fatalf("checked %d times", g.checkCount())
	}
}

// A browser opened by hand during a rest is not killed by an update restart:
// the update waits until it is closed.
func TestManualProfileDuringRestBlocksUpdate(t *testing.T) {
	rig := newRepeatRig(t, targetsOf("a"))
	a := rig.a
	g := newAURig(t, a)
	a.au.gate = nil // the real state decides
	now := rig.clock.now().UnixMilli()
	s := &schedule{RegionID: "r1", Cycles: 3, RestMin: 30, Cycle: 1, Phase: "resting", RestUntil: now + 60*60_000, RunCounts: map[string]int{}}
	if err := s.save(rig.path); err != nil {
		t.Fatal(err)
	}
	rig.clock.block = make(chan struct{}, 1)
	a.resumeRepeat()
	<-rig.clock.block // resting
	a.log.observe(nil)
	a.log.observe([]Profile{{UUID: "hand", Running: true}})
	a.updateTick(context.Background())
	if n := len(g.appliedList()); n != 0 {
		t.Fatal("applied while a hand-started browser runs")
	}
	a.quickBusy.Store(true)
	a.log.observe(nil)
	a.updateTick(context.Background())
	if n := len(g.appliedList()); n != 0 {
		t.Fatal("applied while the quick start runs")
	}
	a.quickBusy.Store(false)
	a.updateTick(context.Background())
	if n := len(g.appliedList()); n != 1 {
		t.Fatalf("closed: applied %d", n)
	}
	a.StopRepeat()
	rig.wait(t)
}

// updateRig wires the real download + swap against a local release server.
// Start, flush and quit only record: nothing runs, nothing exits.
func updateRig(t *testing.T, a *App) (exe string, steps func() []string) {
	t.Helper()
	setVersion(t, "1.0.0")
	exeBytes := []byte("new exe")
	srv := releaseServer(t, `{"version":"1.0.1","file":"mma-1.0.1.exe","sha256":"`+sum(exeBytes)+`"}`, exeBytes)
	a.upd = updater{base: srv.URL + "/releases/", client: srv.Client()}
	exe = filepath.Join(t.TempDir(), "병무청.exe")
	os.WriteFile(exe, []byte("old exe"), 0o600)
	var mu sync.Mutex
	var got []string
	rec := func(s string) { mu.Lock(); got = append(got, s); mu.Unlock() }
	a.au.exe = func() (string, error) { return exe, nil }
	a.au.args = func() []string { return []string{exe} }
	a.au.start = func(string, []string) error { rec("start"); return nil }
	a.au.flush = func() { rec("flush") }
	a.au.quit = func() { rec("quit") }
	return exe, func() []string { mu.Lock(); defer mu.Unlock(); return append([]string(nil), got...) }
}

func noSwap(t *testing.T, exe string, steps []string) {
	t.Helper()
	if b, _ := os.ReadFile(exe); string(b) != "old exe" {
		t.Fatalf("exe swapped: %q", b)
	}
	if _, err := os.Stat(exeSibling(exe, ".new.exe")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf(".new.exe left behind (err=%v)", err)
	}
	if len(steps) != 0 {
		t.Fatalf("steps %v", steps)
	}
}

// Something starts while the new exe downloads: the gate is checked again
// before the swap, the download is thrown away and nothing restarts.
func TestGateRecheckedAfterDownload(t *testing.T) {
	a := logApp(t)
	exe, steps := updateRig(t, a)
	a.au.emit = func(name string, data any) {
		if name == "update:progress" {
			a.log.observe(nil)
			a.log.observe([]Profile{{UUID: "hand", Running: true}})
		}
	}
	r, err := a.upd.latest(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if err := a.runApply(r, a.updateAllowed); !errors.Is(err, errUpdateNotNow) {
		t.Fatalf("runApply = %v", err)
	}
	noSwap(t, exe, steps())
	if a.updatingNow() || a.currentWork().Phase == "updating" {
		t.Fatal("still updating")
	}
	if countLog(a, "업데이트 실패") != 0 {
		t.Fatal("a held-back update is not a failure")
	}
}

// The rest that was held for the install goes on when the install backs out.
func TestRepeatContinuesAfterUpdateBacksOut(t *testing.T) {
	rig := newRepeatRig(t, targetsOf("a"))
	a := rig.a
	exe, steps := updateRig(t, a)
	a.au.emit = func(name string, data any) {
		if name == "update:progress" {
			a.quickBusy.Store(true) // the quick start began during the download
		}
	}
	now := rig.clock.now().UnixMilli()
	s := &schedule{RegionID: "r1", Cycles: 2, RestMin: 30, Cycle: 1, Phase: "resting", RestUntil: now + 60_000, RunCounts: map[string]int{}}
	if err := s.save(rig.path); err != nil {
		t.Fatal(err)
	}
	var once sync.Once
	rig.clock.onRest = func() { once.Do(func() { a.updateTick(context.Background()) }) }
	a.resumeRepeat()
	rig.wait(t)
	if n := len(rig.runner.runs()); n != 1 {
		t.Fatalf("held-back cycle ran %d times", n)
	}
	noSwap(t, exe, steps())
}

// After the countdown the install can still fail or back out: the toast
// ("설치 중…") must be taken down.
func TestCountdownToastCancelledWhenInstallFails(t *testing.T) {
	for _, name := range []string{"download fails", "something started"} {
		t.Run(name, func(t *testing.T) {
			a := logApp(t)
			g := newAURig(t, a)
			if name == "download fails" {
				g.applyFn = func(release) error { return errors.New("HTTP 404") }
			} else {
				g.sleepFn = func(ctx context.Context, d time.Duration) error {
					g.set(true, false, false)
					return nil
				}
			}
			a.updateTick(context.Background())
			ev := g.eventList()
			if len(ev) < 2 || ev[0] != `update:soon:{"version":"1.2.0","seconds":10}` || ev[len(ev)-1] != `update:soon:{"version":"1.2.0","seconds":0}` {
				t.Fatalf("events %v", ev)
			}
		})
	}
}
