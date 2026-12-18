package main

import (
	"github.com/wailsapp/wails/v2/pkg/runtime"
)

func (a *App) Activity() []LogEntry {
	return a.log.entries()
}

func (a *App) Headless() bool {
	return a.store.headless()
}

func (a *App) SetHeadless(v bool) error {
	return a.log.failed("", "시작 방식 저장", a.store.setHeadless(v))
}

func (a *App) ApiKeyMasked() string {
	return maskKey(loadAPIKey())
}

func (a *App) SetApiKey(key string) error {
	if err := saveAPIKey(key); err != nil { // 서버에 못 닿을 때를 위한 이 PC 사본
		return a.log.failed("", "API 키 저장", err)
	}
	return a.log.failed("", "API 키 저장", a.pushSecret("antibrow", key))
}

func (a *App) CheckSetup() []Dependency {
	return a.setup.check(a.ctx)
}

func (a *App) Install(id string) error {
	return a.log.failed("", id+" 설치", a.setup.install(a.ctx, id, func(line string) {
		runtime.EventsEmit(a.ctx, "setup:log", line)
	}))
}

func (a *App) LogError(message string) {
	a.setup.logError(message)
	a.log.fail("", "화면 오류: "+message)
}

func (a *App) SystemUsage() Usage {
	return a.usage.read()
}

// GetAutostart 는 Windows 로그온 때 자동 실행(최소화) 설정이다. 기본 켜짐.
func (a *App) GetAutostart() bool {
	return a.store.autostartOn()
}

// SetAutostart 는 설정을 먼저 저장하고, 작업 스케줄러의 MmaApp 작업을 만들거나 지운다.
// 지우다 실패해도 설정은 꺼진 채로 남는다 (오류만 돌려준다).
func (a *App) SetAutostart(on bool) error {
	if err := a.store.setAutostart(on); err != nil {
		return a.log.failed("", "자동 실행 설정", err)
	}
	return a.log.failed("", "자동 실행 설정", a.auto.set(on))
}
