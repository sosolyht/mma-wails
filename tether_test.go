package main

import (
	"context"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"testing"
	"time"
)

func TestParseAdbDevicesKeepsReadySerials(t *testing.T) {
	got := parseAdbDevices("List of devices attached\nR58M12ABC\tdevice product:foo model:Pixel_6\nXYZ\tunauthorized\nemulator-5554\toffline\n\n")
	if len(got) != 1 || got[0].Serial != "R58M12ABC" || got[0].Model != "Pixel_6" {
		t.Fatalf("%+v", got)
	}
}

func TestLinkModeDefaultsToProxy(t *testing.T) {
	s := openStore(filepath.Join(t.TempDir(), "state.json"))
	if s.tether() {
		t.Fatal("default should be proxy")
	}
	if err := s.setTether(true); err != nil {
		t.Fatal(err)
	}
	s2 := openStore(s.path)
	if !s2.tether() {
		t.Fatal("saved tether mode was lost")
	}
}

func TestRotateUntilIPChangesRetriesSameAddress(t *testing.T) {
	n := 0
	ip, tries, err := rotateUntilChanged(context.Background(), "1.1.1.1", 8, func(context.Context) (string, error) {
		n++
		if n < 3 {
			return "1.1.1.1", nil
		}
		return "2.2.2.2", nil
	})
	if err != nil || ip != "2.2.2.2" || tries != 3 {
		t.Fatalf("ip=%s tries=%d err=%v", ip, tries, err)
	}
}

func TestRotateUntilIPChangesGivesUp(t *testing.T) {
	_, tries, err := rotateUntilChanged(context.Background(), "1.1.1.1", 3, func(context.Context) (string, error) {
		return "1.1.1.1", nil
	})
	if err == nil || tries != 3 {
		t.Fatalf("tries=%d err=%v", tries, err)
	}
}

func TestLocalProxyForwardsHTTP(t *testing.T) {
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, "via-origin")
	}))
	defer origin.Close()

	p, err := startLocalProxy(0)
	if err != nil {
		t.Fatal(err)
	}
	defer p.Close()

	u, _ := url.Parse(p.URL())
	client := &http.Client{Transport: &http.Transport{Proxy: http.ProxyURL(u)}, Timeout: 5 * time.Second}
	res, err := client.Get(origin.URL)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	body, _ := io.ReadAll(res.Body)
	if string(body) != "via-origin" {
		t.Fatalf("%q", body)
	}
}

func TestLocalProxyConnectsHTTPSTarget(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	go func() {
		c, err := ln.Accept()
		if err != nil {
			return
		}
		defer c.Close()
		buf := make([]byte, 4)
		io.ReadFull(c, buf)
		c.Write([]byte("pong"))
	}()

	p, err := startLocalProxy(0)
	if err != nil {
		t.Fatal(err)
	}
	defer p.Close()

	conn, err := net.Dial("tcp", p.Addr())
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	_, err = io.WriteString(conn, "CONNECT "+ln.Addr().String()+" HTTP/1.1\r\nHost: "+ln.Addr().String()+"\r\n\r\n")
	if err != nil {
		t.Fatal(err)
	}
	buf := make([]byte, 128)
	n, _ := conn.Read(buf)
	if got := string(buf[:n]); got[:12] != "HTTP/1.1 200" && got[:12] != "HTTP/1.0 200" {
		t.Fatalf("connect reply %q", got)
	}
}

func TestPrepTetherNeedsAPhone(t *testing.T) {
	h := newTetherHub(filepath.Join(t.TempDir(), "orig.json"))
	h.list = func(context.Context) ([]adbDevice, error) { return nil, nil }
	err := h.ensure(context.Background())
	if err == nil {
		t.Fatal("expected no-phone error")
	}
}

func TestClaimAssignsOnePhonePerProfile(t *testing.T) {
	h := newTetherHub(filepath.Join(t.TempDir(), "orig.json"))
	h.phones = []*tetherPhone{
		{Serial: "A", ProxyURL: "http://127.0.0.1:1001", IP: "9.9.9.1", Ready: true},
		{Serial: "B", ProxyURL: "http://127.0.0.1:1002", IP: "9.9.9.2", Ready: true},
	}
	p1, err := h.claim("one")
	if err != nil || p1.Serial != "A" {
		t.Fatalf("%+v %v", p1, err)
	}
	p2, err := h.claim("two")
	if err != nil || p2.Serial != "B" {
		t.Fatalf("%+v %v", p2, err)
	}
	if _, err := h.claim("three"); err == nil {
		t.Fatal("third profile should wait")
	}
	if h.phoneOf("one").Serial != "A" {
		t.Fatal(h.phoneOf("one"))
	}
}
