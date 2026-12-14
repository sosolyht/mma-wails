package main

import "context"

// App struct
type App struct {
	ctx   context.Context
	octo  *octoClient
	usage usageMeter
}

// NewApp creates a new App application struct
func NewApp() *App {
	return &App{octo: newOctoClient(octoLocalURL, octoPublicURL, loadToken(envDirs()...))}
}

// startup is called when the app starts. The context is saved
// so we can call the runtime methods
func (a *App) startup(ctx context.Context) {
	a.ctx = ctx
}

// ActiveProfiles returns the Octo Browser profiles that are running now
func (a *App) ActiveProfiles() ([]Profile, error) {
	return a.octo.ActiveProfiles(a.ctx)
}

// SystemUsage returns the CPU and memory load of this computer
func (a *App) SystemUsage() Usage {
	return a.usage.read()
}
