package main

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"sync"

	"github.com/wailsapp/wails/v2/pkg/runtime"
)

// App struct
type App struct {
	ctx   context.Context
	octo  *octoClient
	store *store
	usage usageMeter
	setup *setup
	log   *activity

	listMu sync.Mutex // lists are compared in the order they were asked for

	batchMu     sync.Mutex
	cancelBatch context.CancelFunc // set while StartAll runs
}

// NewApp creates a new App application struct
func NewApp() *App {
	a := &App{
		octo:  newOctoClient(octoLocalURL, octoPublicURL, loadToken(envDirs()...)),
		store: openStore(statePath()),
		setup: newSetup(filepath.Dir(statePath())),
		log:   openActivity(filepath.Join(filepath.Dir(statePath()), "activity.log")),
	}
	a.octo.note = a.log.add
	return a
}

// startup is called when the app starts. The context is saved
// so we can call the runtime methods
func (a *App) startup(ctx context.Context) {
	a.ctx = ctx
	a.log.sink = func(e LogEntry) { runtime.EventsEmit(ctx, "activity", e) }
}

// Profiles returns the running profiles, then the remembered stopped ones
func (a *App) Profiles() ([]Profile, error) {
	a.listMu.Lock()
	defer a.listMu.Unlock()
	running, err := a.octo.ActiveProfiles(a.ctx)
	if err != nil {
		return nil, err
	}
	a.log.observe(running)
	return a.store.merge(running), nil
}

// StartProfile starts a profile in the chosen start mode
func (a *App) StartProfile(uuid string) error {
	return a.octo.Start(a.ctx, uuid, a.store.headless())
}

// StartAll starts the profiles in order, sending "start:progress" events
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
	failed := a.octo.StartAll(ctx, uuids, a.store.headless(), func(p StartProgress) {
		if p.Wait > 0 && !waiting {
			a.log.add("", fmt.Sprintf("호출 제한, %d초 기다림 (%d/%d)", p.Wait, p.Done, p.Total))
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

// CancelStartAll stops StartAll before its next profile
func (a *App) CancelStartAll() {
	a.batchMu.Lock()
	defer a.batchMu.Unlock()
	if a.cancelBatch != nil {
		a.cancelBatch()
	}
}

// Activity returns the log lines to show, oldest first
func (a *App) Activity() []LogEntry {
	return a.log.entries()
}

// StopProfile closes a running profile
func (a *App) StopProfile(uuid string) error {
	return a.octo.Stop(a.ctx, uuid)
}

// Screenshot returns what a running profile is showing, as a data URL
func (a *App) Screenshot(uuid string) (string, error) {
	return a.octo.Screenshot(a.ctx, uuid)
}

// Headless reports whether profiles start headless
func (a *App) Headless() bool {
	return a.store.headless()
}

// SetHeadless saves the start mode
func (a *App) SetHeadless(v bool) error {
	return a.store.setHeadless(v)
}

// CheckSetup reports which of the needed programs are installed
func (a *App) CheckSetup() []Dependency {
	return a.setup.check(a.ctx)
}

// Install installs one of them, sending output lines as "setup:log" events
func (a *App) Install(id string) error {
	return a.setup.install(a.ctx, id, func(line string) {
		runtime.EventsEmit(a.ctx, "setup:log", line)
	})
}

// LogError saves an error raised on the screen
func (a *App) LogError(message string) {
	a.setup.logError(message)
}

// SystemUsage returns the CPU and memory load of this computer
func (a *App) SystemUsage() Usage {
	return a.usage.read()
}
