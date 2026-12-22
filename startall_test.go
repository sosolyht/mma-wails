package main

import (
	"context"
	"errors"
	"slices"
	"sync"
	"testing"
	"time"
)

func noWait(context.Context, time.Duration) error { return nil }

func TestStartAllWaitsOutConcurrencyAndRetries(t *testing.T) {
	var asked []string
	hits := map[string]int{}
	c := newAntibrowClient("", func() string { return "" })
	c.startFn = func(_ context.Context, name string, _ bool) error {
		asked = append(asked, name)
		hits[name]++
		if name == "b" && hits[name] == 1 {
			return concurrencyError{3 * time.Second}
		}
		return nil
	}
	var slept time.Duration
	var seen []StartProgress
	failed := c.StartAll(context.Background(), []string{"a", "b", "c"}, false, 1,
		func(p StartProgress) { seen = append(seen, p) },
		func(_ context.Context, d time.Duration) error { slept += d; return nil })

	if len(failed) != 0 {
		t.Fatalf("failed %+v", failed)
	}
	if !slices.Equal(asked, []string{"a", "b", "b", "c"}) {
		t.Fatal(asked)
	}
	if slept != 4*time.Second {
		t.Fatal(slept)
	}
	if !slices.Contains(seen, StartProgress{Done: 1, Total: 3, Wait: 4}) {
		t.Fatalf("no countdown in %+v", seen)
	}
	if last := seen[len(seen)-1]; last != (StartProgress{Done: 3, Total: 3}) {
		t.Fatalf("last %+v", last)
	}
}

func TestStartAllGoesOnAfterAProfileFails(t *testing.T) {
	var asked []string
	c := newAntibrowClient("", func() string { return "" })
	c.startFn = func(_ context.Context, name string, _ bool) error {
		asked = append(asked, name)
		if name == "a" {
			return errors.New("nope")
		}
		return nil
	}
	failed := c.StartAll(context.Background(), []string{"a", "b"}, false, 1, func(StartProgress) {}, noWait)
	if len(failed) != 1 || failed[0] != (StartFailure{UUID: "a", Message: "nope"}) {
		t.Fatalf("failed %+v", failed)
	}
	if !slices.Equal(asked, []string{"a", "b"}) {
		t.Fatal(asked)
	}
}

func TestStartAllStopsAskingOnceCancelled(t *testing.T) {
	var asked []string
	c := newAntibrowClient("", func() string { return "" })
	c.startFn = func(_ context.Context, name string, _ bool) error {
		asked = append(asked, name)
		return concurrencyError{30 * time.Second}
	}
	ctx, cancel := context.WithCancel(context.Background())
	failed := c.StartAll(ctx, []string{"a", "b"}, false, 1, func(StartProgress) {},
		func(ctx context.Context, _ time.Duration) error { cancel(); return ctx.Err() })
	if len(failed) != 0 || !slices.Equal(asked, []string{"a"}) {
		t.Fatalf("failed %+v asked %v", failed, asked)
	}
}

func TestStartAllStartsSeveralAtOnce(t *testing.T) {
	c := newAntibrowClient("", func() string { return "" })
	var mu sync.Mutex
	running, most := 0, 0
	both := make(chan struct{})
	var once sync.Once
	c.startFn = func(_ context.Context, name string, _ bool) error {
		mu.Lock()
		running++
		most = max(most, running)
		if running == 2 {
			once.Do(func() { close(both) })
		}
		mu.Unlock()
		select {
		case <-both:
		case <-time.After(time.Second):
		}
		mu.Lock()
		running--
		mu.Unlock()
		if name == "c" || name == "a" {
			return errors.New("nope")
		}
		return nil
	}
	var last StartProgress
	failed := c.StartAll(context.Background(), []string{"a", "b", "c", "d"}, false, 2,
		func(p StartProgress) { last = p }, noWait)
	if most != 2 {
		t.Fatalf("at once %d", most)
	}
	if len(failed) != 2 || failed[0].UUID != "a" || failed[1].UUID != "c" {
		t.Fatalf("failed %+v", failed)
	}
	if last != (StartProgress{Done: 4, Total: 4}) {
		t.Fatalf("last %+v", last)
	}
}
