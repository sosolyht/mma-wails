package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"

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
	regions *regionStore
	warm    warmJob

	listMu  sync.Mutex
	listErr string // why the last list failed, so it is noted once and not every 3 seconds

	batchMu     sync.Mutex
	cancelBatch context.CancelFunc

	tg    *telegram
	names sync.Map // uuid -> profile name, for the Telegram message
	tgErr atomic.Value

	quickBusy atomic.Bool
	quickStop atomic.Bool
}

// NewApp creates a new App application struct
func NewApp() *App {
	root := filepath.Dir(statePath())
	a := &App{
		store:   openStore(statePath()),
		setup:   newSetup(root),
		log:     openActivity(filepath.Join(root, "activity.log")),
		tg:      openTelegram(filepath.Join(root, "telegram.json")),
		regions: openRegions(regionsPath()),
	}
	a.ab = newAntibrowClient(root, loadAPIKey)
	a.log.secret = loadAPIKey
	a.ab.note = a.log.note
	a.ab.onEvent = func(e bridgeEvent) {
		switch {
		case e.Event == "frame" && a.ctx != nil:
			runtime.EventsEmit(a.ctx, "frame:"+e.Profile, e.Data)
		case e.Event == "check" && e.Check != nil:
			a.ab.noteCheck(e.Profile, *e.Check)
		}
	}
	return a
}

func (a *App) startup(ctx context.Context) {
	a.ctx = ctx
	a.log.sink = func(e LogEntry) {
		runtime.EventsEmit(ctx, "activity", e)
		if e.Error {
			go a.tellTelegram(e)
		}
	}
}

// tellTelegram sends an error out. If that fails it is noted once, as a plain
// line, so a broken Telegram can never start a loop of its own errors.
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

// beforeClose asks before 병무청 closes, since closing it also closes its browsers.
func (a *App) beforeClose(ctx context.Context) (prevent bool) {
	return keepOpen(func() (string, error) {
		return runtime.MessageDialog(ctx, runtime.MessageDialogOptions{
			Type:          runtime.QuestionDialog,
			Title:         "병무청 종료",
			Message:       "정말로 종료하시겠습니까?\n켜져 있는 브라우저도 모두 닫힙니다.",
			DefaultButton: "No",
		})
	})
}

// keepOpen is true unless the answer was yes. A dialog that cannot be shown
// lets the app close rather than trapping the user in it.
func keepOpen(ask func() (string, error)) bool {
	answer, err := ask()
	if err != nil {
		return false
	}
	return answer != "Yes"
}

func (a *App) shutdown(ctx context.Context) {
	a.ab.Close()
}

// Profiles returns the SDK's profiles, running ones first
func (a *App) Profiles() ([]Profile, error) {
	a.listMu.Lock()
	defer a.listMu.Unlock()
	listed, err := a.ab.ActiveProfiles(a.ctx)
	if err != nil {
		if err.Error() != a.listErr {
			a.listErr = err.Error()
			_ = a.log.failed("", "Antibrow 연결", err)
		}
		return nil, err
	}
	if a.listErr != "" {
		a.listErr = ""
		a.log.add("", "Antibrow 다시 연결됨")
	}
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
	return listed, nil
}

func (a *App) StartProfile(uuid string) error {
	return a.ab.Start(a.ctx, uuid, a.store.headless())
}

func (a *App) StartAll(uuids []string) ([]StartFailure, error) {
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

// WatchProfile streams the profile's screen as "frame:<name>" events.
func (a *App) WatchProfile(uuid string) error {
	return a.ab.Watch(a.ctx, uuid)
}

func (a *App) UnwatchProfile(uuid string) error {
	return a.ab.Unwatch(a.ctx, uuid)
}

func (a *App) Headless() bool {
	return a.store.headless()
}

func (a *App) SetHeadless(v bool) error {
	return a.log.failed("", "시작 방식 저장", a.store.setHeadless(v))
}

// Kernels lists the Chrome versions a profile can run on.
func (a *App) Kernels() (KernelList, error) {
	return a.ab.Kernels(a.ctx)
}

// DraftIdentity makes the identity the create form shows, without saving it.
func (a *App) DraftIdentity(fp Fingerprint) (Draft, error) {
	return a.ab.Draft(a.ctx, fp)
}

// CreateProfile makes a new profile from the create form.
func (a *App) CreateProfile(form ProfileForm) error {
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

// QuickCreate makes the planned profiles and reports each as "quick:progress".
func (a *App) QuickCreate(plan QuickPlan) (QuickResult, error) {
	if !a.quickBusy.CompareAndSwap(false, true) {
		return QuickResult{}, a.log.failed("", "빠른 생성", errors.New("이미 만드는 중입니다"))
	}
	defer a.quickBusy.Store(false)
	a.quickStop.Store(false)
	return a.ab.QuickCreate(a.ctx, plan, loadProxies(a.proxiesPath()), a.quickStop.Load, func(p QuickProgress) {
		runtime.EventsEmit(a.ctx, "quick:progress", p)
	}), nil
}

// StopQuickCreate ends 빠른 생성 after the profile being made.
func (a *App) StopQuickCreate() {
	a.quickStop.Store(true)
}

// ProfileDetail is what the edit form shows of a profile.
func (a *App) ProfileDetail(name string) (ProfileDetail, error) {
	return a.ab.Detail(a.ctx, name)
}

// UpdateProfile saves the edit form. A new name and a new Chrome version need
// the profile stopped; the rest is used from its next start.
func (a *App) UpdateProfile(name string, form ProfileForm) error {
	params, err := formParams(form, loadProxies(a.proxiesPath()))
	if err != nil {
		return a.log.failed(name, "설정 저장", err)
	}
	if form.Kernel != "" {
		params["kernel"] = form.Kernel
	}
	return a.ab.Update(a.ctx, name, params)
}

// CheckProxy checks a saved proxy (host:port) or a typed one.
func (a *App) CheckProxy(text string) (ProxyCheck, error) {
	u, err := resolveProxy(text, loadProxies(a.proxiesPath()))
	if err != nil {
		return ProxyCheck{}, a.log.failed("", "프록시 확인", err)
	}
	if u == "" {
		return ProxyCheck{}, errors.New("프록시 주소를 넣어 주세요")
	}
	return a.ab.CheckProxy(a.ctx, u)
}

// CheckProfileProxy checks a profile's proxy and keeps the answer for the list.
func (a *App) CheckProfileProxy(name string) (ProxyCheck, error) {
	return a.ab.CheckProfile(a.ctx, name)
}

// DuplicateProfile makes a new profile with the same settings and a new fingerprint.
func (a *App) DuplicateProfile(name, to string) error {
	to = strings.TrimSpace(to)
	if to == "" {
		return errors.New("새 이름을 입력해 주세요")
	}
	return a.ab.Duplicate(a.ctx, name, to)
}

const archiveFilter = "*.fpprofile"

// ExportProfile saves a stopped profile to a file the user picks. It returns
// the file's path, or "" when the user cancelled.
func (a *App) ExportProfile(name string) (string, error) {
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

// ImportProfile adds a profile from a file the user picks and returns its
// name, or "" when the user cancelled.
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
	return a.ab.Pause(a.ctx, name)
}

func (a *App) ResumeProfile(name string) error {
	return a.ab.Resume(a.ctx, name)
}

// ProxySave is what the proxy list editor shows after saving.
type ProxySave struct {
	Count int      `json:"count"`
	Bad   []string `json:"bad"`
}

func (a *App) proxiesPath() string {
	return filepath.Join(filepath.Dir(statePath()), "proxies.txt")
}

// ProxyText is the saved proxy list, as typed.
func (a *App) ProxyText() string {
	data, _ := os.ReadFile(a.proxiesPath())
	return string(data)
}

// SetProxyText saves the proxy list. Lines that cannot be read are reported, not saved.
func (a *App) SetProxyText(text string) (ProxySave, error) {
	list, bad := parseProxyList(text)
	good := make([]string, 0, len(list))
	for _, p := range list {
		good = append(good, p.URL)
	}
	if err := saveProxies(a.proxiesPath(), strings.Join(good, "\n")+"\n"); err != nil {
		return ProxySave{}, a.log.failed("", "프록시 목록 저장", err)
	}
	a.log.add("", fmt.Sprintf("프록시 목록 저장 %d개", len(list)))
	if len(bad) > 0 {
		a.log.fail("", fmt.Sprintf("프록시 목록에서 읽지 못한 줄 %d개", len(bad)))
	}
	return ProxySave{Count: len(list), Bad: bad}, nil
}

// ProxyLabels lists the saved proxies as host:port.
func (a *App) ProxyLabels() []string {
	labels := []string{}
	for _, p := range loadProxies(a.proxiesPath()) {
		labels = append(labels, p.Label)
	}
	return labels
}

// SetProfileProxy binds a saved proxy (by host:port, "" for none) to a profile.
func (a *App) SetProfileProxy(name, label string) error {
	if label == "" {
		return a.ab.SetProxy(a.ctx, name, "")
	}
	for _, p := range loadProxies(a.proxiesPath()) {
		if p.Label == label {
			return a.ab.SetProxy(a.ctx, name, p.URL)
		}
	}
	return a.log.failed(name, "프록시 배정", errors.New("프록시 목록에 없는 주소입니다"))
}

// AssignProxies gives every profile without a proxy the least used one.
// It returns how many profiles got one.
func (a *App) AssignProxies() (int, error) {
	profiles, err := a.ab.ActiveProfiles(a.ctx)
	if err != nil {
		return 0, a.log.failed("", "프록시 자동 배정", err)
	}
	labels := a.ProxyLabels()
	if len(labels) == 0 {
		return 0, a.log.failed("", "프록시 자동 배정", errors.New("먼저 프록시 목록을 저장해 주세요"))
	}
	done := 0
	for name, label := range assignProxies(profiles, labels) {
		if err := a.SetProfileProxy(name, label); err != nil {
			return done, err
		}
		done++
	}
	if done > 0 {
		a.log.add("", fmt.Sprintf("프록시 자동 배정 %d개", done))
	}
	return done, nil
}

// DeleteProfile removes a stopped profile and its data with the SDK.
func (a *App) DeleteProfile(name string) error {
	return a.ab.Delete(a.ctx, name)
}

// ApiKeyMasked returns a masked key for the settings UI.
func (a *App) ApiKeyMasked() string {
	return maskKey(loadAPIKey())
}

// SetApiKey stores the key in AppData (not in the binary).
func (a *App) SetApiKey(key string) error {
	return a.log.failed("", "API 키 저장", saveAPIKey(key))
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

// Regions returns every local region group.
func (a *App) Regions() ([]Region, error) {
	return a.regions.list()
}

// SaveRegion creates or updates a region.
func (a *App) SaveRegion(r Region) (Region, error) {
	return a.regions.save(r)
}

// DeleteRegion removes a region (profiles stay).
func (a *App) DeleteRegion(id string) error {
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

// WarmRandomKeywords returns the hardcoded wander search pool (temporary).
func (a *App) WarmRandomKeywords() ([]string, error) {
	return a.ab.WarmKeywords(a.ctx)
}
