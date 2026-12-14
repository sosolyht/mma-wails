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
		Headless bool `json:"headless"`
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
	dir, err := os.UserConfigDir()
	if err != nil {
		dir = "."
	}
	return filepath.Join(dir, "gnar", "state.json")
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
