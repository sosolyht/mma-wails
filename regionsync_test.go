package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
)

// fakeRegionServer 는 서버의 /regions 를 흉내 낸다 (버전 검사 포함).
type fakeRegionServer struct {
	mu      sync.Mutex
	regions map[string]serverRegion
	order   []string
	rev     int64
	down    bool
}

func newFakeRegionServer() *fakeRegionServer {
	return &fakeRegionServer{regions: map[string]serverRegion{}}
}

func (f *fakeRegionServer) add(sr serverRegion) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if sr.Version == 0 {
		sr.Version = 1
	}
	if sr.Warm == nil {
		sr.Warm = json.RawMessage(`{}`)
	}
	f.regions[sr.ID] = sr
	f.order = append(f.order, sr.ID)
	f.rev++
}

func (f *fakeRegionServer) handler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()
		if f.down {
			w.WriteHeader(500)
			return
		}
		raw, _ := io.ReadAll(r.Body)
		id := strings.TrimPrefix(r.URL.Path, "/regions/")
		switch {
		case r.URL.Path == "/pcs/register":
			_, _ = w.Write([]byte(`{"token":"t","status":"approved"}`))
		case r.URL.Path == "/regions" && r.Method == http.MethodGet:
			list := []serverRegion{}
			for _, k := range f.order {
				if sr, ok := f.regions[k]; ok {
					list = append(list, sr)
				}
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"regions": list, "regionsRev": f.rev})
		case strings.HasPrefix(r.URL.Path, "/regions/") && r.Method == http.MethodPut:
			var in struct {
				Name        string          `json:"name"`
				Keywords    []string        `json:"keywords"`
				TargetGdids []string        `json:"targetGdids"`
				Places      []Place         `json:"places"`
				Warm        json.RawMessage `json:"warm"`
				BaseVersion int64           `json:"baseVersion"`
			}
			_ = json.Unmarshal(raw, &in)
			cur, exists := f.regions[id]
			if in.BaseVersion == 0 && exists || in.BaseVersion > 0 && exists && cur.Version != in.BaseVersion {
				w.WriteHeader(409)
				_ = json.NewEncoder(w).Encode(map[string]any{"code": "REGION_CONFLICT", "region": cur})
				return
			}
			if in.BaseVersion > 0 && !exists {
				w.WriteHeader(404)
				_, _ = w.Write([]byte(`{"code":"REGION_NOT_FOUND"}`))
				return
			}
			sr := serverRegion{ID: id, Name: in.Name, Keywords: in.Keywords, TargetGdids: in.TargetGdids, Places: in.Places, Warm: in.Warm, Version: cur.Version + 1, UpdatedAt: 1765800000000}
			if !exists {
				f.order = append(f.order, id)
			}
			f.regions[id] = sr
			f.rev++
			_ = json.NewEncoder(w).Encode(sr)
		case strings.HasPrefix(r.URL.Path, "/regions/") && r.Method == http.MethodDelete:
			cur, exists := f.regions[id]
			base, _ := strconv.ParseInt(r.URL.Query().Get("baseVersion"), 10, 64)
			if !exists {
				w.WriteHeader(404)
				_, _ = w.Write([]byte(`{"code":"REGION_NOT_FOUND"}`))
				return
			}
			if cur.Version != base {
				w.WriteHeader(409)
				_ = json.NewEncoder(w).Encode(map[string]any{"code": "REGION_CONFLICT", "region": cur})
				return
			}
			delete(f.regions, id)
			f.rev++
			w.WriteHeader(204)
		default:
			w.WriteHeader(404)
		}
	})
}

func newRegionApp(t *testing.T, f *fakeRegionServer) *App {
	t.Helper()
	srv := httptest.NewServer(f.handler())
	t.Cleanup(srv.Close)
	dir := t.TempDir()
	a := &App{log: openActivity(filepath.Join(dir, "activity.log")), regions: openRegions(filepath.Join(dir, "regions.json"))}
	a.link = newServerLink(dir, srv.Client(), srv.URL, func() string { return "" }, "1.0.0")
	return a
}

const regID1 = "11111111-1111-4111-8111-111111111111"

// 새 PC: 서버의 지역을 그대로 받는다 (키워드·gdid·워밍 설정 포함).
func TestSyncRegionsPullsServerList(t *testing.T) {
	f := newFakeRegionServer()
	f.add(serverRegion{ID: regID1, Name: "서울", Keywords: []string{"맛집"}, TargetGdids: []string{"123"}, Warm: json.RawMessage(`{"minutesMin":6,"minutesMax":8}`)})
	a := newRegionApp(t, f)
	if err := a.syncRegions(context.Background()); err != nil {
		t.Fatal(err)
	}
	list, _ := a.regions.list()
	if len(list) != 1 || list[0].Name != "서울" || list[0].Version != 1 || list[0].TargetGdids[0] != "123" || list[0].Warm.MinutesMin != 6 {
		t.Fatalf("%+v", list)
	}
	if a.regions.revision() != f.rev || !a.regionsSynced.Load() {
		t.Fatal("rev/synced not set")
	}
}

// 이 기능 이전에 만든 지역(Version 0)은 서버에 올라간다.
func TestSyncRegionsUploadsLegacy(t *testing.T) {
	f := newFakeRegionServer()
	a := newRegionApp(t, f)
	local, err := a.regions.save(Region{Name: "부산", Keywords: []string{"국밥"}, TargetGdids: []string{"9"}})
	if err != nil {
		t.Fatal(err)
	}
	if err := a.syncRegions(context.Background()); err != nil {
		t.Fatal(err)
	}
	if sr, ok := f.regions[local.ID]; !ok || sr.Name != "부산" || sr.Keywords[0] != "국밥" {
		t.Fatalf("server %+v", f.regions)
	}
	if list, _ := a.regions.list(); len(list) != 1 || list[0].Version != 1 {
		t.Fatalf("%+v", list)
	}
}

// 저장은 서버에 먼저 하고, 사본에는 서버가 준 버전으로 남는다.
func TestSaveRegionGoesToServer(t *testing.T) {
	f := newFakeRegionServer()
	a := newRegionApp(t, f)
	r, err := a.SaveRegion(Region{Name: "대구", Keywords: []string{"막창"}})
	if err != nil {
		t.Fatal(err)
	}
	if r.Version != 1 || f.regions[r.ID].Name != "대구" {
		t.Fatalf("r=%+v server=%+v", r, f.regions)
	}
	r.Keywords = []string{"막창", "찜닭"}
	r.Places = []Place{{Gdid: "3703002852", Name: "군자24시출장도어락설치열쇠고장현관문수리잠긴문열기"}}
	r2, err := a.SaveRegion(r)
	if err != nil || r2.Version != 2 || len(f.regions[r.ID].Keywords) != 2 {
		t.Fatalf("r2=%+v err=%v", r2, err)
	}
	if len(f.regions[r.ID].Places) != 1 || f.regions[r.ID].Places[0].Name == "" || f.regions[r.ID].TargetGdids[0] != "3703002852" {
		t.Fatalf("places not stored: %+v", f.regions[r.ID])
	}
}

// 다른 PC가 먼저 바꿨으면 충돌: 최신 내용으로 바꿔 놓고 알린다.
func TestSaveRegionConflictLoadsLatest(t *testing.T) {
	f := newFakeRegionServer()
	a := newRegionApp(t, f)
	r, err := a.SaveRegion(Region{Name: "대구", Keywords: []string{"막창"}})
	if err != nil {
		t.Fatal(err)
	}
	f.mu.Lock() // 다른 PC가 고침
	cur := f.regions[r.ID]
	cur.Keywords, cur.Version = []string{"다른PC키워드"}, cur.Version+1
	f.regions[r.ID] = cur
	f.mu.Unlock()
	r.Keywords = []string{"내가 고침"}
	if _, err := a.SaveRegion(r); err != errRegionConflict {
		t.Fatalf("err=%v", err)
	}
	if list, _ := a.regions.list(); list[0].Keywords[0] != "다른PC키워드" || list[0].Version != 2 {
		t.Fatalf("%+v", list)
	}
}

// 서버에 닿지 않으면 저장하지 않는다 (사본이 서버와 어긋나지 않게).
func TestSaveRegionServerDownSavesNothing(t *testing.T) {
	f := newFakeRegionServer()
	a := newRegionApp(t, f)
	f.down = true
	_, err := a.SaveRegion(Region{Name: "광주", Keywords: []string{"떡갈비"}})
	if err == nil || !strings.Contains(err.Error(), "서버에 저장하지 못했습니다") {
		t.Fatalf("err=%v", err)
	}
	if list, _ := a.regions.list(); len(list) != 0 {
		t.Fatalf("저장되면 안 된다: %+v", list)
	}
}

func TestDeleteRegionConflictAndGone(t *testing.T) {
	f := newFakeRegionServer()
	a := newRegionApp(t, f)
	r, _ := a.SaveRegion(Region{Name: "인천", Keywords: []string{"짜장"}})
	f.mu.Lock()
	cur := f.regions[r.ID]
	cur.Version++
	f.regions[r.ID] = cur
	f.mu.Unlock()
	if err := a.DeleteRegion(r.ID); err != errRegionConflict {
		t.Fatalf("err=%v", err)
	}
	if err := a.DeleteRegion(r.ID); err != nil { // 이제 최신 버전
		t.Fatal(err)
	}
	if list, _ := a.regions.list(); len(list) != 0 || len(f.regions) != 0 {
		t.Fatalf("local=%+v server=%+v", list, f.regions)
	}
	// 다른 PC가 이미 지운 지역을 지우면 사본에서만 치운다
	r2, _ := a.SaveRegion(Region{Name: "울산", Keywords: []string{"고래"}})
	f.mu.Lock()
	delete(f.regions, r2.ID)
	f.mu.Unlock()
	if err := a.DeleteRegion(r2.ID); err != nil {
		t.Fatal(err)
	}
	if list, _ := a.regions.list(); len(list) != 0 {
		t.Fatalf("%+v", list)
	}
}

// 다른 PC가 지역을 바꾸면 하트비트 때 알아채고 받는다.
func TestHeartbeatPullsRegionsWhenRevChanges(t *testing.T) {
	f := newFakeRegionServer()
	a := newRegionApp(t, f)
	if err := a.syncRegions(context.Background()); err != nil {
		t.Fatal(err)
	}
	f.add(serverRegion{ID: regID1, Name: "서울", Keywords: []string{"맛집"}})
	if a.regions.revision() == f.rev {
		t.Fatal("rev should differ now")
	}
	if err := a.syncRegions(context.Background()); err != nil {
		t.Fatal(err)
	}
	if list, _ := a.regions.list(); len(list) != 1 {
		t.Fatalf("%+v", list)
	}
}
