package main

import (
	"errors"
	"os"
	"path/filepath"
)

// UpdateInfo 는 스플래시가 켜질 때 받는 업데이트 확인 결과.
type UpdateInfo struct {
	Current   string `json:"current"`
	Latest    string `json:"latest"`
	Available bool   `json:"available"`
}

// Version 은 이 빌드의 버전 (wails dev 는 dev).
func (a *App) Version() string { return version }

// CheckUpdate 는 서버에 더 새 버전이 있는지 본다. 서버에 닿지 않으면 업데이트 없이 그냥 켠다.
// 켤 때 한 번 확인한 결과(bootCheck)를 돌려준다: 반복 이어가기도 같은 결과로 순서를 정한다.
func (a *App) CheckUpdate() UpdateInfo {
	return a.bootCheck(a.bgCtx())
}

// ApplyUpdate 는 CheckUpdate 가 찾은 버전을 받아 exe 를 바꾸고 새 버전을 띄운 뒤 이 창을 닫는다.
// 진행률은 "update:progress" 이벤트(0~100)로 보낸다. 실패하면 지금 버전으로 계속 쓴다.
// 켤 때는 bootThenResume 가 이미 설치를 시작했을 수 있다: 그러면 그 결과를 기다린다.
func (a *App) ApplyUpdate() error {
	r := a.pendingUpdate.Load()
	if r == nil {
		return errors.New("받을 업데이트가 없습니다")
	}
	// boot already tried this version and failed (it then resumed the repeat):
	// do not try again from the splash — a success would end a cycle it started.
	a.au.mu.Lock()
	_, failed := a.au.failed[r.Version]
	err := a.au.applyErr
	a.au.mu.Unlock()
	if failed && err != nil {
		return err
	}
	return a.runApply(*r, a.updateAllowed)
}

// applyUpdate 는 받기 → sha256 확인 → (allowed 다시 확인) → 실행 중인 exe 를 .old.exe 로 →
// 새 exe 를 제자리에 → 마지막 하트비트(updating, 쌓인 ack) → 같은 인자로 새 병무청 → 이 창 닫기.
// 받는 동안(최대 몇 분) 무언가 켜졌으면 받은 파일을 지우고 errUpdateNotNow: 재시작이 그것을
// 닫아 버리지 않게 한다. 반복은 붙잡혀 있던 휴식을 이어간다.
func (a *App) applyUpdate(r release, allowed func() bool) error {
	exe, err := a.exePath()
	if err != nil {
		return err
	}
	fresh := exeSibling(exe, ".new.exe")
	last := -1
	err = a.upd.download(a.bgCtx(), r, fresh, func(p int) {
		if p != last {
			last = p
			a.emitEvent("update:progress", p)
		}
	})
	if err != nil {
		return err
	}
	if allowed != nil && !allowed() {
		os.Remove(fresh)
		return errUpdateNotNow
	}
	if err := swapExe(exe, fresh); err != nil {
		os.Remove(fresh)
		return err
	}
	a.flushFinal()
	args := os.Args
	if a.au.args != nil {
		args = a.au.args()
	}
	if err := a.startExe(exe, relaunchArgs(args)); err != nil {
		return err // 새 exe 는 이미 제자리에 있다. 다음에 켜면 새 버전이다.
	}
	a.quitting.Store(true)
	a.quitApp()
	return nil
}

// cleanUpdate 는 지난 업데이트가 남긴 .old.exe 등을 지운다.
func cleanUpdate() {
	if !semver.MatchString(version) {
		return
	}
	exe, err := os.Executable()
	if err != nil {
		return
	}
	if exe, err = filepath.EvalSymlinks(exe); err == nil {
		removeLeftovers(exe)
	}
}
