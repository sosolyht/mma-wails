package main

import (
	"context"
	"testing"
)

func TestAnAntibrowProxyIsChosenByItsID(t *testing.T) {
	p, err := formParams(ProfileForm{Name: "a", Proxy: "antibrow:px-1"}, testPool)
	if err != nil {
		t.Fatal(err)
	}
	if p["proxy"] != "managed://px-1" {
		t.Fatalf("proxy = %v", p["proxy"])
	}
	if got := proxyLabel("managed://px-1"); got != "antibrow:px-1" {
		t.Fatalf("label = %q", got)
	}
}

func TestAutoAssignLeavesAntibrowProxiesAlone(t *testing.T) {
	got := assignProxies([]Profile{{Name: "a", Proxy: "antibrow:px-1"}, {Name: "b"}}, []string{"203.0.113.10:8080"})
	if _, ok := got["a"]; ok || got["b"] == "" {
		t.Fatalf("got %v", got)
	}
}

func TestPaidCallsCarryTheKey(t *testing.T) {
	conn, fake := newFakeBridge(t, nil)
	c := newAntibrowClient(t.TempDir(), func() string { return "k" })
	c.conn = conn
	ctx := context.Background()
	for _, tc := range []struct {
		method, param, value string
		run                  func() error
	}{
		{"swapProxy", "id", "i", func() error { return c.SwapProxy(ctx, "i") }},
		{"releaseProxy", "id", "i", func() error { return c.ReleaseProxy(ctx, "i") }},
		{"claimProxy", "key", "k", func() error { return c.ClaimProxy(ctx) }},
		{"checkProxy", "proxy", "managed://i", func() error { _, err := c.CheckProxy(ctx, "managed://i"); return err }},
		{"checkProfile", "profile", "a", func() error { _, err := c.CheckProfile(ctx, "a"); return err }},
		{"setProxy", "proxy", "", func() error { return c.SetProxy(ctx, "a", "") }},
		{"export", "path", "p", func() error { return c.Export(ctx, "a", "p") }},
		{"duplicate", "name", "b", func() error { return c.Duplicate(ctx, "a", "b") }},
		{"draft", "key", "k", func() error { _, err := c.Draft(ctx, Fingerprint{Real: true}); return err }},
		{"create", "profile", "n", func() error { return c.CreateWith(ctx, map[string]any{"name": "n"}) }},
	} {
		done := make(chan error, 1)
		go func() { done <- tc.run() }()
		req := fake.next(t)
		params, _ := req["params"].(map[string]any)
		if req["method"] != tc.method || params["key"] != "k" || params[tc.param] != tc.value {
			t.Fatalf("%s sent %+v", tc.method, req)
		}
		fake.write(t, map[string]any{"id": req["id"], "ok": true, "result": map[string]any{}})
		if err := <-done; err != nil {
			t.Fatal(err)
		}
	}
}

func TestEveryBridgeScriptIsShipped(t *testing.T) {
	for _, name := range []string{"index.js", "paid.js", "files.js", "warm.js", "humanize.js", "hangul.js", "keywords.js", "suffixes.js", "net-diag.js", "window-tile.js", "os-click.js", "proxy-probe.js", "touch.js", "page-read.js", "persona.js", "open-url.js", "reveal.js", "place-browse.js", "package.json"} {
		if _, err := bridgeFS.ReadFile("bridge/" + name); err != nil {
			t.Errorf("%s: %v", name, err)
		}
	}
}
