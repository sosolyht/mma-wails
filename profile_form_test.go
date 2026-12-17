package main

import (
	"strings"
	"testing"
)

var testPool = []proxy{
	{URL: "http://user:secret@203.0.113.10:8080", Label: "user@203.0.113.10:8080"},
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
	p, err := formParams(ProfileForm{Name: "a", KeepProxy: true}, testPool)
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := p["proxy"]; ok {
		t.Fatal("a kept proxy was sent")
	}
}

func TestEmptyLinesInListsAreDropped(t *testing.T) {
	p, err := formParams(ProfileForm{Name: " a ", Tags: []string{" x ", "", "x"}}, testPool)
	if err != nil {
		t.Fatal(err)
	}
	if p["name"] != "a" {
		t.Fatalf("name = %q", p["name"])
	}
	if got := strings.Join(p["tags"].([]string), ","); got != "x" {
		t.Fatalf("tags = %q", got)
	}
}

func TestANameIsRequired(t *testing.T) {
	if _, err := formParams(ProfileForm{Name: "  "}, testPool); err == nil {
		t.Fatal("no error for an empty name")
	}
}

func TestTheDetailShowsNoPassword(t *testing.T) {
	d := detailFromBridge(bridgeDetail{Proxy: "http://user:secret@203.0.113.10:8080"})
	if d.Proxy != "user@203.0.113.10:8080" {
		t.Fatalf("detail = %+v", d)
	}
	if strings.Contains(d.Proxy, "secret") {
		t.Fatal("a password reached the screen")
	}
}
