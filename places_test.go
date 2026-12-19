package main

import "testing"

func TestParsePlaceImportSkipsSuspended(t *testing.T) {
	raw := `[
	  {"smartplaceBusiness":{"id":"3703002852","name":"군자24시출장도어락설치열쇠고장현관문수리잠긴문열기","placeStatusCode":"APPROVED","isHidden":false,"inspectionStatus":{"code":"NORMAL"}}},
	  {"smartplaceBusiness":{"id":"3639643054","name":"노원24시출장도어락설치열쇠고장현관문수리게이트맨잠긴문","placeStatusCode":"REVIEW","isHidden":false,"inspectionStatus":{"code":"CREATE_SUSPENDED"}}},
	  {"smartplaceBusiness":{"id":"3515790099","name":"중랑구24시출장열쇠도어락고장수리잠긴문열기","placeStatusCode":"APPROVED","isHidden":false,"inspectionStatus":{"code":"NORMAL"}}}
	]`
	got, err := parsePlaceImport(raw)
	if err != nil {
		t.Fatal(err)
	}
	if len(got.Places) != 2 || got.Places[0].Gdid != "3703002852" || got.Places[1].Name != "중랑구24시출장열쇠도어락고장수리잠긴문열기" {
		t.Fatalf("places: %+v", got.Places)
	}
	if got.Skipped != 1 || len(got.SkippedNames) != 1 {
		t.Fatalf("skipped: %+v", got)
	}
}

func TestParsePlaceImportOneObject(t *testing.T) {
	got, err := parsePlaceImport(`{"smartplaceBusiness":{"id":"3770510121","name":"일산24출장도어락설치고장수리게이트맨","placeStatusCode":"APPROVED"}}`)
	if err != nil || len(got.Places) != 1 || got.Places[0].Gdid != "3770510121" {
		t.Fatalf("%+v %v", got, err)
	}
}

func TestParsePlaceImportRejectsEmpty(t *testing.T) {
	if _, err := parsePlaceImport(" "); err == nil {
		t.Fatal("empty")
	}
	if _, err := parsePlaceImport(`[{"smartplaceBusiness":{"id":"1","name":"x","placeStatusCode":"REVIEW","inspectionStatus":{"code":"CREATE_SUSPENDED"}}}]`); err == nil {
		t.Fatal("all skipped")
	}
}
