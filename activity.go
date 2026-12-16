package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
)

// LogEntry는 로그 한 줄이다. 프로필과 상관없는 로그는 UUID가 비어 있다.
type LogEntry struct {
	Time    int64  `json:"time"` // 유닉스 시간(ms)
	UUID    string `json:"uuid"`
	Message string `json:"message"`
	Error   bool   `json:"error,omitempty"`
}

// activity는 로그를 메모리(화면용)와 파일에 남긴다.
type activity struct {
	path     string
	keep     int           // 화면용으로 들고 있을 줄 수
	maxBytes int64         // 넘으면 새 파일로 바꾼다
	secret   func() string // API 키. 로그에서 가린다
	sink     func(LogEntry)

	mu      sync.Mutex
	list    []LogEntry
	running map[string]bool // 처음 observe 전에는 nil
}

func openActivity(path string) *activity {
	a := &activity{path: path, keep: logKeepLines, maxBytes: logMaxBytes}
	f, err := os.Open(path)
	if err != nil {
		return a
	}
	defer f.Close()
	for lines := bufio.NewScanner(f); lines.Scan(); {
		var e LogEntry
		if json.Unmarshal(lines.Bytes(), &e) == nil {
			// 예전 버전 로그에는 error 값이 없다
			e.Error = e.Error || strings.Contains(e.Message, "실패: ")
			a.list = append(a.list, e)
		}
	}
	a.trim()
	return a
}

func (a *activity) trim() {
	if extra := len(a.list) - a.keep; extra > 0 {
		a.list = slices.Delete(a.list, 0, extra)
	}
}

var (
	urlLogin  = regexp.MustCompile(`(\w+://)[^/\s@]+@`)
	wsAddress = regexp.MustCompile(`wss?://\S+`)
	debugPort = regexp.MustCompile(`(--remote-debugging-port=)\d+`)
)

// clean은 한 줄로 만들고 비밀번호, API 키, 브라우저 접속 주소를 가린다.
func (a *activity) clean(message string) string {
	message = strings.Join(strings.Fields(message), " ")
	if a.secret != nil {
		if key := a.secret(); key != "" {
			message = strings.ReplaceAll(message, key, "***")
		}
	}
	message = wsAddress.ReplaceAllString(message, "ws://***")
	message = urlLogin.ReplaceAllString(message, "$1***@")
	message = debugPort.ReplaceAllString(message, "$1***")
	if r := []rune(message); len(r) > maxMessage {
		message = string(r[:maxMessage]) + "…"
	}
	return message
}

func (a *activity) add(uuid, message string) { a.note(uuid, message, false) }

func (a *activity) fail(uuid, message string) { a.note(uuid, message, true) }

// failed는 err가 있으면 "<what> 실패: ..."로 남기고, err를 그대로 돌려준다.
func (a *activity) failed(uuid, what string, err error) error {
	if err != nil {
		a.fail(uuid, what+" 실패: "+err.Error())
	}
	return err
}

func (a *activity) note(uuid, message string, failed bool) {
	e := LogEntry{Time: time.Now().UnixMilli(), UUID: uuid, Message: a.clean(message), Error: failed}
	a.mu.Lock()
	a.list = append(a.list, e)
	a.trim()
	a.write(e)
	a.mu.Unlock()
	if a.sink != nil {
		a.sink(e)
	}
}

// 파일에 못 써도 앱은 계속 돌아야 하므로 오류는 무시한다.
func (a *activity) write(e LogEntry) {
	data, err := json.Marshal(e)
	if err != nil || os.MkdirAll(filepath.Dir(a.path), 0o700) != nil {
		return
	}
	if info, err := os.Stat(a.path); err == nil && info.Size() > a.maxBytes {
		_ = os.Rename(a.path, a.aside())
	}
	f, err := os.OpenFile(a.path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		return
	}
	defer f.Close()
	_, _ = f.Write(append(data, '\n'))
}

// aside는 겹치지 않는 보관용 이름을 만든다. 예: activity-20261215-143012.log
func (a *activity) aside() string {
	ext := filepath.Ext(a.path)
	base := strings.TrimSuffix(a.path, ext) + time.Now().Format("-20060102-150405")
	for path, n := base+ext, 2; ; n++ {
		if _, err := os.Stat(path); err != nil {
			return path
		}
		path = fmt.Sprintf("%s-%d%s", base, n, ext)
	}
}

func (a *activity) entries() []LogEntry {
	a.mu.Lock()
	defer a.mu.Unlock()
	return append([]LogEntry{}, a.list...)
}

// observe는 지난 목록과 비교해서 켜지고 꺼진 프로필을 로그에 남긴다.
func (a *activity) observe(running []Profile) {
	now := map[string]bool{}
	for _, p := range running {
		now[p.UUID] = true
	}
	a.mu.Lock()
	before := a.running
	a.running = now
	a.mu.Unlock()
	if before == nil {
		return
	}
	for _, p := range running {
		if !before[p.UUID] {
			message := "켜짐"
			if p.IP != "" {
				message += " · IP " + p.IP
			}
			a.add(p.UUID, message)
		}
	}
	gone := []string{}
	for uuid := range before {
		if !now[uuid] {
			gone = append(gone, uuid)
		}
	}
	slices.Sort(gone)
	for _, uuid := range gone {
		a.add(uuid, "꺼짐")
	}
}
