package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sync"
)

// store remembers the chosen start mode. Profiles come from the Antibrow SDK.
type store struct {
	path string

	mu    sync.Mutex
	state struct {
		Headless        bool   `json:"headless"`
		WarmConcurrency int    `json:"warmConcurrency"`
		AutostartOff    bool   `json:"autostartOff"` // 기본 켜짐: 끈 사람만 true
		Tether          bool   `json:"tether"`       // 기본 프록시. 이 PC에만 둔다
		WorkMode        string `json:"workMode"`     // antibrow | ld | mix. 기본 mix
	}
}

// openStore reads path; a missing or broken file starts empty.
func openStore(path string) *store {
	s := &store{path: path}
	if data, err := os.ReadFile(path); err == nil {
		_ = json.Unmarshal(data, &s.state)
	}
	return s
}

func statePath() string {
	return filepath.Join(appDir(), "state.json")
}

func (s *store) save() error {
	data, err := json.MarshalIndent(s.state, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(s.path), 0o700); err != nil {
		return err
	}
	return os.WriteFile(s.path, data, 0o600)
}

func (s *store) headless() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.state.Headless
}

func (s *store) setHeadless(v bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.state.Headless = v
	return s.save()
}

func (s *store) warmConcurrency() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.state.WarmConcurrency < 1 {
		return 2
	}
	return s.state.WarmConcurrency
}

func (s *store) setWarmConcurrency(n int) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if n < 1 {
		n = 1
	}
	if n > 10 {
		n = 10
	}
	s.state.WarmConcurrency = n
	return s.save()
}

func (s *store) autostartOn() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return !s.state.AutostartOff
}

func (s *store) setAutostart(on bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.state.AutostartOff = !on
	return s.save()
}

func (s *store) tether() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.state.Tether
}

func (s *store) setTether(v bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.state.Tether = v
	return s.save()
}

func (s *store) workMode() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return normWorkMode(s.state.WorkMode)
}

func (s *store) setWorkMode(mode string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.state.WorkMode = normWorkMode(mode)
	return s.save()
}
