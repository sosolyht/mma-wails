package main

import (
	"strings"
	"testing"
)

var testPool = []proxy{
	{URL: "http://user:secret@203.0.113.10:8080", Label: "203.0.113.10:8080"},
	{URL: "socks5://203.0.113.12:1080", Label: "203.0.113.12:1080"},
}

func TestASavedProxyIsSentWithItsPassword(t *testing.T) {
	p, err := formParams(ProfileForm{Name: "a", Proxy: "203.0.113.10:8080"}, testPool)
	if err != nil {
		t.Fatal(err)
	}
	if p["proxy"] != "http://user:secret@203.0.113.10:8080" {
		t.Fatalf("proxy = %v", p["proxy"])
	}
}

func TestATypedProxyIsReadLikeTheProxyList(t *testing.T) {
	p, err := formParams(ProfileForm{Name: "a", Proxy: "203.0.113.20:3128:kim:pw"}, testPool)
	if err != nil {
		t.Fatal(err)
	}
	if p["proxy"] != "http://kim:pw@203.0.113.20:3128" {
		t.Fatalf("proxy = %v", p["proxy"])
	}
}

func TestNoProxyIsSentAsEmpty(t *testing.T) {
	p, err := formParams(ProfileForm{Name: "a"}, testPool)
	if err != nil {
		t.Fatal(err)
	}
	if v, ok := p["proxy"]; !ok || v != "" {
		t.Fatalf("proxy = %v, %v", v, ok)
	}
}

func TestAnUnreadableProxyIsRefused(t *testing.T) {
	_, err := formParams(ProfileForm{Name: "a", Proxy: "not a proxy"}, testPool)
	if err == nil || !strings.Contains(err.Error(), "프록시") {
		t.Fatalf("err = %v", err)
	}
}

func TestAKeptProxyIsNotSent(t *testing.T) {
	p, err := formParams(ProfileForm{Name: "a", KeepProxy: true, KeepSplitProxy: true}, testPool)
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := p["proxy"]; ok {
		t.Fatal("a kept proxy was sent")
	}
	if _, ok := p["splitProxy"]; ok {
		t.Fatal("a kept second proxy was sent")
	}
}

func TestTheSecondProxyMustBeHTTP(t *testing.T) {
	_, err := formParams(ProfileForm{Name: "a", Proxy: "203.0.113.10:8080", SplitProxy: "203.0.113.12:1080", SplitHosts: []string{"example.com"}}, testPool)
	if err == nil || !strings.Contains(err.Error(), "http") {
		t.Fatalf("err = %v", err)
	}
}

func TestBypassAndSecondProxyCannotBeUsedTogether(t *testing.T) {
	_, err := formParams(ProfileForm{Name: "a", ProxyBypass: []string{"a.com"}, SplitProxy: "203.0.113.10:8080", SplitHosts: []string{"b.com"}}, testPool)
	if err == nil || !strings.Contains(err.Error(), "함께") {
		t.Fatalf("err = %v", err)
	}
}

func TestSitesForASecondProxyNeedOne(t *testing.T) {
	_, err := formParams(ProfileForm{Name: "a", SplitHosts: []string{"b.com"}}, testPool)
	if err == nil || !strings.Contains(err.Error(), "다른 프록시") {
		t.Fatalf("err = %v", err)
	}
}

func TestEmptyLinesInListsAreDropped(t *testing.T) {
	p, err := formParams(ProfileForm{Name: " a ", Tags: []string{" x ", "", "x"}, ProxyBypass: []string{"", " a.com "}}, testPool)
	if err != nil {
		t.Fatal(err)
	}
	if p["name"] != "a" {
		t.Fatalf("name = %q", p["name"])
	}
	if got := strings.Join(p["tags"].([]string), ","); got != "x" {
		t.Fatalf("tags = %q", got)
	}
	if got := strings.Join(p["proxyBypass"].([]string), ","); got != "a.com" {
		t.Fatalf("bypass = %q", got)
	}
}

func TestANameIsRequired(t *testing.T) {
	if _, err := formParams(ProfileForm{Name: "  "}, testPool); err == nil {
		t.Fatal("no error for an empty name")
	}
}

func TestTheDetailShowsHostAndPortOnly(t *testing.T) {
	d := detailFromBridge(bridgeDetail{Proxy: "http://user:secret@203.0.113.10:8080", SplitProxy: "http://u:p@203.0.113.11:8081"})
	if d.Proxy != "203.0.113.10:8080" || d.SplitProxy != "203.0.113.11:8081" {
		t.Fatalf("detail = %+v", d)
	}
	if strings.Contains(d.Proxy+d.SplitProxy, "secret") {
		t.Fatal("a password reached the screen")
	}
}
