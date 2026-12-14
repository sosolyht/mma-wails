package main

import (
	"context"
	"encoding/json"
	"net/http"
	"slices"
	"testing"
	"time"
)

// startServer answers each start request with the next status for that uuid.
func startServer(t *testing.T, retryAfter string, statuses map[string][]int, asked *[]string) string {
	return server(t, func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			UUID string `json:"uuid"`
		}
		json.NewDecoder(r.Body).Decode(&body)
		*asked = append(*asked, body.UUID)
		status := http.StatusOK
		if next := statuses[body.UUID]; len(next) > 0 {
			status, statuses[body.UUID] = next[0], next[1:]
		}
		if status == http.StatusTooManyRequests && retryAfter != "" {
			w.Header().Set("Retry-After", retryAfter)
		}
		w.WriteHeader(status)
		if status != http.StatusOK {
			w.Write([]byte(`{"error":"nope"}`))
		}
	})
}

func noWait(context.Context, time.Duration) error { return nil }

func TestStartAllWaitsOutTheRateLimitAndRetries(t *testing.T) {
	var asked []string
	local := startServer(t, "3", map[string][]int{"b": {429}}, &asked)
	var slept time.Duration
	var seen []StartProgress
	failed := newOctoClient(local, "", "").StartAll(context.Background(), []string{"a", "b", "c"}, false,
		func(p StartProgress) { seen = append(seen, p) },
		func(_ context.Context, d time.Duration) error { slept += d; return nil })

	if len(failed) != 0 {
		t.Fatalf("failed %+v", failed)
	}
	if !slices.Equal(asked, []string{"a", "b", "b", "c"}) {
		t.Fatal(asked)
	}
	// one extra second so the window has really reopened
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

func TestStartAllWaitsAMinuteWhenOctoDoesNotSayHowLong(t *testing.T) {
	var asked []string
	local := startServer(t, "", map[string][]int{"a": {429}}, &asked)
	var slept time.Duration
	newOctoClient(local, "", "").StartAll(context.Background(), []string{"a"}, false, func(StartProgress) {},
		func(_ context.Context, d time.Duration) error { slept += d; return nil })
	if slept != 61*time.Second {
		t.Fatal(slept)
	}
}

func TestStartAllGoesOnAfterAProfileFails(t *testing.T) {
	var asked []string
	local := startServer(t, "", map[string][]int{"a": {400}}, &asked)
	failed := newOctoClient(local, "", "").StartAll(context.Background(), []string{"a", "b"}, false,
		func(StartProgress) {}, noWait)
	if len(failed) != 1 || failed[0] != (StartFailure{UUID: "a", Message: "nope"}) {
		t.Fatalf("failed %+v", failed)
	}
	if !slices.Equal(asked, []string{"a", "b"}) {
		t.Fatal(asked)
	}
}

func TestStartAllStopsAskingOnceCancelled(t *testing.T) {
	var asked []string
	local := startServer(t, "30", map[string][]int{"a": {429, 429}}, &asked)
	ctx, cancel := context.WithCancel(context.Background())
	failed := newOctoClient(local, "", "").StartAll(ctx, []string{"a", "b"}, false, func(StartProgress) {},
		func(ctx context.Context, _ time.Duration) error { cancel(); return ctx.Err() })
	if len(failed) != 0 || !slices.Equal(asked, []string{"a"}) {
		t.Fatalf("failed %+v asked %v", failed, asked)
	}
}
