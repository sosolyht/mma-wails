package main

import (
	"context"
	"errors"
	"fmt"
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

// StartAll starts the profiles one by one, waiting out concurrency limits,
// until all were tried or ctx is cancelled.
func (c *antibrowClient) StartAll(ctx context.Context, names []string, headless bool,
	report func(StartProgress), wait func(context.Context, time.Duration) error) []StartFailure {
	failed := []StartFailure{}
	for done := 0; done < len(names) && ctx.Err() == nil; {
		report(StartProgress{Done: done, Total: len(names)})
		err := c.Start(context.WithoutCancel(ctx), names[done], headless)

		var limit concurrencyError
		if errors.As(err, &limit) {
			for left := limit.wait + time.Second; left > 0; left -= time.Second {
				report(StartProgress{Done: done, Total: len(names), Wait: int(left.Seconds())})
				if wait(ctx, time.Second) != nil {
					return failed
				}
			}
			continue
		}
		if err != nil {
			failed = append(failed, StartFailure{UUID: names[done], Message: err.Error()})
		}
		done++
		report(StartProgress{Done: done, Total: len(names)})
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
