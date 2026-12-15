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
	Phase   string `json:"phase"` // queued | running | wander | hunt | done | failed | stopped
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

type warmJob struct {
	mu     sync.Mutex
	cancel context.CancelFunc
	busy   bool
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

// StartWarmup runs cookie-bot for every name (or all profiles in the region when names is empty).
func (a *App) StartWarmup(regionID string, names []string) error {
	region, ok := a.regions.get(regionID)
	if !ok {
		return errors.New("지역을 찾을 수 없습니다")
	}
	if len(region.Keywords) == 0 {
		return errors.New("키워드가 없습니다")
	}

	a.warm.mu.Lock()
	if a.warm.busy {
		a.warm.mu.Unlock()
		return errors.New("이미 쿠키 쌓기가 진행 중입니다")
	}
	ctx, cancel := context.WithCancel(a.ctx)
	a.warm.cancel = cancel
	a.warm.busy = true
	a.warm.mu.Unlock()

	if len(names) == 0 {
		listed, err := a.ab.ActiveProfiles(a.ctx)
		if err != nil {
			a.endWarm()
			return err
		}
		for _, p := range listed {
			if p.Group == region.Name {
				names = append(names, p.UUID)
			}
		}
	}
	if len(names) == 0 {
		a.endWarm()
		return errors.New("이 지역에 속한 프로필이 없습니다. 프로필 그룹(지역)을 맞춰 주세요")
	}

	a.log.add("", fmt.Sprintf("쿠키 쌓기 시작: %s · %d개", region.Name, len(names)))
	go a.runWarmup(ctx, region, names)
	return nil
}

func (a *App) endWarm() {
	a.warm.mu.Lock()
	a.warm.busy = false
	a.warm.cancel = nil
	a.warm.mu.Unlock()
}

// StopWarmup cancels the cookie-bot queue.
func (a *App) StopWarmup() {
	a.warm.mu.Lock()
	cancel := a.warm.cancel
	a.warm.mu.Unlock()
	if cancel != nil {
		cancel()
	}
}

func (a *App) runWarmup(ctx context.Context, region Region, names []string) {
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

	emit := func(p WarmProgress) {
		if a.ctx != nil {
			runtime.EventsEmit(a.ctx, "warm:progress", p)
		}
	}

loop:
	for i, name := range names {
		if ctx.Err() != nil {
			break
		}
		// stagger starts a little so 70 profiles do not search the same thing together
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
		index, profile := i+1, name
		go func() {
			defer wg.Done()
			defer func() { <-sem }()
			emit(WarmProgress{Index: index, Total: len(names), Profile: profile, Phase: "running"})
			report, err := a.ab.Warm(ctx, profile, region, a.store.headless())
			if err != nil {
				failMu.Lock()
				failed++
				failMu.Unlock()
				phase := "failed"
				if ctx.Err() != nil {
					phase = "stopped"
				}
				a.log.fail(profile, "쿠키 쌓기 실패: "+err.Error())
				emit(WarmProgress{Index: index, Total: len(names), Profile: profile, Phase: phase, Message: err.Error()})
				return
			}
			_ = writeWarmLog(report)
			hit := len(report.TargetsHit)
			a.log.add(profile, fmt.Sprintf("쿠키 쌓기 끝: %d분, 방문 %d, 목표 %d",
				report.Seconds/60, len(report.Actions), hit))
			emit(WarmProgress{
				Index: index, Total: len(names), Profile: profile, Phase: "done",
				Seconds: report.Seconds, Visits: len(report.Actions),
			})
		}()
	}
	wg.Wait()
	if ctx.Err() != nil {
		a.log.add("", "쿠키 쌓기 중지")
		emit(WarmProgress{Total: len(names), Phase: "stopped"})
		return
	}
	msg := fmt.Sprintf("쿠키 쌓기 끝: %d개 중 실패 %d", len(names), failed)
	if failed > 0 {
		a.log.fail("", msg)
	} else {
		a.log.add("", msg)
	}
	emit(WarmProgress{Total: len(names), Phase: "done", Message: fmt.Sprintf("실패 %d", failed)})
}
