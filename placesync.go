package main

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/wailsapp/wails/v2/pkg/runtime"
)

// 플레이스 창고는 서버 places 가 기준이다. 그룹 소속은 regions.places 에 남는다.

func (a *App) placesChanged() {
	if a.ctx != nil {
		runtime.EventsEmit(a.ctx, "places:changed")
	}
}

func (a *App) seedCatalog() error {
	if a.places == nil || a.places.broken() || a.regions == nil {
		return nil
	}
	list, err := a.places.list()
	if err != nil || len(list) > 0 {
		return err
	}
	regions, err := a.regions.list()
	if err != nil {
		return err
	}
	var seed []Place
	for _, r := range regions {
		seed = append(seed, fillPlaces(r).Places...)
	}
	if len(seed) == 0 {
		return nil
	}
	_, err = a.places.upsert(seed)
	return err
}

func catalogFromRegions(regions []Region, catalog []Place) []Place {
	have := map[string]bool{}
	for _, p := range catalog {
		have[p.Gdid] = true
	}
	var extra []Place
	for _, r := range regions {
		for _, p := range fillPlaces(r).Places {
			if p.Gdid == "" || have[p.Gdid] {
				continue
			}
			have[p.Gdid] = true
			extra = append(extra, p)
		}
	}
	return extra
}

type serverPlace struct {
	Gdid    string `json:"gdid"`
	BizName string `json:"bizName"`
}

func (a *App) uploadPlaces(ctx context.Context, list []Place) (int64, error) {
	var rev int64
	for i := 0; i < len(list); i += 500 {
		end := i + 500
		if end > len(list) {
			end = len(list)
		}
		body := make([]map[string]string, 0, end-i)
		for _, p := range list[i:end] {
			name := p.Name
			if name == "" {
				name = p.Gdid
			}
			body = append(body, map[string]string{"gdid": p.Gdid, "bizName": name})
		}
		var out struct {
			PlacesRev int64 `json:"placesRev"`
		}
		if err := a.link.do(ctx, http.MethodPost, "/places/import", map[string]any{"places": body}, &out); err != nil {
			return 0, err
		}
		rev = out.PlacesRev
	}
	return rev, nil
}

func (a *App) syncPlaces(ctx context.Context) error {
	if a.link == nil || a.places == nil || a.places.broken() {
		return nil
	}
	a.placeMu.Lock()
	defer a.placeMu.Unlock()
	if err := a.seedCatalog(); err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	var out struct {
		Places    []serverPlace `json:"places"`
		PlacesRev int64         `json:"placesRev"`
	}
	if err := a.link.do(ctx, http.MethodGet, "/places", nil, &out); err != nil {
		return err
	}
	list := make([]Place, 0, len(out.Places))
	for _, p := range out.Places {
		list = append(list, Place{Gdid: p.Gdid, Name: p.BizName})
	}
	local, err := a.places.list()
	if err != nil {
		return err
	}
	if len(list) == 0 && len(local) > 0 {
		rev, err := a.uploadPlaces(ctx, local)
		if err != nil {
			return err
		}
		out.PlacesRev = rev
		list = local
	} else if a.regions != nil {
		regions, err := a.regions.list()
		if err != nil {
			return err
		}
		if extra := catalogFromRegions(regions, list); len(extra) > 0 {
			rev, err := a.uploadPlaces(ctx, extra)
			if err != nil {
				return err
			}
			out.PlacesRev = rev
			list = append(list, extra...)
		}
	}
	changed, err := a.places.replace(list, out.PlacesRev)
	if err != nil {
		return err
	}
	a.placesSynced.Store(true)
	if changed {
		a.placesChanged()
	}
	return nil
}

func (a *App) listedPlaces() ([]ListedPlace, error) {
	if err := a.seedCatalog(); err != nil {
		return nil, err
	}
	catalog, err := a.places.list()
	if err != nil {
		return nil, err
	}
	regions, err := a.regions.list()
	if err != nil {
		return nil, err
	}
	return assignPlaces(catalog, regions), nil
}

// PlaceCatalog 는 창고 플레이스와 그룹 소속을 준다.
func (a *App) PlaceCatalog() ([]ListedPlace, error) {
	return a.listedPlaces()
}

// ImportPlaces 는 스마트플레이스 JSON을 창고에만 넣는다. 그룹에는 넣지 않는다.
func (a *App) ImportPlaces(raw string) (PlaceImport, error) {
	got, err := parsePlaceImport(raw)
	if err != nil {
		return got, err
	}
	a.placeMu.Lock()
	defer a.placeMu.Unlock()
	if a.link != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		rev, err := a.uploadPlaces(ctx, got.Places)
		if err != nil {
			return PlaceImport{}, errServerSave(err)
		}
		if _, err := a.places.upsert(got.Places); err != nil {
			return PlaceImport{}, err
		}
		cur, _ := a.places.list()
		if _, err := a.places.replace(cur, rev); err != nil {
			return PlaceImport{}, err
		}
	} else if _, err := a.places.upsert(got.Places); err != nil {
		return PlaceImport{}, err
	}
	a.placesChanged()
	return got, nil
}

// SavePlace 는 창고에 플레이스 하나를 넣거나 이름을 고친다.
func (a *App) SavePlace(gdid, name string) error {
	p, err := cleanPlace(gdid, name)
	if err != nil {
		return err
	}
	a.placeMu.Lock()
	defer a.placeMu.Unlock()
	if a.link != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		if _, err := a.uploadPlaces(ctx, []Place{p}); err != nil {
			return errServerSave(err)
		}
	}
	if _, err := a.places.upsert([]Place{p}); err != nil {
		return err
	}
	a.placesChanged()
	return nil
}

// MovePlaces 는 플레이스를 그룹 하나로 옮긴다. groupID 가 비면 미배정으로 뺀다.
func (a *App) MovePlaces(gdids []string, groupID string) error {
	want := cleanGdids(gdids)
	if len(want) == 0 {
		return errors.New("옮길 플레이스를 골라 주세요")
	}
	a.placeMu.Lock()
	defer a.placeMu.Unlock()
	if err := a.seedCatalog(); err != nil {
		return err
	}
	catalog, err := a.places.list()
	if err != nil {
		return err
	}
	byID := map[string]Place{}
	for _, p := range catalog {
		byID[p.Gdid] = p
	}
	regions, err := a.regions.list()
	if err != nil {
		return err
	}
	for _, r := range regions {
		for _, p := range fillPlaces(r).Places {
			if _, ok := byID[p.Gdid]; !ok {
				byID[p.Gdid] = p
			}
		}
	}
	moving := make([]Place, 0, len(want))
	for _, g := range want {
		p, ok := byID[g]
		if !ok {
			return errors.New("창고에 없는 플레이스입니다")
		}
		if p.Name == "" {
			p.Name = p.Gdid
		}
		moving = append(moving, p)
	}
	if _, err := a.places.upsert(moving); err != nil {
		return err
	}
	var target *Region
	if groupID != "" {
		for i := range regions {
			if regions[i].ID == groupID {
				target = &regions[i]
				break
			}
		}
		if target == nil {
			return errors.New("그룹을 찾을 수 없습니다")
		}
	}
	movingSet := map[string]bool{}
	for _, p := range moving {
		movingSet[p.Gdid] = true
	}
	next := make([]Region, len(regions))
	copy(next, regions)
	for i := range next {
		kept := make([]Place, 0, len(next[i].Places))
		for _, p := range fillPlaces(next[i]).Places {
			if !movingSet[p.Gdid] {
				kept = append(kept, p)
			}
		}
		next[i].Places = kept
		next[i].TargetGdids = gdidsOfPlaces(kept)
	}
	if target != nil {
		for i := range next {
			if next[i].ID != groupID {
				continue
			}
			next[i].Places = append(next[i].Places, moving...)
			next[i] = fillPlaces(next[i])
			if len(next[i].Places) > 200 {
				return errors.New("플레이스는 200개까지입니다")
			}
		}
	}
	for i := range next {
		before := fillPlaces(regions[i])
		after := fillPlaces(next[i])
		if samePlaces(before.Places, after.Places) {
			continue
		}
		after.Keywords = before.Keywords
		after.Warm = before.Warm
		after.Name = before.Name
		if a.link != nil {
			if _, err := a.saveRegionRemote(after); err != nil {
				return err
			}
		} else if _, err := a.regions.save(after); err != nil {
			return err
		}
	}
	a.placesChanged()
	a.regionsChanged()
	return nil
}

func samePlaces(a, b []Place) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i].Gdid != b[i].Gdid || a[i].Name != b[i].Name {
			return false
		}
	}
	return true
}
