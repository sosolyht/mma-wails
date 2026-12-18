package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sync"
	"sync/atomic"
	"time"

	"github.com/wailsapp/wails/v2/pkg/runtime"
)

const (
	updateCheckEvery   = 30 * time.Second // latest.json 확인 주기
	updateRetryAfter   = 10 * time.Minute // 받기·확인에 실패한 버전은 이만큼 지나야 다시 설치해 본다
	updateCountdown    = 10 * time.Second // 아무것도 안 돌 때 설치 전 안내
	updateFlushTimeout = 5 * time.Second  // 끝나기 전 마지막 하트비트
)

var (
	errUpdateNotNow = errors.New("지금은 업데이트할 수 없습니다")
	errUpdating     = errors.New("업데이트 중입니다")
)

// autoUpdate 는 30초 업데이트 확인과 사이클 사이 설치의 상태.
// 위쪽 함수들은 테스트가 갈아 끼운다 (nil = 진짜).
type autoUpdate struct {
	latest func(ctx context.Context) (release, error)
	apply  func(r release) error
	emit   func(name string, data any)
	sleep  func(ctx context.Context, d time.Duration) error
	now    func() time.Time
	gate   func() (busy, repeating, resting bool)
	ticker func(d time.Duration) (<-chan time.Time, func())
	loop   func(ctx context.Context)
	exe    func() (string, error)
	args   func() []string
	start  func(path string, args []string) error
	flush  func()
	quit   func()

	cancel context.CancelFunc // 종료 때 확인 루프를 멈춘다

	exitRepeat atomic.Bool // 켤 때 반복 도중 설치함: 끝날 때까지 repeat:true 로 알린다

	bootOnce sync.Once
	boot     UpdateInfo

	mu           sync.Mutex
	applying     bool          // 받기·교체 중: 하트비트 phase updating, 휴식 끝을 붙잡는다
	exiting      bool          // 교체 끝, 새 버전을 띄우고 끝나는 중
	done         chan struct{} // applying 이 끝나면 닫힌다
	applyErr     error
	failed       map[string]time.Time // 실패한 버전 -> 마지막 시도
	deferred     bool                 // "나중에": 다음 휴식이나 다음 실행까지 안내 안 함
	checkFailing bool                 // 확인 실패 로그는 연달아 실패하는 동안 한 번만
	cdCancel     context.CancelFunc   // 카운트다운 중이면 그것을 끝낸다
	cdNow        bool                 // 카운트다운을 "지금" 으로 끝냈다
}

// updateDecision 은 새 버전이 있을 때 할 일.
//   - "at-rest": 반복이 휴식 중 (schedule.json 은 이미 resting 으로 저장됨)이고 손으로 켠
//     브라우저·빠른 생성도 없다 → 바로 설치
//   - "wait": 사이클·쿠키 쌓기·프로필 봇이 돌고 있다 (반복 시작·이어가기 대기, 휴식 중 손으로
//     켠 브라우저 포함) → 기억만. 재시작이 그 브라우저를 닫아 버리기 때문이다
//   - "now": 아무것도 안 돈다 → 10초 안내 뒤 설치
func updateDecision(busy, repeating, resting bool) string {
	switch {
	case repeating && resting && !busy:
		return "at-rest"
	case busy || repeating:
		return "wait"
	}
	return "now"
}

type updateSoon struct {
	Version string `json:"version"`
	Seconds int    `json:"seconds"`
}

func (a *App) emitEvent(name string, data any) {
	if a.au.emit != nil {
		a.au.emit(name, data)
		return
	}
	if a.ctx != nil {
		runtime.EventsEmit(a.ctx, name, data)
	}
}

func (a *App) bgCtx() context.Context {
	if a.ctx != nil {
		return a.ctx
	}
	return context.Background()
}

func (a *App) auNow() time.Time {
	if a.au.now != nil {
		return a.au.now()
	}
	return time.Now()
}

func (a *App) fetchLatest(ctx context.Context) (release, error) {
	if a.au.latest != nil {
		return a.au.latest(ctx)
	}
	return a.upd.latest(ctx)
}

// updateGate: 지금 무엇이 도는가. 업데이트 중 표시(updating)는 빼고 본다.
func (a *App) updateGate() (busy, repeating, resting bool) {
	if a.au.gate != nil {
		return a.au.gate()
	}
	if w, ok := a.repeatStatus(); ok {
		return w.Phase != "resting" || a.handBusy(), true, w.Phase == "resting"
	}
	return a.baseWork().Phase != "idle", false, false
}

// handBusy: 반복 밖에서 켠 것 (손으로 켠 프로필 브라우저, 전체 시작, 빠른 생성).
// 프로필 목록은 activity 가 마지막으로 본 켜진 목록이다.
func (a *App) handBusy() bool {
	if a.quickBusy.Load() {
		return true
	}
	a.batchMu.Lock()
	batch := a.cancelBatch != nil
	a.batchMu.Unlock()
	if batch {
		return true
	}
	if a.log == nil {
		return false
	}
	a.log.mu.Lock()
	defer a.log.mu.Unlock()
	return len(a.log.running) > 0
}

func (a *App) updateAllowed() bool {
	return updateDecision(a.updateGate()) != "wait"
}

// updatingNow: 업데이트를 받거나 교체하는 중이거나, 끝나고 다시 켜는 중.
func (a *App) updatingNow() bool {
	a.au.mu.Lock()
	defer a.au.mu.Unlock()
	return a.au.applying || a.au.exiting
}

// updateHold 는 업데이트 중이면 끝날 때 닫히는 채널, 아니면 nil.
// 반복이 휴식을 끝내기 전에 rep.mu 를 쥔 채 부른다 (잠금 순서: rep.mu → au.mu).
// 교체가 끝나 끝나는 중이면 닫히지 않는 채널: 새 프로세스가 이어간다.
func (a *App) updateHold() <-chan struct{} {
	a.au.mu.Lock()
	defer a.au.mu.Unlock()
	switch {
	case a.au.exiting:
		return make(chan struct{})
	case a.au.applying:
		return a.au.done
	}
	return nil
}

// restEntered 는 반복이 schedule.json 을 resting 으로 저장한 뒤 부른다.
// "나중에" 는 여기서 풀리고, 기다리던 업데이트가 있으면 지금 설치한다.
func (a *App) restEntered() {
	a.au.mu.Lock()
	a.au.deferred = false
	a.au.mu.Unlock()
	if r := a.pendingUpdate.Load(); r != nil && semver.MatchString(version) {
		go a.considerUpdate(a.bgCtx(), *r)
	}
}

// bootCheck 는 켤 때 한 번만 확인한다. 스플래시의 CheckUpdate 도 이 결과를 받는다.
func (a *App) bootCheck(ctx context.Context) UpdateInfo {
	a.au.bootOnce.Do(func() {
		info := UpdateInfo{Current: version}
		if semver.MatchString(version) {
			cctx, cancel := context.WithTimeout(ctx, 5*time.Second)
			r, err := a.fetchLatest(cctx)
			cancel()
			if err != nil {
				a.noteCheckFailed(err)
			} else {
				info.Latest = r.Version
				if newerVersion(version, r.Version) {
					a.pendingUpdate.Store(&r)
					info.Available = true
				}
			}
		}
		a.au.boot = info
	})
	return a.au.boot
}

// bootThenResume 는 켤 때의 순서를 정한다.
// 업데이트 확인이 반복 이어가기보다 먼저다: 휴식이 이미 끝난 schedule.json 을 먼저
// 이어가면 사이클이 시작되고, 곧 업데이트가 앱을 꺼서 다음에 켤 때 "비정상 종료" 로
// 알리게 된다. 그래서 새 버전이 있으면 여기서 설치하고(스플래시의 ApplyUpdate 는 같은
// 설치를 기다린다) 이어가기는 새 프로세스에 맡긴다. 확인이 실패하거나(오프라인)
// 설치가 실패하면 지금 버전으로 이어간다.
func (a *App) bootThenResume(ctx context.Context) {
	if info := a.bootCheck(ctx); info.Available {
		if r := a.pendingUpdate.Load(); r != nil && a.runApply(*r, nil) == nil {
			// The new process resumes. Until this one exits it reports updating
			// (exiting) and, for a repeating PC, still repeat:true (the server
			// alerts when a repeating PC goes silent mid-update).
			a.rep.mu.Lock()
			repeating := a.rep.bootPending
			a.rep.bootPending = false
			a.rep.mu.Unlock()
			a.au.exitRepeat.Store(repeating)
			return
		}
	}
	// resumeRepeat clears bootPending as it takes over (no idle gap between).
	loop := a.au.loop
	if loop == nil {
		loop = a.updateLoop
	}
	go loop(ctx)
	a.resumeRepeat()
}

// updateLoop 는 30초마다 latest.json 을 본다. 개발 빌드는 돌지 않는다.
func (a *App) updateLoop(ctx context.Context) {
	if !semver.MatchString(version) {
		return
	}
	var tick <-chan time.Time
	stop := func() {}
	if a.au.ticker != nil {
		tick, stop = a.au.ticker(updateCheckEvery)
	} else {
		t := time.NewTicker(updateCheckEvery)
		tick, stop = t.C, t.Stop
	}
	defer stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick:
			a.updateTick(ctx)
		}
	}
}

func (a *App) noteCheckFailed(err error) {
	a.au.mu.Lock()
	first := !a.au.checkFailing
	a.au.checkFailing = true
	a.au.mu.Unlock()
	if first {
		a.log.add("", "업데이트 확인 실패: "+a.redact(err.Error()))
	}
}

// updateTick 은 한 번 확인하고 할 일을 한다.
func (a *App) updateTick(ctx context.Context) {
	if !semver.MatchString(version) {
		return
	}
	cctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	r, err := a.fetchLatest(cctx)
	cancel()
	if err != nil {
		a.noteCheckFailed(err)
		return
	}
	a.au.mu.Lock()
	a.au.checkFailing = false
	a.au.mu.Unlock()
	if !newerVersion(version, r.Version) {
		a.pendingUpdate.Store(nil)
		return
	}
	a.pendingUpdate.Store(&r)
	a.considerUpdate(ctx, r)
}

// considerUpdate 는 새 버전 r 을 지금 설치할지 정한다.
func (a *App) considerUpdate(ctx context.Context, r release) {
	if a.updatingNow() {
		return
	}
	d := updateDecision(a.updateGate())
	a.au.mu.Lock()
	if d != "now" {
		a.au.deferred = false // 무언가 돌았거나 휴식: "나중에" 는 여기까지
	}
	skip := d == "wait" || (d == "now" && a.au.deferred)
	if at, ok := a.au.failed[r.Version]; ok && a.auNow().Sub(at) < updateRetryAfter {
		skip = true
	}
	a.au.mu.Unlock()
	a.emitRepeat()
	if skip {
		return
	}
	if d == "now" && !a.countdown(ctx, r) {
		return
	}
	if err := a.runApply(r, a.updateAllowed); err != nil && d == "now" {
		// the toast says "설치 중…" now: take it down, this process stays
		a.emitEvent("update:soon", updateSoon{Version: r.Version})
	}
}

// countdown 은 "10초 뒤 업데이트 후 다시 켜집니다 [지금] [나중에]" 를 띄우고 기다린다.
// true = 설치해도 된다 (10초 지남 또는 "지금").
func (a *App) countdown(ctx context.Context, r release) bool {
	cctx, cancel := context.WithCancel(ctx)
	defer cancel()
	a.au.mu.Lock()
	a.au.cdCancel, a.au.cdNow = cancel, false
	a.au.mu.Unlock()
	a.emitEvent("update:soon", updateSoon{Version: r.Version, Seconds: int(updateCountdown / time.Second)})
	sleep := a.au.sleep
	if sleep == nil {
		sleep = func(ctx context.Context, d time.Duration) error {
			t := time.NewTimer(d)
			defer t.Stop()
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-t.C:
				return nil
			}
		}
	}
	err := sleep(cctx, updateCountdown)
	a.au.mu.Lock()
	now, deferred := a.au.cdNow, a.au.deferred
	a.au.cdCancel = nil
	a.au.mu.Unlock()
	if ctx.Err() != nil || deferred || (err != nil && !now) {
		a.emitEvent("update:soon", updateSoon{Version: r.Version})
		return false
	}
	return true
}

// UpdateNow 는 업데이트 안내의 [지금].
func (a *App) UpdateNow() {
	a.au.mu.Lock()
	defer a.au.mu.Unlock()
	if a.au.cdCancel != nil {
		a.au.cdNow = true
		a.au.cdCancel()
	}
}

// DeferUpdate 는 업데이트 안내의 [나중에]: 다음 휴식이나 다음 실행 전까지 다시 묻지 않는다.
func (a *App) DeferUpdate() {
	a.au.mu.Lock()
	defer a.au.mu.Unlock()
	a.au.deferred = true
	if a.au.cdCancel != nil {
		a.au.cdCancel()
	}
}

// runApply 는 r 을 한 번만 설치한다. 이미 설치 중이면 그 결과를 기다린다.
// allowed 가 있으면 "설치 중" 표시를 켠 뒤 다시 확인한다: 그 사이 휴식이 끝나 사이클이
// 시작됐으면 설치하지 않는다 (반복은 rep.mu 를 쥔 채 updateHold 를 보므로 둘 중 하나만 이긴다).
func (a *App) runApply(r release, allowed func() bool) error {
	au := &a.au
	au.mu.Lock()
	if au.exiting {
		au.mu.Unlock()
		return nil
	}
	if au.applying {
		done := au.done
		au.mu.Unlock()
		<-done
		au.mu.Lock()
		defer au.mu.Unlock()
		return au.applyErr
	}
	au.applying, au.done, au.applyErr = true, make(chan struct{}), nil
	au.mu.Unlock()

	if allowed != nil && !allowed() {
		_ = a.finishApply(r, errUpdateNotNow)
		return errUpdateNotNow
	}
	a.emitRepeat()
	a.log.add("", "업데이트 설치 시작: "+r.Version)
	var err error
	if au.apply != nil {
		err = au.apply(r)
	} else {
		err = a.applyUpdate(r, allowed)
	}
	if first := a.finishApply(r, err); err != nil && first {
		// once per version (an alert each); later tries every updateRetryAfter stay quiet
		a.log.fail("", "업데이트 실패: "+r.Version+" · "+a.redact(err.Error()))
	}
	return err
}

// finishApply ends one try. first = this version had not failed before.
func (a *App) finishApply(r release, err error) (first bool) {
	au := &a.au
	au.mu.Lock()
	au.applyErr = err
	if err == nil {
		au.exiting = true // 새 버전이 켜지는 중: 계속 updating
	} else {
		au.applying = false
		if !errors.Is(err, errUpdateNotNow) {
			if au.failed == nil {
				au.failed = map[string]time.Time{}
			}
			_, before := au.failed[r.Version]
			first = !before
			au.failed[r.Version] = a.auNow()
		}
	}
	close(au.done)
	au.mu.Unlock()
	a.emitRepeat()
	return first
}

// requestUpdate 는 원격 "update" 명령.
//   - 새 버전 없음: "이미 최신 버전"
//   - 사이클이 도는 중: 기억만 하고 "업데이트 대기 중 <버전> (휴식 때 설치)"
//   - 휴식 중이거나 아무것도 안 돎: "업데이트 설치 중 <버전>" 으로 답한 뒤 설치.
//     설치는 ack 가 쌓인 다음(execCommand 의 after)에 시작하고, 끝나기 전 마지막
//     하트비트가 그 ack 를 싣고 간다.
func (a *App) requestUpdate() (string, error) {
	if a.cmd.hooks.update != nil {
		return a.cmd.hooks.update()
	}
	if !semver.MatchString(version) {
		return "", errors.New("개발 빌드는 업데이트하지 않습니다")
	}
	ctx, cancel := context.WithTimeout(a.bgCtx(), 15*time.Second)
	r, err := a.fetchLatest(ctx)
	cancel()
	if err != nil {
		return "", fmt.Errorf("업데이트 확인 실패: %w", err)
	}
	if !newerVersion(version, r.Version) {
		a.pendingUpdate.Store(nil)
		return "이미 최신 버전", nil
	}
	a.pendingUpdate.Store(&r)
	if a.updatingNow() {
		return "업데이트 설치 중 " + r.Version, nil
	}
	if !a.updateAllowed() {
		a.emitRepeat()
		return "업데이트 대기 중 " + r.Version + " (휴식 때 설치)", nil
	}
	a.cmd.after = func() { _ = a.runApply(r, a.updateAllowed) }
	return "업데이트 설치 중 " + r.Version, nil
}

// relaunchArgs 는 새 병무청에 넘길 인자: 지금 켜진 인자 그대로 (--minimized 유지) +
// --relaunch (예전 프로세스가 끝날 때까지 단일 실행 잠금을 기다리라는 뜻, instance.go).
func relaunchArgs(args []string) []string {
	out := []string{}
	for _, a := range args[min(1, len(args)):] {
		if a != relaunchFlag {
			out = append(out, a)
		}
	}
	return append(out, relaunchFlag)
}

func (a *App) exePath() (string, error) {
	if a.au.exe != nil {
		return a.au.exe()
	}
	exe, err := os.Executable()
	if err != nil {
		return "", err
	}
	return filepath.EvalSymlinks(exe)
}

func (a *App) startExe(path string, args []string) error {
	if a.au.start != nil {
		return a.au.start(path, args)
	}
	// 지금 프로세스가 관리자 권한이라 새 병무청도 권한 확인 창 없이 같은 권한으로 뜬다.
	cmd := exec.Command(path, args...)
	cmd.Dir = filepath.Dir(path)
	if err := cmd.Start(); err != nil {
		return err
	}
	return cmd.Process.Release()
}

// flushFinal 은 끝나기 전 마지막 하트비트 (phase updating, 쌓인 ack). 몇 초만 기다린다.
func (a *App) flushFinal() {
	if a.au.flush != nil {
		a.au.flush()
		return
	}
	if a.link == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), updateFlushTimeout)
	defer cancel()
	_ = a.heartbeatOnce(ctx)
}

func (a *App) quitApp() {
	if a.au.quit != nil {
		a.au.quit()
		return
	}
	if a.ctx != nil {
		runtime.Quit(a.ctx)
	}
}
