package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math/rand"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/wailsapp/wails/v2/pkg/runtime"
)

// WarmProgress is emitted as "warm:progress".
type WarmProgress struct {
	Index   int    `json:"index"`
	Total   int    `json:"total"`
	Profile string `json:"profile"`
	Region  string `json:"region"`
	Phase   string `json:"phase"` // queued | running | wander | hunt | done | failed | stopped | stopping
	Seconds int    `json:"seconds"`
	Visits  int    `json:"visits"`
	Message string `json:"message"`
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
}

type warmTask struct {
	profile string
	region  Region
}

type warmJob struct {
	mu     sync.Mutex
	cancel context.CancelFunc
	busy   bool
	active map[string]struct{}
}

func warmLogsDir() string {
	return filepath.Join(appDir(), "warm-logs")
}

func writeWarmLog(r WarmReport) error {
	if err := os.MkdirAll(warmLogsDir(), 0o700); err != nil {
		return err
	}
	name := fmt.Sprintf("%s-%s.json", time.Now().Format("20060102-150405"), sanitizeFile(r.Profile))
	data, err := json.MarshalIndent(r, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(warmLogsDir(), name), data, 0o600)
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

// StartWarmup runs cookie-bot. regionID empty or "*" = all regions (전체실행).
func (a *App) StartWarmup(regionID string, names []string) error {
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

	tasks, label, err := a.warmTasks(regionID, names)
	if err != nil {
		a.endWarm()
		return err
	}
	if len(tasks) == 0 {
		a.endWarm()
		return errors.New("대상 프로필이 없습니다. 프로필 지역을 맞춰 주세요")
	}

	a.log.add("", fmt.Sprintf("쿠키 쌓기 시작: %s · %d개", label, len(tasks)))
	go a.runWarmup(ctx, label, tasks)
	return nil
}

func (a *App) warmTasks(regionID string, names []string) ([]warmTask, string, error) {
	listed, err := a.ab.ActiveProfiles(a.ctx)
	if err != nil {
		return nil, "", err
	}
	byGroup := map[string][]string{}
	for _, p := range listed {
		if p.Group == "" {
			continue
		}
		byGroup[p.Group] = append(byGroup[p.Group], p.UUID)
	}

	all := regionID == "" || regionID == "*"
	var regions []Region
	if all {
		regions, err = a.regions.list()
		if err != nil {
			return nil, "", err
		}
	} else {
		region, ok := a.regions.get(regionID)
		if !ok {
			return nil, "", errors.New("지역을 찾을 수 없습니다")
		}
		regions = []Region{region}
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
	if !all && len(regions) == 1 {
		label = regions[0].Name
	}
	return tasks, label, nil
}

func (a *App) endWarm() {
	a.warm.mu.Lock()
	a.warm.busy = false
	a.warm.cancel = nil
	a.warm.active = nil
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

// StopWarmup cancels the queue and stops browsers still warming.
func (a *App) StopWarmup() {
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
		_ = a.ab.Stop(stopCtx, name)
	}
}

func (a *App) runWarmup(ctx context.Context, label string, tasks []warmTask) {
	defer a.endWarm()
	concurrency := a.store.warmConcurrency()
	if concurrency < 1 {
		concurrency = 2
	}
	type slot struct{}
	sem := make(chan slot, concurrency)
	var wg sync.WaitGroup
	var failMu sync.Mutex
	failed := 0
	total := len(tasks)

	emit := func(p WarmProgress) {
		if a.ctx != nil {
			runtime.EventsEmit(a.ctx, "warm:progress", p)
		}
	}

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
			emit(WarmProgress{
				Index: index, Total: total, Profile: t.profile, Region: t.region.Name, Phase: "running",
			})
			report, err := a.ab.Warm(ctx, t.profile, t.region, a.store.headless())
			if err != nil {
				failMu.Lock()
				failed++
				failMu.Unlock()
				phase := "failed"
				if ctx.Err() != nil {
					phase = "stopped"
				}
				a.log.fail(t.profile, "쿠키 쌓기 실패: "+err.Error())
				emit(WarmProgress{
					Index: index, Total: total, Profile: t.profile, Region: t.region.Name,
					Phase: phase, Message: err.Error(),
				})
				return
			}
			_ = writeWarmLog(report)
			hit := len(report.TargetsHit)
			a.log.add(t.profile, fmt.Sprintf("쿠키 쌓기 끝: %d분, 방문 %d, 목표 %d",
				report.Seconds/60, len(report.Actions), hit))
			emit(WarmProgress{
				Index: index, Total: total, Profile: t.profile, Region: t.region.Name, Phase: "done",
				Seconds: report.Seconds, Visits: len(report.Actions),
			})
		}()
	}
	wg.Wait()
	if ctx.Err() != nil {
		a.log.add("", "쿠키 쌓기 중지: "+label)
		emit(WarmProgress{Total: total, Phase: "stopped", Message: label})
		return
	}
	msg := fmt.Sprintf("쿠키 쌓기 끝: %s · %d개 중 실패 %d", label, total, failed)
	if failed > 0 {
		a.log.fail("", msg)
	} else {
		a.log.add("", msg)
	}
	emit(WarmProgress{Total: total, Phase: "done", Message: fmt.Sprintf("실패 %d", failed)})
}
