package main

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"sync"

	"github.com/wailsapp/wails/v2/pkg/runtime"
)

// App struct
type App struct {
	ctx   context.Context
	ab    *antibrowClient
	store *store
	usage usageMeter
	setup *setup
	log   *activity

	listMu sync.Mutex

	batchMu     sync.Mutex
	cancelBatch context.CancelFunc
}

// NewApp creates a new App application struct
func NewApp() *App {
	root := filepath.Dir(statePath())
	a := &App{
		store: openStore(statePath()),
		setup: newSetup(root),
		log:   openActivity(filepath.Join(root, "activity.log")),
	}
	a.ab = newAntibrowClient(root, loadAPIKey)
	a.ab.note = a.log.add
	return a
}

func (a *App) startup(ctx context.Context) {
	a.ctx = ctx
	a.log.sink = func(e LogEntry) { runtime.EventsEmit(ctx, "activity", e) }
}

func (a *App) shutdown(ctx context.Context) {
	a.ab.Close()
}

// Profiles returns running profiles, then remembered / disk ones
func (a *App) Profiles() ([]Profile, error) {
	a.listMu.Lock()
	defer a.listMu.Unlock()
	listed, err := a.ab.ActiveProfiles(a.ctx)
	if err != nil {
		return nil, err
	}
	var on []Profile
	for _, p := range listed {
		if p.Running {
			on = append(on, p)
		}
	}
	a.log.observe(on)
	return a.store.merge(listed), nil
}

func (a *App) StartProfile(uuid string) error {
	return a.ab.Start(a.ctx, uuid, a.store.headless())
}

func (a *App) StartAll(uuids []string) ([]StartFailure, error) {
	a.batchMu.Lock()
	if a.cancelBatch != nil {
		a.batchMu.Unlock()
		return nil, errors.New("이미 전체 시작 중입니다")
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
	failed := a.ab.StartAll(ctx, uuids, a.store.headless(), func(p StartProgress) {
		if p.Wait > 0 && !waiting {
			a.log.add("", fmt.Sprintf("동시 실행 한도, %d초 기다림 (%d/%d)", p.Wait, p.Done, p.Total))
		}
		waiting = p.Wait > 0
		runtime.EventsEmit(a.ctx, "start:progress", p)
	}, sleep)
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

func (a *App) Activity() []LogEntry {
	return a.log.entries()
}

func (a *App) StopProfile(uuid string) error {
	return a.ab.Stop(a.ctx, uuid)
}

func (a *App) Screenshot(uuid string) (string, error) {
	return a.ab.Screenshot(a.ctx, uuid)
}

func (a *App) Headless() bool {
	return a.store.headless()
}

func (a *App) SetHeadless(v bool) error {
	return a.store.setHeadless(v)
}

// AddProfile remembers a new profile name so it can be started.
func (a *App) AddProfile(name string) error {
	name = strings.TrimSpace(name)
	if name == "" {
		return errors.New("이름을 입력해 주세요")
	}
	return a.store.add(name)
}

// ApiKeyMasked returns a masked key for the settings UI.
func (a *App) ApiKeyMasked() string {
	return maskKey(loadAPIKey())
}

// SetApiKey stores the key in AppData (not in the binary).
func (a *App) SetApiKey(key string) error {
	return saveAPIKey(key)
}

func (a *App) CheckSetup() []Dependency {
	return a.setup.check(a.ctx)
}

func (a *App) Install(id string) error {
	return a.setup.install(a.ctx, id, func(line string) {
		runtime.EventsEmit(a.ctx, "setup:log", line)
	})
}

func (a *App) LogError(message string) {
	a.setup.logError(message)
}

func (a *App) SystemUsage() Usage {
	return a.usage.read()
}
