package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
)

// fakeOps records what the commands asked the app to do.
type fakeOps struct {
	mu      sync.Mutex
	starts  []string // "region/cycles/rest"
	warmups []string
	stops   int
	fins    int
	startFn func() error
}

func (f *fakeOps) hooks() commandHooks {
	return commandHooks{
		start: func(region string, cycles, rest int) error {
			f.mu.Lock()
			f.starts = append(f.starts, region+"/"+itoa(cycles)+"/"+itoa(rest))
			fn := f.startFn
			f.mu.Unlock()
			if fn != nil {
				return fn()
			}
			return nil
		},
		warmup: func(region string) error {
			f.mu.Lock()
			f.warmups = append(f.warmups, region)
			f.mu.Unlock()
			return nil
		},
		stop:   func() { f.mu.Lock(); f.stops++; f.mu.Unlock() },
		finish: func() { f.mu.Lock(); f.fins++; f.mu.Unlock() },
	}
}

func (f *fakeOps) startCount() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.starts)
}

func itoa(n int) string { b, _ := json.Marshal(n); return string(b) }

func cmdApp(t *testing.T, dir string) (*App, *fakeOps) {
	t.Helper()
	f := &fakeOps{}
	a := &App{
		log:  openActivity(filepath.Join(dir, "activity.log")),
		link: newServerLink(dir, nil, "http://127.0.0.1:1", func() string { return "KEY" }, "1.2.3"),
	}
	a.cmd.hooks = f.hooks()
	a.rep.path = filepath.Join(dir, "schedule.json")
	return a, f
}

func startCmd(id, region string, cycles, rest int) remoteCommand {
	args, _ := json.Marshal(map[string]any{"regionId": region, "cycles": cycles, "restMin": rest})
	return remoteCommand{ID: id, Kind: "start", Args: args}
}

// sent returns the acks the next beat would carry.
func queued(a *App) []commandAck {
	acks, _ := a.cmd.takeAcks(maxAcksPerBeat)
	return acks
}

func deliver(a *App, cs ...remoteCommand) {
	a.receiveCommands(cs)
	a.cmd.wg.Wait()
}

func ackFor(acks []commandAck, id string) []commandAck {
	var out []commandAck
	for _, k := range acks {
		if k.ID == id {
			out = append(out, k)
		}
	}
	return out
}

// Review Focus 2: the same id twice (ack lost) runs once, acks go out both times.
func TestCommandRunsOnce(t *testing.T) {
	dir := t.TempDir()
	a, f := cmdApp(t, dir)
	c := startCmd("12", "", 10, 60)
	deliver(a, c)
	acks := queued(a)
	if len(acks) != 1 || !acks[0].OK || acks[0].Message != "시작함" {
		t.Fatalf("first acks %+v", acks)
	}
	a.cmd.ackSent(a.cmd.pendingSeqs())
	deliver(a, c)
	acks = queued(a)
	if len(acks) != 1 || !acks[0].OK || acks[0].Message != "시작함" {
		t.Fatalf("re-ack %+v", acks)
	}
	if n := f.startCount(); n != 1 {
		t.Fatalf("start ran %d times", n)
	}
	if f.starts[0] != "/10/60" {
		t.Fatalf("args %q", f.starts[0])
	}
	// after a restart server.json still knows the id
	b, g := cmdApp(t, dir)
	deliver(b, c)
	if g.startCount() != 0 {
		t.Fatal("ran again after restart")
	}
	if acks := queued(b); len(acks) != 1 || !acks[0].OK || acks[0].Message != "시작함" {
		t.Fatalf("restart acks %+v", acks)
	}
}

// A redelivery while the first is still running gets no ack until it finishes.
func TestCommandInFlightNotAckedTwice(t *testing.T) {
	a, f := cmdApp(t, t.TempDir())
	gate := make(chan struct{})
	entered := make(chan struct{}, 1)
	f.startFn = func() error { entered <- struct{}{}; <-gate; return nil }
	c := startCmd("7", "", 0, 30)
	a.receiveCommands([]remoteCommand{c})
	<-entered
	a.receiveCommands([]remoteCommand{c})
	if acks := queued(a); len(acks) != 0 {
		t.Fatalf("acked while in flight: %+v", acks)
	}
	close(gate)
	a.cmd.wg.Wait()
	acks := queued(a)
	if len(acks) != 1 || acks[0].Message != "시작함" || f.startCount() != 1 {
		t.Fatalf("acks %+v starts %d", acks, f.startCount())
	}
}

// Review Focus 3: stop deletes schedule.json but the executed id stays.
func TestStopKeepsExecutedRecord(t *testing.T) {
	dir := t.TempDir()
	a, _ := cmdApp(t, dir)
	a.cmd.hooks.stop = nil // the real StopRepeat
	a.rep.path = filepath.Join(dir, "schedule.json")
	if err := os.WriteFile(a.rep.path, []byte(`{"cycles":5,"phase":"resting"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	a.warm.busy = true
	deliver(a, remoteCommand{ID: "30", Kind: "stop"})
	if _, err := os.Stat(a.rep.path); !os.IsNotExist(err) {
		t.Fatalf("schedule.json still there: %v", err)
	}
	if !a.link.wasExecuted("30") {
		t.Fatal("executed id lost")
	}
	if !newServerLink(dir, nil, "", nil, "").wasExecuted("30") {
		t.Fatal("executed id not saved")
	}
	if acks := queued(a); len(acks) != 1 || !acks[0].OK || acks[0].Message != "중지함" {
		t.Fatalf("acks %+v", acks)
	}
}

func TestStopWhenIdle(t *testing.T) {
	a, f := cmdApp(t, t.TempDir())
	deliver(a, remoteCommand{ID: "31", Kind: "stop"})
	if acks := queued(a); len(acks) != 1 || !acks[0].OK || acks[0].Message != "실행 중이 아님" {
		t.Fatalf("acks %+v", acks)
	}
	if f.stops != 1 {
		t.Fatalf("stops %d", f.stops)
	}
}

func TestStartUnknownRegionFails(t *testing.T) {
	dir := t.TempDir()
	a, f := cmdApp(t, dir)
	a.regions = openRegions(filepath.Join(dir, "regions.json"))
	r, err := a.regions.save(Region{Name: "서울", Keywords: []string{"맛집"}})
	if err != nil {
		t.Fatal(err)
	}
	deliver(a, startCmd("1", "nope", 5, 30), startCmd("2", r.ID, 5, 30))
	acks := queued(a)
	if k := ackFor(acks, "1"); len(k) != 1 || k[0].OK || k[0].Message != "그룹을 찾을 수 없습니다" {
		t.Fatalf("unknown region ack %+v", k)
	}
	if k := ackFor(acks, "2"); len(k) != 1 || !k[0].OK {
		t.Fatalf("known region ack %+v", k)
	}
	if f.startCount() != 1 || f.starts[0] != r.ID+"/5/30" {
		t.Fatalf("starts %v", f.starts)
	}
}

func TestStartSeveralRegions(t *testing.T) {
	dir := t.TempDir()
	a, f := cmdApp(t, dir)
	a.regions = openRegions(filepath.Join(dir, "regions.json"))
	a1, err := a.regions.save(Region{Name: "김포", Keywords: []string{"맛집"}})
	if err != nil {
		t.Fatal(err)
	}
	a2, err := a.regions.save(Region{Name: "수원", Keywords: []string{"맛집"}})
	if err != nil {
		t.Fatal(err)
	}
	scope := a1.ID + "," + a2.ID
	deliver(a, startCmd("1", scope+",missing", 5, 30), startCmd("2", scope, 5, 30))
	acks := queued(a)
	if k := ackFor(acks, "1"); len(k) != 1 || k[0].OK || k[0].Message != "그룹을 찾을 수 없습니다" {
		t.Fatalf("partial ack %+v", k)
	}
	if k := ackFor(acks, "2"); len(k) != 1 || !k[0].OK {
		t.Fatalf("subset ack %+v", k)
	}
	if f.startCount() != 1 || f.starts[0] != scope+"/5/30" {
		t.Fatalf("starts %v", f.starts)
	}
}

func TestStartWhileRunningFails(t *testing.T) {
	a, f := cmdApp(t, t.TempDir())
	a.warm.busy = true
	deliver(a, startCmd("3", "", 5, 30))
	if acks := queued(a); len(acks) != 1 || acks[0].OK || acks[0].Message != "이미 실행 중" {
		t.Fatalf("acks %+v", acks)
	}
	if f.startCount() != 0 {
		t.Fatal("started anyway")
	}
	a.cmd.ackSent(a.cmd.pendingSeqs())
	// the race: idle when checked, but StartRepeat refuses
	a.warm.busy = false
	f.startFn = func() error { return errRunning }
	deliver(a, startCmd("4", "", 5, 30))
	if acks := queued(a); len(acks) != 1 || acks[0].OK || acks[0].Message != "이미 실행 중" {
		t.Fatalf("acks %+v", acks)
	}
}

func TestStartErrorIsAcked(t *testing.T) {
	a, f := cmdApp(t, t.TempDir())
	f.startFn = func() error { return errors.New(strings.Repeat("가", 300) + "\n둘째 줄") }
	deliver(a, startCmd("5", "", 5, 30))
	acks := queued(a)
	if len(acks) != 1 || acks[0].OK {
		t.Fatalf("acks %+v", acks)
	}
	if n := len([]rune(acks[0].Message)); n > 200 || strings.Contains(acks[0].Message, "\n") {
		t.Fatalf("message not clipped: %d runes", n)
	}
}

func TestStartCyclesOneIsSingleRun(t *testing.T) {
	a, f := cmdApp(t, t.TempDir())
	deliver(a, startCmd("6", "", 1, 0))
	if f.startCount() != 0 || len(f.warmups) != 1 || f.warmups[0] != "" {
		t.Fatalf("starts %v warmups %v", f.starts, f.warmups)
	}
	if acks := queued(a); len(acks) != 1 || !acks[0].OK {
		t.Fatalf("acks %+v", acks)
	}
}

func TestFinishCycle(t *testing.T) {
	a, f := cmdApp(t, t.TempDir())
	deliver(a, remoteCommand{ID: "40", Kind: "finish_cycle"})
	if acks := queued(a); len(acks) != 1 || acks[0].OK || acks[0].Message != "반복 중이 아님" {
		t.Fatalf("acks %+v", acks)
	}
	a.cmd.ackSent(a.cmd.pendingSeqs())
	a.rep.on = true
	deliver(a, remoteCommand{ID: "41", Kind: "finish_cycle"})
	if acks := queued(a); len(acks) != 1 || !acks[0].OK || f.fins != 1 {
		t.Fatalf("acks %+v fins %d", acks, f.fins)
	}
}

func TestUpdateCommandUsesHook(t *testing.T) {
	a, _ := cmdApp(t, t.TempDir())
	deliver(a, remoteCommand{ID: "50", Kind: "update"})
	// no hook: the real update step; a dev build never updates
	if acks := queued(a); len(acks) != 1 || acks[0].OK || acks[0].Message != "개발 빌드는 업데이트하지 않습니다" {
		t.Fatalf("dev acks %+v", acks)
	}
	a.cmd.ackSent(a.cmd.pendingSeqs())
	a.cmd.hooks.update = func() (string, error) { return "", errors.New("받기 실패") }
	deliver(a, remoteCommand{ID: "51", Kind: "update"})
	if acks := queued(a); len(acks) != 1 || acks[0].OK || acks[0].Message != "받기 실패" {
		t.Fatalf("hook acks %+v", acks)
	}
}

func TestUnknownKindMarkedExecuted(t *testing.T) {
	a, _ := cmdApp(t, t.TempDir())
	deliver(a, remoteCommand{ID: "60", Kind: "reboot"})
	if acks := queued(a); len(acks) != 1 || acks[0].OK || acks[0].Message != "알 수 없는 명령" {
		t.Fatalf("acks %+v", acks)
	}
	if !a.link.wasExecuted("60") {
		t.Fatal("not marked")
	}
}

func TestBlockedDoesNotExecute(t *testing.T) {
	a, f := cmdApp(t, t.TempDir())
	a.blocked.Store(true)
	deliver(a, startCmd("70", "", 5, 30), remoteCommand{ID: "71", Kind: "stop"})
	acks := queued(a)
	if len(acks) != 2 || acks[0].OK || acks[0].Message != "차단됨" || acks[1].Message != "차단됨" {
		t.Fatalf("acks %+v", acks)
	}
	if f.startCount() != 0 || f.stops != 0 {
		t.Fatal("ran while blocked")
	}
}

func TestMarkFailDoesNotExecute(t *testing.T) {
	dir := t.TempDir()
	file := filepath.Join(dir, "file")
	os.WriteFile(file, []byte("x"), 0o600)
	a, f := cmdApp(t, dir)
	a.link = newServerLink(filepath.Join(file, "sub"), nil, "", nil, "")
	deliver(a, startCmd("80", "", 5, 30))
	if f.startCount() != 0 {
		t.Fatal("ran without saving the id")
	}
	if acks := queued(a); len(acks) != 1 || acks[0].OK || acks[0].Message != "저장 실패" {
		t.Fatalf("acks %+v", acks)
	}
}

func TestAckQueueBounded(t *testing.T) {
	a, _ := cmdApp(t, t.TempDir())
	for i := 0; i < 60; i++ {
		a.cmd.addAck(commandAck{ID: itoa(i), OK: true})
	}
	acks := queued(a)
	if len(acks) != maxAcksPerBeat || acks[0].ID != "10" {
		t.Fatalf("got %d first %q", len(acks), acks[0].ID)
	}
	if n := len(a.cmd.pendingSeqs()); n != maxAcksQueued {
		t.Fatalf("queued %d", n)
	}
}

// hbCapture records each heartbeat request body and answers with resp.
type hbCapture struct {
	mu     sync.Mutex
	bodies []string
	fail   atomic.Bool
	cmds   []remoteCommand
}

func (h *hbCapture) handler(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != "/heartbeat" { // 지역 동기화 등은 기록하지 않는다
		writeErr(w, 404, "NOT_FOUND")
		return
	}
	var raw json.RawMessage
	json.NewDecoder(r.Body).Decode(&raw)
	h.mu.Lock()
	h.bodies = append(h.bodies, string(raw))
	cmds := h.cmds
	h.mu.Unlock()
	if h.fail.Load() {
		writeErr(w, 500, "INTERNAL")
		return
	}
	if cmds == nil {
		cmds = []remoteCommand{}
	}
	json.NewEncoder(w).Encode(map[string]any{"status": "approved", "regionsRev": 1, "commands": cmds})
}

func (h *hbCapture) last(t *testing.T) (body string, req struct {
	Regions *[]regionReport `json:"regions"`
	Acks    []commandAck    `json:"acks"`
}) {
	t.Helper()
	h.mu.Lock()
	body = h.bodies[len(h.bodies)-1]
	h.mu.Unlock()
	if err := json.Unmarshal([]byte(body), &req); err != nil {
		t.Fatal(err)
	}
	return body, req
}

func TestAckSentOnNextHeartbeat(t *testing.T) {
	h := &hbCapture{cmds: []remoteCommand{startCmd("12", "", 10, 60)}}
	srv := hbServer(t, h.handler)
	defer srv.Close()
	a := hbApp(t, srv)
	f := &fakeOps{}
	a.cmd.hooks = f.hooks()
	ctx := context.Background()

	if err := a.heartbeatOnce(ctx); err != nil {
		t.Fatal(err)
	}
	a.cmd.wg.Wait()
	if _, req := h.last(t); len(req.Acks) != 0 {
		t.Fatalf("first beat carried acks %+v", req.Acks)
	}
	h.mu.Lock()
	h.cmds = nil
	h.mu.Unlock()

	// failed beat: the ack was carried but stays queued
	h.fail.Store(true)
	if err := a.heartbeatOnce(ctx); err == nil {
		t.Fatal("want error")
	}
	body, req := h.last(t)
	if len(req.Acks) != 1 || req.Acks[0].ID != "12" || !req.Acks[0].OK || req.Acks[0].Message != "시작함" {
		t.Fatalf("acks %+v", req.Acks)
	}
	if !strings.Contains(body, `"id":"12"`) {
		t.Fatalf("ack id not a JSON string: %s", body)
	}
	// success: carried again, then gone
	h.fail.Store(false)
	if err := a.heartbeatOnce(ctx); err != nil {
		t.Fatal(err)
	}
	if _, req := h.last(t); len(req.Acks) != 1 || req.Acks[0].ID != "12" {
		t.Fatalf("retry acks %+v", req.Acks)
	}
	a.heartbeatOnce(ctx)
	if body, req := h.last(t); len(req.Acks) != 0 || strings.Contains(body, `"acks"`) {
		t.Fatalf("acks after success %s", body)
	}
	if f.startCount() != 1 {
		t.Fatalf("starts %d", f.startCount())
	}
	for _, e := range a.log.entries() {
		if strings.Contains(e.Message, "tok-secret") || strings.Contains(e.Message, "KEY") {
			t.Fatalf("secret in log: %q", e.Message)
		}
	}
}

func TestRegionsSentOnlyWhenChanged(t *testing.T) {
	h := &hbCapture{}
	srv := hbServer(t, h.handler)
	defer srv.Close()
	a := hbApp(t, srv)
	a.regions = openRegions(filepath.Join(t.TempDir(), "regions.json"))
	r, err := a.regions.save(Region{Name: "서울", Keywords: []string{"맛집"}})
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()

	a.heartbeatOnce(ctx)
	if _, req := h.last(t); req.Regions == nil || len(*req.Regions) != 1 || (*req.Regions)[0] != (regionReport{ID: r.ID, Name: "서울"}) {
		t.Fatalf("first beat regions %+v", req.Regions)
	}
	a.heartbeatOnce(ctx)
	if body, req := h.last(t); req.Regions != nil || strings.Contains(body, `"regions"`) {
		t.Fatalf("unchanged regions sent: %s", body)
	}
	if _, err := a.regions.save(Region{Name: "부산", Keywords: []string{"국밥"}}); err != nil {
		t.Fatal(err)
	}
	// a failed beat does not count as sent
	h.fail.Store(true)
	a.heartbeatOnce(ctx)
	h.fail.Store(false)
	a.heartbeatOnce(ctx)
	if _, req := h.last(t); req.Regions == nil || len(*req.Regions) != 2 {
		t.Fatalf("changed regions %+v", req.Regions)
	}
	a.heartbeatOnce(ctx)
	if _, req := h.last(t); req.Regions != nil {
		t.Fatal("sent again")
	}
}

// The review fix: a redelivery after a restart re-sends the real result.
func TestFailedStartReackedAfterRestart(t *testing.T) {
	dir := t.TempDir()
	a, f := cmdApp(t, dir)
	f.startFn = func() error { return errors.New("Antibrow 연결 실패") }
	deliver(a, startCmd("85", "", 5, 30))
	// restart before the ack went out: a fresh link reads server.json
	b, g := cmdApp(t, dir)
	deliver(b, startCmd("85", "", 5, 30))
	if g.startCount() != 0 {
		t.Fatal("ran again")
	}
	if acks := queued(b); len(acks) != 1 || acks[0].OK || acks[0].Message != "Antibrow 연결 실패" {
		t.Fatalf("acks %+v", acks)
	}
}

func TestCrashBetweenMarkAndResult(t *testing.T) {
	dir := t.TempDir()
	a, _ := cmdApp(t, dir)
	if err := a.link.markExecuted("90"); err != nil { // saved, then the app "died"
		t.Fatal(err)
	}
	b, g := cmdApp(t, dir)
	deliver(b, startCmd("90", "", 5, 30))
	if g.startCount() != 0 {
		t.Fatal("ran a command that may have run")
	}
	if acks := queued(b); len(acks) != 1 || acks[0].OK || acks[0].Message != "실행 중 앱이 종료됨 (결과 모름)" {
		t.Fatalf("acks %+v", acks)
	}
}

func TestOldServerJSONLoads(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "server.json"), []byte(`{"token":"t","executed":["a1","a2"]}`), 0o600); err != nil {
		t.Fatal(err)
	}
	a, f := cmdApp(t, dir)
	e, ok := a.link.executedResult("a1")
	if !ok || !e.Done || !e.OK || e.Message != "이미 처리함" {
		t.Fatalf("entry %+v %v", e, ok)
	}
	deliver(a, startCmd("a2", "", 5, 30), startCmd("n1", "", 5, 30))
	if f.startCount() != 1 {
		t.Fatalf("starts %d", f.startCount())
	}
	l := newServerLink(dir, nil, "", nil, "")
	if !l.wasExecuted("a1") || !l.wasExecuted("a2") {
		t.Fatal("old ids lost on rewrite")
	}
	if e, _ := l.executedResult("n1"); !e.Done || !e.OK || e.Message != "시작함" {
		t.Fatalf("new entry %+v", e)
	}
	if !l.hasToken() {
		t.Fatal("token lost")
	}
}

func TestStartErrorRedacted(t *testing.T) {
	dir := t.TempDir()
	a, f := cmdApp(t, dir)
	a.link = newServerLink(dir, nil, "", func() string { return "MMAKEY-abc123" }, "")
	a.link.loaded, a.link.token = true, "tok-xyz789"
	a.ab = &antibrowClient{key: func() string { return "AB-SECRET-9" }}
	f.startFn = func() error {
		return errors.New("실패 https://x/y?key=SECRET123 MMAKEY-abc123 AB-SECRET-9 tok-xyz789")
	}
	deliver(a, startCmd("95", "", 5, 30))
	acks := queued(a)
	if len(acks) != 1 || acks[0].OK {
		t.Fatalf("acks %+v", acks)
	}
	m := acks[0].Message
	for _, s := range []string{"SECRET123", "key=", "MMAKEY-abc123", "AB-SECRET-9", "tok-xyz789"} {
		if strings.Contains(m, s) {
			t.Fatalf("%q leaked: %q", s, m)
		}
	}
	if !strings.Contains(m, "https://x/y") {
		t.Fatalf("url host/path dropped: %q", m)
	}
	if e, _ := a.link.executedResult("95"); e.Message != m {
		t.Fatalf("saved %q", e.Message)
	}
}

func TestStopIdleClearsLeftover(t *testing.T) {
	a, _ := cmdApp(t, t.TempDir())
	a.cmd.hooks.stop = nil
	if err := os.WriteFile(a.rep.path, []byte(`{"cycles":5}`), 0o600); err != nil {
		t.Fatal(err)
	}
	deliver(a, remoteCommand{ID: "96", Kind: "stop"})
	if acks := queued(a); len(acks) != 1 || !acks[0].OK || acks[0].Message != "남은 반복 기록 지움" {
		t.Fatalf("acks %+v", acks)
	}
	if _, err := os.Stat(a.rep.path); !os.IsNotExist(err) {
		t.Fatal("schedule.json still there")
	}
}

func TestStartArgsValidated(t *testing.T) {
	a, f := cmdApp(t, t.TempDir())
	bad := []remoteCommand{
		startCmd("v1", "", -1, 30), startCmd("v2", "", 1001, 30),
		startCmd("v3", "", 5, -1), startCmd("v4", "", 5, 1441),
		{ID: "v5", Kind: "start", Args: json.RawMessage(`{"cycles":"x"}`)},
	}
	deliver(a, bad...)
	acks := queued(a)
	if len(acks) != len(bad) {
		t.Fatalf("acks %+v", acks)
	}
	for i, k := range acks {
		if k.OK || k.Message != "잘못된 명령" || !a.link.wasExecuted(bad[i].ID) {
			t.Fatalf("ack %+v", k)
		}
	}
	if f.startCount() != 0 {
		t.Fatal("started")
	}
}

func TestAcksSpanTwoBeats(t *testing.T) {
	h := &hbCapture{}
	srv := hbServer(t, h.handler)
	defer srv.Close()
	a := hbApp(t, srv)
	for i := 0; i < 25; i++ {
		a.cmd.addAck(commandAck{ID: itoa(i), OK: true})
	}
	ctx := context.Background()
	a.heartbeatOnce(ctx)
	if _, req := h.last(t); len(req.Acks) != 20 || req.Acks[0].ID != "0" || req.Acks[19].ID != "19" {
		t.Fatalf("beat 1 acks %d", len(req.Acks))
	}
	a.heartbeatOnce(ctx)
	if _, req := h.last(t); len(req.Acks) != 5 || req.Acks[0].ID != "20" {
		t.Fatalf("beat 2 acks %+v", req.Acks)
	}
	a.heartbeatOnce(ctx)
	if _, req := h.last(t); len(req.Acks) != 0 {
		t.Fatalf("beat 3 acks %+v", req.Acks)
	}
}

func TestQueueFullDropsCommand(t *testing.T) {
	a, f := cmdApp(t, t.TempDir())
	gate := make(chan struct{})
	entered := make(chan struct{}, 1)
	f.startFn = func() error { entered <- struct{}{}; <-gate; return nil }
	a.receiveCommands([]remoteCommand{startCmd("s", "", 5, 30)})
	<-entered // the worker holds "s"; the queue is empty
	var fill []remoteCommand
	for i := 0; i < commandQueueSize; i++ {
		fill = append(fill, remoteCommand{ID: "f" + itoa(i), Kind: "finish_cycle"})
	}
	a.receiveCommands(append(fill, remoteCommand{ID: "drop", Kind: "stop"}))
	close(gate)
	a.cmd.wg.Wait()
	acks, _ := a.cmd.takeAcks(maxAcksQueued)
	if len(ackFor(acks, "drop")) != 0 || a.link.wasExecuted("drop") || f.stops != 0 {
		t.Fatal("dropped command was acked, marked or run")
	}
	if len(acks) != 1+commandQueueSize {
		t.Fatalf("acks %d", len(acks))
	}
	// the server resends it: now it runs
	deliver(a, remoteCommand{ID: "drop", Kind: "stop"})
	if f.stops != 1 {
		t.Fatal("resend did not run")
	}
}

func TestStopQueuedBehindSlowStart(t *testing.T) {
	a, f := cmdApp(t, t.TempDir())
	gate := make(chan struct{})
	entered := make(chan struct{}, 1)
	f.startFn = func() error { entered <- struct{}{}; <-gate; return nil }
	a.receiveCommands([]remoteCommand{startCmd("o1", "", 5, 30), {ID: "o2", Kind: "stop"}})
	<-entered
	f.mu.Lock()
	early := f.stops
	f.mu.Unlock()
	if early != 0 {
		t.Fatal("stop ran before the start finished")
	}
	close(gate)
	a.cmd.wg.Wait()
	acks := queued(a)
	if f.stops != 1 || len(acks) != 2 || acks[0].ID != "o1" || acks[1].ID != "o2" {
		t.Fatalf("stops %d acks %+v", f.stops, acks)
	}
}
