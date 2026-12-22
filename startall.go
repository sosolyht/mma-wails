package main

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"time"
)

// concurrencyError is returned when Antibrow's simultaneous-browser cap is hit.
type concurrencyError struct{ wait time.Duration }

func (e concurrencyError) Error() string {
	return fmt.Sprintf("Antibrow 동시 실행 한도에 걸렸습니다. %d초 뒤에 다시 시도해 주세요.", int(e.wait.Seconds()))
}

// StartProgress is how far a start-all run has come.
type StartProgress struct {
	Done  int `json:"done"`
	Total int `json:"total"`
	Wait  int `json:"wait"` // seconds left before retrying
}

// StartFailure is a profile that could not be started.
type StartFailure struct {
	UUID    string `json:"uuid"`
	Message string `json:"message"`
}

// StartAll starts the profiles, up to parallel of them at a time, waiting out
// concurrency limits, until all were tried or ctx is cancelled. report is never
// called twice at once.
func (c *antibrowClient) StartAll(ctx context.Context, names []string, headless bool, parallel int,
	report func(StartProgress), wait func(context.Context, time.Duration) error) []StartFailure {
	var mu sync.Mutex // guards next, done, errs and report
	next, done := 0, 0
	errs := make([]error, len(names))
	tell := func(left int) { report(StartProgress{Done: done, Total: len(names), Wait: left}) }

	take := func() (int, bool) {
		mu.Lock()
		defer mu.Unlock()
		if next >= len(names) || ctx.Err() != nil {
			return 0, false
		}
		next++
		tell(0)
		return next - 1, true
	}
	// start tries one profile until the limit lets it through. false means cancelled.
	start := func(i int) bool {
		for ctx.Err() == nil {
			err := c.Start(context.WithoutCancel(ctx), names[i], headless)
			var limit concurrencyError
			if !errors.As(err, &limit) {
				mu.Lock()
				defer mu.Unlock()
				errs[i] = err
				done++
				tell(0)
				return true
			}
			for left := limit.wait + time.Second; left > 0; left -= time.Second {
				mu.Lock()
				tell(int(left.Seconds()))
				mu.Unlock()
				if wait(ctx, time.Second) != nil {
					return false
				}
			}
		}
		return false
	}

	var wg sync.WaitGroup
	for range min(max(parallel, 1), len(names)) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i, ok := take(); ok && start(i); i, ok = take() {
			}
		}()
	}
	wg.Wait()

	failed := []StartFailure{}
	for i, err := range errs {
		if err != nil {
			failed = append(failed, StartFailure{UUID: names[i], Message: err.Error()})
		}
	}
	return failed
}

func sleep(ctx context.Context, d time.Duration) error {
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-time.After(d):
		return nil
	}
}
