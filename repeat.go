package main

import (
	"context"
	"errors"
	"fmt"
	"math/rand"
	"os"
	"slices"
	"sync"
	"time"

	"github.com/wailsapp/wails/v2/pkg/runtime"
)

// cycleRunner runs one cookie-bot cycle over tasks. finished = profiles whose
// session ran to the end; seconds = how long the whole cycle took. Tests swap
// in a fake. hooks.onDone must be called once per finished profile.
type cycleRunner interface {
	RunCycle(ctx context.Context, label string, tasks []warmTask, hooks cycleHooks) (finished []string, seconds int, err error)
}

// appCycleRunner is the real runner: runCycle + the usual warm:progress end.
type appCycleRunner struct{ a *App }

func (r appCycleRunner) RunCycle(ctx context.Context, label string, tasks []warmTask, h cycleHooks) ([]string, int, error) {
	start := time.Now()
	res := r.a.runCycle(ctx, tasks, h)
	r.a.cycleEndNote(ctx, label, len(tasks), res)
	return res.finished, int(time.Since(start).Seconds()), res.prepErr
}

const (
	maxCycleSamples  = 5
	maxCycleFailures = 3 // failed cycles in a row before the repeat stops
	resumeTries      = 10
	resumeGap        = 30 * time.Second
)

var (
	errRunning        = errors.New("이미 실행 중입니다")
	errResuming       = errors.New("이어가기 대기 중입니다. 중지하려면 중지를 누르세요")
	errRepeatStopped  = errors.New("시작하는 중에 중지되었습니다")
	errAntibrowNoKey  = errors.New("Antibrow API 키가 없습니다")
	errNoRepeatTarget = errors.New("대상 프로필이 없습니다. 프로필 그룹을 맞춰 주세요")
)

// fatalRepeatErr: retrying cannot help (region gone, no key). Everything else
// (network, Antibrow account, proxy prep, no profiles listed) is transient.
func fatalRepeatErr(err error) bool {
	return errors.Is(err, errRegionNotFound) || errors.Is(err, errAntibrowNoKey)
}

// repeatJob is the repeat-cycle state. Fields above mu are injected (nil =
// real thing) and set before any start; the rest is guarded by mu. sched is
// the one copy of schedule.json in memory: change it only under mu.
type repeatJob struct {
	runner  cycleRunner
	targets func(regionID string) ([]warmTask, string, error)
	limit   func() (int, error)
	nowFn   func() time.Time
	sleepFn func(ctx context.Context, d time.Duration) error
	rng     *rand.Rand // used only by the loop goroutine
	path    string

	mu       sync.Mutex
	on       bool
	starting bool // on, but beginRepeat is still fetching targets: no saves yet
	// bootPending: startup saw schedule.json and resumeRepeat has not run yet
	// (bootCheck runs first, up to 5 s). Reported as "resuming" so the first
	// heartbeat never says idle mid-repeat (the server would alert "반복 끝").
	// resumeRepeat clears it on entry, bootThenResume when an update takes over.
	bootPending  bool
	resuming     bool // resumeRepeat is trying (fetching or waiting between tries)
	resumeCancel context.CancelFunc
	resumeCycle  int // the saved cycle/cycles, shown while resuming
	resumeCycles int
	stopping     bool // stop/finish cleared the file: no more saves
	sched        *schedule
	cancel       context.CancelFunc
	done         chan struct{} // closed when the loop ends
	label        string
	total        int              // profiles picked this cycle
	finished     int              // of those, done
	starts       map[string]int64 // running profile -> start (Unix ms)
	minMin       int              // session minutes for estimates
	minMax       int
	lastErr      string // last failure to resume/run, for RepeatState
	saveErr      string
}

func (r *repeatJob) now() time.Time {
	if r.nowFn != nil {
		return r.nowFn()
	}
	return time.Now()
}

func (r *repeatJob) sleep(ctx context.Context, d time.Duration) error {
	if r.sleepFn != nil {
		return r.sleepFn(ctx, d)
	}
	return sleep(ctx, d)
}

func (r *repeatJob) file() string {
	if r.path != "" {
		return r.path
	}
	return schedulePath()
}

func (a *App) repeatDeps() {
	r := &a.rep
	if r.runner == nil {
		r.runner = appCycleRunner{a}
	}
	if r.targets == nil {
		r.targets = func(regionID string) ([]warmTask, string, error) {
			if a.ab != nil && a.ab.key != nil && a.ab.key() == "" {
				return nil, "", errAntibrowNoKey
			}
			return a.warmTasks(regionID, nil)
		}
	}
	if r.limit == nil {
		r.limit = a.warmLimit
	}
	if r.rng == nil {
		r.rng = rand.New(rand.NewSource(time.Now().UnixNano()))
	}
}

// resumingNow: resume is trying and no repeat has started yet. New starts are
// refused then (errResuming) so they don't race the resume for the slot.
func (a *App) resumingNow() bool {
	a.rep.mu.Lock()
	defer a.rep.mu.Unlock()
	return (a.rep.resuming || a.rep.bootPending) && !a.rep.on
}

// markBootPending runs in startup before the heartbeat starts. It only checks
// that schedule.json exists (resumeRepeat reads it).
func (a *App) markBootPending() {
	if _, err := os.Stat(a.rep.file()); err != nil {
		return
	}
	a.rep.mu.Lock()
	a.rep.bootPending = true
	a.rep.mu.Unlock()
}

func (a *App) clearBootPending() {
	a.rep.mu.Lock()
	a.rep.bootPending = false
	a.rep.mu.Unlock()
}

func (a *App) repeatOn() bool {
	a.rep.mu.Lock()
	defer a.rep.mu.Unlock()
	return a.rep.on
}

// saveLocked writes schedule.json; caller holds r.mu. A failure is logged once
// per distinct message so a full disk does not flood the log.
func (a *App) saveLocked() {
	r := &a.rep
	if r.stopping || r.starting || r.sched == nil {
		return
	}
	err := r.sched.save(r.file())
	switch {
	case err != nil && err.Error() != r.saveErr:
		r.saveErr = err.Error()
		a.log.fail("", "반복 상태 저장 실패: "+err.Error())
	case err == nil:
		r.saveErr = ""
	}
}

// clearLocked deletes schedule.json for good (stop / finished); caller holds r.mu.
func (a *App) clearLocked() {
	r := &a.rep
	r.stopping = true
	if err := clearSchedule(r.file()); err != nil {
		a.log.fail("", "반복 상태 삭제 실패: "+err.Error())
	}
}

func (a *App) emitRepeat() {
	if a.ctx != nil {
		runtime.EventsEmit(a.ctx, "repeat:state", a.currentWork())
	}
}

// StartRepeat starts cookie-bot cycles: cycles 0 = endless, 1 = one plain run
// (StartWarmup: every target, no schedule.json). Each cycle picks 50~100%.
func (a *App) StartRepeat(regionID string, cycles, restMin int) error {
	if a.blocked.Load() {
		return errBlocked
	}
	if cycles < 0 {
		return errors.New("사이클 수가 잘못되었습니다")
	}
	if a.resumingNow() {
		return errResuming
	}
	if a.currentWork().Phase != "idle" {
		return errRunning
	}
	if cycles == 1 {
		return a.StartWarmup(regionID, nil)
	}
	return a.startRepeatWith(schedule{RegionID: regionID, Cycles: cycles, RestMin: restMin})
}

// StartRepeatProfiles 는 골라 둔 프로필만 반복한다. 그룹 반복과 달리 사이클마다 고른 것을 전부 돈다.
func (a *App) StartRepeatProfiles(names []string, cycles, restMin int) error {
	if len(names) == 0 {
		return errors.New("선택한 프로필이 없습니다")
	}
	if a.blocked.Load() {
		return errBlocked
	}
	if cycles < 0 {
		return errors.New("사이클 수가 잘못되었습니다")
	}
	if a.resumingNow() {
		return errResuming
	}
	if a.currentWork().Phase != "idle" {
		return errRunning
	}
	if cycles == 1 {
		return a.StartWarmup("*", names)
	}
	return a.startRepeatWith(schedule{RegionID: "*", Names: names, Cycles: cycles, RestMin: restMin, PctMin: 100, PctMax: 100})
}

// targetsFor 는 반복 대상: 그룹의 프로필, 골라서 시작했으면 그중 고른 것만.
func (r *repeatJob) targetsFor(regionID string, names []string) ([]warmTask, string, error) {
	tasks, label, err := r.targets(regionID)
	if err != nil || len(names) == 0 {
		return tasks, label, err
	}
	var picked []warmTask
	for _, t := range tasks {
		if slices.Contains(names, t.profile) {
			picked = append(picked, t)
		}
	}
	return picked, fmt.Sprintf("선택 %d개", len(picked)), nil
}

// startRepeatWith starts a fresh repeat from settings in s (region, cycles,
// rest, pct range); the rest of s is reset.
func (a *App) startRepeatWith(in schedule) error {
	s := &schedule{
		RegionID: in.RegionID, Names: in.Names, Cycles: in.Cycles, RestMin: in.RestMin, PctMin: in.PctMin, PctMax: in.PctMax,
		Cycle: 1, Phase: "running", RunCounts: map[string]int{},
	}
	scheduleDefaults(s)
	s.StartedAt = a.rep.now().UnixMilli()
	if err := a.beginRepeat(s); err != nil {
		return err
	}
	a.log.add("", fmt.Sprintf("반복 시작: %s · %s · 휴식 약 %d분", a.repeatLabel(), cyclesText(s.Cycles), s.RestMin))
	return nil
}

func cyclesText(n int) string {
	if n <= 0 {
		return "무한 반복"
	}
	return fmt.Sprintf("%d회", n)
}

func (a *App) repeatLabel() string {
	a.rep.mu.Lock()
	defer a.rep.mu.Unlock()
	return a.rep.label
}

// beginRepeat claims the warm slot, checks the targets once and starts the loop.
// The repeat is "on" (starting) before the slow target fetch, so a StopRepeat or
// FinishCycleThenStop in that window is honored. Nothing is saved until the
// fetch succeeds; on error or stop nothing is left running and the file is
// untouched (a stop already deleted it).
func (a *App) beginRepeat(s *schedule) error {
	a.repeatDeps()
	if a.updatingNow() {
		return errUpdating
	}
	r := &a.rep
	base := a.ctx
	if base == nil {
		base = context.Background()
	}
	a.warm.mu.Lock()
	if a.warm.busy {
		a.warm.mu.Unlock()
		return errRunning
	}
	ctx, cancel := context.WithCancel(base)
	a.warm.busy, a.warm.cancel, a.warm.active = true, cancel, map[string]struct{}{}
	a.warm.mu.Unlock()

	r.mu.Lock()
	r.on, r.starting, r.stopping, r.sched, r.cancel = true, true, false, s, cancel
	r.done = make(chan struct{})
	r.label, r.total, r.finished, r.starts = "", 0, 0, map[string]int64{}
	r.lastErr = ""
	r.mu.Unlock()

	tasks, label, err := r.targetsFor(s.RegionID, s.Names)
	if err == nil && len(tasks) == 0 {
		err = errNoRepeatTarget
	}

	r.mu.Lock()
	if r.stopping || ctx.Err() != nil {
		err = errRepeatStopped // a stop wins over any fetch error: no alert after it
	}
	if err != nil {
		done := r.done
		r.on, r.starting, r.sched, r.cancel, r.starts = false, false, nil, nil, nil
		r.mu.Unlock()
		cancel()
		a.endWarm()
		close(done)
		a.emitRepeat()
		return err
	}
	r.starting = false
	r.label = label
	r.minMin, r.minMax = sessionMinutes(tasks)
	a.saveLocked()
	r.mu.Unlock()
	a.warm.mu.Lock()
	a.warm.label = label
	a.warm.mu.Unlock()

	go a.repeatLoop(ctx, tasks)
	a.emitRepeat()
	return nil
}

// sessionMinutes is the widest session range over the tasks' regions.
func sessionMinutes(tasks []warmTask) (int, int) {
	lo, hi := 0, 0
	for _, t := range tasks {
		w := clampWarm(t.region.Warm)
		if lo == 0 || w.MinutesMin < lo {
			lo = w.MinutesMin
		}
		if w.MinutesMax > hi {
			hi = w.MinutesMax
		}
	}
	if hi == 0 {
		d := defaultWarm()
		return d.MinutesMin, d.MinutesMax
	}
	return lo, hi
}

// resumeRepeat carries on a repeat from schedule.json without asking (startup).
//   - broken file: alert, keep the file, do nothing.
//   - fatal (region gone, no Antibrow key): alert, turn the repeat off (delete).
//   - transient (network not up yet after an autostart...): retry every 30s, up
//     to 10 tries; if all fail, alert once and leave the file for the next start.
//   - was mid-cycle (crash): alert and rerun only the profiles not finished.
func (a *App) resumeRepeat() {
	r := &a.rep
	base := a.ctx
	if base == nil {
		base = context.Background()
	}
	// Own ctx: StopRepeat cancels the waits between tries.
	ctx, cancel := context.WithCancel(base)
	defer cancel()
	r.mu.Lock()
	r.bootPending = false // from here resuming (or nothing) speaks for the file
	if r.on || r.resuming {
		r.mu.Unlock()
		return
	}
	r.resuming, r.resumeCancel = true, cancel
	r.mu.Unlock()
	defer func() {
		r.mu.Lock()
		r.resuming, r.resumeCancel = false, nil
		r.mu.Unlock()
		a.emitRepeat()
	}()
	for try := 1; ; try++ {
		if ctx.Err() != nil {
			return
		}
		s, err := loadSchedule(r.file())
		if err != nil {
			a.resumeFailed("schedule.json 을 읽을 수 없습니다: "+err.Error(), false)
			return
		}
		if s == nil {
			return // none, or stopped while we waited
		}
		scheduleDefaults(s)
		if s.RunCounts == nil {
			s.RunCounts = map[string]int{}
		}
		if s.Phase != "resting" {
			s.Phase = "running"
			if s.Cycle < 1 {
				s.Cycle = 1
			}
		} else if s.Cycle < 1 {
			s.Cycle = 1
			s.Retry = true // nothing finished yet: the next run is cycle 1
		}
		crashed := s.Phase == "running"
		r.mu.Lock()
		r.resumeCycle, r.resumeCycles = s.Cycle, s.Cycles
		r.mu.Unlock()
		a.emitRepeat()
		err = a.beginRepeat(s)
		if err != nil && ctx.Err() != nil {
			return // stopped while trying: StopRepeat already logged and deleted
		}
		switch {
		case err == nil:
			cyc := fmt.Sprintf("사이클 %d/%s", s.Cycle, cyclesText(s.Cycles))
			if crashed {
				a.log.fail("", fmt.Sprintf("반복: 비정상 종료 후 이어서 시작 · %s · %s", a.repeatLabel(), cyc))
			} else {
				a.log.add("", fmt.Sprintf("반복 이어가기: %s · %s 뒤 휴식부터", a.repeatLabel(), cyc))
			}
			return
		case errors.Is(err, errRepeatStopped):
			return
		case errors.Is(err, errRunning):
			// another run owns the slot (and maybe the file): leave both alone
			a.log.add("", "반복 이어가기 건너뜀: 다른 작업이 실행 중")
			return
		case fatalRepeatErr(err):
			a.resumeFailed(err.Error(), true)
			return
		}
		if try == 1 {
			a.log.add("", "반복 이어가기 대기: "+err.Error()+" · 30초마다 다시 시도")
		}
		if try >= resumeTries {
			a.resumeFailed(fmt.Sprintf("네트워크 등 일시 오류(%s), 다음에 켤 때 다시 시도", err.Error()), false)
			return
		}
		if r.sleep(ctx, resumeGap) != nil {
			return
		}
	}
}

func (a *App) resumeFailed(why string, clear bool) {
	r := &a.rep
	r.mu.Lock()
	r.lastErr = why
	if clear {
		a.clearLocked()
	}
	r.mu.Unlock()
	a.log.fail("", "반복 이어가기 실패: "+why)
	a.emitRepeat()
}

// endRepeat is the loop's exit: frees the warm slot. The file stays unless
// stop/finish already cleared it, so a shutdown mid-repeat resumes next start.
func (a *App) endRepeat() {
	r := &a.rep
	r.mu.Lock()
	done := r.done
	r.on, r.sched, r.cancel, r.starts = false, nil, nil, nil
	r.total, r.finished = 0, 0
	r.mu.Unlock()
	a.endWarm()
	a.emitRepeat()
	if done != nil {
		close(done)
	}
}

// cycleFailed handles a cycle that could not run (targets, limit, proxy prep,
// or nothing finished). Exactly one alert per failure. Fatal errors, the 3rd
// failure in a row, or "이번 사이클까지" stop the repeat (file deleted).
// Otherwise it rests the normal length and retries the same cycle number:
// sched.Retry tells the after-rest step not to ++, so Cycle (and the screen,
// heartbeat and schedule.json) keep showing the cycle that will be retried.
// Failures is saved, so a restart does not reset the streak. Failed cycles
// never enter CycleSamples. Returns false when the repeat stopped.
func (a *App) cycleFailed(err error) bool {
	r := &a.rep
	why := err.Error()
	r.mu.Lock()
	s := r.sched
	s.Failures++
	n, cyc := s.Failures, s.Cycle
	stop := ""
	switch {
	case fatalRepeatErr(err):
		stop = fmt.Sprintf("반복 중지: %s", why)
	case n >= maxCycleFailures:
		stop = fmt.Sprintf("반복 중지: 사이클 %d 이 %d번 연속 실패 · %s", cyc, n, why)
	case s.StopAfterCycle:
		stop = fmt.Sprintf("반복 중지: 사이클 %d 실패 (이번 사이클까지) · %s", cyc, why)
	}
	if stop != "" {
		r.lastErr = why
		a.clearLocked()
		r.mu.Unlock()
		a.log.fail("", stop)
		return false
	}
	rest := restFor(r.rng, s.RestMin)
	s.Retry = true
	s.Phase = "resting"
	s.RestUntil = r.now().Add(rest).UnixMilli()
	s.Picked, s.Finished = nil, nil
	r.total, r.finished, r.starts = 0, 0, map[string]int64{}
	a.saveLocked()
	r.mu.Unlock()
	a.warm.mu.Lock()
	a.warm.total, a.warm.done = 0, 0
	a.warm.mu.Unlock()
	a.log.fail("", fmt.Sprintf("반복 사이클 %d 실패 (%d/%d): %s · 약 %d분 쉬고 다시",
		cyc, n, maxCycleFailures, why, int(rest.Round(time.Minute)/time.Minute)))
	a.emitRepeat()
	a.restEntered()
	return true
}

func (a *App) repeatLoop(ctx context.Context, first []warmTask) {
	defer a.endRepeat()
	r := &a.rep
	for {
		r.mu.Lock()
		phase, restUntil := r.sched.Phase, r.sched.RestUntil
		r.mu.Unlock()

		if phase == "resting" {
			if wait := time.Duration(restUntil-r.now().UnixMilli()) * time.Millisecond; wait > 0 {
				if r.sleep(ctx, wait) != nil {
					return
				}
				first = nil // fetched before a long rest: look again
			}
			if ctx.Err() != nil {
				return
			}
			// An update being installed holds the rest: the new process resumes
			// from the saved resting file. Checked under r.mu (see runApply).
			r.mu.Lock()
			for hold := a.updateHold(); hold != nil; hold = a.updateHold() {
				r.mu.Unlock()
				select {
				case <-hold:
				case <-ctx.Done():
					return
				}
				r.mu.Lock()
			}
			s := r.sched
			if s.Retry {
				s.Retry = false // a failed cycle runs again under the same number
			} else {
				s.Cycle++
			}
			s.Phase, s.RestUntil, s.Picked, s.Finished = "running", 0, nil, nil
			a.saveLocked()
			r.mu.Unlock()
			a.emitRepeat()
		}

		tasks := first
		first = nil
		label := ""
		var err error
		if tasks == nil {
			tasks, label, err = r.targetsFor(r.regionID(), r.names())
		}
		if ctx.Err() != nil {
			return
		}
		if err == nil && len(tasks) == 0 {
			err = errNoRepeatTarget
		}
		limit := 0
		if err == nil {
			limit, err = r.limit()
			if ctx.Err() != nil {
				return
			}
		}
		if err != nil {
			if !a.cycleFailed(err) {
				return
			}
			continue
		}

		run, cycleNo := a.prepareCycle(tasks, label, limit)
		a.log.add("", fmt.Sprintf("반복 사이클 %d/%s 시작: %s · %d개", cycleNo, cyclesText(r.cyclesTotal()), r.labelNow(), len(run)))
		a.emitRepeat()

		secs := 0
		var finished []string
		if len(run) > 0 {
			finished, secs, err = r.runner.RunCycle(ctx, r.labelNow(), run, a.repeatHooks())
		}
		if ctx.Err() != nil {
			return
		}
		if err != nil && (len(finished) == 0 || fatalRepeatErr(err)) {
			if !a.cycleFailed(err) {
				return
			}
			continue
		}

		r.mu.Lock()
		s := r.sched
		s.Failures = 0
		if err == nil && secs > 0 && len(run) > 0 {
			s.CycleSamples = append(s.CycleSamples, cycleSample{Seconds: secs, Size: len(run)})
			if n := len(s.CycleSamples); n > maxCycleSamples {
				s.CycleSamples = append([]cycleSample(nil), s.CycleSamples[n-maxCycleSamples:]...)
			}
		}
		last := s.StopAfterCycle || (s.Cycles > 0 && s.Cycle >= s.Cycles)
		if last {
			a.clearLocked()
			label, n := r.label, s.Cycle
			r.mu.Unlock()
			a.log.add("", fmt.Sprintf("반복 끝: %s · %d회", label, n))
			return
		}
		rest := restFor(r.rng, s.RestMin)
		s.Phase = "resting"
		s.RestUntil = r.now().Add(rest).UnixMilli()
		s.Picked, s.Finished = nil, nil
		r.total, r.finished, r.starts = 0, 0, map[string]int64{}
		a.saveLocked()
		cyc := s.Cycle
		r.mu.Unlock()
		a.warm.mu.Lock()
		a.warm.total, a.warm.done = 0, 0
		a.warm.mu.Unlock()
		a.log.add("", fmt.Sprintf("반복 휴식: 약 %d분 (사이클 %d 끝)", int(rest.Round(time.Minute)/time.Minute), cyc))
		a.emitRepeat()
		a.restEntered() // schedule.json is saved as resting: a waiting update installs now
	}
}

func (r *repeatJob) regionID() string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.sched.RegionID
}

func (r *repeatJob) names() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.sched.Names
}

func (r *repeatJob) cyclesTotal() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.sched.Cycles
}

func (r *repeatJob) labelNow() string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.label
}

// prepareCycle picks this cycle's profiles (or, resuming, keeps the saved pick)
// and returns the tasks still to run. Profiles gone from the targets are skipped.
func (a *App) prepareCycle(tasks []warmTask, label string, limit int) ([]warmTask, int) {
	r := &a.rep
	byName := make(map[string]warmTask, len(tasks))
	names := make([]string, len(tasks))
	for i, t := range tasks {
		byName[t.profile] = t
		names[i] = t.profile
	}
	r.mu.Lock()
	s := r.sched
	if len(s.Picked) == 0 {
		s.Picked = pickProfiles(r.rng, names, s.RunCounts, s.PctMin, s.PctMax, limit)
		s.Finished = []string{}
	}
	done := map[string]bool{}
	for _, n := range s.Finished {
		done[n] = true
	}
	var run []warmTask
	for _, n := range s.Picked {
		if t, ok := byName[n]; ok && !done[n] {
			run = append(run, t)
		}
	}
	if label != "" {
		r.label = label
	}
	r.total, r.finished, r.starts = len(s.Picked), len(s.Finished), map[string]int64{}
	if len(run) > 0 {
		r.minMin, r.minMax = sessionMinutes(run)
	}
	a.saveLocked()
	lbl, total, fin, cyc := r.label, r.total, r.finished, s.Cycle
	r.mu.Unlock()
	a.warm.mu.Lock()
	a.warm.label, a.warm.total, a.warm.done = lbl, total, fin
	a.warm.mu.Unlock()
	return run, cyc
}

func (a *App) repeatHooks() cycleHooks {
	r := &a.rep
	return cycleHooks{
		quietPrep: true,
		onStart: func(p string) {
			r.mu.Lock()
			if r.starts != nil {
				r.starts[p] = r.now().UnixMilli()
			}
			r.mu.Unlock()
			a.emitRepeat()
		},
		onDone: func(p string) {
			r.mu.Lock()
			delete(r.starts, p)
			if s := r.sched; s != nil {
				s.Finished = append(s.Finished, p)
				s.RunCounts[p]++
				r.finished++
				a.saveLocked()
			}
			r.mu.Unlock()
			a.emitRepeat()
		},
	}
}

// StopRepeat turns the repeat off now (also mid-rest), deletes schedule.json
// and stops the cycle's browsers. Also stops a one-shot cookie-bot.
func (a *App) StopRepeat() {
	r := &a.rep
	r.mu.Lock()
	on, label, resuming, cancelResume := r.on, r.label, r.resuming, r.resumeCancel
	a.clearLocked()
	if !on {
		r.stopping = false
	}
	r.mu.Unlock()
	if cancelResume != nil {
		cancelResume()
	}
	a.stopWarm()
	if on || resuming {
		a.log.add("", "반복 중지: "+label)
	}
}

// FinishCycleThenStop stops after the current cycle (no rest). Resting: stops now.
func (a *App) FinishCycleThenStop() {
	r := &a.rep
	r.mu.Lock()
	if !r.on || r.sched == nil {
		r.mu.Unlock()
		return
	}
	r.sched.StopAfterCycle = true
	resting := r.sched.Phase == "resting"
	cancel, label := r.cancel, r.label
	if resting {
		a.clearLocked()
	} else {
		a.saveLocked()
	}
	r.mu.Unlock()
	if resting {
		if cancel != nil {
			cancel()
		}
		a.log.add("", "반복 중지 (휴식 중): "+label)
	} else {
		a.log.add("", "반복: 이번 사이클 끝나면 멈춤 · "+label)
	}
	a.emitRepeat()
}

// RepeatState is what the screen shows on start: the heartbeat's work status
// plus the last repeat failure.
func (a *App) RepeatState() workStatus {
	w := a.currentWork()
	a.rep.mu.Lock()
	w.RepeatError = a.rep.lastErr
	a.rep.mu.Unlock()
	return w
}

// repeatStatus fills the repeat fields; ok=false when no repeat is on.
//
// Estimates (Unix ms, "약" on screen):
//   - running: CycleEndsAt = estimateCycle(...); NextCycleAt = CycleEndsAt +
//     RestMin (none on the last cycle); AllEndsAt = estimateAll(sched, CycleEndsAt).
//   - resting: RestUntil already holds this rest. The next cycle is Cycle+1, or
//     Cycle itself when Retry (a failed cycle runs again). estimateAll gets that
//     next number and cycleEnds = RestUntil + avg cycle (the next cycle's end);
//     it adds (avg + RestMin) only for cycles after that, so this rest is
//     counted once.
func (a *App) repeatStatus() (workStatus, bool) {
	r := &a.rep
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.starting || ((r.resuming || r.bootPending) && !r.on) {
		// still fetching targets / waiting to retry: no label or counts yet
		w := workStatus{Phase: "starting", Repeat: true}
		if r.resuming || r.bootPending {
			w.Phase = "resuming"
		}
		if r.sched != nil {
			w.Cycle, w.Cycles = r.sched.Cycle, r.sched.Cycles
		} else {
			w.Cycle, w.Cycles = r.resumeCycle, r.resumeCycles
		}
		return w, true
	}
	if !r.on || r.sched == nil {
		return workStatus{}, false
	}
	s := r.sched
	now := r.now().UnixMilli()
	minMin, minMax := r.minMin, r.minMax
	if minMax == 0 {
		d := defaultWarm()
		minMin, minMax = d.MinutesMin, d.MinutesMax
	}
	w := workStatus{Phase: s.Phase, Label: r.label, Repeat: true, Cycle: s.Cycle, Cycles: s.Cycles}
	avg := avgCycleSec(s.CycleSamples, r.total, minMax)
	if s.Phase == "resting" {
		w.NextCycleAt = s.RestUntil
		next := *s
		if !s.Retry {
			next.Cycle++
		}
		w.AllEndsAt = estimateAll(next, s.RestUntil+int64(avg)*1000, avg, now)
		return w, true
	}
	w.Phase = "running"
	running := len(r.starts)
	starts := make([]int64, 0, running)
	for _, st := range r.starts {
		starts = append(starts, st)
	}
	toStart := r.total - r.finished - running
	if toStart < 0 {
		toStart = 0
	}
	w.CycleTotal, w.CycleDone, w.CycleRunning = r.total, r.finished, running
	w.CycleEndsAt = estimateCycle(toStart, running, starts, minMin, minMax, now, s.CycleSamples)
	last := s.StopAfterCycle || (s.Cycles > 0 && s.Cycle >= s.Cycles)
	if last {
		w.AllEndsAt = w.CycleEndsAt
		return w, true
	}
	w.NextCycleAt = w.CycleEndsAt + int64(s.RestMin)*60*1000
	w.AllEndsAt = estimateAll(*s, w.CycleEndsAt, avg, now)
	return w, true
}

// avgCycleSec: mean of the recent real cycles, or the model for n profiles.
func avgCycleSec(samples []cycleSample, n, minutesMax int) int {
	if len(samples) > 0 {
		sum := 0
		for _, p := range samples {
			sum += p.Seconds
		}
		return sum / len(samples)
	}
	if n < 1 {
		n = 1
	}
	return int(cycleModelMs(n, minutesMax) / 1000)
}
