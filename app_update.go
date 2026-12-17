package main

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"time"

	"github.com/wailsapp/wails/v2/pkg/runtime"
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
func (a *App) CheckUpdate() UpdateInfo {
	info := UpdateInfo{Current: version}
	if !semver.MatchString(version) {
		return info
	}
	ctx, cancel := context.WithTimeout(a.ctx, 5*time.Second)
	defer cancel()
	r, err := a.upd.latest(ctx)
	if err != nil {
		a.log.add("", "업데이트 확인 실패: "+err.Error())
		return info
	}
	info.Latest = r.Version
	if newerVersion(version, r.Version) {
		a.pendingUpdate.Store(&r)
		info.Available = true
	}
	return info
}

// ApplyUpdate 는 CheckUpdate 가 찾은 버전을 받아 exe 를 바꾸고 새 버전을 띄운 뒤 이 창을 닫는다.
// 진행률은 "update:progress" 이벤트(0~100)로 보낸다. 실패하면 지금 버전으로 계속 쓴다.
func (a *App) ApplyUpdate() error {
	r := a.pendingUpdate.Load()
	if r == nil {
		return errors.New("받을 업데이트가 없습니다")
	}
	err := a.applyUpdate(*r)
	if err != nil {
		a.log.fail("", "업데이트 실패: "+err.Error())
	}
	return err
}

func (a *App) applyUpdate(r release) error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	if exe, err = filepath.EvalSymlinks(exe); err != nil {
		return err
	}
	fresh := exeSibling(exe, ".new.exe")
	last := -1
	err = a.upd.download(a.ctx, r, fresh, func(p int) {
		if p != last {
			last = p
			runtime.EventsEmit(a.ctx, "update:progress", p)
		}
	})
	if err != nil {
		return err
	}
	if err := swapExe(exe, fresh); err != nil {
		os.Remove(fresh)
		return err
	}
	// 지금 프로세스가 관리자 권한이라 새 병무청도 권한 확인 창 없이 같은 권한으로 뜬다.
	cmd := exec.Command(exe)
	cmd.Dir = filepath.Dir(exe)
	if err := cmd.Start(); err != nil {
		return err // 새 exe 는 이미 제자리에 있다. 다음에 켜면 새 버전이다.
	}
	_ = cmd.Process.Release()
	a.quitting.Store(true)
	runtime.Quit(a.ctx)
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
