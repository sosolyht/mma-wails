package main

import (
	"context"
	"testing"
)

func TestQuickNamesTakeTheFirstFreeNumber(t *testing.T) {
	for _, tc := range []struct {
		taken []string
		want  string
	}{
		{nil, "복제#1"},
		{[]string{"인스타03"}, "복제#1"},
		{[]string{"복제#1", "복제#2"}, "복제#3"},
		{[]string{"복제#2"}, "복제#1"},
	} {
		list := []Profile{}
		for _, n := range tc.taken {
			list = append(list, Profile{Name: n})
		}
		if got := quickName(list); got != tc.want {
			t.Errorf("quickName(%v) = %q, want %q", tc.taken, got, tc.want)
		}
	}
}

func TestQuickCreateTakesARealDesktop(t *testing.T) {
	conn, fake := newFakeBridge(t, nil)
	c := newAntibrowClient(t.TempDir(), func() string { return "k" })
	c.conn = conn
	type answer struct {
		name string
		err  error
	}
	done := make(chan answer, 1)
	go func() {
		name, err := c.QuickCreate(context.Background())
		done <- answer{name, err}
	}()
	req := fake.next(t)
	if req["method"] != "list" {
		t.Fatalf("first call = %+v", req)
	}
	fake.write(t, map[string]any{"id": req["id"], "ok": true, "result": map[string]any{"profiles": []map[string]any{{"name": "복제#1"}}}})
	req = fake.next(t)
	params, _ := req["params"].(map[string]any)
	fp, _ := params["fingerprint"].(map[string]any)
	if req["method"] != "create" || params["profile"] != "복제#2" || fp["device"] != "desktop" || fp["real"] != true {
		t.Fatalf("second call = %+v", req)
	}
	fake.write(t, map[string]any{"id": req["id"], "ok": true, "result": map[string]any{}})
	if got := <-done; got.err != nil || got.name != "복제#2" {
		t.Fatalf("got %+v", got)
	}
}

func TestNamesAreSortedByTheirNumbers(t *testing.T) {
	for _, tc := range []struct {
		a, b string
		want bool
	}{
		{"복제#2", "복제#10", true},
		{"복제#10", "복제#2", false},
		{"a", "b", true},
		{"a1", "a1", false},
		{"a", "a1", true},
		{"인스타03", "인스타4", true},
	} {
		if got := nameLess(tc.a, tc.b); got != tc.want {
			t.Errorf("nameLess(%q, %q) = %v", tc.a, tc.b, got)
		}
	}
}
