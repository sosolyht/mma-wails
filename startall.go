package main

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"time"
)

// Octo answers this when too many requests were sent for the plan.
type rateLimitError struct{ wait time.Duration }

func (e rateLimitError) Error() string {
	return fmt.Sprintf("Octo 호출 제한에 걸렸습니다. %d초 뒤에 다시 시도해 주세요.", int(e.wait.Seconds()))
}

func rateLimit(res *http.Response) rateLimitError {
	seconds, err := strconv.Atoi(res.Header.Get("Retry-After"))
	if err != nil || seconds <= 0 {
		seconds = 60
	}
	return rateLimitError{time.Duration(seconds) * time.Second}
}

// StartProgress is how far a start-all run has come.
type StartProgress struct {
	Done  int `json:"done"`
	Total int `json:"total"`
	Wait  int `json:"wait"` // seconds left until Octo takes requests again
}

// StartFailure is a profile that could not be started.
type StartFailure struct {
	UUID    string `json:"uuid"`
	Message string `json:"message"`
}

// StartAll starts the profiles one by one, sitting out Octo's rate limit,
// until all were tried or ctx is cancelled.
func (c *octoClient) StartAll(ctx context.Context, uuids []string, headless bool,
	report func(StartProgress), wait func(context.Context, time.Duration) error) []StartFailure {
	failed := []StartFailure{}
	for done := 0; done < len(uuids) && ctx.Err() == nil; {
		report(StartProgress{Done: done, Total: len(uuids)})
		// cancelling must not cut off a start Octo is already carrying out
		err := c.Start(context.WithoutCancel(ctx), uuids[done], headless)

		var limit rateLimitError
		if errors.As(err, &limit) {
			// one extra second so the window has really reopened
			for left := limit.wait + time.Second; left > 0; left -= time.Second {
				report(StartProgress{Done: done, Total: len(uuids), Wait: int(left.Seconds())})
				if wait(ctx, time.Second) != nil {
					return failed
				}
			}
			continue
		}
		if err != nil {
			failed = append(failed, StartFailure{UUID: uuids[done], Message: err.Error()})
		}
		done++
		report(StartProgress{Done: done, Total: len(uuids)})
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
