package main

import (
	"context"
	"errors"
	"reflect"
	"strings"
	"testing"
)

func TestQuickNamesTakeTheFirstFreeNumberOfTheirKind(t *testing.T) {
	for _, tc := range []struct {
		taken  []string
		device string
		want   string
	}{
		{nil, "desktop", "윈도우 복제#1"},
		{nil, "android", "안드로이드 복제#1"},
		{[]string{"윈도우 복제#1", "윈도우 복제#2"}, "desktop", "윈도우 복제#3"},
		{[]string{"윈도우 복제#1", "윈도우 복제#2"}, "android", "안드로이드 복제#1"},
		{[]string{"안드로이드 복제#2"}, "android", "안드로이드 복제#1"},
	} {
		list := []Profile{}
		for _, n := range tc.taken {
			list = append(list, Profile{Name: n})
		}
		if got := quickName(list, tc.device); got != tc.want {
			t.Errorf("quickName(%v, %s) = %q, want %q", tc.taken, tc.device, got, tc.want)
		}
	}
}

func TestAProxyInUseIsNotFree(t *testing.T) {
	pool := []proxy{{Label: "203.0.113.1:80"}, {Label: "203.0.113.2:80"}, {Label: "203.0.113.3:80"}, {Label: "203.0.113.4:80"}}
	got := freeProxies([]Profile{
		{Name: "a", Proxy: "203.0.113.1:80", NextProxy: "203.0.113.1:80"},
		// running on one, set to another for its next start: both are taken
		{Name: "b", Proxy: "203.0.113.2:80", NextProxy: "203.0.113.3:80"},
		{Name: "c"},
	}, pool)
	if !reflect.DeepEqual(got, []string{"203.0.113.4:80"}) {
		t.Fatalf("free = %v", got)
	}
}

// quickBridge is a client on a stand-in bridge that keeps what it is told to
// create. refuse, when set, can turn a creation down.
func quickBridge(t *testing.T, have []map[string]any, refuse func(name string) string) (*antibrowClient, *[]map[string]any) {
	conn, fake := newFakeBridge(t, nil)
	c := newAntibrowClient(t.TempDir(), func() string { return "k" })
	c.conn = conn
	created := &[]map[string]any{}
	go func() {
		for req := range fake.requests {
			reply := map[string]any{"id": req["id"], "ok": true}
			switch req["method"] {
			case "list":
				reply["result"] = map[string]any{"profiles": have}
			case "create":
				p := req["params"].(map[string]any)
				name := p["profile"].(string)
				if refuse != nil && refuse(name) != "" {
					reply["ok"], reply["error"] = false, refuse(name)
					break
				}
				*created = append(*created, p)
				have = append(have, map[string]any{"name": name, "proxy": p["proxy"], "nextProxy": p["proxy"]})
				reply["result"] = map[string]any{}
			}
			fake.write(t, reply)
		}
	}()
	return c, created
}

func never() bool { return false }

func TestQuickCreateMakesBothKindsEachWithItsOwnProxy(t *testing.T) {
	used := map[string]any{"name": "윈도우 복제#1", "proxy": "http://203.0.113.1:80", "nextProxy": "http://203.0.113.1:80"}
	c, created := quickBridge(t, []map[string]any{used}, nil)
	pool, _ := parseProxyList("203.0.113.1:80\n203.0.113.2:80:kim:pw\n203.0.113.3:80\n203.0.113.4:80")
	var seen []QuickProgress
	got := c.QuickCreate(context.Background(), QuickPlan{Windows: 2, Android: 1, Proxy: true}, pool, never, func(p QuickProgress) { seen = append(seen, p) })

	want := []string{"윈도우 복제#2", "윈도우 복제#3", "안드로이드 복제#1"}
	if got.Error != "" || !reflect.DeepEqual(got.Names, want) {
		t.Fatalf("got %+v", got)
	}
	proxies := []string{"http://kim:pw@203.0.113.2:80", "http://203.0.113.3:80", "http://203.0.113.4:80"}
	for i, p := range *created {
		fp := p["fingerprint"].(map[string]any)
		if p["proxy"] != proxies[i] || fp["real"] != true {
			t.Errorf("created %+v", p)
		}
	}
	if (*created)[0]["fingerprint"].(map[string]any)["device"] != "desktop" || (*created)[2]["fingerprint"].(map[string]any)["device"] != "android" {
		t.Error("wrong devices")
	}
	if last := seen[len(seen)-1]; last != (QuickProgress{Done: 3, Total: 3}) {
		t.Errorf("last progress = %+v", last)
	}
}

func TestFreeProxiesCountsRepeatedLines(t *testing.T) {
	pool, _ := parseProxyList("gate.example.com:8080\ngate.example.com:8080\ngate.example.com:8080\n203.0.113.4:80")
	got := freeProxies([]Profile{{Name: "a", Proxy: "gate.example.com:8080", NextProxy: "gate.example.com:8080"}}, pool)
	if !reflect.DeepEqual(got, []string{"gate.example.com:8080", "gate.example.com:8080", "203.0.113.4:80"}) {
		t.Fatalf("free = %v", got)
	}
}

func TestQuickCreateUsesEachRepeatedLineOnce(t *testing.T) {
	c, created := quickBridge(t, nil, nil)
	pool, _ := parseProxyList(strings.Repeat("gate.example.com:8080:kim:pw\n", 3))
	got := c.QuickCreate(context.Background(), QuickPlan{Windows: 3, Proxy: true}, pool, never, nil)
	if got.Error != "" || len(*created) != 3 {
		t.Fatalf("got %+v, created %d", got, len(*created))
	}
	for _, p := range *created {
		if p["proxy"] != "http://kim:pw@gate.example.com:8080" {
			t.Errorf("created %+v", p)
		}
	}
}

func TestQuickCreateNeverSharesAProxy(t *testing.T) {
	c, created := quickBridge(t, nil, nil)
	pool, _ := parseProxyList("203.0.113.1:80")
	got := c.QuickCreate(context.Background(), QuickPlan{Windows: 2, Proxy: true}, pool, never, nil)
	if !strings.Contains(got.Error, "1개 모자랍니다") || len(*created) != 0 {
		t.Fatalf("got %+v, created %d", got, len(*created))
	}
}

func TestQuickCreateWithoutProxies(t *testing.T) {
	c, created := quickBridge(t, nil, nil)
	got := c.QuickCreate(context.Background(), QuickPlan{Android: 1}, nil, never, nil)
	if got.Error != "" || len(*created) != 1 || (*created)[0]["proxy"] != "" {
		t.Fatalf("got %+v, created %+v", got, *created)
	}
}

func TestQuickCreateStopsAtAFailureAndKeepsTheRest(t *testing.T) {
	c, _ := quickBridge(t, nil, func(name string) string {
		if name == "윈도우 복제#2" {
			return "실제 기기 지문을 받지 못했습니다"
		}
		return ""
	})
	got := c.QuickCreate(context.Background(), QuickPlan{Windows: 3}, nil, never, nil)
	if len(got.Names) != 1 || !strings.Contains(got.Error, "실제 기기") {
		t.Fatalf("got %+v", got)
	}
}

func TestQuickCreateCanBeStoppedBetweenProfiles(t *testing.T) {
	c, created := quickBridge(t, nil, nil)
	got := c.QuickCreate(context.Background(), QuickPlan{Windows: 5}, nil, func() bool { return len(*created) == 2 }, nil)
	if len(got.Names) != 2 || got.Error != "" {
		t.Fatalf("got %+v", got)
	}
}

func TestQuickPlanLimits(t *testing.T) {
	for _, p := range []QuickPlan{{}, {Windows: -1, Android: 2}, {Windows: 21}, {Android: 21}} {
		if p.check() == nil {
			t.Errorf("%+v was accepted", p)
		}
	}
	if err := (QuickPlan{Windows: 20, Android: 20}).check(); err != nil {
		t.Error(errors.Unwrap(err), err)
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

// 지역을 고르면 만든 프로필의 그룹(지역)으로 들어간다. 비우면 그룹 없음.
func TestQuickCreateSetsRegionAsGroup(t *testing.T) {
	c, created := quickBridge(t, nil, nil)
	got := c.QuickCreate(context.Background(), QuickPlan{Windows: 2, Region: " 서울 "}, nil, never, nil)
	if got.Error != "" || len(*created) != 2 {
		t.Fatalf("got %+v", got)
	}
	for _, p := range *created {
		if p["group"] != "서울" {
			t.Errorf("group = %v", p["group"])
		}
	}
	c2, created2 := quickBridge(t, nil, nil)
	if r := c2.QuickCreate(context.Background(), QuickPlan{Android: 1}, nil, never, nil); r.Error != "" {
		t.Fatal(r.Error)
	}
	if g := (*created2)[0]["group"]; g != "" && g != nil {
		t.Errorf("group = %v", g)
	}
}
