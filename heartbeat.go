package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"time"
)

const (
	heartbeatEvery   = 30 * time.Second
	heartbeatTimeout = 15 * time.Second
)

// workStatus 는 하트비트로 서버에 알리는 "지금 하는 일".
// 시각은 Unix 밀리초, 모르면 0.
type workStatus struct {
	Phase        string `json:"phase"` // idle | running | resting | starting | resuming | updating
	Label        string `json:"label"`
	Repeat       bool   `json:"repeat"`
	Cycle        int    `json:"cycle"`
	Cycles       int    `json:"cycles"`
	CycleTotal   int    `json:"cycleTotal"`
	CycleDone    int    `json:"cycleDone"`
	CycleRunning int    `json:"cycleRunning"`
	CycleEndsAt  int64  `json:"cycleEndsAt"`
	NextCycleAt  int64  `json:"nextCycleAt"`
	AllEndsAt    int64  `json:"allEndsAt"`
	UpdatePend   bool   `json:"updatePending"`         // 서버(이미 배포됨)는 bool 로 읽는다
	UpdateVer    string `json:"updateVersion"`         // 기다리는 새 버전 ("" = 없음)
	RepeatError  string `json:"repeatError,omitempty"` // RepeatState only: last resume/run failure
}

type remoteCommand struct {
	ID   string          `json:"id"`
	Kind string          `json:"kind"`
	Args json.RawMessage `json:"args"`
}

type heartbeatResp struct {
	Status     string          `json:"status"`
	RegionsRev int64           `json:"regionsRev"`
	PlacesRev  int64           `json:"placesRev"`
	Commands   []remoteCommand `json:"commands"`
	ConfigRev  string          `json:"configRev"`
}

// currentWork 는 baseWork 에 업데이트 상태를 얹는다: 기다리는 새 버전, 설치 중이면 phase updating
// (반복 중 휴식에서 설치하면 다시 켜질 때까지 updating 이다. idle 로 보이지 않는다).
func (a *App) currentWork() workStatus {
	w := a.baseWork()
	if r := a.pendingUpdate.Load(); r != nil {
		w.UpdatePend, w.UpdateVer = true, r.Version
	}
	if a.updatingNow() {
		w.Phase = "updating"
		if a.au.exitRepeat.Load() {
			w.Repeat = true
		}
	}
	return w
}

// baseWork 는 반복 중이면 반복 상태(running/resting), 아니면 쿠키 쌓기나 프로필 봇이 돌면 running, 아니면 idle.
// 프로필 봇은 activity 가 마지막으로 본 켜진 프로필 목록과 전체 실행(quickBusy)으로 본다.
func (a *App) baseWork() workStatus {
	if w, ok := a.repeatStatus(); ok {
		return w
	}
	a.warm.mu.Lock()
	busy, label, total, done := a.warm.busy, a.warm.label, a.warm.total, a.warm.done
	a.warm.mu.Unlock()
	if !busy && a.log != nil {
		a.log.mu.Lock()
		busy = len(a.log.running) > 0
		a.log.mu.Unlock()
	}
	if !busy && a.quickBusy.Load() {
		busy = true
	}
	w := workStatus{Phase: "idle"}
	if busy {
		w.Phase = "running"
		w.Label, w.CycleTotal, w.CycleDone = label, total, done
	}
	return w
}

type heartbeatReq struct {
	Version string          `json:"version"`
	Work    workStatus      `json:"work"`
	Regions *[]regionReport `json:"regions,omitempty"` // nil = unchanged since the last accepted beat
	Acks    []commandAck    `json:"acks,omitempty"`
}

// heartbeatOnce 는 상태를 보내고 응답을 처리한다. 차단되면 a.blocked 를 켠다.
// 쌓인 ack(최대 20개)와 바뀐 지역 목록을 같이 보내고, 2xx 일 때만 보낸 것으로 친다.
// 내려온 명령은 작업 고루틴에 넘기고 기다리지 않는다.
func (a *App) heartbeatOnce(ctx context.Context) error {
	if a.link == nil {
		return errNoAPIKey
	}
	ctx, cancel := context.WithTimeout(ctx, heartbeatTimeout)
	defer cancel()
	acks, seqs := a.cmd.takeAcks(maxAcksPerBeat)
	regions, regionsHash := a.regionsReport()
	regs := a.link.registered.Load()
	var resp heartbeatResp
	err := a.link.do(ctx, http.MethodPost, "/heartbeat",
		heartbeatReq{Version: version, Work: a.currentWork(), Regions: regions, Acks: acks}, &resp)
	if errors.Is(err, errBlocked) {
		a.blocked.Store(true)
		return err
	}
	if err != nil {
		return err
	}
	a.cmd.ackSent(seqs)
	if a.link.registered.Load() != regs {
		// re-registered (INVALID_TOKEN): a new PC row only has what this beat
		// carried; without regions in it, send them next time
		a.cmd.mu.Lock()
		a.cmd.regionsHash = regionsHash
		a.cmd.mu.Unlock()
	} else {
		a.regionsSent(regionsHash)
	}
	a.blocked.Store(resp.Status == "blocked")
	if len(resp.Commands) > 0 {
		a.receiveCommands(resp.Commands)
	}
	// 서버의 키·키워드가 바뀌었으면 새로 받는다 (실패하면 다음 하트비트에 다시)
	if resp.ConfigRev != "" && resp.ConfigRev != loadCloud().Rev {
		_ = a.syncCloud(ctx)
	}
	// 지역: 처음 한 번, 그리고 다른 PC가 바꿔서 서버의 regionsRev 가 달라지면 다시 받는다
	if a.regions != nil && (!a.regionsSynced.Load() || resp.RegionsRev != a.regions.revision()) {
		_ = a.syncRegions(ctx)
	}
	if a.places != nil && (!a.placesSynced.Load() || resp.PlacesRev != a.places.revision()) {
		_ = a.syncPlaces(ctx)
	}
	return nil
}

// beat 는 한 번 보내고 실패 로그를 정리한다: 연달아 실패해도 한 번만, 복구되면 한 번.
func (a *App) beat(ctx context.Context) {
	err := a.heartbeatOnce(ctx)
	switch {
	case err != nil && !a.hbFailing:
		a.hbFailing = true
		a.log.add("", "서버 연결 실패: "+err.Error())
	case err == nil && a.hbFailing:
		a.hbFailing = false
		a.log.add("", "다시 연결됨")
	}
}

// hbEnabled: 개발 빌드가 아니면 돌린다 (공용 키 없이도 서버가 등록을 받는다).
func hbEnabled(ver string) bool {
	return semver.MatchString(ver)
}

func (l *serverLink) hasToken() bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.load()
	return l.token != ""
}

func loadServerKey() string { return envValue(envDirs(), "MMA_API_KEY") }

func (a *App) heartbeatLoop(ctx context.Context) {
	if a.link == nil {
		a.link = newServerLink(appDir(), nil, resolveServerBase(), loadServerKey, version)
	}
	if !hbEnabled(version) {
		return
	}
	a.beat(ctx)
	t := time.NewTicker(heartbeatEvery)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			a.beat(ctx)
		}
	}
}
