package main

import (
	"math/rand"
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"testing"
	"time"
)

func ids(n int) []string {
	out := make([]string, n)
	for i := range out {
		out[i] = "p" + strconv.Itoa(i)
	}
	return out
}

func TestPickProfilesCountsAndOrder(t *testing.T) {
	all := ids(100)
	counts := map[string]int{}
	for _, id := range all[:50] {
		counts[id] = 1
	}
	got := pickProfiles(rand.New(rand.NewSource(7)), all, counts, 50, 100, 0)
	if len(got) < 50 || len(got) > 100 {
		t.Fatalf("n = %d, want 50..100", len(got))
	}
	// 0 count (p50..p99) must all come before any count-1 one.
	seenOne := false
	for _, id := range got {
		if counts[id] == 1 {
			seenOne = true
		} else if seenOne {
			t.Fatalf("count-0 profile %s after a count-1 profile", id)
		}
	}
	again := pickProfiles(rand.New(rand.NewSource(7)), all, counts, 50, 100, 0)
	if !reflect.DeepEqual(got, again) {
		t.Fatal("same seed gave different result")
	}
}

func TestPickProfilesCapsAtLimit(t *testing.T) {
	got := pickProfiles(rand.New(rand.NewSource(1)), ids(100), nil, 100, 100, 30)
	if len(got) != 30 {
		t.Fatalf("n = %d, want 30", len(got))
	}
}

func TestPickProfilesMinimumOne(t *testing.T) {
	got := pickProfiles(rand.New(rand.NewSource(1)), ids(1), nil, 50, 50, 0)
	if len(got) != 1 {
		t.Fatalf("n = %d, want 1", len(got))
	}
	if len(pickProfiles(rand.New(rand.NewSource(1)), nil, nil, 50, 100, 0)) != 0 {
		t.Fatal("empty input must give empty output")
	}
}

func TestRestForZeroMeansNoRest(t *testing.T) {
	rng := rand.New(rand.NewSource(3))
	if d := restFor(rng, 0); d != 0 {
		t.Fatalf("restFor(0) = %v, want 0", d)
	}
	s := &schedule{RestMin: 0}
	scheduleDefaults(s)
	if s.RestMin != 0 {
		t.Fatalf("normalize changed RestMin 0 to %d", s.RestMin)
	}
}

func TestRestForRange(t *testing.T) {
	rng := rand.New(rand.NewSource(3))
	for _, rm := range []int{60, 8} {
		for i := 0; i < 1000; i++ {
			d := restFor(rng, rm)
			lo := time.Duration(rm-10) * time.Minute
			if lo < 5*time.Minute {
				lo = 5 * time.Minute
			}
			hi := time.Duration(rm+10) * time.Minute
			if d < lo || d > hi {
				t.Fatalf("restMin %d: %v outside [%v,%v]", rm, d, lo, hi)
			}
		}
	}
}

func TestEstimateCycleCorrectedByHistory(t *testing.T) {
	const now = int64(1_000_000_000)
	// First cycle: plain model.
	raw := estimateCycle(68, 0, nil, 4, 9, now, nil)
	if want := now + int64(68*4500) + 9*60*1000; raw != want {
		t.Fatalf("first cycle = %d, want %d", raw, want)
	}
	// Running profiles: the latest start + max session wins.
	run := estimateCycle(0, 2, []int64{now - 60_000, now - 10_000}, 4, 9, now, nil)
	if run != now-10_000+9*60*1000 {
		t.Fatalf("running = %d", run)
	}
	// Real cycles take 0.8x the model, whatever their size.
	actual := func(n int) int { return int(0.8 * cycleModelMs(n, 9) / 1000) }
	samples := []cycleSample{{actual(100), 100}, {actual(55), 55}, {actual(80), 80}}
	for _, n := range []int{70, 40} {
		got := float64(estimateCycle(n, 0, nil, 4, 9, now, samples)-now) / 1000
		want := float64(actual(n))
		if got < want*0.8 || got > want*1.2 {
			t.Fatalf("size %d: %.0fs, want %.0fs ±20%%", n, got, want)
		}
	}
	// A size-blind mean (mean seconds of 100-profile cycles) would be off for 40.
	blind := float64(actual(100))
	if want := float64(actual(40)); blind < want*1.2 {
		t.Fatalf("test not discriminating: blind %.0f vs %.0f", blind, want)
	}
	// Partial cycle never goes past the full corrected estimate.
	full := estimateCycle(68, 0, nil, 4, 9, now, samples)
	part := estimateCycle(10, 5, []int64{now - 100_000}, 4, 9, now, samples)
	if part < now || part > full {
		t.Fatalf("partial = %d outside [now, full]", part)
	}
}

func TestEstimateAllInfiniteIsZero(t *testing.T) {
	s := schedule{Cycles: 0, Cycle: 2, RestMin: 60}
	if got := estimateAll(s, 5000, 1800, 1000); got != 0 {
		t.Fatalf("infinite = %d, want 0", got)
	}
	s = schedule{Cycles: 4, Cycle: 2, RestMin: 60}
	want := int64(5000) + 2*(1800+3600)*1000
	if got := estimateAll(s, 5000, 1800, 1000); got != want {
		t.Fatalf("finite = %d, want %d", got, want)
	}
	s.Cycle = 4
	if got := estimateAll(s, 5000, 1800, 1000); got != 5000 {
		t.Fatalf("last cycle = %d, want 5000", got)
	}
}

func TestScheduleDefaults(t *testing.T) {
	s := &schedule{RestMin: 1}
	scheduleDefaults(s)
	if s.PctMin != 50 || s.PctMax != 100 || s.RestMin != 5 {
		t.Fatalf("defaults = %+v", s)
	}
}

func TestScheduleRoundTrip(t *testing.T) {
	path := filepath.Join(t.TempDir(), "schedule.json")
	if s, err := loadSchedule(path); s != nil || err != nil {
		t.Fatalf("missing file: %v, %v", s, err)
	}
	in := &schedule{RegionID: "r1", Cycles: 5, RestMin: 60, PctMin: 50, PctMax: 100,
		Cycle: 2, Phase: "resting", RestUntil: 123, Picked: []string{"a", "b"},
		Finished: []string{"a"}, RunCounts: map[string]int{"a": 2}, CycleSamples: []cycleSample{{1800, 70}},
		StopAfterCycle: true, StartedAt: 99}
	if err := in.save(path); err != nil {
		t.Fatal(err)
	}
	out, err := loadSchedule(path)
	if err != nil || !reflect.DeepEqual(in, out) {
		t.Fatalf("round trip: %+v, %v", out, err)
	}
	if err := clearSchedule(path); err != nil {
		t.Fatal(err)
	}
	if err := clearSchedule(path); err != nil {
		t.Fatalf("clear missing: %v", err)
	}
	bad := []byte("{not json")
	if err := os.WriteFile(path, bad, 0o600); err != nil {
		t.Fatal(err)
	}
	if s, err := loadSchedule(path); err == nil || s != nil {
		t.Fatalf("broken file: %v, %v", s, err)
	}
	if got, _ := os.ReadFile(path); string(got) != string(bad) {
		t.Fatal("broken file was overwritten")
	}
}
