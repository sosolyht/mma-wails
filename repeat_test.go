package main

import (
	"context"
	"errors"
	"math/rand"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// fakeRunner stands in for the real cookie-bot cycle. Every profile it gets
// starts and finishes; with gate set it waits for a value (or ctx) first.
type fakeRunner struct {
	mu      sync.Mutex
	calls   [][]string
	gate    chan struct{}
	started chan []string
	seconds int
	onRun   func(names []string) // runs before finishing (sees the saved file)
	fail    func(call int) error // non-nil error: the cycle fails, nothing finishes
}

func (f *fakeRunner) RunCycle(ctx context.Context, label string, tasks []warmTask, h cycleHooks) ([]string, int, error) {
	names := make([]string, len(tasks))
	for i, t := range tasks {
		names[i] = t.profile
	}
	f.mu.Lock()
	f.calls = append(f.calls, names)
	call := len(f.calls)
	f.mu.Unlock()
	if f.onRun != nil && f.fail != nil {
		f.onRun(names)
	}
	if f.fail != nil {
		if err := f.fail(call); err != nil {
			return nil, 0, err
		}
	}
	for _, n := range names {
		if h.onStart != nil {
			h.onStart(n)
		}
	}
	if f.started != nil {
		f.started <- names
	}
	if f.onRun != nil && f.fail == nil {
		f.onRun(names)
	}
	if f.gate != nil {
		select {
		case <-f.gate:
		case <-ctx.Done():
			return nil, 0, ctx.Err()
		}
	}
	for _, n := range names {
		if h.onDone != nil {
			h.onDone(n)
		}
	}
	secs := f.seconds
	if secs == 0 {
		secs = 600
	}
	return names, secs, nil
}

func (f *fakeRunner) runs() [][]string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([][]string(nil), f.calls...)
}

// fakeClock advances only when the repeat loop sleeps.
type fakeClock struct {
	mu     sync.Mutex
	t      time.Time
	sleeps []time.Duration
	block  chan struct{} // non-nil: sleep waits for ctx (signals entered first)
	onRest func()        // runs at the start of each sleep (sees the saved file)
}

func (c *fakeClock) now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.t
}

func (c *fakeClock) sleep(ctx context.Context, d time.Duration) error {
	c.mu.Lock()
	c.sleeps = append(c.sleeps, d)
	block := c.block
	c.mu.Unlock()
	if c.onRest != nil {
		c.onRest()
	}
	if block != nil {
		block <- struct{}{}
		<-ctx.Done()
		return ctx.Err()
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	c.mu.Lock()
	c.t = c.t.Add(d)
	c.mu.Unlock()
	return nil
}

func (c *fakeClock) slept() []time.Duration {
	c.mu.Lock()
	defer c.mu.Unlock()
	return append([]time.Duration(nil), c.sleeps...)
}

func targetsOf(names ...string) func(string) ([]warmTask, string, error) {
	return func(regionID string) ([]warmTask, string, error) {
		out := make([]warmTask, len(names))
		for i, n := range names {
			out[i] = warmTask{profile: n, region: Region{ID: "r1", Name: "서울", Warm: defaultWarm()}}
		}
		return out, "서울", nil
	}
}

type repeatRig struct {
	a      *App
	runner *fakeRunner
	clock  *fakeClock
	path   string
	errs   []LogEntry // what the telegram sink would have sent
	errMu  sync.Mutex
}

func newRepeatRig(t *testing.T, targets func(string) ([]warmTask, string, error)) *repeatRig {
	t.Helper()
	dir := t.TempDir()
	rig := &repeatRig{
		runner: &fakeRunner{},
		clock:  &fakeClock{t: time.Date(2026, 12, 18, 12, 0, 0, 0, time.UTC)},
		path:   filepath.Join(dir, "schedule.json"),
	}
	a := &App{log: openActivity(filepath.Join(dir, "activity.log"))}
	a.log.sink = func(e LogEntry) {
		if e.Error {
			rig.errMu.Lock()
			rig.errs = append(rig.errs, e)
			rig.errMu.Unlock()
		}
	}
	a.rep.runner = rig.runner
	a.rep.targets = targets
	a.rep.limit = func() (int, error) { return 100, nil }
	a.rep.nowFn = rig.clock.now
	a.rep.sleepFn = rig.clock.sleep
	a.rep.rng = rand.New(rand.NewSource(1))
	a.rep.path = rig.path
	rig.a = a
	return rig
}

func (rig *repeatRig) wait(t *testing.T) {
	t.Helper()
	rig.a.rep.mu.Lock()
	done := rig.a.rep.done
	rig.a.rep.mu.Unlock()
	if done == nil {
		t.Fatal("repeat never started")
	}
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("repeat loop did not end")
	}
}

func (rig *repeatRig) load(t *testing.T) *schedule {
	t.Helper()
	s, err := loadSchedule(rig.path)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func (rig *repeatRig) errCount(sub string) int {
	rig.errMu.Lock()
	defer rig.errMu.Unlock()
	n := 0
	for _, e := range rig.errs {
		if strings.Contains(e.Message, sub) {
			n++
		}
	}
	return n
}

func fileGone(t *testing.T, path string) {
	t.Helper()
	if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("schedule.json still there (err=%v)", err)
	}
}

func TestRepeatRunsCyclesWithRest(t *testing.T) {
	rig := newRepeatRig(t, targetsOf("a", "b", "c", "d"))
	var seen []string
	rig.runner.onRun = func([]string) {
		s := rig.load(t)
		if s == nil || s.Phase != "running" || len(s.Picked) == 0 {
			t.Errorf("during cycle file = %+v", s)
			return
		}
		seen = append(seen, "run"+string(rune('0'+s.Cycle)))
	}
	rig.clock.onRest = func() {
		s := rig.load(t)
		if s == nil || s.Phase != "resting" || s.RestUntil == 0 || len(s.CycleSamples) == 0 {
			t.Errorf("during rest file = %+v", s)
			return
		}
		seen = append(seen, "rest")
	}
	if err := rig.a.StartRepeat("r1", 3, 5); err != nil {
		t.Fatal(err)
	}
	rig.wait(t)
	if n := len(rig.runner.runs()); n != 3 {
		t.Fatalf("cycles run = %d, want 3", n)
	}
	sl := rig.clock.slept()
	if len(sl) != 2 {
		t.Fatalf("rests = %v, want 2", sl)
	}
	for _, d := range sl {
		if d < 5*time.Minute || d > 15*time.Minute {
			t.Fatalf("rest %v out of 5..15m", d)
		}
	}
	if strings.Join(seen, ",") != "run1,rest,run2,rest,run3" {
		t.Fatalf("file phases = %v", seen)
	}
	fileGone(t, rig.path)
	if w := rig.a.RepeatState(); w.Repeat || w.Phase != "idle" {
		t.Fatalf("after end state = %+v", w)
	}
	if rig.a.warm.busy {
		t.Fatal("warm still busy")
	}
}

func TestResumeAfterRestExpired(t *testing.T) {
	rig := newRepeatRig(t, targetsOf("a", "b"))
	now := rig.clock.now().UnixMilli()
	s := &schedule{RegionID: "r1", Cycles: 2, RestMin: 30, PctMin: 100, PctMax: 100, Cycle: 1,
		Phase: "resting", RestUntil: now - 60_000, RunCounts: map[string]int{"a": 1, "b": 1}}
	if err := s.save(rig.path); err != nil {
		t.Fatal(err)
	}
	rig.runner.started = make(chan []string, 4)
	rig.a.resumeRepeat() // no input from anyone
	select {
	case <-rig.runner.started:
	case <-time.After(5 * time.Second):
		t.Fatal("next cycle did not start")
	}
	rig.wait(t)
	if sl := rig.clock.slept(); len(sl) != 0 {
		t.Fatalf("slept %v before the next cycle", sl)
	}
	if n := len(rig.runner.runs()); n != 1 {
		t.Fatalf("cycles = %d, want 1 (cycle 2 of 2)", n)
	}
	fileGone(t, rig.path)
	if rig.errCount("") != 0 {
		t.Fatalf("unexpected alerts: %v", rig.errs)
	}
}

func TestResumeMidRestWaitsRemaining(t *testing.T) {
	rig := newRepeatRig(t, targetsOf("a"))
	now := rig.clock.now().UnixMilli()
	s := &schedule{RegionID: "r1", Cycles: 2, RestMin: 30, Cycle: 1, Phase: "resting",
		RestUntil: now + 7*60_000, RunCounts: map[string]int{}}
	if err := s.save(rig.path); err != nil {
		t.Fatal(err)
	}
	rig.a.resumeRepeat()
	rig.wait(t)
	sl := rig.clock.slept()
	if len(sl) != 1 || sl[0] != 7*time.Minute {
		t.Fatalf("slept %v, want exactly [7m]", sl)
	}
	if n := len(rig.runner.runs()); n != 1 {
		t.Fatalf("cycles = %d", n)
	}
}

func TestResumeRunningCycleRerunsOnlyUnfinished(t *testing.T) {
	rig := newRepeatRig(t, targetsOf("a", "b", "c", "d"))
	s := &schedule{RegionID: "r1", Cycles: 1, RestMin: 30, Cycle: 1, Phase: "running",
		Picked: []string{"a", "b", "c"}, Finished: []string{"a"}, RunCounts: map[string]int{"a": 1}}
	if err := s.save(rig.path); err != nil {
		t.Fatal(err)
	}
	rig.runner.gate = make(chan struct{})
	rig.runner.started = make(chan []string, 1)
	rig.a.resumeRepeat()
	got := <-rig.runner.started
	if strings.Join(got, ",") != "b,c" {
		t.Fatalf("rerun = %v, want b,c", got)
	}
	if w := rig.a.RepeatState(); w.CycleTotal != 3 || w.CycleDone != 1 || w.CycleRunning != 2 {
		t.Fatalf("state = %+v", w)
	}
	close(rig.runner.gate)
	rig.wait(t)
	if rig.errCount("비정상 종료 후 이어서 시작") != 1 {
		t.Fatalf("alerts = %v", rig.errs)
	}
	fileGone(t, rig.path)
}

func TestResumeRunningKeepsFinishedCounts(t *testing.T) {
	rig := newRepeatRig(t, targetsOf("a", "b", "c"))
	s := &schedule{RegionID: "r1", Cycles: 2, RestMin: 30, Cycle: 1, Phase: "running",
		Picked: []string{"a", "b", "c"}, Finished: []string{"a"}, RunCounts: map[string]int{"a": 1}}
	if err := s.save(rig.path); err != nil {
		t.Fatal(err)
	}
	var atRest *schedule
	rig.clock.onRest = func() { atRest = rig.load(t) }
	rig.a.resumeRepeat()
	rig.wait(t)
	if atRest == nil {
		t.Fatal("never rested")
	}
	if atRest.RunCounts["a"] != 1 || atRest.RunCounts["b"] != 1 || atRest.RunCounts["c"] != 1 {
		t.Fatalf("counts = %v", atRest.RunCounts)
	}
	if len(atRest.CycleSamples) != 1 || atRest.CycleSamples[0].Size != 2 {
		t.Fatalf("samples = %+v (size must be profiles actually run)", atRest.CycleSamples)
	}
}

func TestStopRepeatClearsFile(t *testing.T) {
	rig := newRepeatRig(t, targetsOf("a", "b"))
	rig.clock.block = make(chan struct{})
	if err := rig.a.StartRepeat("r1", 3, 30); err != nil {
		t.Fatal(err)
	}
	<-rig.clock.block // resting now
	if w := rig.a.RepeatState(); w.Phase != "resting" || !w.Repeat || w.NextCycleAt == 0 {
		t.Fatalf("resting state = %+v", w)
	}
	rig.a.StopRepeat()
	rig.wait(t)
	fileGone(t, rig.path)
	if n := len(rig.runner.runs()); n != 1 {
		t.Fatalf("cycles = %d", n)
	}
	if w := rig.a.RepeatState(); w.Repeat || w.Phase != "idle" {
		t.Fatalf("after stop = %+v", w)
	}
}

func TestFinishCycleStopsAtRest(t *testing.T) {
	rig := newRepeatRig(t, targetsOf("a", "b"))
	rig.runner.gate = make(chan struct{})
	rig.runner.started = make(chan []string, 1)
	if err := rig.a.StartRepeat("r1", 3, 30); err != nil {
		t.Fatal(err)
	}
	<-rig.runner.started
	rig.a.FinishCycleThenStop()
	if s := rig.load(t); s == nil || !s.StopAfterCycle {
		t.Fatalf("file = %+v, want stopAfterCycle", s)
	}
	close(rig.runner.gate)
	rig.wait(t)
	if sl := rig.clock.slept(); len(sl) != 0 {
		t.Fatalf("rested %v after finish-cycle", sl)
	}
	if n := len(rig.runner.runs()); n != 1 {
		t.Fatalf("cycles = %d", n)
	}
	fileGone(t, rig.path)
}

func TestFinishCycleWhileRestingStopsNow(t *testing.T) {
	rig := newRepeatRig(t, targetsOf("a"))
	rig.clock.block = make(chan struct{})
	if err := rig.a.StartRepeat("r1", 0, 30); err != nil {
		t.Fatal(err)
	}
	<-rig.clock.block
	rig.a.FinishCycleThenStop()
	rig.wait(t)
	fileGone(t, rig.path)
}

func TestCycleCappedByLimit(t *testing.T) {
	names := ids(100)
	rig := newRepeatRig(t, targetsOf(names...))
	rig.a.rep.limit = func() (int, error) { return 30, nil }
	rig.runner.gate = make(chan struct{})
	rig.runner.started = make(chan []string, 1)
	s := schedule{RegionID: "r1", Cycles: 2, RestMin: 30, PctMin: 100, PctMax: 100}
	if err := rig.a.startRepeatWith(s); err != nil {
		t.Fatal(err)
	}
	got := <-rig.runner.started
	if len(got) != 30 {
		t.Fatalf("ran %d, want 30", len(got))
	}
	w := rig.a.RepeatState()
	if w.CycleTotal != 30 {
		t.Fatalf("cycleTotal = %d, want 30", w.CycleTotal)
	}
	if w.Phase != "running" || !w.Repeat || w.Cycle != 1 || w.Cycles != 2 || w.CycleEndsAt == 0 || w.NextCycleAt == 0 || w.AllEndsAt == 0 {
		t.Fatalf("state = %+v", w)
	}
	rig.a.StopRepeat()
	rig.wait(t)
}

func TestResumeFailureNotifies(t *testing.T) {
	rig := newRepeatRig(t, func(string) ([]warmTask, string, error) {
		return nil, "", errRegionNotFound
	})
	s := &schedule{RegionID: "gone", Cycles: 3, RestMin: 30, Cycle: 1, Phase: "resting", RunCounts: map[string]int{}}
	if err := s.save(rig.path); err != nil {
		t.Fatal(err)
	}
	rig.a.resumeRepeat()
	if n := rig.errCount("이어가기 실패"); n != 1 {
		t.Fatalf("이어가기 실패 alerts = %d (%v)", n, rig.errs)
	}
	fileGone(t, rig.path)
	if len(rig.runner.runs()) != 0 {
		t.Fatal("ran a cycle")
	}
	w := rig.a.RepeatState()
	if w.Repeat || w.RepeatError == "" {
		t.Fatalf("state = %+v", w)
	}
	if rig.a.warm.busy {
		t.Fatal("warm left busy")
	}
}

func TestResumeBrokenFileKeepsFile(t *testing.T) {
	rig := newRepeatRig(t, targetsOf("a"))
	if err := os.WriteFile(rig.path, []byte("{broken"), 0o600); err != nil {
		t.Fatal(err)
	}
	rig.a.resumeRepeat()
	data, err := os.ReadFile(rig.path)
	if err != nil || string(data) != "{broken" {
		t.Fatalf("file touched: %q %v", data, err)
	}
	if rig.errCount("이어가기 실패") != 1 {
		t.Fatalf("alerts = %v", rig.errs)
	}
	if len(rig.runner.runs()) != 0 || rig.a.RepeatState().RepeatError == "" {
		t.Fatal("should not run and should surface the error")
	}
}

func TestStartRepeatRefusedWhileRunning(t *testing.T) {
	rig := newRepeatRig(t, targetsOf("a"))
	rig.a.warm.busy = true
	if err := rig.a.StartRepeat("r1", 3, 30); err == nil || !strings.Contains(err.Error(), "이미 실행 중") {
		t.Fatalf("warm busy: err = %v", err)
	}
	rig.a.warm.busy = false
	rig.a.quickBusy.Store(true)
	if err := rig.a.StartRepeat("r1", 3, 30); err == nil || !strings.Contains(err.Error(), "이미 실행 중") {
		t.Fatalf("bot busy: err = %v", err)
	}
	if len(rig.runner.runs()) != 0 {
		t.Fatal("ran")
	}
	if _, err := os.Stat(rig.path); err == nil {
		t.Fatal("schedule written")
	}
}

// While resting, AllEndsAt = RestUntil + (cycles left incl. the next) × avg cycle
// + rests between them; the current rest is counted once (inside RestUntil).
func TestRepeatStateRestingAllEnds(t *testing.T) {
	rig := newRepeatRig(t, targetsOf("a"))
	now := rig.clock.now().UnixMilli()
	s := &schedule{RegionID: "r1", Cycles: 4, RestMin: 30, Cycle: 2, Phase: "resting",
		RestUntil: now + 10*60_000, RunCounts: map[string]int{},
		CycleSamples: []cycleSample{{Seconds: 600, Size: 1}}}
	rig.a.rep.mu.Lock()
	rig.a.rep.on, rig.a.rep.sched = true, s
	rig.a.rep.mu.Unlock()
	w := rig.a.RepeatState()
	// cycle 3: RestUntil+600s; then rest 30m + cycle 4 600s.
	want := s.RestUntil + 600_000 + (30*60_000 + 600_000)
	if w.AllEndsAt != want || w.NextCycleAt != s.RestUntil || w.Phase != "resting" {
		t.Fatalf("got all=%d next=%d phase=%s, want all=%d", w.AllEndsAt, w.NextCycleAt, w.Phase, want)
	}
}

// blockingTargets blocks the first call until release is closed (entered is
// signalled first); later calls return right away.
func blockingTargets(entered chan struct{}, release chan struct{}) func(string) ([]warmTask, string, error) {
	var once sync.Once
	return func(id string) ([]warmTask, string, error) {
		once.Do(func() {
			entered <- struct{}{}
			<-release
		})
		return targetsOf("a", "b")(id)
	}
}

func TestStopDuringStartIsNotLost(t *testing.T) {
	entered, release := make(chan struct{}), make(chan struct{})
	rig := newRepeatRig(t, blockingTargets(entered, release))
	errc := make(chan error, 1)
	go func() { errc <- rig.a.StartRepeat("r1", 3, 30) }()
	<-entered // StartRepeat is fetching targets
	rig.a.StopRepeat()
	close(release)
	if err := <-errc; err == nil {
		t.Fatal("StartRepeat succeeded after a stop")
	}
	fileGone(t, rig.path)
	if w := rig.a.RepeatState(); w.Repeat || w.Phase != "idle" {
		t.Fatalf("state = %+v", w)
	}
	if rig.a.warm.busy || len(rig.runner.runs()) != 0 {
		t.Fatal("left running")
	}
}

func TestFinishCycleDuringStartHonored(t *testing.T) {
	entered, release := make(chan struct{}), make(chan struct{})
	rig := newRepeatRig(t, blockingTargets(entered, release))
	errc := make(chan error, 1)
	go func() { errc <- rig.a.StartRepeat("r1", 3, 30) }()
	<-entered
	rig.a.FinishCycleThenStop()
	close(release)
	if err := <-errc; err != nil {
		t.Fatal(err)
	}
	rig.wait(t)
	if n := len(rig.runner.runs()); n != 1 {
		t.Fatalf("cycles = %d, want 1", n)
	}
	if sl := rig.clock.slept(); len(sl) != 0 {
		t.Fatalf("rested %v", sl)
	}
	fileGone(t, rig.path)
}

// failingTargets fails the first n calls with err, then lists a, b.
func failingTargets(n int, err error, calls *int, mu *sync.Mutex) func(string) ([]warmTask, string, error) {
	return func(id string) ([]warmTask, string, error) {
		mu.Lock()
		*calls++
		c := *calls
		mu.Unlock()
		if c <= n {
			return nil, "", err
		}
		return targetsOf("a", "b")(id)
	}
}

func saveResting(t *testing.T, rig *repeatRig, cycles int) []byte {
	t.Helper()
	now := rig.clock.now().UnixMilli()
	s := &schedule{RegionID: "r1", Cycles: cycles, RestMin: 30, Cycle: 1, Phase: "resting",
		RestUntil: now - 1000, RunCounts: map[string]int{"a": 1}}
	if err := s.save(rig.path); err != nil {
		t.Fatal(err)
	}
	data, _ := os.ReadFile(rig.path)
	return data
}

func TestResumeRetriesOnTransientError(t *testing.T) {
	var calls int
	var mu sync.Mutex
	rig := newRepeatRig(t, failingTargets(3, errors.New("dial tcp: network is unreachable"), &calls, &mu))
	saveResting(t, rig, 2)
	rig.clock.onRest = func() {
		if _, err := os.Stat(rig.path); err != nil {
			t.Errorf("file gone while retrying: %v", err)
		}
	}
	rig.a.resumeRepeat()
	rig.wait(t)
	sl := rig.clock.slept()
	if len(sl) != 3 || sl[0] != 30*time.Second {
		t.Fatalf("retry pauses = %v, want 3×30s", sl)
	}
	if n := len(rig.runner.runs()); n != 1 {
		t.Fatalf("cycles = %d", n)
	}
	if rig.errCount("") != 0 {
		t.Fatalf("alerts = %v", rig.errs)
	}
}

func TestResumeGivesUpKeepsFile(t *testing.T) {
	var calls int
	var mu sync.Mutex
	rig := newRepeatRig(t, failingTargets(1000, errors.New("dial tcp: network is unreachable"), &calls, &mu))
	before := saveResting(t, rig, 3)
	rig.a.resumeRepeat()
	if calls != resumeTries {
		t.Fatalf("tries = %d, want %d", calls, resumeTries)
	}
	after, err := os.ReadFile(rig.path)
	if err != nil || string(after) != string(before) {
		t.Fatalf("file changed or gone: %v", err)
	}
	if rig.errCount("") != 1 || rig.errCount("이어가기 실패") != 1 {
		t.Fatalf("alerts = %v", rig.errs)
	}
	if w := rig.a.RepeatState(); w.Repeat || w.RepeatError == "" || rig.a.warm.busy {
		t.Fatalf("state = %+v", w)
	}
}

func cycleNumbers(rig *repeatRig, t *testing.T) *[]int {
	var nums []int
	rig.runner.onRun = func([]string) {
		if s := rig.load(t); s != nil {
			nums = append(nums, s.Cycle)
		}
	}
	return &nums
}

func failCalls(bad ...int) func(int) error {
	return func(call int) error {
		for _, b := range bad {
			if b == call {
				return errors.New("프록시 준비 실패: 저장된 프록시가 없습니다")
			}
		}
		return nil
	}
}

func TestCycleFailureRestsAndRetries(t *testing.T) {
	rig := newRepeatRig(t, targetsOf("a", "b"))
	rig.runner.fail = failCalls(1)
	nums := cycleNumbers(rig, t)
	var rests []*schedule
	rig.clock.onRest = func() { rests = append(rests, rig.load(t)) }
	if err := rig.a.StartRepeat("r1", 2, 30); err != nil {
		t.Fatal(err)
	}
	rig.wait(t)
	if got := *nums; len(got) != 3 || got[0] != 1 || got[1] != 1 || got[2] != 2 {
		t.Fatalf("cycle numbers run = %v, want [1 1 2]", got)
	}
	sl := rig.clock.slept()
	if len(sl) != 2 || sl[0] < 20*time.Minute || sl[0] > 40*time.Minute {
		t.Fatalf("rests = %v, want 2 normal rests", sl)
	}
	if len(rests) != 2 || rests[0].Failures != 1 || len(rests[0].CycleSamples) != 0 ||
		rests[1].Failures != 0 || len(rests[1].CycleSamples) != 1 {
		t.Fatalf("rest files = %+v / %+v", rests[0], rests[1])
	}
	if rig.errCount("") != 1 {
		t.Fatalf("alerts = %v, want exactly 1", rig.errs)
	}
	fileGone(t, rig.path)
}

func TestThreeFailuresInARowStops(t *testing.T) {
	rig := newRepeatRig(t, targetsOf("a"))
	rig.runner.fail = func(int) error { return errors.New("프록시 준비 실패: x") }
	if err := rig.a.StartRepeat("r1", 5, 30); err != nil {
		t.Fatal(err)
	}
	rig.wait(t)
	if n := len(rig.runner.runs()); n != 3 {
		t.Fatalf("tries = %d, want 3", n)
	}
	if n := len(rig.clock.slept()); n != 2 {
		t.Fatalf("rests = %d, want 2", n)
	}
	if rig.errCount("") != 3 || rig.errCount("반복 중지") != 1 {
		t.Fatalf("alerts = %v", rig.errs)
	}
	fileGone(t, rig.path)
}

func TestFailureCounterResetsOnSuccess(t *testing.T) {
	rig := newRepeatRig(t, targetsOf("a"))
	rig.runner.fail = failCalls(1, 2, 4, 5)
	if err := rig.a.StartRepeat("r1", 4, 30); err != nil {
		t.Fatal(err)
	}
	rig.wait(t)
	if n := len(rig.runner.runs()); n != 8 {
		t.Fatalf("calls = %d, want 8 (f f ok f f ok ok ok)", n)
	}
	if rig.errCount("반복 중지") != 0 || rig.errCount("") != 4 {
		t.Fatalf("alerts = %v", rig.errs)
	}
	fileGone(t, rig.path)
}

func TestRegionMissingIsFatal(t *testing.T) {
	// on resume: no retry, one alert, file deleted
	rig := newRepeatRig(t, func(string) ([]warmTask, string, error) { return nil, "", errRegionNotFound })
	saveResting(t, rig, 3)
	rig.a.resumeRepeat()
	if len(rig.clock.slept()) != 0 || rig.errCount("") != 1 {
		t.Fatalf("slept %v alerts %v", rig.clock.slept(), rig.errs)
	}
	fileGone(t, rig.path)

	// mid-repeat: region removed after cycle 1 → stop now, no retry rest
	var calls int
	var mu sync.Mutex
	rig2 := newRepeatRig(t, func(id string) ([]warmTask, string, error) {
		mu.Lock()
		calls++
		c := calls
		mu.Unlock()
		if c >= 2 {
			return nil, "", errRegionNotFound
		}
		return targetsOf("a")(id)
	})
	if err := rig2.a.StartRepeat("r1", 3, 30); err != nil {
		t.Fatal(err)
	}
	rig2.wait(t)
	if len(rig2.runner.runs()) != 1 || len(rig2.clock.slept()) != 1 || rig2.errCount("") != 1 || calls != 2 {
		t.Fatalf("runs=%d rests=%d alerts=%v calls=%d", len(rig2.runner.runs()), len(rig2.clock.slept()), rig2.errs, calls)
	}
	fileGone(t, rig2.path)
}

// While a failed cycle rests, everything reports the cycle that will be
// retried (never one lower, never 0), and a restart resumes that same number.
func TestFailedCycleRestShowsRetriedNumber(t *testing.T) {
	rig := newRepeatRig(t, targetsOf("a"))
	rig.runner.fail = failCalls(1, 3)
	nums := cycleNumbers(rig, t)
	type seen struct{ state, file int }
	var rests []seen
	rig.clock.onRest = func() {
		w := rig.a.RepeatState()
		s := rig.load(t)
		rests = append(rests, seen{w.Cycle, s.Cycle})
	}
	if err := rig.a.StartRepeat("r1", 3, 30); err != nil {
		t.Fatal(err)
	}
	rig.wait(t)
	// calls: c1 fail, c1 ok, c2 fail, c2 ok, c3 ok
	if got := *nums; len(got) != 5 || got[0] != 1 || got[1] != 1 || got[2] != 2 || got[3] != 2 || got[4] != 3 {
		t.Fatalf("cycle numbers run = %v, want [1 1 2 2 3]", got)
	}
	// rests: after c1 fail (1), after c1 ok (1), after c2 fail (2), after c2 ok (2)
	want := []int{1, 1, 2, 2}
	if len(rests) != len(want) {
		t.Fatalf("rests = %+v", rests)
	}
	for i, r := range rests {
		if r.state != want[i] || r.file != want[i] {
			t.Fatalf("rest %d reported cycle state=%d file=%d, want %d", i, r.state, r.file, want[i])
		}
	}
}

func TestResumeFailedCycleRestRetriesSameNumber(t *testing.T) {
	rig := newRepeatRig(t, targetsOf("a"))
	now := rig.clock.now().UnixMilli()
	s := &schedule{RegionID: "r1", Cycles: 2, RestMin: 30, Cycle: 1, Phase: "resting", Retry: true,
		Failures: 1, RestUntil: now - 1000, RunCounts: map[string]int{}}
	if err := s.save(rig.path); err != nil {
		t.Fatal(err)
	}
	nums := cycleNumbers(rig, t)
	rig.a.resumeRepeat()
	rig.wait(t)
	if got := *nums; len(got) != 2 || got[0] != 1 || got[1] != 2 {
		t.Fatalf("cycle numbers run = %v, want [1 2]", got)
	}
}

func (rig *repeatRig) logCount(sub string) int {
	n := 0
	for _, e := range rig.a.log.entries() {
		if strings.Contains(e.Message, sub) {
			n++
		}
	}
	return n
}

func TestResumeErrRunningEndsSilently(t *testing.T) {
	rig := newRepeatRig(t, targetsOf("a"))
	before := saveResting(t, rig, 3)
	rig.a.warm.busy = true // another run owns the slot
	rig.a.resumeRepeat()
	if sl := rig.clock.slept(); len(sl) != 0 {
		t.Fatalf("retried: %v", sl)
	}
	if rig.logCount("이어가기 건너뜀: 다른 작업이 실행 중") != 1 || rig.errCount("") != 0 {
		t.Fatalf("log=%v alerts=%v", rig.a.log.entries(), rig.errs)
	}
	if w := rig.a.RepeatState(); w.RepeatError != "" {
		t.Fatalf("RepeatError = %q", w.RepeatError)
	}
	after, err := os.ReadFile(rig.path)
	if err != nil || string(after) != string(before) {
		t.Fatalf("file touched: %v", err)
	}
}

// resumeWaiting starts a resume whose targets always fail transiently and
// returns once it sleeps between tries; the channel closes when resume ends.
func resumeWaiting(t *testing.T, rig *repeatRig) chan struct{} {
	t.Helper()
	saveResting(t, rig, 3)
	rig.clock.block = make(chan struct{})
	ended := make(chan struct{})
	go func() { rig.a.resumeRepeat(); close(ended) }()
	select {
	case <-rig.clock.block:
	case <-time.After(5 * time.Second):
		t.Fatal("resume never waited")
	}
	return ended
}

func waitClosed(t *testing.T, c chan struct{}) {
	t.Helper()
	select {
	case <-c:
	case <-time.After(2 * time.Second):
		t.Fatal("not ended promptly")
	}
}

func transientTargets() func(string) ([]warmTask, string, error) {
	return func(string) ([]warmTask, string, error) {
		return nil, "", errors.New("dial tcp: network is unreachable")
	}
}

func TestStartRefusedWhileResuming(t *testing.T) {
	rig := newRepeatRig(t, transientTargets())
	ended := resumeWaiting(t, rig)
	if w := rig.a.RepeatState(); w.Phase != "resuming" || !w.Repeat {
		t.Fatalf("state = %+v, want resuming", w)
	}
	const want = "이어가기 대기 중입니다. 중지하려면 중지를 누르세요"
	if err := rig.a.StartRepeat("r1", 3, 30); err == nil || err.Error() != want {
		t.Fatalf("StartRepeat err = %v", err)
	}
	if err := rig.a.StartWarmup("r1", nil); err == nil || err.Error() != want {
		t.Fatalf("StartWarmup err = %v", err)
	}
	rig.a.StopRepeat()
	waitClosed(t, ended)
}

func TestStopCancelsResumeWait(t *testing.T) {
	rig := newRepeatRig(t, transientTargets())
	ended := resumeWaiting(t, rig)
	rig.a.StopRepeat()
	waitClosed(t, ended)
	fileGone(t, rig.path)
	if rig.logCount("반복 중지") != 1 || rig.errCount("") != 0 {
		t.Fatalf("log=%v alerts=%v", rig.a.log.entries(), rig.errs)
	}
	if w := rig.a.RepeatState(); w.Phase != "idle" || w.Repeat || w.RepeatError != "" {
		t.Fatalf("state = %+v", w)
	}
}

func TestStopDuringFailedTargetFetchNoAlert(t *testing.T) {
	entered, release := make(chan struct{}), make(chan struct{})
	var once sync.Once
	rig := newRepeatRig(t, func(string) ([]warmTask, string, error) {
		once.Do(func() { entered <- struct{}{}; <-release })
		return nil, "", errors.New("dial tcp: network is unreachable")
	})
	saveResting(t, rig, 3)
	ended := make(chan struct{})
	go func() { rig.a.resumeRepeat(); close(ended) }()
	<-entered
	if w := rig.a.RepeatState(); w.Phase != "resuming" || w.CycleTotal != 0 && w.Label == "" {
		t.Fatalf("during fetch state = %+v, want resuming", w)
	}
	rig.a.StopRepeat()
	close(release)
	waitClosed(t, ended)
	if rig.errCount("") != 0 || rig.logCount("이어가기 대기") != 0 {
		t.Fatalf("log=%v alerts=%v", rig.a.log.entries(), rig.errs)
	}
	if len(rig.clock.slept()) != 0 {
		t.Fatal("retried after stop")
	}
	fileGone(t, rig.path)
}
