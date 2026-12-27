package main

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"time"
)

func (a *App) tetherOn() bool {
	return a.store != nil && a.store.tether()
}

func (a *App) TetherMode() bool {
	return a.tetherOn()
}

func (a *App) SetTetherMode(on bool) error {
	if a.busyLink() {
		return a.log.failed("", "연결 방식 저장", errors.New("작업이 끝난 뒤에 연결 방식을 바꿔 주세요"))
	}
	if err := a.store.setTether(on); err != nil {
		return a.log.failed("", "연결 방식 저장", err)
	}
	if on {
		a.log.add("", "연결 방식: 테더링")
		return nil
	}
	if err := a.restoreTetherProxies(); err != nil {
		a.log.fail("", "원래 프록시 복원 실패: "+err.Error())
	}
	if a.tether != nil {
		a.tether.shutdown()
	}
	a.log.add("", "연결 방식: 프록시")
	return nil
}

func (a *App) TetherPhones() []TetherPhone {
	if a.tether == nil {
		return []TetherPhone{}
	}
	if snap := a.tether.snapshot(); len(snap) > 0 {
		return snap
	}
	ctx := a.ctx
	if ctx == nil {
		ctx = context.Background()
	}
	devs, err := a.tether.devices(ctx)
	if err != nil {
		return []TetherPhone{}
	}
	devs = realPhones(devs)
	out := make([]TetherPhone, 0, len(devs))
	for _, d := range devs {
		out = append(out, TetherPhone{Serial: d.Serial, Model: d.Model, Status: "연결됨"})
	}
	return out
}

func (a *App) busyLink() bool {
	a.warm.mu.Lock()
	warm := a.warm.busy
	a.warm.mu.Unlock()
	if warm {
		return true
	}
	if a.ab == nil || a.ctx == nil {
		return false
	}
	listed, err := a.ab.ActiveProfiles(a.ctx)
	if err == nil {
		for _, p := range listed {
			if p.Running {
				return true
			}
		}
	}
	return a.anyLdRunning()
}

func (a *App) prepareTether(ctx context.Context) error {
	if a.tether == nil {
		a.tether = newTetherHub(filepath.Join(appDir(), "tether-orig.json"))
	}
	if findAdb() == "" && a.tether.list == nil {
		return errors.New("adb가 없습니다. Android platform-tools를 설치해 주세요")
	}
	a.tether.setWorkMode(a.workMode())
	return a.tether.ensure(ctx)
}

func (a *App) workMode() string {
	if a.store == nil {
		return "mix"
	}
	return a.store.workMode()
}

func (a *App) WorkMode() string {
	return a.workMode()
}

func (a *App) SetWorkMode(mode string) error {
	if a.busyLink() {
		return a.log.failed("", "작업 방식 저장", errors.New("작업이 끝난 뒤에 작업 방식을 바꿔 주세요"))
	}
	mode = normWorkMode(mode)
	if err := a.store.setWorkMode(mode); err != nil {
		return a.log.failed("", "작업 방식 저장", err)
	}
	if a.tether != nil {
		a.tether.setWorkMode(mode)
	}
	a.log.add("", "작업 방식: "+workModeLabel(mode))
	return nil
}

func workModeLabel(mode string) string {
	switch normWorkMode(mode) {
	case "antibrow":
		return "Antibrow만"
	case "ld":
		return "LD만"
	default:
		return "섞어서"
	}
}

func (a *App) bindTether(ctx context.Context, profile string) error {
	phone, err := a.tether.claim(profile)
	if err != nil {
		return err
	}
	if _, saved := a.tether.originals()[profile]; !saved {
		url, _ := a.ab.proxyURL(ctx, profile)
		a.tether.rememberOrig(profile, url)
	}
	if err := a.ab.SetProxy(ctx, profile, phone.ProxyURL); err != nil {
		_ = a.tether.release(ctx, profile)
		return err
	}
	if check, err := a.ab.CheckProxy(ctx, phone.ProxyURL); err == nil {
		a.ab.noteCheck(profile, check)
	}
	a.log.add(profile, fmt.Sprintf("테더링 배정: %s · %s", phone.Serial, phone.IP))
	return nil
}

func (a *App) releaseTether(profile string) {
	if a.tether == nil || !a.tetherOn() {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Minute)
	defer cancel()
	if err := a.tether.release(ctx, profile); err != nil {
		a.log.fail(profile, "테더링 IP 교체 실패: "+err.Error())
		return
	}
	if p := a.tether.phoneOf(profile); p != nil {
		return
	}
}

func (a *App) waitTether(ctx context.Context, profile string) error {
	for {
		if err := a.bindTether(ctx, profile); err == nil {
			return nil
		} else if a.tether.readyCount() == 0 || a.tether.antiCount() == 0 {
			return err
		}
		if sleep(ctx, 500*time.Millisecond) != nil {
			return ctx.Err()
		}
	}
}

func (a *App) restoreTetherProxies() error {
	if a.tether == nil || a.ab == nil {
		return nil
	}
	ctx := a.ctx
	if ctx == nil {
		ctx = context.Background()
	}
	var first error
	for name, url := range a.tether.originals() {
		if err := a.ab.SetProxy(ctx, name, url); err != nil && first == nil {
			first = err
		}
	}
	a.tether.clearOrig()
	return first
}

func (a *App) reapTether(listed []Profile) {
	if !a.tetherOn() || a.tether == nil {
		return
	}
	running := map[string]bool{}
	for _, p := range listed {
		if p.Running {
			running[p.Name] = true
		}
	}
	a.warm.mu.Lock()
	active := map[string]struct{}{}
	for n := range a.warm.active {
		active[n] = struct{}{}
	}
	a.warm.mu.Unlock()
	for _, name := range a.tether.assignedProfiles() {
		if running[name] {
			continue
		}
		if _, ok := active[name]; ok {
			continue
		}
		go a.releaseTether(name)
	}
}

func (a *App) paintTether(listed []Profile) {
	if !a.tetherOn() {
		for i := range listed {
			listed[i].LinkMode = "proxy"
		}
		return
	}
	for i := range listed {
		listed[i].LinkMode = "tether"
		if a.tether == nil {
			continue
		}
		if p := a.tether.phoneOf(listed[i].Name); p != nil && p.IP != "" {
			listed[i].Check = &ProxyCheck{OK: true, IP: p.IP, Host: p.Serial}
			listed[i].Proxy = p.Serial
		}
	}
}
