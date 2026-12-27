package main

import (
	"math/rand"
	"path/filepath"
	"testing"
)

func TestWorkModeDefaultsAndPersists(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.json")
	s := openStore(path)
	if s.workMode() != "mix" {
		t.Fatalf("default %s", s.workMode())
	}
	if err := s.setWorkMode("ld"); err != nil {
		t.Fatal(err)
	}
	if openStore(path).workMode() != "ld" {
		t.Fatal("not persisted")
	}
	if err := s.setWorkMode("nope"); err != nil {
		t.Fatal(err)
	}
	if s.workMode() != "mix" {
		t.Fatalf("invalid became %s", s.workMode())
	}
}

func TestLdInstanceNameAndClash(t *testing.T) {
	if got := ldInstanceName("서울1"); got != "MMA-LD-서울1" {
		t.Fatalf("%s", got)
	}
	fp := newFingerprint(rand.New(rand.NewSource(1)))
	p, err := planLdProfile("폰A", "서울", "메모", []string{"기존"}, fp, 2)
	if err != nil {
		t.Fatal(err)
	}
	if p.Name != "폰A" || p.Group != "서울" || p.Note != "메모" || p.Index != 2 {
		t.Fatalf("%+v", p)
	}
	if p.IMEI != fp.IMEI || p.MAC != fp.MAC || p.AndroidID != fp.AndroidID || p.Model != fp.Model {
		t.Fatalf("fp %+v vs %+v", p, fp)
	}
	if p.Width != fp.Width || p.Height != fp.Height || p.DPI != fp.DPI {
		t.Fatalf("res %+v", p)
	}
	if _, err := planLdProfile("기존", "", "", []string{"기존"}, fp, 0); err == nil {
		t.Fatal("clash accepted")
	}
	if _, err := planLdProfile("  ", "", "", nil, fp, 0); err == nil {
		t.Fatal("empty name accepted")
	}
}

func TestLdStoreRerollKeepsRecord(t *testing.T) {
	s := openLdStore(filepath.Join(t.TempDir(), "ld-profiles.json"))
	fp := newFingerprint(rand.New(rand.NewSource(3)))
	p, err := planLdProfile("폰B", "", "", nil, fp, 1)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.put(p); err != nil {
		t.Fatal(err)
	}
	next := newFingerprint(rand.New(rand.NewSource(4)))
	if err := s.setFingerprint("폰B", next); err != nil {
		t.Fatal(err)
	}
	got, ok := openLdStore(s.path).get("폰B")
	if !ok {
		t.Fatal("missing")
	}
	if fingerprintOf(got) != next {
		t.Fatalf("got %+v want %+v", fingerprintOf(got), next)
	}
	if err := s.remove("폰B"); err != nil {
		t.Fatal(err)
	}
	if _, ok := s.get("폰B"); ok {
		t.Fatal("still there")
	}
}

func TestSplitWarmTasksByWorkMode(t *testing.T) {
	tasks := []warmTask{{profile: "anti"}, {profile: "ld1"}}
	isLd := func(name string) bool { return name == "ld1" }

	anti, ld := splitWarmTasks(tasks, isLd, "antibrow", true)
	if len(anti) != 1 || anti[0].profile != "anti" || len(ld) != 0 {
		t.Fatalf("antibrow anti=%v ld=%v", anti, ld)
	}
	anti, ld = splitWarmTasks(tasks, isLd, "ld", true)
	if len(anti) != 0 || len(ld) != 1 || ld[0].profile != "ld1" {
		t.Fatalf("ld anti=%v ld=%v", anti, ld)
	}
	anti, ld = splitWarmTasks(tasks, isLd, "mix", true)
	if len(anti) != 1 || len(ld) != 1 {
		t.Fatalf("mix anti=%v ld=%v", anti, ld)
	}
	anti, ld = splitWarmTasks(tasks, isLd, "mix", false)
	if len(anti) != 1 || anti[0].profile != "anti" || len(ld) != 0 {
		t.Fatalf("proxy anti=%v ld=%v", anti, ld)
	}
}

func TestQuickPlanAllowsLdCount(t *testing.T) {
	if err := (QuickPlan{LD: 1}).check(); err != nil {
		t.Fatal(err)
	}
	if err := (QuickPlan{Windows: 1, LD: 20}).check(); err != nil {
		t.Fatal(err)
	}
	if err := (QuickPlan{LD: 21}).check(); err == nil {
		t.Fatal("LD 21 accepted")
	}
	if err := (QuickPlan{LD: -1, Windows: 1}).check(); err == nil {
		t.Fatal("negative LD accepted")
	}
	list := []Profile{{Name: "LD 복제#1"}}
	if got := quickName(list, "ld"); got != "LD 복제#2" {
		t.Fatalf("%s", got)
	}
}
