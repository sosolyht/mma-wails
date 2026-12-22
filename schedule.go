package main

import (
	"encoding/json"
	"errors"
	"math"
	"math/rand"
	"os"
	"path/filepath"
	"sort"
	"time"
)

// cycleSample is one finished cycle: how long it really took and how many
// profiles it ran.
type cycleSample struct {
	Seconds int `json:"seconds"`
	Size    int `json:"size"`
}

// schedule is the repeat-cycle state kept in %AppData%\mma\schedule.json so a
// restarted app can carry on without asking. Pure data + pure helpers: no
// clock, no goroutines (times come in as Unix ms, randomness as *rand.Rand).
type schedule struct {
	RegionID       string         `json:"regionId"`
	Names          []string       `json:"names,omitempty"` // 골라서 시작한 프로필. 비면 RegionID 전체
	Cycles         int            `json:"cycles"`          // 0 = endless
	RestMin        int            `json:"restMin"`
	PctMin         int            `json:"pctMin"`
	PctMax         int            `json:"pctMax"`
	Cycle          int            `json:"cycle"`
	Phase          string         `json:"phase"` // "running" | "resting"
	RestUntil      int64          `json:"restUntil"`
	Picked         []string       `json:"picked"`
	Finished       []string       `json:"finished"`
	RunCounts      map[string]int `json:"runCounts"`
	CycleSamples   []cycleSample  `json:"cycleSamples"`
	StopAfterCycle bool           `json:"stopAfterCycle"`
	Failures       int            `json:"failures"` // failed cycles in a row
	Retry          bool           `json:"retry"`    // resting after a failed cycle: the next run is this same Cycle
	StartedAt      int64          `json:"startedAt"`
}

const (
	minRestMin     = 5
	restJitterMin  = 10
	startGapMs     = 4500
	minCorrectRate = 0.25
	maxCorrectRate = 4.0
)

func scheduleDefaults(s *schedule) {
	if s.PctMin <= 0 {
		s.PctMin = 50
	}
	if s.PctMax <= 0 {
		s.PctMax = 100
	}
	if s.PctMax < s.PctMin {
		s.PctMax = s.PctMin
	}
	// 0 = 휴식 없음. 1~4분은 5분으로 올린다.
	if s.RestMin < 0 {
		s.RestMin = 0
	} else if s.RestMin > 0 && s.RestMin < minRestMin {
		s.RestMin = minRestMin
	}
}

// pickProfiles chooses ceil(len(all)*r) profiles (r uniform in [pctMin,pctMax]
// percent, at least 1, at most limit when limit>0), fewest runs first, ties
// random. Same rng seed and input give the same result.
func pickProfiles(rng *rand.Rand, all []string, counts map[string]int, pctMin, pctMax, limit int) []string {
	if len(all) == 0 {
		return []string{}
	}
	if pctMax < pctMin {
		pctMax = pctMin
	}
	r := float64(pctMin) + rng.Float64()*float64(pctMax-pctMin)
	n := int(math.Ceil(float64(len(all)) * r / 100))
	if n < 1 {
		n = 1
	}
	if n > len(all) {
		n = len(all)
	}
	if limit > 0 && n > limit {
		n = limit
	}
	order := append([]string(nil), all...)
	rng.Shuffle(len(order), func(i, j int) { order[i], order[j] = order[j], order[i] })
	sort.SliceStable(order, func(i, j int) bool { return counts[order[i]] < counts[order[j]] })
	return order[:n]
}

// restFor is restMin ± 10 minutes, uniform, never under 5 minutes. restMin 0 = no rest.
func restFor(rng *rand.Rand, restMin int) time.Duration {
	if restMin <= 0 {
		return 0
	}
	lo, hi := restMin-restJitterMin, restMin+restJitterMin
	if lo < minRestMin {
		lo = minRestMin
	}
	if hi < lo {
		hi = lo
	}
	span := time.Duration(hi-lo) * time.Minute
	return time.Duration(lo)*time.Minute + time.Duration(rng.Float64()*float64(span))
}

// cycleModelMs is the uncorrected model for a whole cycle of n profiles:
// 4.5s stagger per profile plus one session upper bound.
func cycleModelMs(n, minutesMax int) float64 {
	return float64(n)*startGapMs + float64(minutesMax)*60*1000
}

// estimateCycle predicts when the current cycle ends (Unix ms). Model: profiles
// not yet started begin 4.5s apart and each lasts up to minutesMax; running ones
// end at start+minutesMax. With history the remaining model time is scaled by
// the mean over samples of actual/model(sample size), clamped to 0.25x..4x, so
// cycles of different sizes still inform the estimate.
func estimateCycle(remainingToStart, running int, startedAt []int64, minutesMin, minutesMax int, now int64, past []cycleSample) int64 {
	_ = minutesMin // the session upper bound is what ends a cycle
	sessionMs := int64(minutesMax) * 60 * 1000
	end := now
	if remainingToStart > 0 {
		end = now + int64(remainingToStart)*startGapMs + sessionMs
	}
	for _, st := range startedAt {
		if e := st + sessionMs; e > end {
			end = e
		}
	}
	if end < now {
		end = now
	}
	sum, cnt := 0.0, 0
	for _, p := range past {
		if m := cycleModelMs(p.Size, minutesMax); p.Size > 0 && p.Seconds > 0 && m > 0 {
			sum += float64(p.Seconds) * 1000 / m
			cnt++
		}
	}
	if cnt == 0 {
		return end
	}
	ratio := math.Max(minCorrectRate, math.Min(maxCorrectRate, sum/float64(cnt)))
	return now + int64(float64(end-now)*ratio)
}

// estimateAll predicts when the whole run ends: the current cycle's end plus
// the remaining cycles × (avg cycle + average rest). 0 when endless.
func estimateAll(s schedule, cycleEnds int64, avgCycleSec int, now int64) int64 {
	if s.Cycles <= 0 {
		return 0
	}
	left := s.Cycles - s.Cycle
	if left <= 0 {
		return cycleEnds
	}
	perMs := (int64(avgCycleSec) + int64(s.RestMin)*60) * 1000
	return cycleEnds + int64(left)*perMs
}

func schedulePath() string { return filepath.Join(appDir(), "schedule.json") }

// loadSchedule returns (nil, nil) when there is no file, and an error (file
// untouched) when it is not valid JSON.
func loadSchedule(path string) (*schedule, error) {
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var s schedule
	if err := json.Unmarshal(data, &s); err != nil {
		return nil, err
	}
	return &s, nil
}

// save writes atomically (temp file + rename), mode 0600.
func (s *schedule) save(path string) error {
	data, err := json.MarshalIndent(s, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

func clearSchedule(path string) error {
	if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}
