package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"sync"
	"time"
)

const (
	startTimeout      = 120 * time.Second
	screenshotTimeout = 8 * time.Second
	bridgeCallTimeout = 30 * time.Second
)

// Profile is an Antibrow profile as shown in the UI.
// UUID holds the profile name (kept for frontend field compatibility).
type Profile struct {
	UUID      string `json:"uuid"`
	Name      string `json:"name"`
	State     string `json:"state"`
	IP        string `json:"ip"`
	Country   string `json:"country"`
	StartTime int64  `json:"startTime"`
	Running   bool   `json:"running"`
	Preview   bool   `json:"preview"`
}

type antibrowClient struct {
	dir string
	key func() string
	now func() time.Time

	note func(uuid, message string)

	// startFn/stopFn override the bridge for tests
	startFn func(ctx context.Context, name string, headless bool) error
	stopFn  func(ctx context.Context, name string) error

	mu     sync.Mutex
	cmd    *exec.Cmd
	stdin  *json.Encoder
	stdout *bufio.Scanner
	nextID int
}

func newAntibrowClient(dir string, key func() string) *antibrowClient {
	return &antibrowClient{dir: dir, key: key, now: time.Now}
}

func (c *antibrowClient) noted(uuid, action string, run func() error) error {
	if c.note == nil {
		return run()
	}
	c.note(uuid, action+" 요청")
	err := run()
	if err != nil {
		c.note(uuid, action+" 실패: "+err.Error())
	}
	return err
}

type bridgeReply struct {
	ID     int             `json:"id"`
	OK     bool            `json:"ok"`
	Error  string          `json:"error"`
	Code   string          `json:"code"`
	Result json.RawMessage `json:"result"`
}

func (c *antibrowClient) call(ctx context.Context, method string, params any) (json.RawMessage, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if err := c.ensureLocked(); err != nil {
		return nil, err
	}

	c.nextID++
	id := c.nextID
	req := map[string]any{"id": id, "method": method}
	if params != nil {
		req["params"] = params
	}
	if err := c.stdin.Encode(req); err != nil {
		c.resetLocked()
		return nil, err
	}

	type done struct {
		raw json.RawMessage
		err error
	}
	ch := make(chan done, 1)
	go func(sc *bufio.Scanner) {
		for sc.Scan() {
			var rep bridgeReply
			if json.Unmarshal(sc.Bytes(), &rep) != nil || rep.ID != id {
				continue
			}
			if !rep.OK {
				if rep.Code == "concurrency" {
					ch <- done{err: concurrencyError{wait: time.Minute}}
					return
				}
				ch <- done{err: errors.New(rep.Error)}
				return
			}
			ch <- done{raw: rep.Result}
			return
		}
		err := sc.Err()
		if err == nil {
			err = errors.New("antibrow bridge closed")
		}
		ch <- done{err: err}
	}(c.stdout)

	select {
	case <-ctx.Done():
		c.resetLocked()
		return nil, ctx.Err()
	case r := <-ch:
		if r.err != nil && r.err.Error() == "antibrow bridge closed" {
			c.resetLocked()
		}
		return r.raw, r.err
	}
}

func (c *antibrowClient) ensureLocked() error {
	if c.cmd != nil && c.cmd.Process != nil {
		return nil
	}
	node := nodePath()
	if node == "" {
		return errors.New("Node.js가 없습니다")
	}
	script := filepath.Join(c.dir, "bridge", "index.js")
	if _, err := os.Stat(script); err != nil {
		return errors.New("Antibrow 브리지가 설치되어 있지 않습니다")
	}
	cmd := hidden(exec.Command(node, script))
	cmd.Dir = filepath.Join(c.dir, "bridge")
	cmd.Env = append(os.Environ(), "PATH="+filepath.Dir(node)+";"+os.Getenv("PATH"))
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	cmd.Stderr = os.Stderr
	if err := cmd.Start(); err != nil {
		return err
	}
	c.cmd = cmd
	c.stdin = json.NewEncoder(stdin)
	c.stdout = bufio.NewScanner(stdout)
	c.stdout.Buffer(make([]byte, 0, 64*1024), 8<<20)
	return nil
}

func (c *antibrowClient) resetLocked() {
	if c.cmd != nil && c.cmd.Process != nil {
		_ = c.cmd.Process.Kill()
		_, _ = c.cmd.Process.Wait()
	}
	c.cmd, c.stdin, c.stdout = nil, nil, nil
}

func (c *antibrowClient) Close() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.resetLocked()
}

// ActiveProfiles lists disk profiles and which ones this bridge has running.
func (c *antibrowClient) ActiveProfiles(ctx context.Context) ([]Profile, error) {
	ctx, cancel := context.WithTimeout(ctx, bridgeCallTimeout)
	defer cancel()
	raw, err := c.call(ctx, "list", nil)
	if err != nil {
		return nil, err
	}
	var body struct {
		Profiles []struct {
			Name      string `json:"name"`
			Running   bool   `json:"running"`
			StartTime int64  `json:"startTime"`
			IP        string `json:"ip"`
			Country   string `json:"country"`
			Preview   bool   `json:"preview"`
		} `json:"profiles"`
	}
	if err := json.Unmarshal(raw, &body); err != nil {
		return nil, err
	}
	out := make([]Profile, 0, len(body.Profiles))
	for _, p := range body.Profiles {
		state := ""
		if p.Running {
			state = "STARTED"
		}
		out = append(out, Profile{
			UUID: p.Name, Name: p.Name, State: state,
			IP: p.IP, Country: p.Country, StartTime: p.StartTime,
			Running: p.Running, Preview: p.Preview,
		})
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].Running != out[j].Running {
			return out[i].Running
		}
		if out[i].StartTime != out[j].StartTime {
			return out[i].StartTime < out[j].StartTime
		}
		return out[i].Name < out[j].Name
	})
	return out, nil
}

func (c *antibrowClient) Start(ctx context.Context, name string, headless bool) error {
	return c.noted(name, "시작", func() error {
		if c.startFn != nil {
			return c.startFn(ctx, name, headless)
		}
		ctx, cancel := context.WithTimeout(ctx, startTimeout+10*time.Second)
		defer cancel()
		_, err := c.call(ctx, "start", map[string]any{
			"profile": name, "headless": headless, "key": c.key(),
		})
		return err
	})
}

func (c *antibrowClient) Stop(ctx context.Context, name string) error {
	return c.noted(name, "정지", func() error {
		if c.stopFn != nil {
			return c.stopFn(ctx, name)
		}
		ctx, cancel := context.WithTimeout(ctx, bridgeCallTimeout)
		defer cancel()
		_, err := c.call(ctx, "stop", map[string]any{"profile": name})
		return err
	})
}

func (c *antibrowClient) Screenshot(ctx context.Context, name string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, screenshotTimeout)
	defer cancel()
	raw, err := c.call(ctx, "screenshot", map[string]any{"profile": name})
	if err != nil {
		return "", err
	}
	var body struct {
		DataURL string `json:"dataUrl"`
	}
	if err := json.Unmarshal(raw, &body); err != nil {
		return "", err
	}
	if body.DataURL == "" {
		return "", errors.New("screenshot failed")
	}
	return body.DataURL, nil
}

func antibrowVersion(root string) string {
	data, err := os.ReadFile(filepath.Join(root, "bridge", "node_modules", "anti-detect-browser", "package.json"))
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
