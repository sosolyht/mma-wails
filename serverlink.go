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
	"sync/atomic"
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
	executed []executedEntry
	loaded   bool

	registered atomic.Int64 // successful registrations (a new token = a new PC row)
}

func newServerLink(dir string, httpc *http.Client, base string, apiKey func() string, version string) *serverLink {
	if httpc == nil {
		httpc = http.DefaultClient
	}
	return &serverLink{dir: dir, client: httpc, base: strings.TrimRight(base, "/"), apiKey: apiKey, version: version}
}

type serverState struct {
	Token    string          `json:"token"`
	Executed []executedEntry `json:"executed"`
}

// executedEntry is one remote command this PC took. Done=false: the id was
// saved but the result never was (the app ended before or while running it).
type executedEntry struct {
	ID      string `json:"id"`
	OK      bool   `json:"ok"`
	Message string `json:"message"`
	Done    bool   `json:"done"`
}

// UnmarshalJSON also reads the old format (a plain id string): those ran and
// were acked before results were kept.
func (e *executedEntry) UnmarshalJSON(b []byte) error {
	var id string
	if json.Unmarshal(b, &id) == nil {
		*e = executedEntry{ID: id, OK: true, Message: "이미 처리함", Done: true}
		return nil
	}
	type plain executedEntry
	return json.Unmarshal(b, (*plain)(e))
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

// markExecuted saves the id (Done=false) before the command runs.
func (l *serverLink) markExecuted(id string) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.load()
	if l.findLocked(id) >= 0 {
		return nil
	}
	l.executed = append(l.executed, executedEntry{ID: id})
	if n := len(l.executed); n > executedKeep {
		l.executed = append([]executedEntry(nil), l.executed[n-executedKeep:]...)
	}
	return l.save()
}

// finishExecuted saves the command's result next to its id. The memory copy is
// updated even if the save fails.
func (l *serverLink) finishExecuted(id string, ok bool, message string) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.load()
	i := l.findLocked(id)
	if i < 0 {
		return nil // pushed out by 100 newer ids
	}
	l.executed[i] = executedEntry{ID: id, OK: ok, Message: message, Done: true}
	return l.save()
}

func (l *serverLink) findLocked(id string) int {
	for i, e := range l.executed {
		if e.ID == id {
			return i
		}
	}
	return -1
}

func (l *serverLink) executedResult(id string) (executedEntry, bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.load()
	if i := l.findLocked(id); i >= 0 {
		return l.executed[i], true
	}
	return executedEntry{}, false
}

func (l *serverLink) wasExecuted(id string) bool {
	_, ok := l.executedResult(id)
	return ok
}

// secrets are the values that must never leave the PC in a message.
func (l *serverLink) secrets() []string {
	var out []string
	if l.apiKey != nil {
		out = append(out, strings.TrimSpace(l.apiKey()))
	}
	l.mu.Lock()
	out = append(out, l.token)
	l.mu.Unlock()
	return out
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
	l.registered.Add(1)
	return l.save()
}

// do 는 PC 토큰으로 요청한다. 2xx 가 아니면 오류. 본문은 out 에 읽는다.
func (l *serverLink) do(ctx context.Context, method, path string, body, out any) error {
	status, data, err := l.doStatus(ctx, method, path, body)
	if err != nil {
		return err
	}
	if status < 200 || status >= 300 {
		return fmt.Errorf("%s %s: HTTP %d %s", method, path, status, errCode(data))
	}
	if out != nil && len(data) > 0 {
		return json.Unmarshal(data, out)
	}
	return nil
}

// doStatus 는 do 와 같지만 2xx 가 아니어도 (상태, 본문)을 돌려준다 (409 처럼 본문이 필요한 경우).
// 401 INVALID_TOKEN 이면 토큰을 버리고 한 번만 재등록해 다시 보낸다. 차단되면 errBlocked.
func (l *serverLink) doStatus(ctx context.Context, method, path string, body any) (int, []byte, error) {
	var payload []byte
	if body != nil {
		var err error
		if payload, err = json.Marshal(body); err != nil {
			return 0, nil, err
		}
	}
	for attempt := 0; ; attempt++ {
		if err := l.ensureToken(ctx); err != nil {
			return 0, nil, err
		}
		l.mu.Lock()
		tok := l.token
		l.mu.Unlock()
		status, data, err := l.send(ctx, method, path, tok, payload)
		if err != nil {
			return 0, nil, err
		}
		code := errCode(data)
		switch {
		case code == "PC_BLOCKED" && (status == http.StatusUnauthorized || status == http.StatusForbidden):
			return 0, nil, errBlocked
		case status == http.StatusUnauthorized && code == "INVALID_TOKEN":
			if attempt >= 1 {
				return 0, nil, fmt.Errorf("%s %s: 토큰이 계속 거부됩니다", method, path)
			}
			l.mu.Lock()
			if l.token == tok {
				l.token = ""
				_ = l.save()
			}
			l.mu.Unlock()
			continue
		}
		return status, data, nil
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
	if bearer != "" {
		req.Header.Set("Authorization", "Bearer "+bearer)
	}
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
