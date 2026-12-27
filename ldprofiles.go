package main

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
)

type ldProfile struct {
	Name         string `json:"name"`
	Group        string `json:"group"`
	Note         string `json:"note"`
	Index        int    `json:"index"`
	Manufacturer string `json:"manufacturer"`
	Model        string `json:"model"`
	IMEI         string `json:"imei"`
	IMSI         string `json:"imsi"`
	AndroidID    string `json:"androidId"`
	MAC          string `json:"mac"`
	Serial       string `json:"serial"`
	Width        int    `json:"width"`
	Height       int    `json:"height"`
	DPI          int    `json:"dpi"`
}

type ldStore struct {
	path string
	mu   sync.Mutex
	list []ldProfile
}

func ldProfilesPath() string {
	return filepath.Join(appDir(), "ld-profiles.json")
}

func openLdStore(path string) *ldStore {
	s := &ldStore{path: path}
	if data, err := os.ReadFile(path); err == nil {
		_ = json.Unmarshal(data, &s.list)
	}
	return s
}

func (s *ldStore) saveLocked() error {
	data, err := json.MarshalIndent(s.list, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(s.path), 0o700); err != nil {
		return err
	}
	return os.WriteFile(s.path, data, 0o600)
}

func (s *ldStore) all() []ldProfile {
	if s == nil {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]ldProfile, len(s.list))
	copy(out, s.list)
	return out
}

func (s *ldStore) get(name string) (ldProfile, bool) {
	if s == nil {
		return ldProfile{}, false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, p := range s.list {
		if p.Name == name {
			return p, true
		}
	}
	return ldProfile{}, false
}

func (s *ldStore) put(p ldProfile) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i, cur := range s.list {
		if cur.Name == p.Name {
			s.list[i] = p
			return s.saveLocked()
		}
	}
	s.list = append(s.list, p)
	return s.saveLocked()
}

func (s *ldStore) remove(name string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := s.list[:0]
	for _, p := range s.list {
		if p.Name != name {
			out = append(out, p)
		}
	}
	s.list = out
	return s.saveLocked()
}

func (s *ldStore) setFingerprint(name string, fp ldFingerprint) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for i, p := range s.list {
		if p.Name != name {
			continue
		}
		s.list[i] = withFingerprint(p, fp)
		return s.saveLocked()
	}
	return errors.New("LD 프로필이 없습니다")
}

func ldInstanceName(profile string) string {
	return "MMA-LD-" + strings.TrimSpace(profile)
}

func isMMALdName(name string) bool {
	return strings.HasPrefix(name, "MMA-LD-")
}

func fingerprintOf(p ldProfile) ldFingerprint {
	return ldFingerprint{
		Manufacturer: p.Manufacturer,
		Model:        p.Model,
		IMEI:         p.IMEI,
		IMSI:         p.IMSI,
		AndroidID:    p.AndroidID,
		MAC:          p.MAC,
		Serial:       p.Serial,
		Width:        p.Width,
		Height:       p.Height,
		DPI:          p.DPI,
	}
}

func withFingerprint(p ldProfile, fp ldFingerprint) ldProfile {
	p.Manufacturer = fp.Manufacturer
	p.Model = fp.Model
	p.IMEI = fp.IMEI
	p.IMSI = fp.IMSI
	p.AndroidID = fp.AndroidID
	p.MAC = fp.MAC
	p.Serial = fp.Serial
	p.Width = fp.Width
	p.Height = fp.Height
	p.DPI = fp.DPI
	return p
}

func planLdProfile(name, group, note string, taken []string, fp ldFingerprint, index int) (ldProfile, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return ldProfile{}, errors.New("이름을 입력해 주세요")
	}
	for _, t := range taken {
		if t == name {
			return ldProfile{}, errors.New("같은 이름의 프로필이 있습니다")
		}
	}
	return withFingerprint(ldProfile{
		Name:  name,
		Group: strings.TrimSpace(group),
		Note:  strings.TrimSpace(note),
		Index: index,
	}, fp), nil
}

func identityFromLd(fp ldFingerprint) Identity {
	return Identity{
		Device:       "ld",
		OS:           "Android",
		Screen:       strconv.Itoa(fp.Width) + "×" + strconv.Itoa(fp.Height),
		Model:        fp.Model,
		Manufacturer: fp.Manufacturer,
		IMEI:         fp.IMEI,
		MAC:          fp.MAC,
		AndroidID:    fp.AndroidID,
	}
}

func (p ldProfile) asProfile(running bool) Profile {
	return Profile{
		UUID:    p.Name,
		Name:    p.Name,
		Group:   p.Group,
		Note:    p.Note,
		Device:  "ld",
		Running: running,
	}
}

func splitWarmTasks(tasks []warmTask, isLd func(string) bool, mode string, tether bool) (anti, ld []warmTask) {
	mode = normWorkMode(mode)
	for _, t := range tasks {
		ldProf := isLd(t.profile)
		if ldProf {
			if tether && mode != "antibrow" {
				ld = append(ld, t)
			}
			continue
		}
		if tether && mode == "ld" {
			continue
		}
		anti = append(anti, t)
	}
	return anti, ld
}
