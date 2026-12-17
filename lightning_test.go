package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// 가짜 LightningProxies 서버
func lightningServer(t *testing.T) (*lightning, *[]string) {
	asked := &[]string{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		*asked = append(*asked, r.URL.String())
		switch {
		case strings.HasPrefix(r.URL.Path, "/active-subscriptions/key-123"):
			w.Write([]byte(`{"success":true,"subscriptions":[{"id":"sub-empty","resources":{"bandwidthLeft":0}},{"id":"sub-1","resources":{"bandwidthLeft":0.9}}],"data":{"bandwidthLeft":0.9}}`))
		case strings.HasPrefix(r.URL.Path, "/get-proxy/key-123"):
			w.Write([]byte(`{"success":true,"data":{"proxies":[{"host":"resident.example.net","port":8080,"username":"acct_lp-country-kr-sid-abcdefghij-ttl-30m","password":"pw"}]}}`))
		default:
			w.WriteHeader(http.StatusUnauthorized)
			w.Write([]byte(`{"success":false,"message":"bad key"}`))
		}
	}))
	t.Cleanup(srv.Close)
	return &lightning{api: srv.URL, client: srv.Client(), key: func() string { return "key-123" }}, asked
}

func TestFetchMakesOneSessionPerLine(t *testing.T) {
	lp, asked := lightningServer(t)
	lines, err := lp.fetch(context.Background(), 5, 30)
	if err != nil {
		t.Fatal(err)
	}
	if len(lines) != 5 {
		t.Fatal(lines)
	}
	seen := map[string]bool{}
	for _, line := range lines {
		_, label, err := parseProxy(line)
		if err != nil || !strings.Contains(line, "-country-kr-sid-") || !strings.HasSuffix(line, "-ttl-30m:pw") {
			t.Fatalf("%q %v", line, err)
		}
		seen[label] = true
	}
	if len(seen) != 5 {
		t.Fatalf("sessions repeat: %v", lines)
	}
	q := (*asked)[1]
	for _, want := range []string{"subscriptionId=sub-1", "country=kr", "ttl=30m"} {
		if !strings.Contains(q, want) {
			t.Errorf("%s missing in %s", want, q)
		}
	}
}

func TestLightningErrorsNeverShowTheKey(t *testing.T) {
	lp, _ := lightningServer(t)
	lp.key = func() string { return "wrong-key" }
	_, err := lp.fetch(context.Background(), 1, 30)
	if err == nil || strings.Contains(err.Error(), "wrong-key") {
		t.Fatalf("err = %v", err)
	}
	lp.key = func() string { return "" }
	if _, err := lp.fetch(context.Background(), 1, 30); err == nil {
		t.Fatal("no key accepted")
	}
}
