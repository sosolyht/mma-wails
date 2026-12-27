package main

import (
	"context"
	"errors"
	"fmt"
	"math/rand"
	"strings"
	"time"
)

func (a *App) isLd(name string) bool {
	if a == nil || a.lds == nil {
		return false
	}
	_, ok := a.lds.get(name)
	return ok
}

func (a *App) takenNames(ctx context.Context) []string {
	var names []string
	if a.ab != nil && ctx != nil {
		if listed, err := a.ab.ActiveProfiles(ctx); err == nil {
			for _, p := range listed {
				names = append(names, p.Name)
			}
		}
	}
	for _, p := range a.lds.all() {
		names = append(names, p.Name)
	}
	return names
}

func (a *App) ldListed() []Profile {
	running := map[int]bool{}
	if a.ctx != nil {
		if list, err := listLdInstances(a.ctx); err == nil {
			for _, inst := range list {
				running[inst.Index] = inst.Running
			}
		}
	}
	var out []Profile
	for _, p := range a.lds.all() {
		out = append(out, p.asProfile(running[p.Index]))
	}
	return out
}

func mergeProfiles(anti, ld []Profile) []Profile {
	var on, off []Profile
	for _, p := range append(append([]Profile{}, anti...), ld...) {
		if p.Running {
			on = append(on, p)
		} else {
			off = append(off, p)
		}
	}
	return append(on, off...)
}

func (a *App) draftLd() Draft {
	fp := newFingerprint(rand.New(rand.NewSource(time.Now().UnixNano())))
	a.ldMu.Lock()
	a.ldDraft = &fp
	a.ldMu.Unlock()
	id := identityFromLd(fp)
	return Draft{Identity: id, Persona: map[string]any{
		"manufacturer": fp.Manufacturer, "model": fp.Model, "imei": fp.IMEI,
		"androidId": fp.AndroidID, "mac": fp.MAC,
	}}
}

func (a *App) takeLdDraft() ldFingerprint {
	a.ldMu.Lock()
	defer a.ldMu.Unlock()
	if a.ldDraft != nil {
		fp := *a.ldDraft
		a.ldDraft = nil
		return fp
	}
	return newFingerprint(rand.New(rand.NewSource(time.Now().UnixNano())))
}

func (a *App) createLd(form ProfileForm) error {
	if findLdConsole() == "" {
		return errors.New("LDPlayer가 없습니다")
	}
	fp := a.takeLdDraft()
	p, err := planLdProfile(form.Name, form.Group, form.Note, a.takenNames(a.ctx), fp, 0)
	if err != nil {
		return err
	}
	ctx := a.ctx
	if ctx == nil {
		ctx = context.Background()
	}
	inst, err := addLdNamed(ctx, p.Name)
	if err != nil {
		return err
	}
	p.Index = inst.Index
	if err := applyLdFingerprint(ctx, inst.Index, fp); err != nil {
		removeLdNamed(ctx, inst)
		return err
	}
	if err := a.lds.put(p); err != nil {
		removeLdNamed(ctx, inst)
		return err
	}
	a.log.add(p.Name, "LD 프로필 생성 · "+fp.Model)
	return nil
}

func (a *App) ldDetail(name string) (ProfileDetail, error) {
	p, ok := a.lds.get(name)
	if !ok {
		return ProfileDetail{}, errors.New("LD 프로필이 없습니다")
	}
	id := identityFromLd(fingerprintOf(p))
	running := false
	if inst, err := findLdNamed(a.ctx, name, p.Index); err == nil {
		running = inst.Running
	}
	return ProfileDetail{Name: p.Name, Running: running, Group: p.Group, Note: p.Note, Identity: &id}, nil
}

func (a *App) updateLd(name string, form ProfileForm) error {
	p, ok := a.lds.get(name)
	if !ok {
		return errors.New("LD 프로필이 없습니다")
	}
	if inst, err := findLdNamed(a.ctx, name, p.Index); err == nil && inst.Running {
		return errors.New("켜져 있는 프로필은 바꿀 수 없습니다")
	}
	if strings.TrimSpace(form.Name) != "" && strings.TrimSpace(form.Name) != name {
		return errors.New("LD 프로필 이름은 바꿀 수 없습니다")
	}
	p.Group = strings.TrimSpace(form.Group)
	p.Note = strings.TrimSpace(form.Note)
	return a.lds.put(p)
}

func (a *App) RerollLdProfile(name string) (Identity, error) {
	p, ok := a.lds.get(name)
	if !ok {
		return Identity{}, errors.New("LD 프로필이 없습니다")
	}
	inst, err := findLdNamed(a.ctx, name, p.Index)
	if err != nil {
		return Identity{}, err
	}
	if inst.Running {
		return Identity{}, errors.New("꺼진 LD 프로필만 다시 뽑을 수 있습니다")
	}
	fp := newFingerprint(rand.New(rand.NewSource(time.Now().UnixNano())))
	if err := applyLdFingerprint(a.ctx, inst.Index, fp); err != nil {
		return Identity{}, err
	}
	if err := a.lds.setFingerprint(name, fp); err != nil {
		return Identity{}, err
	}
	return identityFromLd(fp), nil
}

func (a *App) startLd(name string) error {
	if !a.tetherOn() {
		return errors.New("프록시 모드에서는 LD를 시작할 수 없습니다")
	}
	if a.workMode() == "antibrow" {
		return errors.New("작업 방식이 Antibrow만입니다")
	}
	p, ok := a.lds.get(name)
	if !ok {
		return errors.New("LD 프로필이 없습니다")
	}
	if err := a.prepareTether(a.ctx); err != nil {
		return err
	}
	inst, err := findLdNamed(a.ctx, name, p.Index)
	if err != nil {
		return err
	}
	fp := fingerprintOf(p)
	var phone *tetherPhone
	var serial string
	if a.tether != nil && len(a.tether.ldReady()) > 0 {
		phone, err = a.waitLdPhone(a.ctx, name)
		if err != nil {
			return err
		}
		serial, err = prepareLd(a.ctx, inst, phone, fp)
	} else {
		serial, err = prepareLdNAT(a.ctx, inst, fp)
	}
	if err != nil {
		if phone != nil {
			a.releaseTether(name)
		}
		quitLd(a.ctx, inst.Index)
		return err
	}
	_ = serial
	a.log.add(name, "LD 시작 · "+fp.Model)
	return nil
}

func (a *App) claimLdPhone(name string) *tetherPhone {
	if a.tether == nil {
		return nil
	}
	for _, p := range a.tether.ldReady() {
		if held := a.tether.holdLD(p.Serial, name); held != nil {
			return held
		}
	}
	return nil
}

func (a *App) stopLd(name string) error {
	p, ok := a.lds.get(name)
	if !ok {
		return errors.New("LD 프로필이 없습니다")
	}
	if inst, err := findLdNamed(a.ctx, name, p.Index); err == nil {
		quitLd(a.ctx, inst.Index)
		_ = setLdBridge(inst.Index, "", false)
	}
	if a.tetherOn() {
		go a.releaseTether(name)
	}
	return nil
}

func (a *App) deleteLd(name string) error {
	p, ok := a.lds.get(name)
	if !ok {
		return errors.New("LD 프로필이 없습니다")
	}
	ctx := a.ctx
	if ctx == nil {
		ctx = context.Background()
	}
	if inst, err := findLdNamed(ctx, name, p.Index); err == nil {
		if inst.Running {
			return errors.New("꺼진 프로필만 삭제할 수 있습니다")
		}
		removeLdNamed(ctx, inst)
	}
	if err := a.lds.remove(name); err != nil {
		return err
	}
	a.log.add(name, "LD 프로필 삭제")
	return nil
}

func (a *App) anyLdRunning() bool {
	if a.ctx == nil {
		return false
	}
	list, err := listLdInstances(a.ctx)
	if err != nil {
		return false
	}
	running := map[int]bool{}
	for _, inst := range list {
		running[inst.Index] = inst.Running
	}
	for _, p := range a.lds.all() {
		if running[p.Index] {
			return true
		}
	}
	return false
}

func (a *App) stopAllLd() {
	ctx := context.Background()
	if a.ctx != nil {
		ctx = context.WithoutCancel(a.ctx)
	}
	for _, p := range a.lds.all() {
		if inst, err := findLdNamed(ctx, p.Name, p.Index); err == nil && inst.Running {
			quitLd(ctx, inst.Index)
			_ = setLdBridge(inst.Index, "", false)
		}
	}
}

func (a *App) quickCreateLd(plan QuickPlan, done, total int, progress func(QuickProgress)) (QuickResult, error) {
	out := QuickResult{Names: []string{}}
	if plan.LD == 0 {
		return out, nil
	}
	if findLdConsole() == "" {
		return out, errors.New("LDPlayer가 없습니다")
	}
	for i := 0; i < plan.LD; i++ {
		if a.quickStop.Load() {
			out.Error = "중지했습니다"
			return out, nil
		}
		name := quickName(append(a.ldListed(), profilesFromNames(a.takenNames(a.ctx))...), "ld")
		form := ProfileForm{Name: name, Group: plan.Region, Fingerprint: Fingerprint{Device: "ld"}}
		a.ldMu.Lock()
		a.ldDraft = nil
		a.ldMu.Unlock()
		if err := a.createLd(form); err != nil {
			out.Error = err.Error()
			return out, err
		}
		out.Names = append(out.Names, name)
		if progress != nil {
			progress(QuickProgress{Done: done + i + 1, Total: total})
		}
	}
	return out, nil
}

func profilesFromNames(names []string) []Profile {
	out := make([]Profile, 0, len(names))
	for _, n := range names {
		out = append(out, Profile{Name: n})
	}
	return out
}

func (a *App) waitLdPhone(ctx context.Context, name string) (*tetherPhone, error) {
	for {
		if p := a.claimLdPhone(name); p != nil {
			return p, nil
		}
		if a.tether == nil || len(a.tether.ldReady()) == 0 {
			return nil, errors.New("쓸 수 있는 LD 폰이 없습니다")
		}
		if sleep(ctx, 500*time.Millisecond) != nil {
			return nil, ctx.Err()
		}
	}
}

func ldWarmName(p ldProfile) string {
	return p.Name
}

func (a *App) noteLdWarm(name, msg string) {
	a.log.add(name, msg)
}

func ldPrepFail(name string, err error) string {
	return fmt.Sprintf("%s LD 준비 실패: %s", name, err.Error())
}
