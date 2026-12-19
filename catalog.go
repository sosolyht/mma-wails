package main

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"unicode/utf8"
)

// ListedPlace 는 창고의 플레이스와, 지금 들어 있는 그룹이다. 그룹이 없으면 둘 다 빈 값.
type ListedPlace struct {
	Gdid      string `json:"gdid"`
	Name      string `json:"name"`
	GroupID   string `json:"groupId"`
	GroupName string `json:"groupName"`
}

type placeStore struct {
	path string
	mu   sync.Mutex
	data struct {
		Rev    int64   `json:"rev"`
		Places []Place `json:"places"`
	}
}

func placesPath() string {
	return filepath.Join(appDir(), "places.json")
}

func openPlaces(path string) *placeStore {
	s := &placeStore{path: path}
	data, err := os.ReadFile(path)
	if err != nil {
		return s
	}
	if json.Unmarshal(data, &s.data) != nil {
		s.data.Places = nil
		s.path = path + ".broken"
	}
	s.data.Places = cleanPlaces(s.data.Places)
	return s
}

func (s *placeStore) broken() bool {
	return strings.HasSuffix(s.path, ".broken")
}

func (s *placeStore) revision() int64 {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.data.Rev
}

func (s *placeStore) list() ([]Place, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.broken() {
		return nil, errors.New("플레이스 파일이 깨져 있습니다. %AppData%\\mma\\places.json을 확인해 주세요")
	}
	out := make([]Place, len(s.data.Places))
	copy(out, s.data.Places)
	return out, nil
}

func (s *placeStore) saveLocked() error {
	if s.broken() {
		return errors.New("깨진 플레이스 파일은 덮어쓰지 않습니다")
	}
	if s.data.Places == nil {
		s.data.Places = []Place{}
	}
	data, err := json.MarshalIndent(s.data, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(s.path), 0o700); err != nil {
		return err
	}
	tmp := s.path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, s.path)
}

func (s *placeStore) replace(list []Place, rev int64) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.broken() {
		return false, errors.New("깨진 플레이스 파일은 덮어쓰지 않습니다")
	}
	next := cleanPlaces(list)
	before, _ := json.Marshal(s.data.Places)
	s.data.Places = next
	s.data.Rev = rev
	after, _ := json.Marshal(s.data.Places)
	return string(before) != string(after), s.saveLocked()
}

// upsert 는 이름만 고치고 새로 넣는다. 넣은 개수(새로·이름이 바뀐 것)를 돌려준다.
func (s *placeStore) upsert(add []Place) (int, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.broken() {
		return 0, errors.New("깨진 플레이스 파일은 덮어쓰지 않습니다")
	}
	idx := map[string]int{}
	for i, p := range s.data.Places {
		idx[p.Gdid] = i
	}
	changed := 0
	for _, p := range cleanPlaces(add) {
		if i, ok := idx[p.Gdid]; ok {
			if s.data.Places[i].Name != p.Name && p.Name != "" {
				s.data.Places[i].Name = p.Name
				changed++
			}
			continue
		}
		idx[p.Gdid] = len(s.data.Places)
		s.data.Places = append(s.data.Places, p)
		changed++
	}
	if changed == 0 {
		return 0, nil
	}
	return changed, s.saveLocked()
}

func (s *placeStore) has(gdid string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, p := range s.data.Places {
		if p.Gdid == gdid {
			return true
		}
	}
	return false
}

func cleanPlace(gdid, name string) (Place, error) {
	gdid = strings.TrimSpace(gdid)
	name = strings.Join(strings.Fields(name), " ")
	if !digitsOnly(gdid) || utf8.RuneCountInString(gdid) > 20 {
		return Place{}, errors.New("플레이스 id는 숫자로 넣어 주세요")
	}
	if name == "" || utf8.RuneCountInString(name) > 100 {
		return Place{}, errors.New("플레이스 이름은 1~100자로 넣어 주세요")
	}
	return Place{Gdid: gdid, Name: name}, nil
}

func assignPlaces(catalog []Place, regions []Region) []ListedPlace {
	where := map[string]Region{}
	for _, r := range regions {
		for _, p := range fillPlaces(r).Places {
			if _, ok := where[p.Gdid]; !ok {
				where[p.Gdid] = r
			}
		}
	}
	out := make([]ListedPlace, 0, len(catalog))
	seen := map[string]bool{}
	for _, p := range catalog {
		seen[p.Gdid] = true
		lp := ListedPlace{Gdid: p.Gdid, Name: p.Name}
		if r, ok := where[p.Gdid]; ok {
			lp.GroupID, lp.GroupName = r.ID, r.Name
			if lp.Name == "" {
				for _, rp := range r.Places {
					if rp.Gdid == p.Gdid && rp.Name != "" {
						lp.Name = rp.Name
					}
				}
			}
		}
		out = append(out, lp)
	}
	for _, r := range regions {
		for _, p := range fillPlaces(r).Places {
			if seen[p.Gdid] {
				continue
			}
			seen[p.Gdid] = true
			out = append(out, ListedPlace{Gdid: p.Gdid, Name: p.Name, GroupID: r.ID, GroupName: r.Name})
		}
	}
	return out
}
