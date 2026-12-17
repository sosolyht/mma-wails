package main

import (
	"path/filepath"
	"slices"
	"testing"
)

func TestProxyLinesBecomeURLs(t *testing.T) {
	for _, tc := range []struct{ in, url, label string }{
		{"203.0.113.10:8080", "http://203.0.113.10:8080", "203.0.113.10:8080"},
		{" 203.0.113.11:8081 ", "http://203.0.113.11:8081", "203.0.113.11:8081"},
		{"1.2.3.4:80:user:p:ss", "http://user:p%3Ass@1.2.3.4:80", "user@1.2.3.4:80"},
		{"socks5://u:pw@1.2.3.4:1080", "socks5://u:pw@1.2.3.4:1080", "u@1.2.3.4:1080"},
		// 프록시 업체에서 주는 6가지 형식
		{"gate.example.com:8000:kim:pw", "http://kim:pw@gate.example.com:8000", "kim@gate.example.com:8000"},
		{"kim:pw@gate.example.com:8000", "http://kim:pw@gate.example.com:8000", "kim@gate.example.com:8000"},
		{"http://gate.example.com:8000:kim:pw", "http://kim:pw@gate.example.com:8000", "kim@gate.example.com:8000"},
		{"http://kim:pw@gate.example.com:8000", "http://kim:pw@gate.example.com:8000", "kim@gate.example.com:8000"},
		{"socks5://gate.example.com:1080:kim:pw", "socks5://kim:pw@gate.example.com:1080", "kim@gate.example.com:1080"},
		{"socks5://kim:pw@gate.example.com:1080", "socks5://kim:pw@gate.example.com:1080", "kim@gate.example.com:1080"},
		// 대문자 스킴, 비밀번호 안의 @
		{"SOCKS5://kim:p@ss@gate.example.com:1080", "socks5://kim:p%40ss@gate.example.com:1080", "kim@gate.example.com:1080"},
		{"https://gate.example.com:443", "https://gate.example.com:443", "gate.example.com:443"},
	} {
		url, label, err := parseProxy(tc.in)
		if err != nil || url != tc.url || label != tc.label {
			t.Errorf("%q → %q %q %v", tc.in, url, label, err)
		}
	}
	for _, bad := range []string{"1.2.3.4", "1.2.3.4:port", "ftp://1.2.3.4:21", "1.2.3.4:0", "1.2.3.4:80:kim", "kim:pw@1.2.3.4", "http://"} {
		if _, _, err := parseProxy(bad); err == nil {
			t.Errorf("%q accepted", bad)
		}
	}
}

// 같은 줄을 여러 번 넣으면 그만큼 쓸 수 있다 (접속할 때마다 IP가 바뀌는 프록시).
func TestProxyListSkipsBlanksKeepsRepeatsAndReportsBadLines(t *testing.T) {
	list, bad := parseProxyList("203.0.113.10:8080\r\n\n# note\n203.0.113.10:8080\nnope\n203.0.113.11:8081\n")
	labels := []string{}
	for _, p := range list {
		labels = append(labels, p.Label)
	}
	if !slices.Equal(labels, []string{"203.0.113.10:8080", "203.0.113.10:8080", "203.0.113.11:8081"}) {
		t.Fatal(labels)
	}
	if !slices.Equal(bad, []string{"nope"}) {
		t.Fatal(bad)
	}
}

func TestLinesThatDifferOnlyByUserAreDifferentProxies(t *testing.T) {
	list, _ := parseProxyList("gate.example.com:8080:kim-sid-aaa:pw\ngate.example.com:8080:kim-sid-bbb:pw")
	if len(list) != 2 || list[0].Label == list[1].Label {
		t.Fatal(list)
	}
	u, err := resolveProxy(list[1].Label, list)
	if err != nil || u != "http://kim-sid-bbb:pw@gate.example.com:8080" {
		t.Fatal(u, err)
	}
}

func TestProxyListIsKeptBetweenRuns(t *testing.T) {
	path := filepath.Join(t.TempDir(), "proxies.txt")
	if err := saveProxies(path, "1.1.1.1:80\n2.2.2.2:81"); err != nil {
		t.Fatal(err)
	}
	list := loadProxies(path)
	if len(list) != 2 || list[1].URL != "http://2.2.2.2:81" {
		t.Fatal(list)
	}
}

func TestAssignGivesProfilesWithoutAProxyTheLeastUsedOne(t *testing.T) {
	pool := []string{"a:1", "b:1", "c:1"}
	profiles := []Profile{
		{Name: "p1", Proxy: "a:1"},
		{Name: "p2"},
		{Name: "p3"},
		{Name: "p4", Proxy: "gone:1"}, // no longer in the list: gets a new one
		{Name: "p5"},
	}
	got := assignProxies(profiles, pool)
	want := map[string]string{"p2": "b:1", "p3": "c:1", "p4": "a:1", "p5": "b:1"}
	if len(got) != len(want) {
		t.Fatal(got)
	}
	for k, v := range want {
		if got[k] != v {
			t.Fatalf("%s got %s, all %v", k, got[k], got)
		}
	}
}

func TestAssignWithNoProxiesChangesNothing(t *testing.T) {
	if got := assignProxies([]Profile{{Name: "p"}}, nil); len(got) != 0 {
		t.Fatal(got)
	}
}

func TestReshuffleGivesEveryNameAProxy(t *testing.T) {
	got := reshuffleProxies([]string{"a", "b", "c"}, []string{"p:1", "q:1"})
	if len(got) != 3 {
		t.Fatal(got)
	}
	for _, name := range []string{"a", "b", "c"} {
		if got[name] != "p:1" && got[name] != "q:1" {
			t.Fatal(got)
		}
	}
}

func TestTakeUniqueNeverRepeats(t *testing.T) {
	claimed := map[string]bool{}
	order := []string{"a:1", "b:1", "c:1"}
	a := takeUniqueProxy(order, claimed)
	b := takeUniqueProxy(order, claimed)
	c := takeUniqueProxy(order, claimed)
	d := takeUniqueProxy(order, claimed)
	if a == "" || b == "" || c == "" || d != "" || a == b || b == c || a == c {
		t.Fatalf("%s %s %s %q claimed=%v", a, b, c, d, claimed)
	}
}

func TestMoveProxiesToBottom(t *testing.T) {
	dir := t.TempDir()
	path := dir + "/proxies.txt"
	if err := saveProxies(path, "1.1.1.1:1\n2.2.2.2:2\n3.3.3.3:3\n"); err != nil {
		t.Fatal(err)
	}
	if err := moveProxiesToBottom(path, []string{"2.2.2.2:2"}); err != nil {
		t.Fatal(err)
	}
	got := loadProxies(path)
	if len(got) != 3 || got[0].Label != "1.1.1.1:1" || got[1].Label != "3.3.3.3:3" || got[2].Label != "2.2.2.2:2" {
		t.Fatalf("%v", got)
	}
}
