package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sort"
	"sync"
)

// store remembers the profiles 나르 has seen running and the chosen start mode.
type store struct {
	path string

	mu    sync.Mutex
	state struct {
		Headless bool              `json:"headless"`
		Profiles map[string]string `json:"profiles"` // uuid → name
	}
}

// openStore reads path; a missing or broken file starts empty.
func openStore(path string) *store {
	s := &store{path: path}
	if data, err := os.ReadFile(path); err == nil {
		_ = json.Unmarshal(data, &s.state)
	}
	if s.state.Profiles == nil {
		s.state.Profiles = map[string]string{}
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

// merge remembers the running profiles and appends the stopped ones by name.
func (s *store) merge(running []Profile) []Profile {
	s.mu.Lock()
	defer s.mu.Unlock()

	changed := false
	seen := map[string]bool{}
	all := make([]Profile, 0, len(running)+len(s.state.Profiles))
	for _, p := range running {
		seen[p.UUID] = true
		if s.state.Profiles[p.UUID] != p.Name {
			s.state.Profiles[p.UUID] = p.Name
			changed = true
		}
		all = append(all, p)
	}
	if changed {
		_ = s.save() // retried the next time something changes
	}

	first := len(all)
	for uuid, name := range s.state.Profiles {
		if !seen[uuid] {
			all = append(all, Profile{UUID: uuid, Name: name})
		}
	}
	stopped := all[first:]
	sort.Slice(stopped, func(i, j int) bool {
		if stopped[i].Name != stopped[j].Name {
			return stopped[i].Name < stopped[j].Name
		}
		return stopped[i].UUID < stopped[j].UUID
	})
	return all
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

func (s *store) add(name string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.state.Profiles[name]; ok {
		return nil
	}
	s.state.Profiles[name] = name
	return s.save()
}
