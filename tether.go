package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const tetherRotateTries = 8

type adbDevice struct {
	Serial string
	Model  string
	State  string
}

// TetherPhone is one USB phone shown in settings.
type TetherPhone struct {
	Serial string `json:"serial"`
	Model  string `json:"model"`
	IP     string `json:"ip"`
	Status string `json:"status"`
}

type tetherPhone struct {
	Serial      string
	Model       string
	ProxyURL    string
	IP          string
	Status      string
	Ready       bool
	ifIndex     int
	adapterName string
	adapterDesc string
	proxy       *localProxy
	profile     string
	rotating    bool
	ld          bool
}

type tetherHub struct {
	mu       sync.Mutex
	origPath string
	phones   []*tetherPhone
	anti     map[string]bool
	assigned map[string]string // profile -> serial
	orig     map[string]string
	list     func(context.Context) ([]adbDevice, error)
	ready    bool
	workMode string
}

func newTetherHub(origPath string) *tetherHub {
	h := &tetherHub{
		origPath: origPath,
		assigned: map[string]string{},
		anti:     map[string]bool{},
		orig:     map[string]string{},
	}
	h.loadOrig()
	return h
}

func parseAdbDevices(out string) []adbDevice {
	var list []adbDevice
	for _, line := range strings.Split(out, "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "List of devices") {
			continue
		}
		fields := strings.Fields(line)
		if len(fields) < 2 {
			continue
		}
		d := adbDevice{Serial: fields[0], State: fields[1]}
		for _, f := range fields[2:] {
			if model, ok := strings.CutPrefix(f, "model:"); ok {
				d.Model = model
			}
		}
		if d.State == "device" {
			list = append(list, d)
		}
	}
	return list
}

func rotateUntilChanged(ctx context.Context, prev string, max int, next func(context.Context) (string, error)) (string, int, error) {
	var last error
	for i := 1; i <= max; i++ {
		if ctx.Err() != nil {
			return "", i - 1, ctx.Err()
		}
		ip, err := next(ctx)
		if err != nil {
			last = err
			continue
		}
		if ip != "" && ip != prev {
			return ip, i, nil
		}
		last = errors.New("IP가 바뀌지 않았습니다")
	}
	if last == nil {
		last = errors.New("IP가 바뀌지 않았습니다")
	}
	return "", max, last
}

func findAdb() string {
	if p, err := exec.LookPath("adb"); err == nil {
		return p
	}
	var cands []string
	if sdk := os.Getenv("ANDROID_HOME"); sdk != "" {
		cands = append(cands, filepath.Join(sdk, "platform-tools", "adb.exe"))
	}
	if sdk := os.Getenv("ANDROID_SDK_ROOT"); sdk != "" {
		cands = append(cands, filepath.Join(sdk, "platform-tools", "adb.exe"))
	}
	if local := os.Getenv("LOCALAPPDATA"); local != "" {
		cands = append(cands, filepath.Join(local, "Android", "Sdk", "platform-tools", "adb.exe"))
	}
	for _, p := range cands {
		if st, err := os.Stat(p); err == nil && !st.IsDir() {
			return p
		}
	}
	return ""
}

func adbRun(ctx context.Context, args ...string) (string, error) {
	bin := findAdb()
	if bin == "" {
		return "", errors.New("adb가 없습니다. Android platform-tools를 설치해 주세요")
	}
	cmd := hidden(exec.CommandContext(ctx, bin, args...))
	out, err := cmd.CombinedOutput()
	text := strings.TrimSpace(string(out))
	if err != nil {
		if text != "" {
			return text, fmt.Errorf("%s", text)
		}
		return text, err
	}
	return text, nil
}

func listAdbDevices(ctx context.Context) ([]adbDevice, error) {
	out, err := adbRun(ctx, "devices", "-l")
	if err != nil {
		return nil, err
	}
	return parseAdbDevices(out), nil
}

func adbShell(ctx context.Context, serial string, args ...string) (string, error) {
	all := append([]string{"-s", serial, "shell"}, args...)
	return adbRun(ctx, all...)
}

func usbTetherOn(fn string) bool {
	fn = strings.ToLower(fn)
	return strings.Contains(fn, "rndis") || strings.Contains(fn, "ncm")
}

func usbState(ctx context.Context, serial string) string {
	cfg, _ := adbShell(ctx, serial, "getprop", "sys.usb.config")
	st, _ := adbShell(ctx, serial, "getprop", "sys.usb.state")
	fn, _ := adbShell(ctx, serial, "svc", "usb", "getFunctions")
	return strings.TrimSpace(cfg + " " + st + " " + fn)
}

func waitAdb(ctx context.Context, serial string, d time.Duration) error {
	deadline := time.Now().Add(d)
	for time.Now().Before(deadline) {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		st, err := adbRun(ctx, "-s", serial, "get-state")
		if err == nil && strings.TrimSpace(st) == "device" {
			return nil
		}
		time.Sleep(300 * time.Millisecond)
	}
	return errors.New("폰 ADB가 다시 연결되지 않았습니다")
}

func waitUSBTether(ctx context.Context, serial string, on bool, d time.Duration) bool {
	deadline := time.Now().Add(d)
	for time.Now().Before(deadline) {
		if ctx.Err() != nil {
			return false
		}
		if waitAdb(ctx, serial, 2*time.Second) == nil && usbTetherOn(usbState(ctx, serial)) == on {
			return true
		}
		time.Sleep(300 * time.Millisecond)
	}
	return false
}

func enableUSBTether(ctx context.Context, serial string) error {
	_, _ = adbShell(ctx, serial, "settings", "put", "global", "tether_dun_required", "0")
	_, _ = adbShell(ctx, serial, "svc", "data", "enable")
	if err := waitAdb(ctx, serial, 15*time.Second); err != nil {
		return err
	}
	if usbTetherOn(usbState(ctx, serial)) {
		return nil
	}
	if _, err := adbShell(ctx, serial, "cmd", "connectivity", "start-tethering", "1"); err == nil {
		if waitUSBTether(ctx, serial, true, 8*time.Second) {
			return nil
		}
	}
	if _, err := adbShell(ctx, serial, "cmd", "connectivity", "tether", "usb"); err == nil {
		if waitUSBTether(ctx, serial, true, 8*time.Second) {
			return nil
		}
	}
	for _, mode := range []string{"rndis", "ncm", "rndis,adb", "ncm,adb"} {
		_, _ = adbShell(ctx, serial, "svc", "usb", "setFunctions", mode)
		_ = waitAdb(ctx, serial, 15*time.Second)
		if waitUSBTether(ctx, serial, true, 8*time.Second) {
			return nil
		}
	}
	return errors.New("USB 테더링을 켜지 못했습니다")
}

func disableUSBTether(ctx context.Context, serial string) {
	_, _ = adbShell(ctx, serial, "cmd", "connectivity", "stop-tethering", "usb")
	if waitAdb(ctx, serial, 8*time.Second) != nil {
		return
	}
	if !usbTetherOn(usbState(ctx, serial)) {
		return
	}
	_, _ = adbShell(ctx, serial, "svc", "usb", "setFunctions")
	_ = waitAdb(ctx, serial, 15*time.Second)
	_ = waitUSBTether(ctx, serial, false, 8*time.Second)
}

func setAirplane(ctx context.Context, serial string, on bool) error {
	state := "disable"
	flag := "0"
	broadcast := "false"
	if on {
		state = "enable"
		flag = "1"
		broadcast = "true"
	}
	if _, err := adbShell(ctx, serial, "cmd", "connectivity", "airplane-mode", state); err == nil {
		return nil
	}
	if _, err := adbShell(ctx, serial, "settings", "put", "global", "airplane_mode_on", flag); err != nil {
		return err
	}
	_, err := adbShell(ctx, serial, "am", "broadcast", "-a", "android.intent.action.AIRPLANE_MODE", "--ez", "state", broadcast)
	return err
}

type liveAdapter struct {
	Index int
	Name  string
}

func parsePhoneTetherIP(out string) (net.IP, *net.IPNet) {
	for _, line := range strings.Split(out, "\n") {
		fields := strings.Fields(line)
		if len(fields) < 4 {
			continue
		}
		name := strings.ToLower(fields[1])
		if !strings.Contains(name, "usb") && !strings.Contains(name, "rndis") && !strings.Contains(name, "ncm") {
			continue
		}
		for i, f := range fields {
			if f != "inet" || i+1 >= len(fields) {
				continue
			}
			ip, ipnet, err := net.ParseCIDR(fields[i+1])
			if err == nil && ip.To4() != nil {
				return ip.To4(), ipnet
			}
		}
	}
	return nil, nil
}

func adapterMatchesPhone(cidrs []string, phoneNet *net.IPNet) bool {
	if phoneNet == nil {
		return false
	}
	for _, c := range cidrs {
		ip, _, err := net.ParseCIDR(c)
		if err != nil {
			ip = net.ParseIP(strings.Split(c, "/")[0])
		}
		ip4 := ip.To4()
		if ip4 == nil || ip4.IsLoopback() || ip4.IsLinkLocalUnicast() {
			continue
		}
		if phoneNet.Contains(ip4) {
			return true
		}
	}
	return false
}

func findPhoneAdapter(phoneNet *net.IPNet) (liveAdapter, bool) {
	ifs, err := net.Interfaces()
	if err != nil {
		return liveAdapter{}, false
	}
	for _, iface := range ifs {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, _ := iface.Addrs()
		cidrs := make([]string, 0, len(addrs))
		for _, a := range addrs {
			cidrs = append(cidrs, a.String())
		}
		if adapterMatchesPhone(cidrs, phoneNet) {
			return liveAdapter{Index: iface.Index, Name: iface.Name}, true
		}
	}
	return liveAdapter{}, false
}

func waitPhoneAdapter(ctx context.Context, serial string) (liveAdapter, error) {
	deadline := time.Now().Add(40 * time.Second)
	for time.Now().Before(deadline) {
		if ctx.Err() != nil {
			return liveAdapter{}, ctx.Err()
		}
		if waitAdb(ctx, serial, 2*time.Second) == nil {
			out, err := adbShell(ctx, serial, "ip", "-4", "-o", "addr")
			if err == nil {
				if _, phoneNet := parsePhoneTetherIP(out); phoneNet != nil {
					if ad, ok := findPhoneAdapter(phoneNet); ok {
						return ad, nil
					}
				}
			}
		}
		time.Sleep(400 * time.Millisecond)
	}
	return liveAdapter{}, errors.New("USB 테더링 네트워크가 나타나지 않았습니다")
}

func tetherPrepError(phones []*tetherPhone) error {
	if len(phones) == 0 {
		return errors.New("테더링된 폰이 없습니다")
	}
	parts := make([]string, 0, len(phones))
	for _, p := range phones {
		name := p.Model
		if name == "" {
			name = p.Serial
		}
		st := p.Status
		if st == "" {
			st = "실패"
		}
		parts = append(parts, name+" "+st)
	}
	return fmt.Errorf("테더링된 폰이 없습니다 (%s)", strings.Join(parts, ", "))
}

func fetchExitIP(ctx context.Context, proxyURL string) (string, error) {
	u, err := url.Parse(proxyURL)
	if err != nil {
		return "", err
	}
	client := &http.Client{
		Timeout: 15 * time.Second,
		Transport: &http.Transport{
			Proxy: http.ProxyURL(u),
		},
	}
	var last error
	for _, endpoint := range []string{"https://api.ipify.org", "https://ifconfig.me/ip"} {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
		if err != nil {
			return "", err
		}
		res, err := client.Do(req)
		if err != nil {
			last = err
			continue
		}
		body, _ := io.ReadAll(io.LimitReader(res.Body, 64))
		res.Body.Close()
		ip := strings.TrimSpace(string(body))
		if net.ParseIP(ip) != nil {
			return ip, nil
		}
		last = fmt.Errorf("공인 IP를 읽지 못했습니다")
	}
	if last == nil {
		last = errors.New("공인 IP를 읽지 못했습니다")
	}
	return "", last
}

func (h *tetherHub) loadOrig() {
	data, err := os.ReadFile(h.origPath)
	if err != nil {
		return
	}
	_ = json.Unmarshal(data, &h.orig)
	if h.orig == nil {
		h.orig = map[string]string{}
	}
}

func (h *tetherHub) saveOrig() {
	data, _ := json.MarshalIndent(h.orig, "", "  ")
	_ = os.MkdirAll(filepath.Dir(h.origPath), 0o700)
	_ = os.WriteFile(h.origPath, data, 0o600)
}

func (h *tetherHub) rememberOrig(profile, proxyURL string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if _, ok := h.orig[profile]; ok {
		return
	}
	h.orig[profile] = proxyURL
	h.saveOrig()
}

func (h *tetherHub) originals() map[string]string {
	h.mu.Lock()
	defer h.mu.Unlock()
	out := map[string]string{}
	for k, v := range h.orig {
		out[k] = v
	}
	return out
}

func (h *tetherHub) clearOrig() {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.orig = map[string]string{}
	_ = os.Remove(h.origPath)
}

func (h *tetherHub) devices(ctx context.Context) ([]adbDevice, error) {
	if h.list != nil {
		return h.list(ctx)
	}
	return listAdbDevices(ctx)
}

func (h *tetherHub) ensure(ctx context.Context) error {
	h.mu.Lock()
	if h.ready && h.readyCountLocked() > 0 {
		h.mu.Unlock()
		return nil
	}
	h.mu.Unlock()

	devs, err := h.devices(ctx)
	if err != nil {
		return err
	}
	devs = realPhones(devs)
	if len(devs) == 0 {
		return errors.New("연결된 폰이 없습니다. USB 디버깅을 켜고 다시 꽂아 주세요")
	}

	h.shutdown()

	for _, d := range devs {
		disableUSBTether(ctx, d.Serial)
	}

	var phones []*tetherPhone
	for _, d := range devs {
		p := &tetherPhone{Serial: d.Serial, Model: d.Model, Status: "준비 중"}
		if err := enableUSBTether(ctx, d.Serial); err != nil {
			p.Status = "테더링 실패"
			phones = append(phones, p)
			continue
		}
		ad, err := waitPhoneAdapter(ctx, d.Serial)
		if err != nil {
			p.Status = "네트워크 없음"
			phones = append(phones, p)
			continue
		}
		proxy, err := startLocalProxy(ad.Index)
		if err != nil {
			p.Status = "로컬 프록시 실패"
			phones = append(phones, p)
			continue
		}
		ip, err := fetchExitIP(ctx, proxy.URL())
		if err != nil {
			proxy.Close()
			p.Status = "인터넷 없음"
			phones = append(phones, p)
			continue
		}
		p.ifIndex = ad.Index
		p.adapterName = ad.Name
		p.adapterDesc = adapterDesc(ad.Index)
		p.proxy = proxy
		p.ProxyURL = proxy.URL()
		p.IP = ip
		p.Ready = true
		p.Status = "준비"
		phones = append(phones, p)
	}

	h.mu.Lock()
	h.phones = phones
	h.ready = h.readyCountLocked() > 0
	n := h.readyCountLocked()
	h.mu.Unlock()
	h.assignRoles(findLdConsole() != "", h.currentWorkMode())
	if n == 0 {
		return tetherPrepError(phones)
	}
	return nil
}

func (h *tetherHub) readyCountLocked() int {
	n := 0
	for _, p := range h.phones {
		if p.Ready {
			n++
		}
	}
	return n
}

func (h *tetherHub) currentWorkMode() string {
	h.mu.Lock()
	defer h.mu.Unlock()
	return normWorkMode(h.workMode)
}

func (h *tetherHub) setWorkMode(mode string) {
	h.mu.Lock()
	h.workMode = normWorkMode(mode)
	h.mu.Unlock()
}

func (h *tetherHub) assignRoles(ldOK bool, mode string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	var serials []string
	for _, p := range h.phones {
		p.ld = false
		if p.Ready {
			serials = append(serials, p.Serial)
		}
	}
	anti, ld := splitPhones(serials, ldOK, mode)
	h.anti = map[string]bool{}
	for _, s := range anti {
		h.anti[s] = true
	}
	ldSet := map[string]bool{}
	for _, s := range ld {
		ldSet[s] = true
	}
	for _, p := range h.phones {
		p.ld = ldSet[p.Serial]
	}
}

func (h *tetherHub) holdLD(serial, name string) *tetherPhone {
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, p := range h.phones {
		if p.Serial == serial && p.Ready && p.ld && p.profile == "" {
			p.profile = name
			p.Status = "작업 중"
			h.assigned[name] = p.Serial
			return p
		}
	}
	return nil
}

func (h *tetherHub) ldReady() []*tetherPhone {
	h.mu.Lock()
	defer h.mu.Unlock()
	var out []*tetherPhone
	for _, p := range h.phones {
		if p.Ready && p.ld {
			out = append(out, p)
		}
	}
	return out
}

func (h *tetherHub) antiCount() int {
	h.mu.Lock()
	defer h.mu.Unlock()
	n := 0
	for _, p := range h.phones {
		if p.Ready && !p.ld {
			n++
		}
	}
	return n
}

func (h *tetherHub) readyCount() int {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.readyCountLocked()
}

func (h *tetherHub) claim(profile string) (*tetherPhone, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if serial, ok := h.assigned[profile]; ok {
		if p := h.bySerialLocked(serial); p != nil {
			return p, nil
		}
	}
	for _, p := range h.phones {
		if p.Ready && p.profile == "" && !p.ld && (len(h.anti) == 0 || h.anti[p.Serial]) {
			p.profile = profile
			p.Status = "작업 중"
			h.assigned[profile] = p.Serial
			return p, nil
		}
	}
	return nil, errors.New("쓸 수 있는 폰이 없습니다")
}

func (h *tetherHub) phoneOf(profile string) *tetherPhone {
	h.mu.Lock()
	defer h.mu.Unlock()
	serial := h.assigned[profile]
	return h.bySerialLocked(serial)
}

func (h *tetherHub) bySerialLocked(serial string) *tetherPhone {
	for _, p := range h.phones {
		if p.Serial == serial {
			return p
		}
	}
	return nil
}

func (h *tetherHub) release(ctx context.Context, profile string) error {
	h.mu.Lock()
	serial := h.assigned[profile]
	p := h.bySerialLocked(serial)
	delete(h.assigned, profile)
	if p == nil || p.rotating {
		h.mu.Unlock()
		return nil
	}
	p.profile = ""
	p.rotating = true
	p.Status = "IP 교체 중"
	h.mu.Unlock()
	err := h.rotate(ctx, p)
	h.mu.Lock()
	p.rotating = false
	h.mu.Unlock()
	return err
}

func (h *tetherHub) releaseAll(ctx context.Context) {
	for _, name := range h.assignedProfiles() {
		_ = h.release(ctx, name)
	}
}

func (h *tetherHub) rotate(ctx context.Context, p *tetherPhone) error {
	prev := p.IP
	ip, _, err := rotateUntilChanged(ctx, prev, tetherRotateTries, func(ctx context.Context) (string, error) {
		return h.cycleIP(ctx, p)
	})
	h.mu.Lock()
	defer h.mu.Unlock()
	if err != nil {
		p.Ready = false
		p.Status = "실패"
		return err
	}
	p.IP = ip
	p.Ready = true
	p.Status = "준비"
	return nil
}

func (h *tetherHub) cycleIP(ctx context.Context, p *tetherPhone) (string, error) {
	if err := setAirplane(ctx, p.Serial, true); err != nil {
		return "", err
	}
	time.Sleep(3 * time.Second)
	if err := setAirplane(ctx, p.Serial, false); err != nil {
		return "", err
	}
	time.Sleep(2 * time.Second)
	if err := enableUSBTether(ctx, p.Serial); err != nil {
		return "", err
	}
	ad, err := waitPhoneAdapter(ctx, p.Serial)
	if err != nil {
		return "", err
	}
	if p.proxy == nil || ad.Index != p.ifIndex {
		if p.proxy != nil {
			p.proxy.Close()
		}
		proxy, err := startLocalProxy(ad.Index)
		if err != nil {
			return "", err
		}
		h.mu.Lock()
		p.ifIndex = ad.Index
		p.adapterName = ad.Name
		p.adapterDesc = adapterDesc(ad.Index)
		p.proxy = proxy
		p.ProxyURL = proxy.URL()
		h.mu.Unlock()
	}
	if p.proxy == nil {
		return "", errors.New("로컬 프록시가 없습니다")
	}
	return fetchExitIP(ctx, p.ProxyURL)
}

func (h *tetherHub) snapshot() []TetherPhone {
	h.mu.Lock()
	defer h.mu.Unlock()
	out := make([]TetherPhone, 0, len(h.phones))
	for _, p := range h.phones {
		out = append(out, TetherPhone{Serial: p.Serial, Model: p.Model, IP: p.IP, Status: p.Status})
	}
	return out
}

func (h *tetherHub) assignedProfiles() []string {
	h.mu.Lock()
	defer h.mu.Unlock()
	out := make([]string, 0, len(h.assigned))
	for name := range h.assigned {
		out = append(out, name)
	}
	return out
}

func (h *tetherHub) shutdown() {
	h.mu.Lock()
	phones := h.phones
	h.phones = nil
	h.assigned = map[string]string{}
	h.ready = false
	h.mu.Unlock()
	for _, p := range phones {
		if p.proxy != nil {
			p.proxy.Close()
		}
	}
}
