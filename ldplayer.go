package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math/rand"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"
)

const (
	naverPkg  = "com.nhn.android.search"
	chromePkg = "com.android.chrome"
)

type ldDevice struct {
	Manufacturer string
	Model        string
	Width        int
	Height       int
	DPI          int
}

type ldInstance struct {
	Index   int
	Name    string
	Running bool
}

type ldFingerprint struct {
	Manufacturer string
	Model        string
	IMEI         string
	IMSI         string
	AndroidID    string
	MAC          string
	Serial       string
	Width        int
	Height       int
	DPI          int
}

var samsungDevices = []ldDevice{
	{"samsung", "SM-S926N", 1440, 3120, 480},
	{"samsung", "SM-S921N", 1080, 2340, 480},
	{"samsung", "SM-S928N", 1440, 3120, 480},
	{"samsung", "SM-S911N", 1080, 2340, 480},
	{"samsung", "SM-S901N", 1080, 2340, 480},
	{"samsung", "SM-A546N", 1080, 2340, 450},
	{"samsung", "SM-A356N", 1080, 2340, 450},
	{"samsung", "SM-A155N", 1080, 2340, 450},
}

var otherDevices = []ldDevice{
	{"google", "Pixel 8", 1080, 2400, 420},
	{"google", "Pixel 7", 1080, 2400, 420},
	{"Xiaomi", "2201116SG", 1080, 2400, 440},
	{"OPPO", "CPH2449", 1080, 2412, 450},
	{"vivo", "V2241A", 1080, 2400, 440},
}

var wipePackages = []string{
	naverPkg,
	chromePkg,
	"com.android.browser",
	"com.sec.android.app.sbrowser",
	"com.naver.webview",
	"com.google.android.webview",
}

func isLDSerial(serial string) bool {
	s := strings.ToLower(strings.TrimSpace(serial))
	return strings.HasPrefix(s, "emulator-") || strings.HasPrefix(s, "127.0.0.1:")
}

func realPhones(devs []adbDevice) []adbDevice {
	var out []adbDevice
	for _, d := range devs {
		if !isLDSerial(d.Serial) {
			out = append(out, d)
		}
	}
	return out
}

func ldDevices(devs []adbDevice) []adbDevice {
	var out []adbDevice
	for _, d := range devs {
		if isLDSerial(d.Serial) {
			out = append(out, d)
		}
	}
	return out
}

func normWorkMode(mode string) string {
	switch strings.TrimSpace(mode) {
	case "antibrow", "ld", "mix":
		return strings.TrimSpace(mode)
	default:
		return "mix"
	}
}

func splitPhones(serials []string, ldOK bool, mode string) (anti, ld []string) {
	sorted := append([]string{}, serials...)
	sort.Strings(sorted)
	mode = normWorkMode(mode)
	if mode == "antibrow" || (!ldOK && mode != "ld") {
		return sorted, nil
	}
	if mode == "ld" || !ldOK {
		return nil, sorted
	}
	if len(sorted) == 1 {
		return nil, sorted
	}
	for i, s := range sorted {
		if i%2 == 0 {
			anti = append(anti, s)
		} else {
			ld = append(ld, s)
		}
	}
	return anti, ld
}

func luhnOK(num string) bool {
	if num == "" {
		return false
	}
	sum := 0
	alt := false
	for i := len(num) - 1; i >= 0; i-- {
		if num[i] < '0' || num[i] > '9' {
			return false
		}
		n := int(num[i] - '0')
		if alt {
			n *= 2
			if n > 9 {
				n -= 9
			}
		}
		sum += n
		alt = !alt
	}
	return sum%10 == 0
}

func luhnDigit(body string) byte {
	sum := 0
	alt := true
	for i := len(body) - 1; i >= 0; i-- {
		n := int(body[i] - '0')
		if alt {
			n *= 2
			if n > 9 {
				n -= 9
			}
		}
		sum += n
		alt = !alt
	}
	return byte('0' + (10-sum%10)%10)
}

func randomDigits(r *rand.Rand, n int) string {
	b := make([]byte, n)
	for i := range b {
		b[i] = byte('0' + r.Intn(10))
	}
	if b[0] == '0' {
		b[0] = byte('1' + r.Intn(9))
	}
	return string(b)
}

func randomIMEI(r *rand.Rand) string {
	body := "86" + randomDigits(r, 12)
	return body + string(luhnDigit(body))
}

func randomHex(r *rand.Rand, n int) string {
	const hex = "0123456789abcdef"
	b := make([]byte, n)
	for i := range b {
		b[i] = hex[r.Intn(16)]
	}
	return string(b)
}

func pickDevice(r *rand.Rand) ldDevice {
	pool := otherDevices
	if r.Intn(100) < 80 {
		pool = samsungDevices
	}
	return pool[r.Intn(len(pool))]
}

func newFingerprint(r *rand.Rand) ldFingerprint {
	d := pickDevice(r)
	return ldFingerprint{
		Manufacturer: d.Manufacturer,
		Model:        d.Model,
		IMEI:         randomIMEI(r),
		IMSI:         "45005" + randomDigits(r, 10),
		AndroidID:    randomHex(r, 16),
		MAC:          strings.ToUpper(randomHex(r, 12)),
		Serial:       strings.ToUpper(randomHex(r, 12)),
		Width:        d.Width,
		Height:       d.Height,
		DPI:          d.DPI,
	}
}

func parseLdList2(out string) []ldInstance {
	var list []ldInstance
	for _, line := range strings.Split(out, "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		parts := strings.Split(line, ",")
		if len(parts) < 5 {
			continue
		}
		idx, err := strconv.Atoi(parts[0])
		if err != nil || idx >= 99999 {
			continue
		}
		list = append(list, ldInstance{
			Index:   idx,
			Name:    parts[1],
			Running: parts[4] == "1",
		})
	}
	return list
}

func naverSearchURL(keyword string) string {
	return "https://m.search.naver.com/search.naver?query=" + url.QueryEscape(keyword)
}

func naverPlaceURL(gdid string) string {
	return "https://m.place.naver.com/place/" + gdid
}

func findLdConsole() string {
	var cands []string
	cands = append(cands,
		`C:\LDPlayer\LDPlayer9\ldconsole.exe`,
		`C:\LDPlayer\LDPlayer14\ldconsole.exe`,
		filepath.Join(os.Getenv("ProgramFiles"), "LDPlayer", "LDPlayer9", "ldconsole.exe"),
		filepath.Join(os.Getenv("ProgramFiles"), "LDPlayer", "ldconsole.exe"),
	)
	if p, err := exec.LookPath("ldconsole"); err == nil {
		cands = append([]string{p}, cands...)
	}
	for _, p := range cands {
		if st, err := os.Stat(p); err == nil && !st.IsDir() {
			return p
		}
	}
	return ""
}

func ldRun(ctx context.Context, args ...string) (string, error) {
	bin := findLdConsole()
	if bin == "" {
		return "", errors.New("LDPlayer가 없습니다")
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

func ldConfigPath(index int) string {
	bin := findLdConsole()
	if bin == "" {
		return ""
	}
	return filepath.Join(filepath.Dir(bin), "vms", "config", fmt.Sprintf("leidian%d.config", index))
}

func readLdConfig(index int) (map[string]any, error) {
	path := ldConfigPath(index)
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var cfg map[string]any
	if err := json.Unmarshal(data, &cfg); err != nil {
		return nil, err
	}
	return cfg, nil
}

func writeLdConfig(index int, cfg map[string]any) error {
	path := ldConfigPath(index)
	data, err := json.MarshalIndent(cfg, "", "    ")
	if err != nil {
		return err
	}
	return os.WriteFile(path, append(data, '\n'), 0o644)
}

func patchLdConfig(index int, kv map[string]any) error {
	cfg, err := readLdConfig(index)
	if err != nil {
		cfg = map[string]any{}
	}
	for k, v := range kv {
		cfg[k] = v
	}
	return writeLdConfig(index, cfg)
}

func listLdInstances(ctx context.Context) ([]ldInstance, error) {
	out, err := ldRun(ctx, "list2")
	if err != nil {
		return nil, err
	}
	return parseLdList2(out), nil
}

func ldAdded(name string, list []ldInstance, runErr error) (ldInstance, error) {
	for _, inst := range list {
		if inst.Name == name {
			return inst, nil
		}
	}
	if runErr != nil {
		return ldInstance{}, runErr
	}
	return ldInstance{}, errors.New("LD 인스턴스를 만들지 못했습니다")
}

func addLdNamed(ctx context.Context, profile string) (ldInstance, error) {
	name := ldInstanceName(profile)
	if list, err := listLdInstances(ctx); err == nil {
		if inst, err := ldAdded(name, list, nil); err == nil {
			return inst, nil
		}
	}
	_, runErr := ldRun(ctx, "add", "--name", name)
	list, err := listLdInstances(ctx)
	if err != nil {
		if runErr != nil {
			return ldInstance{}, runErr
		}
		return ldInstance{}, err
	}
	return ldAdded(name, list, runErr)
}

func findLdNamed(ctx context.Context, profile string, index int) (ldInstance, error) {
	list, err := listLdInstances(ctx)
	if err != nil {
		return ldInstance{}, err
	}
	want := ldInstanceName(profile)
	for _, inst := range list {
		if inst.Name == want {
			return inst, nil
		}
	}
	for _, inst := range list {
		if inst.Index == index && isMMALdName(inst.Name) {
			return inst, nil
		}
	}
	return ldInstance{}, errors.New("LD 인스턴스가 없습니다")
}

func removeLdNamed(ctx context.Context, inst ldInstance) {
	if !isMMALdName(inst.Name) {
		return
	}
	quitLd(ctx, inst.Index)
	_, _ = ldRun(ctx, "remove", "--index", strconv.Itoa(inst.Index))
}

func ensureLdCount(ctx context.Context, need int) ([]ldInstance, error) {
	list, err := listLdInstances(ctx)
	if err != nil {
		return nil, err
	}
	for len(list) < need {
		name := fmt.Sprintf("MMA-LD-%d", len(list))
		if _, err := addLdNamed(ctx, strings.TrimPrefix(name, "MMA-LD-")); err != nil {
			return list, err
		}
		list, err = listLdInstances(ctx)
		if err != nil {
			return nil, err
		}
	}
	if len(list) > need {
		list = list[:need]
	}
	return list, nil
}

func ldADBSerial(index int) string {
	return fmt.Sprintf("emulator-%d", 5554+index*2)
}

func waitLdAdb(ctx context.Context, index int, d time.Duration) (string, error) {
	serial := ldADBSerial(index)
	deadline := time.Now().Add(d)
	port := 5555 + index*2
	for time.Now().Before(deadline) {
		if ctx.Err() != nil {
			return "", ctx.Err()
		}
		if waitAdb(ctx, serial, 2*time.Second) == nil {
			return serial, nil
		}
		_, _ = adbRun(ctx, "connect", fmt.Sprintf("127.0.0.1:%d", port))
		alt := fmt.Sprintf("127.0.0.1:%d", port)
		if waitAdb(ctx, alt, time.Second) == nil {
			return alt, nil
		}
		time.Sleep(500 * time.Millisecond)
	}
	return "", errors.New("LD ADB가 연결되지 않았습니다")
}

func launchLd(ctx context.Context, index int) error {
	_, _ = ldRun(ctx, "launch", "--index", strconv.Itoa(index))
	_, err := waitLdAdb(ctx, index, 90*time.Second)
	return err
}

func quitLd(ctx context.Context, index int) {
	_, _ = ldRun(ctx, "quit", "--index", strconv.Itoa(index))
}

func applyLdFingerprint(ctx context.Context, index int, fp ldFingerprint) error {
	_, err := ldRun(ctx, "modify", "--index", strconv.Itoa(index),
		"--manufacturer", fp.Manufacturer,
		"--model", fp.Model,
		"--imei", fp.IMEI,
		"--imsi", fp.IMSI,
		"--androidid", fp.AndroidID,
		"--mac", fp.MAC,
		"--resolution", fmt.Sprintf("%d,%d,%d", fp.Width, fp.Height, fp.DPI),
	)
	if err != nil {
		return err
	}
	return patchLdConfig(index, map[string]any{
		"basicSettings.adbDebug":             1,
		"propertySettings.phoneIMEI":         fp.IMEI,
		"propertySettings.phoneIMSI":         fp.IMSI,
		"propertySettings.phoneAndroidId":    fp.AndroidID,
		"propertySettings.phoneModel":        fp.Model,
		"propertySettings.phoneManufacturer": fp.Manufacturer,
		"propertySettings.macAddress":        fp.MAC,
		"advancedSettings.resolution":        map[string]any{"width": fp.Width, "height": fp.Height},
		"advancedSettings.resolutionDpi":     fp.DPI,
	})
}

func setLdBridge(index int, adapter string, on bool) error {
	return patchLdConfig(index, map[string]any{
		"basicSettings.adbDebug":           1,
		"networkSettings.networkEnable":    true,
		"networkSettings.networkSwitching": on,
		"networkSettings.networkStatic":    false,
		"networkSettings.networkInterface": adapter,
	})
}

func wipeLdApps(ctx context.Context, serial string) {
	for _, pkg := range wipePackages {
		_, _ = adbShell(ctx, serial, "pm", "clear", pkg)
	}
}

func ldPublicIP(ctx context.Context, serial string) (string, error) {
	for _, bin := range []string{"curl", "toybox"} {
		var out string
		var err error
		if bin == "toybox" {
			out, err = adbShell(ctx, serial, "toybox", "wget", "-qO-", "https://api.ipify.org")
		} else {
			out, err = adbShell(ctx, serial, "curl", "-s", "--max-time", "12", "https://api.ipify.org")
		}
		ip := strings.TrimSpace(out)
		if err == nil && parseIPv4(ip) {
			return ip, nil
		}
	}
	return "", errors.New("LD 공인 IP를 읽지 못했습니다")
}

func parseIPv4(s string) bool {
	parts := strings.Split(s, ".")
	if len(parts) != 4 {
		return false
	}
	for _, p := range parts {
		n, err := strconv.Atoi(p)
		if err != nil || n < 0 || n > 255 {
			return false
		}
	}
	return true
}

func hasPackage(ctx context.Context, serial, pkg string) bool {
	out, err := adbShell(ctx, serial, "pm", "path", pkg)
	return err == nil && strings.Contains(out, "package:")
}

func prepareLdNAT(ctx context.Context, inst ldInstance, fp ldFingerprint) (string, error) {
	quitLd(ctx, inst.Index)
	time.Sleep(1500 * time.Millisecond)
	if err := applyLdFingerprint(ctx, inst.Index, fp); err != nil {
		return "", err
	}
	if err := setLdBridge(inst.Index, "", false); err != nil {
		return "", err
	}
	if err := launchLd(ctx, inst.Index); err != nil {
		return "", err
	}
	return waitLdAdb(ctx, inst.Index, 30*time.Second)
}

func prepareLd(ctx context.Context, inst ldInstance, phone *tetherPhone, fp ldFingerprint) (string, error) {
	quitLd(ctx, inst.Index)
	time.Sleep(1500 * time.Millisecond)
	if err := applyLdFingerprint(ctx, inst.Index, fp); err != nil {
		return "", err
	}
	adapter := phone.adapterDesc
	if adapter == "" {
		adapter = phone.adapterName
	}
	if err := setLdBridge(inst.Index, adapter, true); err != nil {
		return "", err
	}
	if err := launchLd(ctx, inst.Index); err != nil {
		return "", err
	}
	serial, err := waitLdAdb(ctx, inst.Index, 30*time.Second)
	if err != nil {
		return "", err
	}
	if !hasPackage(ctx, serial, chromePkg) {
		return serial, errors.New("크롬이 없습니다")
	}
	var last string
	for i := 0; i < 3; i++ {
		ip, err := ldPublicIP(ctx, serial)
		if err != nil {
			last = err.Error()
			time.Sleep(time.Second)
			continue
		}
		if phone.IP == "" || ip == phone.IP {
			return serial, nil
		}
		last = fmt.Sprintf("LD IP %s · 폰 IP %s", ip, phone.IP)
		time.Sleep(time.Second)
	}
	return serial, errors.New(last)
}

func finishLd(ctx context.Context, inst ldInstance, serial string, r *rand.Rand) ldFingerprint {
	if serial != "" {
		wipeLdApps(ctx, serial)
	}
	quitLd(ctx, inst.Index)
	time.Sleep(time.Second)
	fp := newFingerprint(r)
	_ = applyLdFingerprint(ctx, inst.Index, fp)
	_ = setLdBridge(inst.Index, "", false)
	return fp
}
