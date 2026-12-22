package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"testing"
	"time"
)

// fakeBridge plays the Node side of the pipe: it reads requests and lets the
// test decide what to write back.
type fakeBridge struct {
	requests chan map[string]any
	out      *io.PipeWriter
}

func newFakeBridge(t *testing.T, onEvent func(bridgeEvent)) (*bridgeConn, *fakeBridge) {
	t.Helper()
	reqR, reqW := io.Pipe()
	repR, repW := io.Pipe()
	f := &fakeBridge{requests: make(chan map[string]any, 10), out: repW}
	go func() {
		lines := bufio.NewScanner(reqR)
		for lines.Scan() {
			var m map[string]any
			_ = json.Unmarshal(lines.Bytes(), &m)
			f.requests <- m
		}
	}()
	t.Cleanup(func() { repW.Close(); reqR.Close() })
	return newBridgeConn(repR, reqW, onEvent), f
}

func (f *fakeBridge) write(t *testing.T, v any) {
	t.Helper()
	data, _ := json.Marshal(v)
	if _, err := f.out.Write(append(data, '\n')); err != nil {
		t.Fatal(err)
	}
}

func (f *fakeBridge) next(t *testing.T) map[string]any {
	t.Helper()
	select {
	case m := <-f.requests:
		return m
	case <-time.After(2 * time.Second):
		t.Fatal("no request")
		return nil
	}
}

func TestBridgeMatchesRepliesToCallsAndPassesEventsOn(t *testing.T) {
	events := make(chan bridgeEvent, 1)
	conn, fake := newFakeBridge(t, func(e bridgeEvent) { events <- e })

	type result struct {
		raw json.RawMessage
		err error
	}
	first, second := make(chan result, 1), make(chan result, 1)
	go func() { r, err := conn.call(context.Background(), "list", nil); first <- result{r, err} }()
	a := fake.next(t)
	go func() { r, err := conn.call(context.Background(), "list", nil); second <- result{r, err} }()
	b := fake.next(t)

	// an event and the replies arrive out of order
	fake.write(t, map[string]any{"event": "note", "profile": "p1", "message": "abc"})
	fake.write(t, map[string]any{"id": b["id"], "ok": true, "result": "second"})
	fake.write(t, map[string]any{"id": a["id"], "ok": true, "result": "first"})

	if r := <-first; string(r.raw) != `"first"` || r.err != nil {
		t.Fatalf("first got %s %v", r.raw, r.err)
	}
	if r := <-second; string(r.raw) != `"second"` || r.err != nil {
		t.Fatalf("second got %s %v", r.raw, r.err)
	}
	if e := <-events; e.Event != "note" || e.Profile != "p1" || e.Message != "abc" {
		t.Fatalf("event %+v", e)
	}
}

func TestBridgeTurnsConcurrencyRefusalIntoAWait(t *testing.T) {
	conn, fake := newFakeBridge(t, nil)
	done := make(chan error, 1)
	go func() { _, err := conn.call(context.Background(), "start", nil); done <- err }()
	req := fake.next(t)
	fake.write(t, map[string]any{"id": req["id"], "ok": false, "error": "limit", "code": "concurrency"})

	var limit concurrencyError
	if err := <-done; !errors.As(err, &limit) {
		t.Fatalf("got %v", err)
	}
}

func TestBridgeThatExitsFailsTheWaitingCall(t *testing.T) {
	conn, fake := newFakeBridge(t, nil)
	done := make(chan error, 1)
	go func() { _, err := conn.call(context.Background(), "list", nil); done <- err }()
	fake.next(t)
	fake.out.Close()

	if err := <-done; err == nil {
		t.Fatal("call did not fail")
	}
	if !conn.closed() {
		t.Fatal("conn not marked closed")
	}
}

func TestProfilesComeOnlyFromTheSDK(t *testing.T) {
	conn, fake := newFakeBridge(t, nil)
	c := newAntibrowClient(t.TempDir(), func() string { return "" })
	c.conn = conn

	go func() {
		req := fake.next(t)
		fake.write(t, map[string]any{"id": req["id"], "ok": true, "result": map[string]any{"profiles": []map[string]any{
			{"name": "b", "running": false},
			{"name": "a", "running": true, "startTime": 5},
		}}})
	}()
	got, err := c.ActiveProfiles(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 || got[0].Name != "a" || !got[0].Running || got[1].Name != "b" {
		t.Fatalf("got %+v", got)
	}
}

func TestCreateAndDeleteGoThroughTheBridge(t *testing.T) {
	conn, fake := newFakeBridge(t, nil)
	c := newAntibrowClient(t.TempDir(), func() string { return "k" })
	c.conn = conn

	for _, tc := range []struct {
		method string
		run    func() error
	}{
		{"create", func() error { return c.Create(context.Background(), "new-1") }},
		{"delete", func() error { return c.Delete(context.Background(), "new-1") }},
	} {
		done := make(chan error, 1)
		go func() { done <- tc.run() }()
		req := fake.next(t)
		params, _ := req["params"].(map[string]any)
		if req["method"] != tc.method || params["profile"] != "new-1" {
			t.Fatalf("%s sent %+v", tc.method, req)
		}
		fake.write(t, map[string]any{"id": req["id"], "ok": true, "result": map[string]any{}})
		if err := <-done; err != nil {
			t.Fatal(err)
		}
	}
}

func TestAnInstalledBridgeGetsTheScriptThisBuildShips(t *testing.T) {
	root := t.TempDir()
	dir := filepath.Join(root, "bridge")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	os.WriteFile(filepath.Join(dir, "index.js"), []byte("old"), 0o600)

	if err := refreshBridge(root); err != nil {
		t.Fatal(err)
	}
	want, _ := bridgeFS.ReadFile("bridge/index.js")
	if got, _ := os.ReadFile(filepath.Join(dir, "index.js")); string(got) != string(want) {
		t.Fatal("index.js not replaced")
	}
}

func TestNoBridgeIsInstalledByRefreshing(t *testing.T) {
	root := t.TempDir()
	if err := refreshBridge(root); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(root, "bridge")); !os.IsNotExist(err) {
		t.Fatal("bridge folder made without an install")
	}
}

func TestTheScreenSeesOnlyTheProxyAddressNotItsPassword(t *testing.T) {
	conn, fake := newFakeBridge(t, nil)
	c := newAntibrowClient(t.TempDir(), func() string { return "" })
	c.conn = conn
	go func() {
		req := fake.next(t)
		fake.write(t, map[string]any{"id": req["id"], "ok": true, "result": map[string]any{"profiles": []map[string]any{
			{"name": "a", "running": true, "paused": true, "proxy": "http://user:secret@1.2.3.4:80"},
		}}})
	}()
	got, err := c.ActiveProfiles(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if got[0].Proxy != "user@1.2.3.4:80" || !got[0].Paused {
		t.Fatalf("got %+v", got[0])
	}
}

func TestRenamePauseAndProxyGoThroughTheBridge(t *testing.T) {
	conn, fake := newFakeBridge(t, nil)
	c := newAntibrowClient(t.TempDir(), func() string { return "k" })
	c.conn = conn
	ctx := context.Background()

	for _, tc := range []struct {
		method string
		want   map[string]any
		run    func() error
	}{
		{"rename", map[string]any{"profile": "a", "name": "b"}, func() error { return c.Rename(ctx, "a", "b") }},
		{"pause", map[string]any{"profile": "a"}, func() error { return c.Pause(ctx, "a") }},
		{"resume", map[string]any{"profile": "a"}, func() error { return c.Resume(ctx, "a") }},
		{"setProxy", map[string]any{"profile": "a", "proxy": "http://1.2.3.4:80"}, func() error { return c.SetProxy(ctx, "a", "http://1.2.3.4:80") }},
	} {
		done := make(chan error, 1)
		go func() { done <- tc.run() }()
		req := fake.next(t)
		params, _ := req["params"].(map[string]any)
		if req["method"] != tc.method {
			t.Fatalf("sent %v, want %s", req["method"], tc.method)
		}
		for k, v := range tc.want {
			if params[k] != v {
				t.Fatalf("%s %s = %v, want %v", tc.method, k, params[k], v)
			}
		}
		fake.write(t, map[string]any{"id": req["id"], "ok": true, "result": map[string]any{}})
		if err := <-done; err != nil {
			t.Fatal(err)
		}
	}
}

func TestClosingAsksTheBridgeToCloseItsBrowsersFirst(t *testing.T) {
	conn, fake := newFakeBridge(t, nil)
	c := newAntibrowClient(t.TempDir(), func() string { return "" })
	c.conn = conn
	done := make(chan struct{})
	go func() { c.Close(); close(done) }()
	req := fake.next(t)
	if req["method"] != "stopAll" {
		t.Fatalf("sent %v", req["method"])
	}
	fake.write(t, map[string]any{"id": req["id"], "ok": true, "result": map[string]any{}})
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("Close did not return")
	}
}

func TestWarmStopsTheProfileWhenTheCallDoesNotFinish(t *testing.T) {
	conn, fake := newFakeBridge(t, nil)
	c := newAntibrowClient(t.TempDir(), func() string { return "k" })
	c.conn = conn

	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	done := make(chan error, 1)
	go func() {
		_, err := c.Warm(ctx, "p1", Region{Name: "r"}, true)
		done <- err
	}()

	warm := fake.next(t)
	if warm["method"] != "warm" {
		t.Fatalf("sent %v, want warm", warm["method"])
	}
	stop := fake.next(t)
	if stop["method"] != "stop" {
		t.Fatalf("sent %v, want stop", stop["method"])
	}
	params, _ := stop["params"].(map[string]any)
	if params["profile"] != "p1" {
		t.Fatalf("stop profile = %v", params["profile"])
	}
	fake.write(t, map[string]any{"id": stop["id"], "ok": true, "result": map[string]any{}})

	select {
	case err := <-done:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("err = %v, want canceled", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("Warm did not return")
	}
}

func TestWarmStopsTheProfileWhenTheBridgeReportsFailure(t *testing.T) {
	conn, fake := newFakeBridge(t, nil)
	c := newAntibrowClient(t.TempDir(), func() string { return "k" })
	c.conn = conn

	done := make(chan error, 1)
	go func() {
		_, err := c.Warm(context.Background(), "p1", Region{Name: "r"}, false)
		done <- err
	}()

	warm := fake.next(t)
	if warm["method"] != "warm" {
		t.Fatalf("sent %v, want warm", warm["method"])
	}
	fake.write(t, map[string]any{"id": warm["id"], "ok": false, "error": "stuck"})
	stop := fake.next(t)
	if stop["method"] != "stop" {
		t.Fatalf("sent %v, want stop", stop["method"])
	}
	fake.write(t, map[string]any{"id": stop["id"], "ok": true, "result": map[string]any{}})

	select {
	case err := <-done:
		if err == nil || err.Error() != "stuck" {
			t.Fatalf("err = %v, want stuck", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("Warm did not return")
	}
}
