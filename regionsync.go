package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"github.com/wailsapp/wails/v2/pkg/runtime"
)

// 지역(키워드·gdid·워밍 설정)은 서버가 기준이다. 이 PC의 regions.json 은 마지막으로 받은 사본이다.
// 저장·삭제는 서버에 먼저 하고(버전 검사), 다른 PC가 바꾸면 하트비트의 regionsRev 로 알아채 다시 받는다.

var (
	errRegionConflict = errors.New("다른 PC가 먼저 바꿨습니다. 최신 내용으로 불러왔으니 확인한 뒤 다시 저장해 주세요")
	errRegionGone     = errors.New("다른 PC에서 이미 지운 그룹입니다")
)

// serverRegion 은 서버가 주는 지역 (updatedAt 은 Unix 밀리초).
type serverRegion struct {
	ID          string          `json:"id"`
	Name        string          `json:"name"`
	Keywords    []string        `json:"keywords"`
	TargetGdids []string        `json:"targetGdids"`
	Places      []Place         `json:"places"`
	Warm        json.RawMessage `json:"warm"`
	Version     int64           `json:"version"`
	UpdatedAt   int64           `json:"updatedAt"`
}

func (s serverRegion) toRegion() Region {
	var w WarmSettings
	_ = json.Unmarshal(s.Warm, &w)
	r := fillPlaces(Region{
		ID: s.ID, Name: s.Name, Keywords: nonNilStrings(s.Keywords), TargetGdids: nonNilStrings(s.TargetGdids),
		Places: s.Places, Warm: clampWarm(w), Version: s.Version,
	})
	if s.UpdatedAt > 0 {
		r.UpdatedAt = time.UnixMilli(s.UpdatedAt).Format(time.RFC3339)
	}
	return r
}

func (s *regionStore) revision() int64 {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.data.Rev
}

func (s *regionStore) version(id string) int64 {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, x := range s.data.Regions {
		if x.ID == id {
			return x.Version
		}
	}
	return 0
}

// unsynced 는 서버에 아직 올리지 않은 지역 (이 기능 이전에 만든 지역 포함).
func (s *regionStore) unsynced() []Region {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []Region
	for _, x := range s.data.Regions {
		if x.Version == 0 {
			out = append(out, x)
		}
	}
	return out
}

// prepare 는 저장하지 않고 입력만 검사·정리한다 (새 지역이면 ID 를 만든다).
func (s *regionStore) prepare(r Region) (Region, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.broken() {
		return Region{}, errors.New("깨진 그룹 파일은 덮어쓰지 않습니다")
	}
	r, _, err := s.normalizeLocked(r)
	return r, err
}

// upsertSynced 는 서버가 준 지역을 그대로 넣는다 (있으면 바꾼다).
func (s *regionStore) upsertSynced(r Region) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.broken() {
		return errors.New("깨진 그룹 파일은 덮어쓰지 않습니다")
	}
	for i, x := range s.data.Regions {
		if x.ID == r.ID {
			s.data.Regions[i] = r
			return s.saveLocked()
		}
	}
	s.data.Regions = append(s.data.Regions, r)
	return s.saveLocked()
}

func (s *regionStore) removeID(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.broken() {
		return errors.New("깨진 그룹 파일은 덮어쓰지 않습니다")
	}
	next := s.data.Regions[:0]
	for _, x := range s.data.Regions {
		if x.ID != id {
			next = append(next, x)
		}
	}
	s.data.Regions = next
	return s.saveLocked()
}

// applyServer 는 서버 목록으로 사본을 바꾼다. 서버에 올리지 못한 지역(Version 0)은 남긴다.
// 목록이 바뀌었으면 true.
func (s *regionStore) applyServer(list []Region, rev int64) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.broken() {
		return false, errors.New("깨진 그룹 파일은 덮어쓰지 않습니다")
	}
	before, _ := json.Marshal(s.data.Regions)
	seen := map[string]bool{}
	next := make([]Region, 0, len(list))
	for _, r := range list {
		seen[r.ID] = true
		next = append(next, r)
	}
	for _, x := range s.data.Regions {
		if x.Version == 0 && !seen[x.ID] {
			next = append(next, x)
		}
	}
	s.data.Regions = next
	s.data.Rev = rev
	after, _ := json.Marshal(s.data.Regions)
	return string(before) != string(after), s.saveLocked()
}

func (a *App) regionsChanged() {
	if a.ctx != nil {
		runtime.EventsEmit(a.ctx, "regions:changed")
	}
}

type regionBody struct {
	Name        string       `json:"name"`
	Keywords    []string     `json:"keywords"`
	TargetGdids []string     `json:"targetGdids"`
	Places      []Place      `json:"places"`
	Warm        WarmSettings `json:"warm"`
	BaseVersion int64        `json:"baseVersion"`
}

func putBody(r Region, base int64) regionBody {
	r = fillPlaces(r)
	places := r.Places
	if places == nil {
		places = []Place{}
	}
	return regionBody{Name: r.Name, Keywords: r.Keywords, TargetGdids: nonNilStrings(r.TargetGdids), Places: places, Warm: r.Warm, BaseVersion: base}
}

func parseConflictRegion(data []byte) (Region, bool) {
	var e struct {
		Region *serverRegion `json:"region"`
	}
	if json.Unmarshal(data, &e) != nil || e.Region == nil {
		return Region{}, false
	}
	return e.Region.toRegion(), true
}

// saveRegionRemote 는 서버에 먼저 저장하고 성공하면 사본에 반영한다. 서버에 닿지 않으면 저장하지 않는다.
func (a *App) saveRegionRemote(r Region) (Region, error) {
	a.regionMu.Lock()
	defer a.regionMu.Unlock()
	r, err := a.regions.prepare(r)
	if err != nil {
		return Region{}, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	status, data, err := a.link.doStatus(ctx, http.MethodPut, "/regions/"+r.ID, putBody(r, a.regions.version(r.ID)))
	if err != nil {
		return Region{}, errServerSave(err)
	}
	switch status {
	case http.StatusOK:
		var sr serverRegion
		if err := json.Unmarshal(data, &sr); err != nil {
			return Region{}, errServerSave(err)
		}
		saved := sr.toRegion()
		if err := a.regions.upsertSynced(saved); err != nil {
			return Region{}, err
		}
		return saved, nil
	case http.StatusConflict:
		if cur, ok := parseConflictRegion(data); ok {
			_ = a.regions.upsertSynced(cur)
			a.regionsChanged()
		}
		return Region{}, errRegionConflict
	case http.StatusNotFound:
		_ = a.regions.removeID(r.ID)
		a.regionsChanged()
		return Region{}, errRegionGone
	}
	return Region{}, errServerSave(errors.New("HTTP " + http.StatusText(status) + " " + errCode(data)))
}

func (a *App) deleteRegionRemote(id string) error {
	a.regionMu.Lock()
	defer a.regionMu.Unlock()
	base := a.regions.version(id)
	if base == 0 { // 서버에 올린 적 없는 지역
		return a.regions.delete(id)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	path := "/regions/" + id + "?baseVersion=" + i64s(base)
	status, data, err := a.link.doStatus(ctx, http.MethodDelete, path, nil)
	if err != nil {
		return errServerSave(err)
	}
	switch status {
	case http.StatusNoContent, http.StatusOK, http.StatusNotFound:
		return a.regions.removeID(id)
	case http.StatusConflict:
		if cur, ok := parseConflictRegion(data); ok {
			_ = a.regions.upsertSynced(cur)
			a.regionsChanged()
		}
		return errRegionConflict
	}
	return errServerSave(errors.New("HTTP " + i64s(int64(status)) + " " + errCode(data)))
}

func i64s(n int64) string {
	b, _ := json.Marshal(n)
	return string(b)
}

// syncRegions 는 서버의 지역으로 사본을 맞춘다. 서버에 없는 이 PC의 지역(기능 이전에 만든 것)은 먼저 올린다.
func (a *App) syncRegions(ctx context.Context) error {
	if a.link == nil || a.regions == nil || a.regions.broken() {
		return nil
	}
	a.regionMu.Lock()
	defer a.regionMu.Unlock()
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	for _, r := range a.regions.unsynced() {
		status, data, err := a.link.doStatus(ctx, http.MethodPut, "/regions/"+r.ID, putBody(r, 0))
		if err != nil {
			return err
		}
		if status == http.StatusOK {
			var sr serverRegion
			if json.Unmarshal(data, &sr) == nil {
				_ = a.regions.upsertSynced(sr.toRegion())
			}
		}
	}
	var out struct {
		Regions    []serverRegion `json:"regions"`
		RegionsRev int64          `json:"regionsRev"`
	}
	if err := a.link.do(ctx, http.MethodGet, "/regions", nil, &out); err != nil {
		return err
	}
	list := make([]Region, 0, len(out.Regions))
	for _, sr := range out.Regions {
		list = append(list, sr.toRegion())
	}
	changed, err := a.regions.applyServer(list, out.RegionsRev)
	if err != nil {
		return err
	}
	a.regionsSynced.Store(true)
	if changed {
		a.regionsChanged()
	}
	return nil
}
