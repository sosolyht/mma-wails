package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

const (
	// The first start downloads the browser engine (hundreds of MB). Giving up
	// sooner left the launch running in the bridge while the screen said it
	// failed, and starting again then opened the profile twice.
	startTimeout      = 15 * time.Minute
	bridgeCallTimeout = 30 * time.Second
	// a dead proxy is tried at more than one address before it counts as down
	proxyCheckTimeout = 90 * time.Second
)

// Profile is an Antibrow profile as shown in the UI.
// UUID holds the profile name (kept for frontend field compatibility).
type Profile struct {
	UUID      string `json:"uuid"`
	Name      string `json:"name"`
	IP        string `json:"ip"`
	Country   string `json:"country"`
	StartTime int64  `json:"startTime"`
	Running   bool   `json:"running"`
	Paused    bool   `json:"paused"`
	Proxy     string `json:"proxy"`     // host:port only; the bridge's URL may carry a password
	NextProxy string `json:"nextProxy"` // the one set for the next start; differs while a running profile was changed

	Group    string      `json:"group"`
	Tags     []string    `json:"tags"`
	Note     string      `json:"note"`
	Kernel   string      `json:"kernel"`   // Chrome major the profile runs on
	Device   string      `json:"device"`   // desktop | android
	Check    *ProxyCheck `json:"check"`    // the last check of the profile's current proxy
	LinkMode string      `json:"linkMode"` // proxy | tether
}

// bridgeEvent is a line the bridge sends on its own, such as a note or a proxy check.
type bridgeEvent struct {
	Event   string      `json:"event"`
	Profile string      `json:"profile"`
	Message string      `json:"message"`
	Fail    bool        `json:"fail"`
	Check   *ProxyCheck `json:"check"`
}

type bridgeReply struct {
	ID     int             `json:"id"`
	OK     bool            `json:"ok"`
	Error  string          `json:"error"`
	Code   string          `json:"code"`
	Result json.RawMessage `json:"result"`
}

// bridgeConn speaks line-delimited JSON with the Node bridge. One reader
// hands each reply to the call waiting for its id, and events to onEvent.
type bridgeConn struct {
	onEvent func(bridgeEvent)

	writeMu sync.Mutex
	enc     *json.Encoder

	mu      sync.Mutex
	nextID  int
	pending map[int]chan bridgeReply
	done    chan struct{}
	quit    atomic.Bool // 병무청 is ending it, so its end is no failure
}

func newBridgeConn(r io.Reader, w io.Writer, onEvent func(bridgeEvent)) *bridgeConn {
	b := &bridgeConn{onEvent: onEvent, enc: json.NewEncoder(w),
		pending: map[int]chan bridgeReply{}, done: make(chan struct{})}
	go b.read(r)
	return b
}

func (b *bridgeConn) read(r io.Reader) {
	defer close(b.done)
	lines := bufio.NewScanner(r)
	lines.Buffer(make([]byte, 0, 64*1024), 16<<20)
	for lines.Scan() {
		var head struct {
			Event string `json:"event"`
		}
		if json.Unmarshal(lines.Bytes(), &head) != nil {
			continue
		}
		if head.Event != "" {
			var e bridgeEvent
			if json.Unmarshal(lines.Bytes(), &e) == nil && b.onEvent != nil {
				b.onEvent(e)
			}
			continue
		}
		var rep bridgeReply
		if json.Unmarshal(lines.Bytes(), &rep) != nil {
			continue
		}
		b.mu.Lock()
		ch := b.pending[rep.ID]
		delete(b.pending, rep.ID)
		b.mu.Unlock()
		if ch != nil {
			ch <- rep
		}
	}
}

func (b *bridgeConn) closed() bool {
	select {
	case <-b.done:
		return true
	default:
		return false
	}
}

func (b *bridgeConn) call(ctx context.Context, method string, params any) (json.RawMessage, error) {
	ch := make(chan bridgeReply, 1)
	b.mu.Lock()
	b.nextID++
	id := b.nextID
	b.pending[id] = ch
	b.mu.Unlock()
	forget := func() {
		b.mu.Lock()
		delete(b.pending, id)
		b.mu.Unlock()
	}

	req := map[string]any{"id": id, "method": method}
	if params != nil {
		req["params"] = params
	}
	b.writeMu.Lock()
	err := b.enc.Encode(req)
	b.writeMu.Unlock()
	if err != nil {
		forget()
		return nil, err
	}

	select {
	case rep := <-ch:
		if rep.OK {
			return rep.Result, nil
		}
		if rep.Code == "concurrency" {
			return nil, concurrencyError{wait: time.Minute}
		}
		return nil, errors.New(rep.Error)
	case <-b.done:
		forget()
		return nil, errors.New("Antibrow 브리지가 종료되었습니다")
	case <-ctx.Done():
		forget()
		return nil, ctx.Err()
	}
}

type antibrowClient struct {
	dir string
	key func() string

	note    func(uuid, message string, failed bool)
	onEvent func(bridgeEvent)

	// startFn/stopFn override the bridge for tests
	startFn func(ctx context.Context, name string, headless bool) error
	stopFn  func(ctx context.Context, name string) error

	mu   sync.Mutex
	cmd  *exec.Cmd
	conn *bridgeConn
}

func newAntibrowClient(dir string, key func() string) *antibrowClient {
	return &antibrowClient{dir: dir, key: key}
}

func (c *antibrowClient) noted(uuid, action string, run func() error) error {
	if c.note == nil {
		return run()
	}
	if action != "쿠키 쌓기" {
		c.note(uuid, action+" 요청", false)
	}
	err := run()
	if err != nil {
		c.failed(uuid, action, err)
	}
	return err
}

// failed notes err, if there is one, and hands it back.
func (c *antibrowClient) failed(uuid, action string, err error) error {
	if err != nil && c.note != nil {
		c.note(uuid, action+" 실패: "+err.Error(), true)
	}
	return err
}

func (c *antibrowClient) call(ctx context.Context, method string, params any) (json.RawMessage, error) {
	conn, err := c.connect()
	if err != nil {
		return nil, err
	}
	return conn.call(ctx, method, params)
}

// connect starts the bridge, or starts it again after it exited.
func (c *antibrowClient) connect() (*bridgeConn, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.conn != nil && !c.conn.closed() {
		return c.conn, nil
	}
	c.stopLocked()
	node := nodePath()
	if node == "" {
		return nil, errors.New("Node.js가 없습니다")
	}
	script := filepath.Join(c.dir, "bridge", "index.js")
	if _, err := os.Stat(script); err != nil {
		return nil, errors.New("Antibrow 브리지가 설치되어 있지 않습니다")
	}
	if err := refreshBridge(c.dir); err != nil {
		return nil, err
	}
	cmd := hidden(exec.Command(node, script))
	cmd.Dir = filepath.Join(c.dir, "bridge")
	cmd.Env = append(os.Environ(), "PATH="+filepath.Dir(node)+";"+os.Getenv("PATH"), "ANTIBROW_TELEMETRY=0", "MMA_DATA_DIR="+appDir(), "MMA_KEYWORDS_FILE="+keywordsPath(), "MMA_SUFFIXES_FILE="+suffixesPath())
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	cmd.Stderr = &lineWriter{emit: func(line string) {
		if c.note != nil {
			c.note("", "브리지: "+line, false)
		}
	}}
	release, err := underShell(cmd, isElevated())
	if err != nil {
		return nil, fmt.Errorf("브라우저를 일반 권한으로 띄울 수 없습니다: %w", err)
	}
	err = cmd.Start()
	release()
	if err != nil {
		return nil, err
	}
	c.cmd = cmd
	c.conn = newBridgeConn(stdout, stdin, func(e bridgeEvent) {
		if c.onEvent != nil {
			c.onEvent(e)
		}
	})
	go func(conn *bridgeConn) {
		<-conn.done
		if !conn.quit.Load() {
			c.failed("", "Antibrow 브리지", errors.New("갑자기 꺼졌습니다. 켜져 있던 프로필도 닫혔을 수 있습니다"))
		}
	}(c.conn)
	return c.conn, nil
}

func (c *antibrowClient) stopLocked() {
	if c.conn != nil && !c.conn.closed() {
		c.conn.quit.Store(true)
	}
	if c.cmd != nil && c.cmd.Process != nil {
		_ = c.cmd.Process.Kill()
		_, _ = c.cmd.Process.Wait()
	}
	c.cmd, c.conn = nil, nil
}

// Close closes the browsers the bridge started, then the bridge. On Windows a
// browser outlives a killed parent, so they are asked to close first.
func (c *antibrowClient) Close() {
	c.mu.Lock()
	conn := c.conn
	c.mu.Unlock()
	if conn != nil && !conn.closed() {
		ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		_, _ = conn.call(ctx, "stopAll", nil)
		cancel()
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	c.stopLocked()
}

func (c *antibrowClient) simple(ctx context.Context, timeout time.Duration, method, name string) error {
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	_, err := c.call(ctx, method, map[string]any{"profile": name, "key": c.key()})
	return err
}

// ActiveProfiles lists the SDK's profiles, running ones first.
func (c *antibrowClient) ActiveProfiles(ctx context.Context) ([]Profile, error) {
	ctx, cancel := context.WithTimeout(ctx, bridgeCallTimeout)
	defer cancel()
	raw, err := c.call(ctx, "list", map[string]any{"key": c.key()})
	if err != nil {
		return nil, err
	}
	var body struct {
		Profiles []Profile `json:"profiles"`
	}
	if err := json.Unmarshal(raw, &body); err != nil {
		return nil, err
	}
	out := body.Profiles
	for i := range out {
		out[i].UUID = out[i].Name
		out[i].Proxy = proxyLabel(out[i].Proxy)
		out[i].NextProxy = proxyLabel(out[i].NextProxy)
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].Running != out[j].Running {
			return out[i].Running
		}
		if out[i].StartTime != out[j].StartTime {
			return out[i].StartTime < out[j].StartTime
		}
		return nameLess(out[i].Name, out[j].Name)
	})
	return out, nil
}

func (c *antibrowClient) Start(ctx context.Context, name string, headless bool) error {
	return c.noted(name, "시작", func() error {
		if c.startFn != nil {
			return c.startFn(ctx, name, headless)
		}
		ctx, cancel := context.WithTimeout(ctx, startTimeout)
		defer cancel()
		_, err := c.call(ctx, "start", map[string]any{"profile": name, "headless": headless, "key": c.key()})
		return err
	})
}

func (c *antibrowClient) Stop(ctx context.Context, name string) error {
	return c.noted(name, "정지", func() error {
		if c.stopFn != nil {
			return c.stopFn(ctx, name)
		}
		return c.simple(ctx, bridgeCallTimeout, "stop", name)
	})
}

// Warm runs one cookie-bot session on a profile and returns the work report.
func (c *antibrowClient) Warm(ctx context.Context, name string, region Region, headless bool) (WarmReport, error) {
	var report WarmReport
	err := c.noted(name, "쿠키 쌓기", func() error {
		timeout := time.Duration(region.Warm.MinutesMax+3) * time.Minute
		if timeout < 5*time.Minute {
			timeout = 12 * time.Minute
		}
		ctx, cancel := context.WithTimeout(ctx, timeout)
		defer cancel()
		raw, err := c.call(ctx, "warm", map[string]any{
			"profile":  name,
			"key":      c.key(),
			"headless": headless,
			"region": map[string]any{
				"name":        region.Name,
				"keywords":    region.Keywords,
				"targetGdids": region.TargetGdids,
				"warm":        region.Warm,
			},
		})
		if err != nil {
			c.closeWarm(name)
			return err
		}
		if err := json.Unmarshal(raw, &report); err != nil {
			c.closeWarm(name)
			return err
		}
		return nil
	})
	return report, err
}

// closeWarm stops the profile after a warm call that did not return a report.
// The warm context is already done, so stop uses its own deadline. Closing the
// browser unblocks a stuck page call so the session can finish its cleanup.
func (c *antibrowClient) closeWarm(name string) {
	ctx, cancel := context.WithTimeout(context.Background(), bridgeCallTimeout)
	defer cancel()
	if c.stopFn != nil {
		_ = c.failed(name, "정지", c.stopFn(ctx, name))
		return
	}
	_ = c.failed(name, "정지", c.simple(ctx, bridgeCallTimeout, "stop", name))
}

// WarmKeywords returns the hardcoded random wander keyword pool.
func (c *antibrowClient) WarmKeywords(ctx context.Context) ([]string, error) {
	raw, err := c.call(ctx, "warmKeywords", nil)
	if err != nil {
		return nil, err
	}
	var out struct {
		Keywords []string `json:"keywords"`
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, err
	}
	return out.Keywords, nil
}

// Create makes a new local profile with its own fingerprint.
func (c *antibrowClient) Create(ctx context.Context, name string) error {
	return c.noted(name, "생성", func() error { return c.simple(ctx, bridgeCallTimeout, "create", name) })
}

// Delete removes a stopped profile and its browser data.
func (c *antibrowClient) Delete(ctx context.Context, name string) error {
	return c.noted(name, "삭제", func() error { return c.simple(ctx, bridgeCallTimeout, "delete", name) })
}

// Rename gives a stopped profile a new name.
func (c *antibrowClient) Rename(ctx context.Context, name, to string) error {
	return c.noted(name, "이름 변경("+to+")", func() error {
		return c.send(ctx, "rename", map[string]any{"profile": name, "name": to, "key": c.key()})
	})
}

// Pause freezes every page of a running profile; Resume lets them run again.
func (c *antibrowClient) Pause(ctx context.Context, name string) error {
	return c.noted(name, "일시정지", func() error { return c.simple(ctx, bridgeCallTimeout, "pause", name) })
}

func (c *antibrowClient) Resume(ctx context.Context, name string) error {
	return c.noted(name, "다시 시작", func() error { return c.simple(ctx, bridgeCallTimeout, "resume", name) })
}

// SetProxy binds a proxy URL ("" for none) to a profile, used from its next start.
func (c *antibrowClient) SetProxy(ctx context.Context, name, proxyURL string) error {
	return c.failed(name, "프록시 배정", c.send(ctx, "setProxy", map[string]any{"profile": name, "proxy": proxyURL, "key": c.key()}))
}

func (c *antibrowClient) proxyURL(ctx context.Context, name string) (string, error) {
	var out struct {
		URL string `json:"url"`
	}
	err := c.ask(ctx, bridgeCallTimeout, "proxyURL", map[string]any{"profile": name}, &out)
	return out.URL, err
}

// ask calls the bridge and reads its answer into out.
func (c *antibrowClient) ask(ctx context.Context, timeout time.Duration, method string, params map[string]any, out any) error {
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	raw, err := c.call(ctx, method, params)
	if err != nil || out == nil {
		return err
	}
	return json.Unmarshal(raw, out)
}

// Kernels lists the Chrome versions profiles can run on, newest first.
func (c *antibrowClient) Kernels(ctx context.Context) (KernelList, error) {
	var out KernelList
	err := c.ask(ctx, time.Minute, "kernels", map[string]any{}, &out)
	return out, c.failed("", "크롬 버전 목록 받기", err)
}

// Draft makes a new identity without saving it.
func (c *antibrowClient) Draft(ctx context.Context, fp Fingerprint) (Draft, error) {
	var out Draft
	err := c.ask(ctx, time.Minute, "draft", map[string]any{"fingerprint": fp, "key": c.key()}, &out)
	return out, c.failed("", "지문 만들기", err)
}

// CreateWith makes a new profile from the create form's checked values.
func (c *antibrowClient) CreateWith(ctx context.Context, params map[string]any) error {
	name, _ := params["name"].(string)
	return c.noted(name, "생성", func() error {
		params["profile"] = name
		params["key"] = c.key()
		delete(params, "name")
		return c.ask(ctx, time.Minute, "create", params, nil)
	})
}

func (c *antibrowClient) Detail(ctx context.Context, name string) (ProfileDetail, error) {
	var out bridgeDetail
	if err := c.ask(ctx, bridgeCallTimeout, "info", map[string]any{"profile": name}, &out); err != nil {
		return ProfileDetail{}, c.failed(name, "프로필 읽기", err)
	}
	return detailFromBridge(out), nil
}

// Update saves the edit form; a new name renames the profile last.
func (c *antibrowClient) Update(ctx context.Context, name string, params map[string]any) error {
	return c.noted(name, "설정 저장", func() error {
		params["profile"] = name
		params["key"] = c.key()
		// moving to another Chrome version can download it first
		return c.ask(ctx, startTimeout, "update", params, nil)
	})
}

// CheckProxy sends a request through a proxy URL and reports where it came out.
func (c *antibrowClient) CheckProxy(ctx context.Context, proxyURL string) (ProxyCheck, error) {
	out, err := c.checkProxyQuiet(ctx, proxyURL)
	if err == nil {
		c.noteCheck("", out)
	}
	return out, err
}

// checkProxyQuiet leaves the result note to the caller.
func (c *antibrowClient) checkProxyQuiet(ctx context.Context, proxyURL string) (ProxyCheck, error) {
	var out ProxyCheck
	err := c.ask(ctx, proxyCheckTimeout, "checkProxy", map[string]any{"proxy": proxyURL, "key": c.key()}, &out)
	if err == nil {
		out.Host = proxyLabel(proxyURL)
	}
	return out, c.failed("", "프록시 확인", err)
}

// CheckProfile checks a profile's proxy and remembers the answer for the list.
func (c *antibrowClient) CheckProfile(ctx context.Context, name string) (ProxyCheck, error) {
	var out ProxyCheck
	err := c.ask(ctx, proxyCheckTimeout, "checkProfile", map[string]any{"profile": name, "key": c.key()}, &out)
	if err == nil {
		c.noteCheck(name, out)
	}
	return out, c.failed(name, "프록시 확인", err)
}

// noteCheck notes how a proxy answered.
func (c *antibrowClient) noteCheck(name string, check ProxyCheck) {
	if c.note == nil {
		return
	}
	host := strings.TrimPrefix(check.Host+" · ", " · ")
	if check.OK {
		c.note(name, fmt.Sprintf("프록시 연결됨: %s%s %s, %dms", host, check.IP, check.CountryCode, check.LatencyMs), false)
		return
	}
	c.note(name, "프록시 연결 실패: "+host+proxyTrouble(check.Error), true)
}

// proxyTrouble says in words why a proxy did not answer, with the raw reason behind it.
func proxyTrouble(raw string) string {
	for _, t := range []struct{ sign, words string }{
		{"ECONNRESET", "프록시가 연결을 끊었습니다"},
		{"ETIMEDOUT", "응답이 없습니다"},
		{"timeout", "응답이 없습니다"},
		{"timed out", "응답이 없습니다"},
		{"ECONNREFUSED", "프록시가 연결을 받지 않습니다"},
		{"ENOTFOUND", "프록시 주소를 찾을 수 없습니다"},
		{"407", "아이디나 비밀번호가 맞지 않습니다"},
	} {
		if strings.Contains(raw, t.sign) {
			return t.words + " (" + raw + ")"
		}
	}
	return raw
}

// Duplicate makes a new profile with the same settings and its own fingerprint.
func (c *antibrowClient) Duplicate(ctx context.Context, name, to string) error {
	return c.noted(name, "복제("+to+")", func() error {
		return c.ask(ctx, time.Minute, "duplicate", map[string]any{"profile": name, "name": to, "key": c.key()}, nil)
	})
}

func (c *antibrowClient) Export(ctx context.Context, name, path string) error {
	return c.noted(name, "내보내기", func() error {
		return c.ask(ctx, 5*time.Minute, "export", map[string]any{"profile": name, "path": path, "key": c.key()}, nil)
	})
}

// Import adds the profile in an .fpprofile file and returns its name.
func (c *antibrowClient) Import(ctx context.Context, path string) (string, error) {
	var out struct {
		Name string `json:"name"`
	}
	err := c.ask(ctx, 5*time.Minute, "import", map[string]any{"path": path}, &out)
	if err == nil && c.note != nil {
		c.note(out.Name, "가져오기", false)
	}
	return out.Name, c.failed("", "가져오기", err)
}

func (c *antibrowClient) send(ctx context.Context, method string, params map[string]any) error {
	ctx, cancel := context.WithTimeout(ctx, bridgeCallTimeout)
	defer cancel()
	_, err := c.call(ctx, method, params)
	return err
}

// refreshBridge puts this build's bridge script over an installed one, so an
// update of 병무청 never runs an older bridge. Without an install it does nothing.
func refreshBridge(root string) error {
	dir := filepath.Join(root, "bridge")
	if _, err := os.Stat(dir); err != nil {
		return nil
	}
	return writeBridgeFiles(dir)
}

func antibrowVersion(root string) string {
	bridgeDir := filepath.Join(root, "bridge")
	if !bridgeDepsOK(bridgeDir) {
		return ""
	}
	data, err := os.ReadFile(filepath.Join(bridgeDir, "node_modules", "anti-detect-browser", "package.json"))
	if err != nil {
		return ""
	}
	var pkg struct {
		Version string `json:"version"`
	}
	if json.Unmarshal(data, &pkg) != nil {
		return ""
	}
	return pkg.Version
}
