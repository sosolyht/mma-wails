package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math/rand"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/wailsapp/wails/v2/pkg/runtime"
)

// WarmProgress is emitted as "warm:progress".
type WarmProgress struct {
	Index       int    `json:"index"`
	Total       int    `json:"total"`
	Profile     string `json:"profile"`
	Region      string `json:"region"`
	Phase       string `json:"phase"` // proxy | queued | running | wander | hunt | done | failed | stopped | stopping
	Seconds     int    `json:"seconds"`
	ActionCount int    `json:"actionCount"`
	Message     string `json:"message"`
}

// WarmTrafficURL is one URL's downloaded bytes in a warm session.
type WarmTrafficURL struct {
	URL   string `json:"url"`
	Bytes int64  `json:"bytes"`
	Type  string `json:"type"`
}

// WarmTraffic is CDP-measured proxy download (+ direct CDN + local cache hits) for one session.
type WarmTraffic struct {
	ProxyBytes  int64            `json:"proxyBytes"`
	DirectBytes int64            `json:"directBytes"`
	CacheBytes  int64            `json:"cacheBytes"`
	CacheHits   int              `json:"cacheHits"`
	ByType      map[string]int64 `json:"byType"`
	Top         []WarmTrafficURL `json:"top"`
}

// WarmReport is one session's work log (also written under warm-logs/).
type WarmReport struct {
	Profile       string           `json:"profile"`
	Region        string           `json:"region"`
	Device        string           `json:"device"`
	UI            string           `json:"ui"`
	StartedAt     string           `json:"startedAt"`
	EndedAt       string           `json:"endedAt"`
	Seconds       int              `json:"seconds"`
	Seed          int64            `json:"seed"`
	LastResult    string           `json:"lastResult"`
	Actions       []map[string]any `json:"actions"`
	TargetsHit    []string         `json:"targetsHit"`
	TargetsMissed []string         `json:"targetsMissed"`
	Traffic       *WarmTraffic     `json:"traffic,omitempty"`
}

func (r WarmReport) completion() WarmProgress {
	return WarmProgress{
		Phase:       "done",
		Seconds:     r.Seconds,
		ActionCount: len(r.Actions),
		Message: fmt.Sprintf("쿠키 쌓기 끝: %d분, 동작 %d건, 대상 URL 기록 %d건 · 스마트플레이스 집계 미확인",
			r.Seconds/60, len(r.Actions), len(r.TargetsHit)),
	}
}

// TrafficLog is the 사용량 tab row (warm-logs 요약).
type TrafficLog struct {
	File        string           `json:"file"`
	Profile     string           `json:"profile"`
	Region      string           `json:"region"`
	StartedAt   string           `json:"startedAt"`
	Seconds     int              `json:"seconds"`
	LastResult  string           `json:"lastResult"`
	ProxyBytes  int64            `json:"proxyBytes"`
	DirectBytes int64            `json:"directBytes"`
	CacheBytes  int64            `json:"cacheBytes"`
	CacheHits   int              `json:"cacheHits"`
	ByType      map[string]int64 `json:"byType"`
	Top         []WarmTrafficURL `json:"top"`
}

// ClearTrafficLogs deletes warm-logs so 사용량 탭을 구간별로 다시 볼 수 있다.
func (a *App) ClearTrafficLogs() error {
	dir := warmLogsDir()
	ents, err := os.ReadDir(dir)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	var first error
	n := 0
	for _, e := range ents {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".json") {
			continue
		}
		if err := os.Remove(filepath.Join(dir, e.Name())); err != nil {
			if first == nil {
				first = err
			}
			continue
		}
		n++
	}
	if first != nil {
		return first
	}
	a.log.add("", fmt.Sprintf("사용량 기록 초기화: %d개 삭제", n))
	return nil
}

// TrafficLogs returns recent warm sessions that recorded proxy traffic (newest first).
func (a *App) TrafficLogs() ([]TrafficLog, error) {
	dir := warmLogsDir()
	ents, err := os.ReadDir(dir)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, err
	}
	type fileInfo struct {
		name string
		mod  time.Time
	}
	files := make([]fileInfo, 0, len(ents))
	for _, e := range ents {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".json") {
			continue
		}
		info, err := e.Info()
		if err != nil {
			continue
		}
		files = append(files, fileInfo{name: e.Name(), mod: info.ModTime()})
	}
	sort.Slice(files, func(i, j int) bool { return files[i].mod.After(files[j].mod) })
	const limit = 80
	if len(files) > limit {
		files = files[:limit]
	}
	out := make([]TrafficLog, 0, len(files))
	for _, f := range files {
		data, err := os.ReadFile(filepath.Join(dir, f.name))
		if err != nil {
			continue
		}
		var r WarmReport
		if err := json.Unmarshal(data, &r); err != nil {
			continue
		}
		log := TrafficLog{
			File:       f.name,
			Profile:    r.Profile,
			Region:     r.Region,
			StartedAt:  r.StartedAt,
			Seconds:    r.Seconds,
			LastResult: r.LastResult,
		}
		if r.Traffic != nil {
			log.ProxyBytes = r.Traffic.ProxyBytes
			log.DirectBytes = r.Traffic.DirectBytes
			log.CacheBytes = r.Traffic.CacheBytes
			log.CacheHits = r.Traffic.CacheHits
			log.ByType = r.Traffic.ByType
			log.Top = r.Traffic.Top
		}
		out = append(out, log)
	}
	return out, nil
}

var errRegionNotFound = errors.New("그룹을 찾을 수 없습니다")

type warmTask struct {
	profile string
	region  Region
}

type warmJob struct {
	mu     sync.Mutex
	cancel context.CancelFunc
	busy   bool
	active map[string]struct{}
	label  string // 지금 도는 쌓기 이름 (지역명 또는 전체실행)
	total  int    // 이번 쌓기의 프로필 수
	done   int    // 끝난 프로필 수
}

func warmLogsDir() string {
	return filepath.Join(appDir(), "warm-logs")
}

func writeWarmLog(r WarmReport) error {
	dir := warmLogsDir()
	r.Actions = slices.Clone(r.Actions)
	for i, action := range r.Actions {
		r.Actions[i] = visitLogAction(action)
	}
	data, err := json.MarshalIndent(r, "", "  ")
	if err != nil {
		return fmt.Errorf("워밍 로그 직렬화: %w", err)
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	name := fmt.Sprintf("%s-%s.json", time.Now().Format("20060102-150405"), sanitizeFile(r.Profile))
	return os.WriteFile(filepath.Join(dir, name), data, 0o600)
}

func sanitizeFile(s string) string {
	b := make([]rune, 0, len(s))
	for _, r := range s {
		switch r {
		case '\\', '/', ':', '*', '?', '"', '<', '>', '|':
			b = append(b, '_')
		default:
			b = append(b, r)
		}
	}
	if len(b) > 40 {
		b = b[:40]
	}
	return string(b)
}

// splitRegionIDs 는 시작 명령의 그룹 ID. 비었거나 * 이면 전체(nil). 여러 개는 쉼표로 잇는다.
func splitRegionIDs(regionID string) []string {
	regionID = strings.TrimSpace(regionID)
	if regionID == "" || regionID == "*" {
		return nil
	}
	seen := map[string]bool{}
	var out []string
	for _, id := range strings.Split(regionID, ",") {
		id = strings.TrimSpace(id)
		if id == "" || seen[id] {
			continue
		}
		seen[id] = true
		out = append(out, id)
	}
	if len(out) == 0 {
		return []string{regionID}
	}
	return out
}

// StartWarmup runs cookie-bot. regionID empty or "*" = all regions (전체실행).
// 여러 그룹은 쉼표로 이은 ID.
func (a *App) StartWarmup(regionID string, names []string) error {
	if a.blocked.Load() {
		return errBlocked
	}
	if a.resumingNow() {
		return errResuming
	}
	if a.updatingNow() {
		return errUpdating
	}
	a.warm.mu.Lock()
	if a.warm.busy {
		a.warm.mu.Unlock()
		return errors.New("이미 쿠키 쌓기가 진행 중입니다")
	}
	ctx, cancel := context.WithCancel(a.ctx)
	a.warm.cancel = cancel
	a.warm.busy = true
	a.warm.active = map[string]struct{}{}
	a.warm.mu.Unlock()

	if a.tetherOn() && a.workMode() == "ld" && findLdConsole() == "" {
		a.endWarm()
		return errors.New("LDPlayer가 없습니다")
	}
	tasks, label, err := a.warmTasks(regionID, names)
	if err != nil {
		a.endWarm()
		return err
	}
	anti, ld := splitWarmTasks(tasks, a.isLd, a.workMode(), a.tetherOn())
	tasks = append(anti, ld...)
	if len(tasks) == 0 {
		a.endWarm()
		return errors.New("대상 프로필이 없습니다. 프로필 그룹을 맞춰 주세요")
	}
	limit, err := a.warmLimit()
	if err != nil {
		a.endWarm()
		return err
	}
	if len(tasks) > limit {
		a.endWarm()
		return fmt.Errorf("동시실행 한도가 %d개입니다", limit)
	}

	a.warm.mu.Lock()
	a.warm.label, a.warm.total, a.warm.done = label, len(tasks), 0
	a.warm.mu.Unlock()
	a.log.add("", fmt.Sprintf("쿠키 쌓기 시작: %s · %d개", label, len(tasks)))
	go a.runWarmup(ctx, label, tasks)
	return nil
}

// defaultWarmLimit is how many browsers run at once. MMA_MAX_BROWSERS overrides this.
const defaultWarmLimit = 1000

func (a *App) warmLimit() (int, error) {
	if v, err := strconv.Atoi(envValue(envDirs(), "MMA_MAX_BROWSERS")); err == nil && v >= 1 {
		return v, nil
	}
	return defaultWarmLimit, nil
}

func (a *App) warmTasks(regionID string, names []string) ([]warmTask, string, error) {
	listed, err := a.ab.ActiveProfiles(a.ctx)
	if err != nil {
		if a.workMode() != "ld" || len(a.lds.all()) == 0 {
			return nil, "", err
		}
		listed = nil
	}
	listed = append(listed, a.ldListed()...)
	byGroup := map[string][]string{}
	for _, p := range listed {
		if p.Group == "" {
			continue
		}
		byGroup[p.Group] = append(byGroup[p.Group], p.UUID)
	}

	ids := splitRegionIDs(regionID)
	all := len(ids) == 0
	var regions []Region
	if all {
		regions, err = a.regions.list()
		if err != nil {
			return nil, "", err
		}
	} else {
		for _, id := range ids {
			region, ok := a.regions.get(id)
			if !ok {
				return nil, "", errRegionNotFound
			}
			regions = append(regions, region)
		}
	}

	want := map[string]bool{}
	for _, n := range names {
		want[n] = true
	}

	var tasks []warmTask
	for _, region := range regions {
		pool := byGroup[region.Name]
		for _, name := range pool {
			if len(want) > 0 && !want[name] {
				continue
			}
			tasks = append(tasks, warmTask{profile: name, region: region})
		}
	}
	label := "전체실행"
	if !all {
		labels := make([]string, 0, len(regions))
		for _, region := range regions {
			labels = append(labels, region.Name)
		}
		label = strings.Join(labels, ", ")
	}
	return tasks, label, nil
}

func (a *App) endWarm() {
	a.warm.mu.Lock()
	a.warm.busy = false
	a.warm.cancel = nil
	a.warm.active = nil
	a.warm.label, a.warm.total, a.warm.done = "", 0, 0
	a.warm.mu.Unlock()
}

func (a *App) warmDone() {
	a.warm.mu.Lock()
	a.warm.done++
	a.warm.mu.Unlock()
}

func (a *App) trackWarm(name string, on bool) {
	a.warm.mu.Lock()
	defer a.warm.mu.Unlock()
	if a.warm.active == nil {
		return
	}
	if on {
		a.warm.active[name] = struct{}{}
	} else {
		delete(a.warm.active, name)
	}
}

// StopWarmup cancels the queue and stops browsers still warming. While a
// repeat is on it stops the repeat too (same as StopRepeat).
func (a *App) StopWarmup() {
	if a.repeatOn() {
		a.StopRepeat()
		return
	}
	a.stopWarm()
}

func (a *App) stopWarm() {
	a.warm.mu.Lock()
	cancel := a.warm.cancel
	names := make([]string, 0, len(a.warm.active))
	for n := range a.warm.active {
		names = append(names, n)
	}
	a.warm.mu.Unlock()
	if a.ctx != nil {
		runtime.EventsEmit(a.ctx, "warm:progress", WarmProgress{Phase: "stopping", Message: "중지 중"})
	}
	if cancel != nil {
		cancel()
	}
	stopCtx := context.Background()
	if a.ctx != nil {
		stopCtx = context.WithoutCancel(a.ctx)
	}
	for _, name := range names {
		if a.isLd(name) {
			_ = a.stopLd(name)
			continue
		}
		_ = a.ab.Stop(stopCtx, name)
	}
	a.stopAllLd()
	if a.tetherOn() && a.tether != nil {
		a.tether.releaseAll(stopCtx)
	}
}

func (a *App) emitWarm(p WarmProgress) {
	if a.ctx != nil {
		runtime.EventsEmit(a.ctx, "warm:progress", p)
	}
}

// runWarmup is the one-shot cookie-bot: one cycle over every task.
func (a *App) runWarmup(ctx context.Context, label string, tasks []warmTask) {
	defer a.endWarm()
	res := a.runCycle(ctx, tasks, cycleHooks{})
	a.cycleEndNote(ctx, label, len(tasks), res)
}

// cycleHooks lets the repeat loop see each profile start and finish.
// Both may be called from several goroutines at once.
type cycleHooks struct {
	onStart   func(profile string)
	onDone    func(profile string)
	quietPrep bool // repeat: a proxy-prep failure is alerted by the repeat loop, not here
}

// cycleResult: finished = profiles whose session ran to its end (success or
// failure, not cut by ctx). prepErr = proxy prep failed (already logged).
type cycleResult struct {
	finished []string
	failed   int
	prepErr  error
}

// runCycle runs one batch: proxy prep, then every task at once with a 1~8s
// stagger. Caller caps tasks at the plan limit.
func (a *App) runCycle(ctx context.Context, tasks []warmTask, h cycleHooks) cycleResult {
	concurrency := len(tasks)
	if concurrency < 1 {
		concurrency = 1
	}
	type slot struct{}
	var wg sync.WaitGroup
	var resMu sync.Mutex
	var res cycleResult
	total := len(tasks)
	emit := a.emitWarm

	a.proxyAlerted.Store(false)
	if a.tetherOn() {
		concurrency = 1
		emit(WarmProgress{Total: total, Phase: "proxy", Message: "테더링 준비중"})
		if err := a.prepareTether(ctx); err != nil {
			a.log.fail("", "테더링 준비 실패: "+err.Error())
			emit(WarmProgress{Total: total, Phase: "failed", Message: err.Error()})
			res.prepErr = fmt.Errorf("테더링 준비 실패: %w", err)
			return res
		}
		if n := a.tether.antiCount(); n > 0 {
			concurrency = n
		} else {
			concurrency = 1
		}
		if ctx.Err() != nil {
			return res
		}
		emit(WarmProgress{Total: total, Phase: "proxy", Message: "테더링 준비 완료 · 실행 시작"})
	} else {
		emit(WarmProgress{Total: total, Phase: "proxy", Message: "프록시 갈아엎는중"})
		if err := a.prepWarmProxies(ctx, tasks, emit); err != nil {
			if ctx.Err() == nil {
				a.proxyDown(err.Error())
			}
			// 텔레그램은 proxyDown이 한 번만 보낸다.
			a.log.add("", "프록시 준비 실패: "+err.Error())
			emit(WarmProgress{Total: total, Phase: "failed", Message: err.Error()})
			res.prepErr = fmt.Errorf("프록시 준비 실패: %w", err)
			return res
		}
		if ctx.Err() != nil {
			return res
		}
		emit(WarmProgress{Total: total, Phase: "proxy", Message: "프록시 준비 완료 · 실행 시작"})
	}
	antiTasks, ldTasks := splitWarmTasks(tasks, a.isLd, a.workMode(), a.tetherOn())
	sem := make(chan slot, concurrency)
	var ldWG sync.WaitGroup
	if a.tetherOn() {
		a.startLdWarms(ctx, ldTasks, &ldWG)
	}

	if a.tetherOn() && (a.workMode() == "ld" || (a.tether != nil && a.tether.antiCount() == 0) || len(antiTasks) == 0) {
		if len(antiTasks) == 0 || a.tether.antiCount() == 0 {
			a.log.add("", "Antibrow 배정 폰이 없어 LD만 실행")
		}
		ldWG.Wait()
		return res
	}

	tasks = antiTasks
loop:
	for i, task := range tasks {
		if ctx.Err() != nil {
			break
		}
		stagger := time.Duration(rand.Intn(8)+1) * time.Second
		if sleep(ctx, stagger) != nil {
			break
		}
		select {
		case <-ctx.Done():
			break loop
		case sem <- slot{}:
		}
		wg.Add(1)
		index, t := i+1, task
		go func() {
			defer wg.Done()
			defer func() { <-sem }()
			a.trackWarm(t.profile, true)
			defer a.trackWarm(t.profile, false)
			defer a.warmDone()
			if h.onStart != nil {
				h.onStart(t.profile)
			}
			emit(WarmProgress{
				Index: index, Total: total, Profile: t.profile, Region: t.region.Name, Phase: "running",
			})
			if a.tetherOn() {
				if err := a.waitTether(ctx, t.profile); err != nil {
					resMu.Lock()
					res.failed++
					resMu.Unlock()
					phase := "failed"
					if ctx.Err() != nil {
						phase = "stopped"
					}
					emit(WarmProgress{
						Index: index, Total: total, Profile: t.profile, Region: t.region.Name,
						Phase: phase, Message: err.Error(),
					})
					if ctx.Err() == nil {
						resMu.Lock()
						res.finished = append(res.finished, t.profile)
						resMu.Unlock()
						if h.onDone != nil {
							h.onDone(t.profile)
						}
					}
					return
				}
			}
			report, err := a.ab.Warm(ctx, t.profile, t.region, a.store.headless())
			ended := func() {
				if ctx.Err() != nil {
					return
				}
				resMu.Lock()
				res.finished = append(res.finished, t.profile)
				resMu.Unlock()
				if h.onDone != nil {
					h.onDone(t.profile)
				}
			}
			if err != nil {
				if !a.tetherOn() && proxyUnusable(err.Error()) {
					a.proxyDown("프록시로 페이지를 열 수 없습니다")
				}
				resMu.Lock()
				res.failed++
				resMu.Unlock()
				phase := "failed"
				if ctx.Err() != nil {
					phase = "stopped"
				}
				// Warm() already notes via noted(); avoid triple log
				emit(WarmProgress{
					Index: index, Total: total, Profile: t.profile, Region: t.region.Name,
					Phase: phase, Message: err.Error(),
				})
				if a.tetherOn() {
					a.releaseTether(t.profile)
				}
				ended()
				return
			}
			progress := report.completion()
			if err := writeWarmLog(report); err != nil {
				progress.Message += " · 상세 로그 저장 실패: " + err.Error()
			}
			if report.LastResult == "done" && !a.tetherOn() {
				a.resetWarmProxy(ctx, t.profile)
			}
			if a.tetherOn() {
				a.releaseTether(t.profile)
			}
			progress.Index, progress.Total = index, total
			progress.Profile, progress.Region = t.profile, t.region.Name
			a.log.add(t.profile, progress.Message)
			emit(progress)
			ended()
		}()
	}
	wg.Wait()
	ldWG.Wait()
	return res
}

// cycleEndNote logs and emits how a cycle ended (stopped / done with failures).
// Nothing when proxy prep failed: runCycle already said so.
func (a *App) cycleEndNote(ctx context.Context, label string, total int, res cycleResult) {
	if res.prepErr != nil {
		return
	}
	if ctx.Err() != nil {
		a.log.add("", "쿠키 쌓기 중지: "+label)
		a.emitWarm(WarmProgress{Total: total, Phase: "stopped", Message: label})
		return
	}
	msg := fmt.Sprintf("쿠키 쌓기 끝: %s · %d개 중 실패 %d", label, total, res.failed)
	if res.failed > 0 {
		a.log.fail("", msg)
	} else {
		a.log.add("", msg)
	}
	a.emitWarm(WarmProgress{Total: total, Phase: "done", Message: fmt.Sprintf("실패 %d", res.failed)})
}

// refreshWarmProxies는 사이클 앞에서 새 프록시를 받아 목록을 갈아 끼운다. 스마트프록시 한 줄은
// proxyMinutes 동안만 같은 IP라 저장해 둔 목록은 금방 낡는다. 늦거나 죽은 것을 건너뛸 여유분을
// 조금 더 받는다. 키가 없거나 받기에 실패하면 저장된 목록을 그대로 쓴다.
func (a *App) refreshWarmProxies(ctx context.Context, need int) {
	if a.sp == nil || a.sp.key() == "" || need < 1 {
		return
	}
	lines, err := a.sp.fetch(ctx, min(need+min(need, 5), 1000), proxyMinutes)
	if err == nil {
		_, err = a.SetProxyText(strings.Join(lines, "\n"))
	}
	if err != nil && ctx.Err() == nil {
		a.log.fail("", "프록시 자동 받아오기 실패, 저장된 목록을 씁니다: "+err.Error())
	}
}

// prepWarmProxies assigns unique proxies from the top of proxies.txt, then
// sinks used ones to the bottom so the next run prefers fresh addresses.
func (a *App) prepWarmProxies(ctx context.Context, tasks []warmTask, emit func(WarmProgress)) error {
	a.refreshWarmProxies(ctx, len(tasks))
	path := a.proxiesPath()
	pool := loadProxies(path)
	if len(pool) == 0 {
		return errors.New("저장된 프록시가 없습니다. 프록시 목록을 먼저 저장해 주세요")
	}
	labels := make([]string, len(pool))
	urlOf := map[string]string{}
	for i, p := range pool {
		labels[i] = p.Label
		urlOf[p.Label] = p.URL
	}

	claimed := map[string]bool{}
	var sunk []string
	ready := 0
	const maxTry = 8
	const checkWait = 10 * time.Second
	const maxLatencyMs = 8000

	for i, t := range tasks {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		emit(WarmProgress{
			Index: i + 1, Total: len(tasks), Profile: t.profile, Region: t.region.Name,
			Phase: "proxy", Message: "프록시 갈아엎는중",
		})

		ok := false
		var lastLabel string
		for try := 0; try < maxTry; try++ {
			label := takeUniqueProxy(labels, claimed)
			if label == "" {
				break
			}
			lastLabel = label
			sunk = append(sunk, label)
			if err := a.SetProfileProxy(t.profile, label); err != nil {
				continue
			}
			checkCtx, cancel := context.WithTimeout(ctx, checkWait)
			check, err := a.ab.CheckProxy(checkCtx, urlOf[label])
			cancel()
			if err == nil && check.OK && check.LatencyMs <= maxLatencyMs {
				a.ab.noteCheck(t.profile, check)
				ok = true
				a.log.add(t.profile, fmt.Sprintf("프록시 단독 배정: %s · %dms", label, check.LatencyMs))
				break
			}
			if err != nil {
				check.Error = err.Error()
				check.Host = label
				check.OK = false
			} else if check.OK && check.LatencyMs > maxLatencyMs {
				check.OK = false
				check.Error = fmt.Sprintf("너무 느림 (%dms)", check.LatencyMs)
				check.Host = label
			}
			a.ab.noteCheck(t.profile, check)
		}

		msg := "프록시 확인됨"
		if !ok {
			msg = "프록시 확인 실패 · 배정만 유지"
			if lastLabel != "" {
				_ = a.SetProfileProxy(t.profile, lastLabel)
			}
		} else {
			ready++
		}
		emit(WarmProgress{
			Index: i + 1, Total: len(tasks), Profile: t.profile, Region: t.region.Name,
			Phase: "queued", Message: msg,
		})
	}
	if err := moveProxiesToBottom(path, sunk); err != nil {
		a.log.fail("", "프록시 목록 정렬 실패: "+err.Error())
	} else if len(sunk) > 0 {
		a.log.add("", fmt.Sprintf("쓴 프록시 %d개 → 목록 아래로", len(sunk)))
	}
	a.log.add("", fmt.Sprintf("프록시 갈아엎기 완료: %d개 · 중복 없음", len(tasks)))
	if ready == 0 {
		return errors.New("프록시 연결 확인이 모두 실패했습니다")
	}
	return nil
}

func proxyUnusable(msg string) bool {
	return strings.Contains(msg, "프록시로 페이지를 열 수 없습니다") ||
		strings.Contains(msg, "프록시 연결 확인이 모두 실패") ||
		strings.Contains(msg, "Missing expected CR") ||
		strings.Contains(msg, "Parse Error")
}

// proxyDown은 프록시를 쓸 수 없을 때 한 사이클에 한 번만 로그·텔레그램으로 알린다. 화면 모달은 띄우지 않는다.
func (a *App) proxyDown(detail string) {
	if !a.proxyAlerted.CompareAndSwap(false, true) {
		return
	}
	msg := "프록시를 쓸 수 없습니다. 연결 확인이 실패했습니다. 프록시 잔여 용량과 목록을 확인하세요."
	if detail != "" && !strings.Contains(msg, detail) {
		msg += " " + detail
	}
	a.log.fail("", msg)
}

// resetWarmProxy는 워밍 성공 후 스마트프록시에서 새 한국 IP를 받아 프로필에 붙인다.
// 지문 초기화(bridge/warm.js)와 짝으로, 다음 시작부터 다른 출구 IP를 쓴다.
func (a *App) resetWarmProxy(ctx context.Context, profile string) {
	lines, err := a.sp.fetch(ctx, 1, proxyMinutes)
	if err != nil {
		a.log.fail(profile, "워밍 후 IP 초기화 실패: "+err.Error())
		return
	}
	u, label, err := parseProxy(lines[0])
	if err != nil {
		a.log.fail(profile, "워밍 후 IP 초기화 실패: "+err.Error())
		return
	}
	if err := a.ab.SetProxy(ctx, profile, u); err != nil {
		a.log.fail(profile, "워밍 후 IP 초기화 실패: "+err.Error())
		return
	}
	a.log.add(profile, "워밍 후 IP 초기화: "+label)
}
