package main

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
)

// WarmSettings is how long one profile browses in a cookie-bot session.
type WarmSettings struct {
	MinutesMin  int     `json:"minutesMin"`
	MinutesMax  int     `json:"minutesMax"`
	WanderRatio float64 `json:"wanderRatio"`
	StayMin     int     `json:"stayMin"`
	StayMax     int     `json:"stayMax"`
	Images      bool    `json:"images"`
}

// Place is one target business in a group. Name is the SmartPlace listing title.
type Place struct {
	Gdid string `json:"gdid"`
	Name string `json:"name"`
}

// Region is a local group of keywords and target places for cookie warming.
type Region struct {
	ID          string       `json:"id"`
	Name        string       `json:"name"`
	Keywords    []string     `json:"keywords"`
	TargetGdids []string     `json:"targetGdids"`
	Places      []Place      `json:"places"`
	Warm        WarmSettings `json:"warm"`
	UpdatedAt   string       `json:"updatedAt"`
	Version     int64        `json:"version"` // 서버 버전. 0 = 아직 서버에 올리지 않음
}

type regionStore struct {
	path string
	mu   sync.Mutex
	data struct {
		Version int      `json:"version"`
		Rev     int64    `json:"rev"` // 마지막으로 받은 서버 regionsRev
		Regions []Region `json:"regions"`
	}
}

func regionsPath() string {
	return filepath.Join(appDir(), "regions.json")
}

func openRegions(path string) *regionStore {
	s := &regionStore{path: path}
	s.data.Version = 1
	data, err := os.ReadFile(path)
	if err != nil {
		return s
	}
	if json.Unmarshal(data, &s.data) != nil {
		// broken file: keep empty in memory; Save will not overwrite until load succeeds
		s.data.Regions = nil
		s.path = path + ".broken"
	}
	if s.data.Version == 0 {
		s.data.Version = 1
	}
	return s
}

func (s *regionStore) broken() bool {
	return strings.HasSuffix(s.path, ".broken")
}

func (s *regionStore) list() ([]Region, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.broken() {
		return nil, errors.New("그룹 파일이 깨져 있습니다. %AppData%\\mma\\regions.json을 확인해 주세요")
	}
	out := make([]Region, len(s.data.Regions))
	for i, r := range s.data.Regions {
		out[i] = fillPlaces(r)
	}
	return out, nil
}

func (s *regionStore) saveLocked() error {
	if s.broken() {
		return errors.New("깨진 그룹 파일은 덮어쓰지 않습니다")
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

func cleanKeywords(in []string) []string {
	seen := map[string]bool{}
	out := make([]string, 0, len(in))
	for _, k := range in {
		k = strings.Join(strings.Fields(k), " ")
		if k == "" || seen[k] {
			continue
		}
		seen[k] = true
		out = append(out, k)
	}
	return out
}

func cleanPlaces(in []Place) []Place {
	seen := map[string]bool{}
	out := make([]Place, 0, len(in))
	for _, p := range in {
		gdid := strings.TrimSpace(p.Gdid)
		name := strings.Join(strings.Fields(p.Name), " ")
		if gdid == "" || seen[gdid] || !digitsOnly(gdid) || utf8.RuneCountInString(gdid) > 20 {
			continue
		}
		if utf8.RuneCountInString(name) > 100 {
			name = string([]rune(name)[:100])
		}
		seen[gdid] = true
		out = append(out, Place{Gdid: gdid, Name: name})
	}
	return out
}

func digitsOnly(g string) bool {
	if g == "" {
		return false
	}
	for _, r := range g {
		if r < '0' || r > '9' {
			return false
		}
	}
	return true
}

func placesFromGdids(gdids []string) []Place {
	out := make([]Place, 0, len(gdids))
	for _, g := range gdids {
		out = append(out, Place{Gdid: g})
	}
	return out
}

func gdidsOfPlaces(places []Place) []string {
	out := make([]string, 0, len(places))
	for _, p := range places {
		out = append(out, p.Gdid)
	}
	return out
}

func fillPlaces(r Region) Region {
	r.TargetGdids = cleanGdids(r.TargetGdids)
	r.Places = cleanPlaces(r.Places)
	if len(r.Places) == 0 && len(r.TargetGdids) > 0 {
		r.Places = placesFromGdids(r.TargetGdids)
	}
	if len(r.Places) > 0 {
		r.TargetGdids = gdidsOfPlaces(r.Places)
	}
	if r.Places == nil {
		r.Places = []Place{}
	}
	if r.TargetGdids == nil {
		r.TargetGdids = []string{}
	}
	return r
}

func cleanGdids(in []string) []string {
	seen := map[string]bool{}
	out := make([]string, 0, len(in))
	for _, g := range in {
		g = strings.TrimSpace(g)
		if g == "" || seen[g] {
			continue
		}
		ok := true
		for _, r := range g {
			if r < '0' || r > '9' {
				ok = false
				break
			}
		}
		if !ok {
			continue
		}
		seen[g] = true
		out = append(out, g)
	}
	return out
}

func defaultWarm() WarmSettings {
	return WarmSettings{
		MinutesMin: 4, MinutesMax: 9, WanderRatio: 0.65,
		StayMin: 12, StayMax: 55, Images: false,
	}
}

func clampWarm(w WarmSettings) WarmSettings {
	d := defaultWarm()
	if w.MinutesMin == 0 && w.MinutesMax == 0 {
		w.MinutesMin, w.MinutesMax = d.MinutesMin, d.MinutesMax
	}
	if w.WanderRatio == 0 {
		w.WanderRatio = d.WanderRatio
	}
	if w.StayMin == 0 && w.StayMax == 0 {
		w.StayMin, w.StayMax = d.StayMin, d.StayMax
	}
	if w.MinutesMin < 1 {
		w.MinutesMin = 1
	}
	if w.MinutesMax > 60 {
		w.MinutesMax = 60
	}
	if w.MinutesMax < w.MinutesMin {
		w.MinutesMax = w.MinutesMin
	}
	if w.WanderRatio < 0.4 {
		w.WanderRatio = 0.4
	}
	if w.WanderRatio > 0.85 {
		w.WanderRatio = 0.85
	}
	if w.StayMin < 5 {
		w.StayMin = 5
	}
	if w.StayMax > 300 {
		w.StayMax = 300
	}
	if w.StayMax < w.StayMin {
		w.StayMax = w.StayMin
	}
	return w
}

// normalizeLocked 는 입력을 검사하고 다듬는다 (이름 중복 포함). 새 지역이면 ID 를 만들고 index 는 -1.
// 저장은 하지 않는다. s.mu 를 잡고 부른다.
func (s *regionStore) normalizeLocked(r Region) (Region, int, error) {
	r.Name = strings.TrimSpace(r.Name)
	if r.Name == "" || utf8.RuneCountInString(r.Name) > 50 {
		return Region{}, 0, errors.New("그룹 이름은 1~50자로 입력해 주세요")
	}
	r.Keywords = cleanKeywords(r.Keywords)
	if len(r.Keywords) == 0 {
		return Region{}, 0, errors.New("키워드를 하나 이상 넣어 주세요")
	}
	if len(r.Keywords) > 200 {
		return Region{}, 0, errors.New("키워드는 200개까지입니다")
	}
	r = fillPlaces(r)
	if len(r.Places) > 200 {
		return Region{}, 0, errors.New("플레이스는 200개까지입니다")
	}
	r.Warm = clampWarm(r.Warm)
	r.UpdatedAt = time.Now().Format(time.RFC3339)

	if r.ID == "" {
		for _, x := range s.data.Regions {
			if strings.EqualFold(x.Name, r.Name) {
				return Region{}, 0, errors.New("같은 이름의 그룹이 이미 있습니다")
			}
		}
		r.ID = uuid.NewString()
		return r, -1, nil
	}
	i := -1
	for j, x := range s.data.Regions {
		if x.ID == r.ID {
			i = j
		} else if strings.EqualFold(x.Name, r.Name) {
			return Region{}, 0, errors.New("같은 이름의 그룹이 이미 있습니다")
		}
	}
	if i < 0 {
		return Region{}, 0, errors.New("그룹을 찾을 수 없습니다")
	}
	return r, i, nil
}

func (s *regionStore) save(r Region) (Region, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.broken() {
		return Region{}, errors.New("깨진 그룹 파일은 덮어쓰지 않습니다")
	}
	r, i, err := s.normalizeLocked(r)
	if err != nil {
		return Region{}, err
	}
	if i < 0 {
		s.data.Regions = append(s.data.Regions, r)
	} else {
		r.Version = s.data.Regions[i].Version
		s.data.Regions[i] = r
	}
	if err := s.saveLocked(); err != nil {
		return Region{}, err
	}
	return r, nil
}

func (s *regionStore) delete(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.broken() {
		return errors.New("깨진 그룹 파일은 덮어쓰지 않습니다")
	}
	next := s.data.Regions[:0]
	found := false
	for _, x := range s.data.Regions {
		if x.ID == id {
			found = true
			continue
		}
		next = append(next, x)
	}
	if !found {
		return errors.New("그룹을 찾을 수 없습니다")
	}
	s.data.Regions = next
	return s.saveLocked()
}

func (s *regionStore) get(id string) (Region, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, x := range s.data.Regions {
		if x.ID == id {
			return fillPlaces(x), true
		}
	}
	return Region{}, false
}
