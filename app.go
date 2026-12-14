package main

import (
	"context"
	"path/filepath"

	"github.com/wailsapp/wails/v2/pkg/runtime"
)

// App struct
type App struct {
	ctx   context.Context
	octo  *octoClient
	store *store
	usage usageMeter
	setup *setup
}

// NewApp creates a new App application struct
func NewApp() *App {
	return &App{
		octo:  newOctoClient(octoLocalURL, octoPublicURL, loadToken(envDirs()...)),
		store: openStore(statePath()),
		setup: newSetup(filepath.Dir(statePath())),
	}
}

// startup is called when the app starts. The context is saved
// so we can call the runtime methods
func (a *App) startup(ctx context.Context) {
	a.ctx = ctx
}

// Profiles returns the running profiles, then the remembered stopped ones
func (a *App) Profiles() ([]Profile, error) {
	running, err := a.octo.ActiveProfiles(a.ctx)
	if err != nil {
		return nil, err
	}
	return a.store.merge(running), nil
}

// StartProfile starts a profile in the chosen start mode
func (a *App) StartProfile(uuid string) error {
	return a.octo.Start(a.ctx, uuid, a.store.headless())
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
