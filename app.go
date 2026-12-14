package main

import "context"

// App struct
type App struct {
	ctx   context.Context
	octo  *octoClient
	store *store
	usage usageMeter
}

// NewApp creates a new App application struct
func NewApp() *App {
	return &App{
		octo:  newOctoClient(octoLocalURL, octoPublicURL, loadToken(envDirs()...)),
		store: openStore(statePath()),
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

// SystemUsage returns the CPU and memory load of this computer
func (a *App) SystemUsage() Usage {
	return a.usage.read()
}
