package main

import (
	"path/filepath"
	"testing"
)

func TestCatalogImportMoveAndUnassign(t *testing.T) {
	dir := t.TempDir()
	a := &App{
		regions: openRegions(filepath.Join(dir, "regions.json")),
		places:  openPlaces(filepath.Join(dir, "places.json")),
	}
	g1, err := a.regions.save(Region{Name: "군자 사업자", Keywords: []string{"군자 도어락"}})
	if err != nil {
		t.Fatal(err)
	}
	g2, err := a.regions.save(Region{Name: "중랑 사업자", Keywords: []string{"중랑 도어락"}})
	if err != nil {
		t.Fatal(err)
	}
	raw := `[{"smartplaceBusiness":{"id":"3703002852","name":"군자24시출장도어락","placeStatusCode":"APPROVED"}},{"smartplaceBusiness":{"id":"3515790099","name":"중랑구24시출장열쇠","placeStatusCode":"APPROVED"}},{"smartplaceBusiness":{"id":"1","name":"숨김","placeStatusCode":"APPROVED","isHidden":true}}]`
	got, err := a.ImportPlaces(raw)
	if err != nil || len(got.Places) != 2 || got.Skipped != 1 {
		t.Fatalf("import %+v %v", got, err)
	}
	list, err := a.PlaceCatalog()
	if err != nil || len(list) != 2 || list[0].GroupID != "" {
		t.Fatalf("catalog %+v %v", list, err)
	}
	if err := a.MovePlaces([]string{"3703002852", "3515790099"}, g1.ID); err != nil {
		t.Fatal(err)
	}
	list, _ = a.PlaceCatalog()
	for _, p := range list {
		if p.GroupID != g1.ID {
			t.Fatalf("not in group: %+v", p)
		}
	}
	if err := a.MovePlaces([]string{"3515790099"}, g2.ID); err != nil {
		t.Fatal(err)
	}
	r1, _ := a.regions.get(g1.ID)
	r2, _ := a.regions.get(g2.ID)
	if len(r1.Places) != 1 || r1.Places[0].Gdid != "3703002852" || len(r2.Places) != 1 || r2.Places[0].Gdid != "3515790099" {
		t.Fatalf("moved g1=%+v g2=%+v", r1.Places, r2.Places)
	}
	if err := a.MovePlaces([]string{"3703002852"}, ""); err != nil {
		t.Fatal(err)
	}
	r1, _ = a.regions.get(g1.ID)
	if len(r1.Places) != 0 {
		t.Fatalf("still assigned %+v", r1.Places)
	}
	list, _ = a.PlaceCatalog()
	var free ListedPlace
	for _, p := range list {
		if p.Gdid == "3703002852" {
			free = p
		}
	}
	if free.GroupID != "" || free.Name == "" {
		t.Fatalf("unassigned %+v", free)
	}
}

func TestCatalogSeedsFromGroups(t *testing.T) {
	dir := t.TempDir()
	a := &App{
		regions: openRegions(filepath.Join(dir, "regions.json")),
		places:  openPlaces(filepath.Join(dir, "places.json")),
	}
	if _, err := a.regions.save(Region{
		Name: "군자 사업자", Keywords: []string{"군자"},
		Places: []Place{{Gdid: "3703002852", Name: "군자24시출장도어락"}},
	}); err != nil {
		t.Fatal(err)
	}
	list, err := a.PlaceCatalog()
	if err != nil || len(list) != 1 || list[0].GroupName != "군자 사업자" || list[0].Name == "" {
		t.Fatalf("%+v %v", list, err)
	}
}
