package main

import (
	"context"
	"errors"
	"os"
	"testing"
)

// The first heartbeat goes out before resumeRepeat runs (bootCheck can take
// up to 5 s). With a schedule.json on disk it must already say "resuming",
// never "idle": the server would read running→idle as "반복 끝".
func TestBootPendingReportsResuming(t *testing.T) {
	rig := newRepeatRig(t, targetsOf("a"))
	a := rig.a
	a.markBootPending()
	if w := a.currentWork(); w.Phase != "idle" || w.Repeat {
		t.Fatalf("no schedule.json: work = %+v", w)
	}
	s := &schedule{RegionID: "r1", Cycles: 3, RestMin: 30, Cycle: 2, Phase: "resting", RunCounts: map[string]int{}}
	if err := s.save(rig.path); err != nil {
		t.Fatal(err)
	}
	a.markBootPending()
	w := a.currentWork()
	if w.Phase != "resuming" || !w.Repeat {
		t.Fatalf("schedule.json, before resume: work = %+v", w)
	}
	if err := a.StartRepeat("r1", 3, 30); !errors.Is(err, errResuming) {
		t.Fatalf("StartRepeat while boot pending = %v", err)
	}
}

func bootPendingNow(a *App) bool {
	a.rep.mu.Lock()
	defer a.rep.mu.Unlock()
	return a.rep.bootPending
}

// Every way resume can end clears the flag, so it never sticks.
func TestBootPendingClearedOnEveryOutcome(t *testing.T) {
	resting := func(rig *repeatRig) {
		now := rig.clock.now().UnixMilli()
		s := &schedule{RegionID: "r1", Cycles: 2, RestMin: 30, Cycle: 1, Phase: "resting", RestUntil: now + 60_000, RunCounts: map[string]int{}}
		if err := s.save(rig.path); err != nil {
			t.Fatal(err)
		}
	}
	cases := map[string]func(t *testing.T, rig *repeatRig){
		"no schedule": func(t *testing.T, rig *repeatRig) {
			resting(rig)
			rig.a.markBootPending()
			os.Remove(rig.path) // gone before resume looked
			rig.a.resumeRepeat()
		},
		"broken file kept": func(t *testing.T, rig *repeatRig) {
			os.WriteFile(rig.path, []byte("{broken"), 0o600)
			rig.a.markBootPending()
			rig.a.resumeRepeat()
		},
		"fatal": func(t *testing.T, rig *repeatRig) {
			rig.a.rep.targets = func(string) ([]warmTask, string, error) { return nil, "", errRegionNotFound }
			s := &schedule{RegionID: "gone", Cycles: 3, RestMin: 30, Cycle: 1, Phase: "running", RunCounts: map[string]int{}}
			s.save(rig.path)
			rig.a.markBootPending()
			rig.a.resumeRepeat()
		},
		"other run owns the slot": func(t *testing.T, rig *repeatRig) {
			resting(rig)
			rig.a.markBootPending()
			rig.a.warm.busy = true
			rig.a.resumeRepeat()
			rig.a.warm.busy = false
		},
		"already resuming": func(t *testing.T, rig *repeatRig) {
			resting(rig)
			rig.a.markBootPending()
			rig.a.rep.mu.Lock()
			rig.a.rep.resuming = true
			rig.a.rep.mu.Unlock()
			rig.a.resumeRepeat() // early return
			rig.a.rep.mu.Lock()
			rig.a.rep.resuming = false
			rig.a.rep.mu.Unlock()
		},
		"resumed": func(t *testing.T, rig *repeatRig) {
			resting(rig)
			rig.clock.block = make(chan struct{}, 1)
			rig.a.markBootPending()
			rig.a.resumeRepeat()
			if bootPendingNow(rig.a) {
				t.Fatal("pending while the resumed repeat runs")
			}
			<-rig.clock.block
			rig.a.StopRepeat()
			rig.wait(t)
		},
		"update installed at boot": func(t *testing.T, rig *repeatRig) {
			resting(rig)
			newAURig(t, rig.a)
			rig.a.au.loop = func(context.Context) {}
			rig.a.markBootPending()
			rig.a.bootThenResume(context.Background())
		},
	}
	for name, run := range cases {
		t.Run(name, func(t *testing.T) {
			rig := newRepeatRig(t, targetsOf("a"))
			run(t, rig)
			if bootPendingNow(rig.a) {
				t.Fatal("bootPending stuck")
			}
			if w, ok := rig.a.repeatStatus(); ok && w.Phase == "resuming" {
				t.Fatalf("still resuming: %+v", w)
			}
		})
	}
}
