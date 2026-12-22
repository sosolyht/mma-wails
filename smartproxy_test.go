package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// 가짜 스마트프록시 서버
func smartProxyServer(t *testing.T, body string) (*smartProxy, *string) {
	asked := new(string)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		*asked = r.URL.RawQuery
		w.Write([]byte(body))
	}))
	t.Cleanup(srv.Close)
	return &smartProxy{api: srv.URL, client: srv.Client(), key: func() string { return "sk-test" }}, asked
}

func TestFetchReadsOneProxyPerLine(t *testing.T) {
	for name, body := range map[string]string{
		"newlines":         "1.2.3.4:1000\r\n5.6.7.8:2000\n",
		"literal newlines": `1.2.3.4:1000\n5.6.7.8:2000`,
	} {
		sp, asked := smartProxyServer(t, body)
		lines, err := sp.fetch(context.Background(), 2, 60)
		if err != nil {
			t.Fatal(name, err)
		}
		if !slices.Equal(lines, []string{"1.2.3.4:1000", "5.6.7.8:2000"}) {
			t.Fatalf("%s: %q", name, lines)
		}
		for _, want := range []string{"app_key=sk-test", "num=2", "cc=KR", "life=60", "format=txt"} {
			if !strings.Contains(*asked, want) {
				t.Errorf("%s missing in %s", want, *asked)
			}
		}
	}
}

func TestFetchSaysWhyAndHidesTheKey(t *testing.T) {
	sp, _ := smartProxyServer(t, `{"code":202,"msg":"Please add IP in the allow list first"}`)
	if _, err := sp.fetch(context.Background(), 1, 60); err == nil || !strings.Contains(err.Error(), "허용 목록") {
		t.Fatalf("err = %v", err)
	}
	sp, _ = smartProxyServer(t, `{"code":1,"msg":"bad key sk-test"}`)
	if _, err := sp.fetch(context.Background(), 1, 60); err == nil || strings.Contains(err.Error(), "sk-test") {
		t.Fatalf("err = %v", err)
	}
	sp, _ = smartProxyServer(t, `"userid=1 no find user,please wait"`)
	if _, err := sp.fetch(context.Background(), 1, 60); err == nil || !strings.Contains(err.Error(), "no find user") {
		t.Fatalf("err = %v", err)
	}
	sp.key = func() string { return "" }
	if _, err := sp.fetch(context.Background(), 1, 60); err == nil {
		t.Fatal("no key accepted")
	}
}

func TestWarmTakesFreshProxiesAndKeepsTheOldOnesWhenItCannot(t *testing.T) {
	t.Setenv("APPDATA", t.TempDir())
	a := &App{log: openActivity(filepath.Join(t.TempDir(), "activity.log"))}
	a.sp, _ = smartProxyServer(t, "1.2.3.4:1000\n5.6.7.8:2000")
	a.refreshWarmProxies(context.Background(), 1)
	if got := a.ProxyLabels(); !slices.Equal(got, []string{"1.2.3.4:1000", "5.6.7.8:2000"}) {
		t.Fatal(got)
	}
	sp, asked := smartProxyServer(t, `{"code":202,"msg":"Please add IP in the allow list first"}`)
	a.sp = sp
	a.refreshWarmProxies(context.Background(), 8)
	if got := a.ProxyLabels(); len(got) != 2 {
		t.Fatal(got)
	}
	if !strings.Contains(*asked, "num=13") {
		t.Fatal(*asked)
	}
}
