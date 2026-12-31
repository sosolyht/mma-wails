package main

import (
	"context"
	"path/filepath"
	"sync"
	"sync/atomic"

	"github.com/wailsapp/wails/v2/pkg/runtime"
)

// App은 화면(React)에서 부르는 함수를 모아 둔 곳이다.
// 프로필은 app_profiles.go, 프록시는 app_proxies.go, 설정은 app_settings.go에 있다.
type App struct {
	ctx     context.Context
	ab      *antibrowClient
	store   *store
	usage   usageMeter
	setup   *setup
	log     *activity
	regions *regionStore
	places  *placeStore
	sp      *smartProxy
	warm    warmJob
	rep     repeatJob
	tether  *tetherHub

	listMu  sync.Mutex
	listErr string // 마지막 목록 오류. 같은 오류를 반복해서 남기지 않으려고 둔다

	batchMu     sync.Mutex
	cancelBatch context.CancelFunc

	tg           *telegram
	names        sync.Map // uuid -> 프로필 이름 (텔레그램 메시지용)
	tgErr        atomic.Value
	proxyAlerted atomic.Bool // 이번 사이클에 프록시 불통을 이미 알렸다

	quickBusy atomic.Bool
	quickStop atomic.Bool

	upd           updater
	pendingUpdate atomic.Pointer[release]
	au            autoUpdate  // 30초 확인과 사이클 사이 설치 (autoupdate.go)
	quitting      atomic.Bool // 업데이트 후 다시 켤 때는 종료 확인을 묻지 않는다

	link          *serverLink // 서버 연결. 개발 빌드·키 없음이면 nil
	blocked       atomic.Bool // 서버가 이 PC를 차단했다. 새 실행만 막는다
	regionMu      sync.Mutex  // 지역 서버 저장·동기화를 한 번에 하나씩
	regionsSynced atomic.Bool // 이번 실행에서 서버와 한 번 맞췄다
	placeMu       sync.Mutex
	placesSynced  atomic.Bool
	hbFailing     bool         // 하트비트가 연달아 실패 중 (heartbeatLoop 한 고루틴만 만진다)
	cmd           commandState // 서버가 내려준 원격 명령과 보낼 ack
	auto          *autostart   // 로그온 자동 실행 작업 (autostart.go)
}

func NewApp() *App {
	root := filepath.Dir(statePath())
	a := &App{
		store:   openStore(statePath()),
		setup:   newSetup(root),
		log:     openActivity(filepath.Join(root, "activity.log")),
		tg:      openTelegram(filepath.Join(root, "telegram.json")),
		regions: openRegions(regionsPath()),
		places:  openPlaces(placesPath()),
		sp:      newSmartProxy(),
		upd:     newUpdater(),
		tether:  newTetherHub(filepath.Join(root, "tether-orig.json")),
	}
	a.auto = newAutostart(func(m string) { a.log.add("", m) })
	a.ab = newAntibrowClient(root, loadAPIKey)
	a.log.secret = loadAPIKey
	a.ab.note = a.log.note
	a.ab.onEvent = func(e bridgeEvent) {
		switch {
		case e.Event == "check" && e.Check != nil:
			a.ab.noteCheck(e.Profile, *e.Check)
		case e.Event == "note" && e.Message != "":
			if e.Fail {
				a.log.fail(e.Profile, e.Message)
			} else {
				a.log.add(e.Profile, e.Message)
			}
		}
	}
	return a
}

func (a *App) startup(ctx context.Context) {
	a.ctx = ctx
	_ = refreshBridge(filepath.Dir(statePath())) // 새 빌드 bridge·package.json 먼저 반영 → Setup이 빠진 npm 감지
	go cleanUpdate()
	go a.ensureAutostart() // schtasks 를 부르므로 시작을 막지 않게 따로
	a.log.sink = func(e LogEntry) {
		runtime.EventsEmit(ctx, "activity", e)
		if e.Error && !skipTelegram(e.Message) {
			go a.tellTelegram(e)
		}
	}
	// 첫 하트비트보다 먼저: 반복 도중 다시 켜졌으면 이어가기 전에도 resuming 으로 알린다
	a.markBootPending()
	if a.link == nil && hbEnabled(version) {
		a.link = newServerLink(appDir(), nil, resolveServerBase(), loadServerKey, version)
	}
	go a.heartbeatLoop(ctx)
	uctx, cancel := context.WithCancel(ctx)
	a.au.cancel = cancel
	go a.bootThenResume(uctx) // 업데이트 확인 → (없으면) 반복 이어가기 + 30초 확인
}

// 전송 실패는 일반 로그로 한 번만 남긴다. 에러로 남기면 다시 텔레그램으로 보내게 된다.
func (a *App) tellTelegram(e LogEntry) {
	label, _ := a.names.Load(e.UUID)
	name, _ := label.(string)
	err := a.tg.notify(e, name)
	if err == nil {
		a.tgErr.Store("")
		return
	}
	if a.tgErr.Swap(err.Error()) != err.Error() {
		a.log.add("", err.Error())
	}
}

func (a *App) beforeClose(ctx context.Context) (prevent bool) {
	if a.quitting.Load() {
		return false
	}
	return keepOpen(func() (string, error) {
		return runtime.MessageDialog(ctx, runtime.MessageDialogOptions{
			Type:          runtime.QuestionDialog,
			Title:         appName + " 종료",
			Message:       "정말로 종료하시겠습니까?\n켜져 있는 브라우저도 모두 닫힙니다.",
			DefaultButton: "No",
		})
	})
}

// 확인 창을 띄우지 못하면 그냥 종료한다.
func keepOpen(ask func() (string, error)) bool {
	answer, err := ask()
	if err != nil {
		return false
	}
	return answer != "Yes"
}

func (a *App) shutdown(ctx context.Context) {
	if a.au.cancel != nil {
		a.au.cancel()
	}
	if a.tether != nil {
		_ = a.restoreTetherProxies()
		a.tether.shutdown()
	}
	a.ab.Close()
}

// Regions returns every local region group.
func (a *App) Regions() ([]Region, error) {
	return a.regions.list()
}

// SaveRegion creates or updates a region.
func (a *App) SaveRegion(r Region) (Region, error) {
	if a.link != nil {
		return a.saveRegionRemote(r)
	}
	return a.regions.save(r)
}

// DeleteRegion removes a region (profiles stay).
func (a *App) DeleteRegion(id string) error {
	if a.link != nil {
		return a.deleteRegionRemote(id)
	}
	return a.regions.delete(id)
}

// WarmConcurrency is how many cookie-bot profiles may run at once.
func (a *App) WarmConcurrency() int {
	return a.store.warmConcurrency()
}

// SetWarmConcurrency saves the cookie-bot concurrency (1~10).
func (a *App) SetWarmConcurrency(n int) error {
	return a.store.setWarmConcurrency(n)
}

// WarmRandomKeywords 는 지금 쓰는 랜덤 키워드 (서버 사본, 없으면 앱 기본값).
func (a *App) WarmRandomKeywords() ([]string, error) {
	return effectiveKeywords(), nil
}

// SaveRandomKeywords 는 랜덤 키워드를 서버에 저장한다. 다른 PC도 곧 받아 간다.
func (a *App) SaveRandomKeywords(list []string) error {
	return a.log.failed("", "랜덤 키워드 저장", a.saveKeywords(list))
}

// WarmSuffixes 는 그룹 검색어 뒤에 붙이는 말 (서버 사본, 없으면 앱 기본값).
func (a *App) WarmSuffixes() ([]string, error) {
	return effectiveSuffixes(), nil
}

// SaveSuffixes 는 접미어를 서버에 저장한다. 다른 PC도 곧 받아 간다.
func (a *App) SaveSuffixes(list []string) error {
	return a.log.failed("", "접미어 저장", a.saveSuffixes(list))
}
