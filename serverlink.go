package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
)

// serverBase 는 mma-server API 주소. .env 의 MMA_SERVER 가 있으면 그 값을 쓴다.
const serverBase = "https://delivision.co.kr/mma/api/v1"

const executedKeep = 100

var (
	errBlocked  = errors.New("이 PC는 서버에서 차단되었습니다")
	errNoAPIKey = errors.New("MMA_API_KEY 가 없어 서버에 등록할 수 없습니다")
)

// resolveServerBase 는 MMA_SERVER(.env) 또는 기본 주소.
func resolveServerBase() string {
	if v := strings.TrimRight(envValue(envDirs(), "MMA_SERVER"), "/"); v != "" {
		return v
	}
	return serverBase
}

// serverLink 는 mma-server 와의 연결: PC 등록, 토큰 보관, 인증 요청.
// 토큰과 API 키는 에러·로그에 넣지 않는다.
type serverLink struct {
	dir     string
	client  *http.Client
	base    string
	apiKey  func() string
	version string

	mu       sync.Mutex
	token    string
	executed []string
	loaded   bool
}

func newServerLink(dir string, httpc *http.Client, base string, apiKey func() string, version string) *serverLink {
	if httpc == nil {
		httpc = http.DefaultClient
	}
	return &serverLink{dir: dir, client: httpc, base: strings.TrimRight(base, "/"), apiKey: apiKey, version: version}
}

type serverState struct {
	Token    string   `json:"token"`
	Executed []string `json:"executed"`
}

func (l *serverLink) path() string { return filepath.Join(l.dir, "server.json") }

// load 는 server.json 을 한 번 읽는다. 호출할 때 l.mu 를 잡고 있어야 한다.
func (l *serverLink) load() {
	if l.loaded {
		return
	}
	l.loaded = true
	data, err := os.ReadFile(l.path())
	if err != nil {
		return
	}
	var s serverState
	if json.Unmarshal(data, &s) == nil {
		l.token, l.executed = s.Token, s.Executed
	}
}

// save 는 server.json 을 쓴다. 호출할 때 l.mu 를 잡고 있어야 한다.
func (l *serverLink) save() error {
	if err := os.MkdirAll(l.dir, 0o700); err != nil {
		return err
	}
	data, err := json.Marshal(serverState{Token: l.token, Executed: l.executed})
	if err != nil {
		return err
	}
	tmp := l.path() + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, l.path())
}

func (l *serverLink) markExecuted(id string) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.load()
	for _, e := range l.executed {
		if e == id {
			return nil
		}
	}
	l.executed = append(l.executed, id)
	if n := len(l.executed); n > executedKeep {
		l.executed = append([]string(nil), l.executed[n-executedKeep:]...)
	}
	return l.save()
}

func (l *serverLink) wasExecuted(id string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.load()
	for _, e := range l.executed {
		if e == id {
			return true
		}
	}
	return false
}

// ensureToken 은 토큰이 없을 때만 POST /pcs/register 를 부른다.
func (l *serverLink) ensureToken(ctx context.Context) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.load()
	if l.token != "" {
		return nil
	}
	return l.register(ctx)
}

// register 는 l.mu 를 잡은 채 부른다.
func (l *serverLink) register(ctx context.Context) error {
	key := ""
	if l.apiKey != nil {
		key = strings.TrimSpace(l.apiKey())
	}
	if key == "" {
		return errNoAPIKey
	}
	host, _ := os.Hostname()
	id := machineGUID()
	if id == "" {
		id = host
	}
	if len(id) > 64 {
		id = id[:64]
	}
	body, _ := json.Marshal(map[string]string{"machineId": id, "name": host, "version": l.version})
	status, data, err := l.send(ctx, http.MethodPost, "/pcs/register", key, body)
	if err != nil {
		return err
	}
	if status == http.StatusForbidden || status == http.StatusUnauthorized {
		if errCode(data) == "PC_BLOCKED" {
			return errBlocked
		}
	}
	if status != http.StatusOK {
		return fmt.Errorf("PC 등록 실패: HTTP %d %s", status, errCode(data))
	}
	var out struct {
		Token string `json:"token"`
	}
	if json.Unmarshal(data, &out) != nil || out.Token == "" {
		return errors.New("PC 등록 응답에 토큰이 없습니다")
	}
	l.token = out.Token
	return l.save()
}

// do 는 PC 토큰으로 요청한다. 401 INVALID_TOKEN 이면 토큰을 버리고 한 번만 재등록해 다시 보낸다.
func (l *serverLink) do(ctx context.Context, method, path string, body, out any) error {
	var payload []byte
	if body != nil {
		var err error
		if payload, err = json.Marshal(body); err != nil {
			return err
		}
	}
	for attempt := 0; ; attempt++ {
		if err := l.ensureToken(ctx); err != nil {
			return err
		}
		l.mu.Lock()
		tok := l.token
		l.mu.Unlock()
		status, data, err := l.send(ctx, method, path, tok, payload)
		if err != nil {
			return err
		}
		code := errCode(data)
		switch {
		case code == "PC_BLOCKED" && (status == http.StatusUnauthorized || status == http.StatusForbidden):
			return errBlocked
		case status == http.StatusUnauthorized && code == "INVALID_TOKEN":
			if attempt >= 1 {
				return fmt.Errorf("%s %s: 토큰이 계속 거부됩니다", method, path)
			}
			l.mu.Lock()
			if l.token == tok {
				l.token = ""
				_ = l.save()
			}
			l.mu.Unlock()
			continue
		case status < 200 || status >= 300:
			return fmt.Errorf("%s %s: HTTP %d %s", method, path, status, code)
		}
		if out != nil && len(data) > 0 {
			return json.Unmarshal(data, out)
		}
		return nil
	}
}

// send 는 한 번 보내고 (상태, 본문)을 돌려준다. bearer 는 에러에 넣지 않는다.
func (l *serverLink) send(ctx context.Context, method, path, bearer string, body []byte) (int, []byte, error) {
	var rd io.Reader
	if body != nil {
		rd = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, l.base+path, rd)
	if err != nil {
		return 0, nil, fmt.Errorf("%s %s: 요청을 만들 수 없습니다", method, path)
	}
	req.Header.Set("Authorization", "Bearer "+bearer)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := l.client.Do(req)
	if err != nil {
		// url.Error 에는 주소만 들어 있고 헤더는 없지만, 원인만 남긴다
		return 0, nil, fmt.Errorf("%s %s: 서버에 연결할 수 없습니다", method, path)
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	return resp.StatusCode, data, nil
}

func errCode(data []byte) string {
	var e struct {
		Code string `json:"code"`
	}
	_ = json.Unmarshal(data, &e)
	return e.Code
}
