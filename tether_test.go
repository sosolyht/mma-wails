package main

import (
	"context"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestRealPhonesSkipEmulators(t *testing.T) {
	devs := parseAdbDevices("List of devices attached\nR3CX10SFGFX\tdevice product:e2s model:SM_S926N\nemulator-5554\tdevice product:SM-S9260 model:SM_S9260\n127.0.0.1:5555\tdevice\n")
	got := realPhones(devs)
	if len(got) != 1 || got[0].Serial != "R3CX10SFGFX" {
		t.Fatalf("%+v", got)
	}
}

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

func TestUsbTetherOnReadsSamsungRndis(t *testing.T) {
	if !usbTetherOn("rndis") || !usbTetherOn("rndis,adb") || !usbTetherOn("ncm,adb") {
		t.Fatal("rndis/ncm should count as USB tether")
	}
	if usbTetherOn("sec_charging,adb") || usbTetherOn("mtp,adb") || usbTetherOn("") {
		t.Fatal("charging/mtp should not count as USB tether")
	}
}

func TestParsePhoneTetherIPReadsUsb0(t *testing.T) {
	out := "1: lo    inet 127.0.0.1/8 scope host lo\n" +
		"97: v4-rmnet0    inet 192.0.0.4/32 brd 192.0.0.4 scope global v4-rmnet0\n" +
		"101: usb0    inet 10.93.175.97/24 brd 10.93.175.255 scope global usb0\n"
	ip, netw := parsePhoneTetherIP(out)
	if ip == nil || ip.String() != "10.93.175.97" || netw == nil || netw.String() != "10.93.175.0/24" {
		t.Fatalf("ip=%v net=%v", ip, netw)
	}
}

func TestAdapterMatchesPhoneSubnet(t *testing.T) {
	_, phoneNet, err := net.ParseCIDR("10.93.175.97/24")
	if err != nil {
		t.Fatal(err)
	}
	if !adapterMatchesPhone([]string{"10.93.175.180/24"}, phoneNet) {
		t.Fatal("PC RNDIS address should match phone usb0 subnet")
	}
	if adapterMatchesPhone([]string{"172.30.1.30/24", "169.254.202.99/16"}, phoneNet) {
		t.Fatal("Wi-Fi/APIPA must not match phone subnet")
	}
}

func TestTetherPrepErrorKeepsPhoneStatus(t *testing.T) {
	err := tetherPrepError([]*tetherPhone{
		{Serial: "R3CX10SFGFX", Model: "SM_S926N", Status: "테더링 실패"},
	})
	if err == nil || !strings.Contains(err.Error(), "SM_S926N") || !strings.Contains(err.Error(), "테더링 실패") {
		t.Fatalf("%v", err)
	}
}

func TestLiveEnsureTether(t *testing.T) {
	if os.Getenv("MMA_LIVE_TETHER") == "" {
		t.Skip("set MMA_LIVE_TETHER=1")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	h := newTetherHub(filepath.Join(t.TempDir(), "orig.json"))
	if err := h.ensure(ctx); err != nil {
		t.Fatal(err)
	}
	defer h.shutdown()
	if h.readyCount() < 1 {
		t.Fatal("no ready phone")
	}
	p := h.phones[0]
	if p.IP == "" || p.ProxyURL == "" || p.ifIndex <= 0 {
		t.Fatalf("%+v", p)
	}
	ip, err := fetchExitIP(ctx, p.ProxyURL)
	if err != nil || ip != p.IP {
		t.Fatalf("exit ip %s stored %s err=%v", ip, p.IP, err)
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
