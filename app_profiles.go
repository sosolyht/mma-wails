package main

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"strings"

	"github.com/wailsapp/wails/v2/pkg/runtime"
)

// Profiles는 프로필 목록을 돌려준다. 켜진 것이 먼저 온다.
func (a *App) Profiles() ([]Profile, error) {
	a.listMu.Lock()
	defer a.listMu.Unlock()
	listed, err := a.ab.ActiveProfiles(a.ctx)
	ld := a.ldListed()
	if err != nil {
		if err.Error() != a.listErr {
			a.listErr = err.Error()
			_ = a.log.failed("", "Antibrow 연결", err)
		}
		if len(ld) == 0 {
			return nil, err
		}
		listed = nil
	} else if a.listErr != "" {
		a.listErr = ""
		a.log.add("", "Antibrow 다시 연결됨")
	}
	listed = mergeProfiles(listed, ld)
	var on []Profile
	for _, p := range listed {
		if p.Running {
			on = append(on, p)
		}
	}
	a.log.observe(on)
	for _, p := range listed {
		a.names.Store(p.UUID, p.Name)
	}
	a.paintTether(listed)
	go a.reapTether(listed)
	return listed, nil
}

// 업데이트를 받거나 바꾸는 중에는 새 브라우저를 켜지 않는다: 곧 재시작이 닫아 버린다.
func (a *App) StartProfile(uuid string) error {
	if a.updatingNow() {
		return errUpdating
	}
	if a.isLd(uuid) {
		return a.log.failed(uuid, "시작", a.startLd(uuid))
	}
	if a.tetherOn() && a.workMode() == "ld" {
		return a.log.failed(uuid, "시작", errors.New("작업 방식이 LD만입니다"))
	}
	if a.tetherOn() {
		if err := a.prepareTether(a.ctx); err != nil {
			return a.log.failed(uuid, "시작", err)
		}
		if err := a.waitTether(a.ctx, uuid); err != nil {
			return a.log.failed(uuid, "시작", err)
		}
	}
	if err := a.ab.Start(a.ctx, uuid, a.store.headless()); err != nil {
		if a.tetherOn() {
			a.releaseTether(uuid)
		}
		return err
	}
	return nil
}

func (a *App) StartAll(uuids []string) ([]StartFailure, error) {
	if a.updatingNow() {
		return nil, errUpdating
	}
	a.batchMu.Lock()
	if a.cancelBatch != nil {
		a.batchMu.Unlock()
		return nil, a.log.failed("", "전체 시작", errors.New("이미 전체 시작 중입니다"))
	}
	ctx, cancel := context.WithCancel(a.ctx)
	a.cancelBatch = cancel
	a.batchMu.Unlock()
	defer func() {
		a.batchMu.Lock()
		a.cancelBatch = nil
		a.batchMu.Unlock()
		cancel()
	}()

	a.log.add("", fmt.Sprintf("전체 시작 %d개", len(uuids)))
	waiting := false
	parallel, err := a.warmLimit()
	if err != nil {
		return nil, err
	}
	var anti []string
	var failed []StartFailure
	for _, id := range uuids {
		if a.isLd(id) {
			if err := a.StartProfile(id); err != nil {
				failed = append(failed, StartFailure{UUID: id, Message: err.Error()})
			}
			continue
		}
		anti = append(anti, id)
	}
	uuids = anti
	if a.tetherOn() {
		if err := a.prepareTether(ctx); err != nil {
			return nil, a.log.failed("", "전체 시작", err)
		}
		if n := a.tether.readyCount(); n < parallel {
			parallel = n
		}
		prev := a.ab.startFn
		a.ab.startFn = func(ctx context.Context, name string, headless bool) error {
			if err := a.waitTether(ctx, name); err != nil {
				return err
			}
			startCtx, cancel := context.WithTimeout(ctx, startTimeout)
			defer cancel()
			_, err := a.ab.call(startCtx, "start", map[string]any{"profile": name, "headless": headless, "key": a.ab.key()})
			if err != nil {
				a.releaseTether(name)
			}
			return err
		}
		defer func() { a.ab.startFn = prev }()
	}
	failed = append(failed, a.ab.StartAll(ctx, uuids, a.store.headless(), parallel, func(p StartProgress) {
		if p.Wait > 0 && !waiting {
			a.log.add("", fmt.Sprintf("동시 실행 한도, %d초 기다림 (%d/%d)", p.Wait, p.Done, p.Total))
		}
		waiting = p.Wait > 0
		runtime.EventsEmit(a.ctx, "start:progress", p)
	}, sleep)...)
	if ctx.Err() != nil {
		a.log.add("", "전체 시작 중지")
	} else {
		a.log.add("", fmt.Sprintf("전체 시작 끝, 실패 %d개", len(failed)))
	}
	return failed, nil
}

func (a *App) CancelStartAll() {
	a.batchMu.Lock()
	defer a.batchMu.Unlock()
	if a.cancelBatch != nil {
		a.cancelBatch()
	}
}

func (a *App) StopProfile(uuid string) error {
	if a.isLd(uuid) {
		return a.stopLd(uuid)
	}
	err := a.ab.Stop(a.ctx, uuid)
	if a.tetherOn() {
		go a.releaseTether(uuid)
	}
	return err
}

// Kernels는 고를 수 있는 Chrome 버전 목록이다.
func (a *App) Kernels() (KernelList, error) {
	return a.ab.Kernels(a.ctx)
}

// DraftIdentity는 만들기 폼에 미리 보여 줄 지문이다. 저장하지 않는다.
func (a *App) DraftIdentity(fp Fingerprint) (Draft, error) {
	if fp.Device == "ld" {
		return a.draftLd(), nil
	}
	return a.ab.Draft(a.ctx, fp)
}

func (a *App) CreateProfile(form ProfileForm) error {
	if form.Fingerprint.Device == "ld" {
		if _, err := formParams(form, nil); err != nil {
			return a.log.failed(form.Name, "생성", err)
		}
		return a.log.failed(form.Name, "생성", a.createLd(form))
	}
	params, err := formParams(form, loadProxies(a.proxiesPath()))
	if err != nil {
		return a.log.failed(form.Name, "생성", err)
	}
	params["fingerprint"] = form.Fingerprint
	if form.Persona != nil {
		params["persona"] = form.Persona
	}
	return a.ab.CreateWith(a.ctx, params)
}

// 진행 상황은 "quick:progress" 이벤트로 보낸다.
func (a *App) QuickCreate(plan QuickPlan) (QuickResult, error) {
	if !a.quickBusy.CompareAndSwap(false, true) {
		return QuickResult{}, a.log.failed("", "빠른 생성", errors.New("이미 만드는 중입니다"))
	}
	defer a.quickBusy.Store(false)
	a.quickStop.Store(false)
	if err := plan.check(); err != nil {
		return QuickResult{}, a.log.failed("", "빠른 생성", err)
	}
	total := plan.Windows + plan.Android + plan.LD
	emit := func(p QuickProgress) { runtime.EventsEmit(a.ctx, "quick:progress", p) }
	out := QuickResult{Names: []string{}}
	if plan.Windows+plan.Android > 0 {
		anti := plan
		anti.LD = 0
		out = a.ab.QuickCreate(a.ctx, anti, loadProxies(a.proxiesPath()), a.quickStop.Load, func(p QuickProgress) {
			emit(QuickProgress{Done: p.Done, Total: total})
		})
		if out.Error != "" {
			return out, nil
		}
	}
	ld, err := a.quickCreateLd(plan, len(out.Names), total, emit)
	out.Names = append(out.Names, ld.Names...)
	if err != nil {
		out.Error = err.Error()
		return out, nil
	}
	if ld.Error != "" {
		out.Error = ld.Error
	}
	return out, nil
}

// 만들고 있던 프로필까지는 마치고 멈춘다.
func (a *App) StopQuickCreate() {
	a.quickStop.Store(true)
}

func (a *App) ProfileDetail(name string) (ProfileDetail, error) {
	if a.isLd(name) {
		return a.ldDetail(name)
	}
	return a.ab.Detail(a.ctx, name)
}

// 이름과 Chrome 버전은 정지한 프로필만 바꿀 수 있다. 나머지는 다음 시작부터 적용된다.
func (a *App) UpdateProfile(name string, form ProfileForm) error {
	if a.isLd(name) {
		return a.log.failed(name, "설정 저장", a.updateLd(name, form))
	}
	params, err := formParams(form, loadProxies(a.proxiesPath()))
	if err != nil {
		return a.log.failed(name, "설정 저장", err)
	}
	if form.Kernel != "" {
		params["kernel"] = form.Kernel
	}
	return a.ab.Update(a.ctx, name, params)
}

// 설정은 그대로 복사하고 지문은 새로 만든다.
func (a *App) DuplicateProfile(name, to string) error {
	to = strings.TrimSpace(to)
	if to == "" {
		return errors.New("새 이름을 입력해 주세요")
	}
	if a.isLd(name) {
		p, _ := a.lds.get(name)
		a.ldMu.Lock()
		a.ldDraft = nil
		a.ldMu.Unlock()
		return a.log.failed(name, "복제", a.createLd(ProfileForm{Name: to, Group: p.Group, Note: p.Note, Fingerprint: Fingerprint{Device: "ld"}}))
	}
	return a.ab.Duplicate(a.ctx, name, to)
}

const archiveFilter = "*.fpprofile"

// 저장한 파일 경로를 돌려준다. 취소하면 "".
func (a *App) ExportProfile(name string) (string, error) {
	if a.isLd(name) {
		return "", a.log.failed(name, "내보내기", errors.New("LD 프로필은 내보낼 수 없습니다"))
	}
	path, err := runtime.SaveFileDialog(a.ctx, runtime.SaveDialogOptions{
		Title:           name + " 내보내기",
		DefaultFilename: name + ".fpprofile",
		Filters:         []runtime.FileFilter{{DisplayName: "Antibrow 프로필 (*.fpprofile)", Pattern: archiveFilter}},
	})
	if err != nil || path == "" {
		return "", a.log.failed(name, "내보내기", err)
	}
	if !strings.EqualFold(filepath.Ext(path), ".fpprofile") {
		path += ".fpprofile"
	}
	return path, a.ab.Export(a.ctx, name, path)
}

// 가져온 프로필 이름을 돌려준다. 취소하면 "".
func (a *App) ImportProfile() (string, error) {
	path, err := runtime.OpenFileDialog(a.ctx, runtime.OpenDialogOptions{
		Title:   "프로필 가져오기",
		Filters: []runtime.FileFilter{{DisplayName: "Antibrow 프로필 (*.fpprofile)", Pattern: archiveFilter}},
	})
	if err != nil || path == "" {
		return "", a.log.failed("", "가져오기", err)
	}
	return a.ab.Import(a.ctx, path)
}

func (a *App) PauseProfile(name string) error {
	if a.isLd(name) {
		return errors.New("LD 프로필은 일시정지할 수 없습니다")
	}
	return a.ab.Pause(a.ctx, name)
}

func (a *App) ResumeProfile(name string) error {
	if a.isLd(name) {
		return errors.New("LD 프로필은 일시정지할 수 없습니다")
	}
	return a.ab.Resume(a.ctx, name)
}

func (a *App) DeleteProfile(name string) error {
	if a.isLd(name) {
		return a.log.failed(name, "삭제", a.deleteLd(name))
	}
	return a.ab.Delete(a.ctx, name)
}
