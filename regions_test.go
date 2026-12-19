package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestRegionSaveListDelete(t *testing.T) {
	dir := t.TempDir()
	s := openRegions(filepath.Join(dir, "regions.json"))

	r, err := s.save(Region{
		Name: "일산서구", Keywords: []string{"일산 도어락", "  ", "일산 도어락", "도어락 순위"},
		TargetGdids: []string{"2028157751", "abc", "2028157751"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if r.ID == "" || r.UpdatedAt == "" {
		t.Fatalf("id/updatedAt empty: %+v", r)
	}
	if len(r.Keywords) != 2 || r.Keywords[0] != "일산 도어락" {
		t.Fatalf("keywords: %#v", r.Keywords)
	}
	if len(r.TargetGdids) != 1 || r.TargetGdids[0] != "2028157751" {
		t.Fatalf("gdids: %#v", r.TargetGdids)
	}
	if len(r.Places) != 1 || r.Places[0].Gdid != "2028157751" {
		t.Fatalf("places: %#v", r.Places)
	}
	if r.Warm.MinutesMin != 4 || r.Warm.MinutesMax != 9 {
		t.Fatalf("warm defaults: %+v", r.Warm)
	}

	list, err := s.list()
	if err != nil || len(list) != 1 {
		t.Fatalf("list: %v %#v", err, list)
	}

	if _, err := s.save(Region{Name: "일산서구", Keywords: []string{"x"}}); err == nil {
		t.Fatal("duplicate name should fail")
	}

	r.Name = "동탄"
	r.Keywords = []string{"동탄 도어락"}
	r.Places = []Place{{Gdid: "3900825728", Name: "24시출장열쇠도어락고장수리잠긴문열기"}}
	if _, err := s.save(r); err != nil {
		t.Fatal(err)
	}
	got, ok := s.get(r.ID)
	if !ok || got.Name != "동탄" || len(got.Places) != 1 || got.Places[0].Name != "24시출장열쇠도어락고장수리잠긴문열기" || got.TargetGdids[0] != "3900825728" {
		t.Fatalf("get: %v %+v", ok, got)
	}

	if err := s.delete(r.ID); err != nil {
		t.Fatal(err)
	}
	if list, _ := s.list(); len(list) != 0 {
		t.Fatalf("after delete: %#v", list)
	}
}

func TestRegionSaveRejectsEmpty(t *testing.T) {
	s := openRegions(filepath.Join(t.TempDir(), "regions.json"))
	if _, err := s.save(Region{Name: "", Keywords: []string{"a"}}); err == nil {
		t.Fatal("empty name")
	}
	if _, err := s.save(Region{Name: "x", Keywords: nil}); err == nil {
		t.Fatal("empty keywords")
	}
}

func TestRegionBrokenFile(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "regions.json")
	if err := os.WriteFile(path, []byte("{not json"), 0o600); err != nil {
		t.Fatal(err)
	}
	s := openRegions(path)
	if _, err := s.list(); err == nil {
		t.Fatal("broken list should error")
	}
	if _, err := s.save(Region{Name: "x", Keywords: []string{"a"}}); err == nil {
		t.Fatal("broken save should error")
	}
	if _, err := os.Stat(path); err != nil {
		t.Fatal("original file must remain")
	}
}

func TestClampWarm(t *testing.T) {
	w := clampWarm(WarmSettings{MinutesMin: 0, MinutesMax: 100, WanderRatio: 0.1, StayMin: 1, StayMax: 1})
	if w.MinutesMax != 60 || w.WanderRatio != 0.4 || w.StayMin != 5 {
		t.Fatalf("%+v", w)
	}
}

func TestSanitizeFile(t *testing.T) {
	if got := sanitizeFile(`일산/서구:안드*`); got == "" || got == `일산/서구:안드*` {
		t.Fatalf("%q", got)
	}
}
