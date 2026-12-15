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

// LogEntry is one line of the activity log. UUID is empty for app-wide lines.
type LogEntry struct {
	Time    int64  `json:"time"` // Unix milliseconds
	UUID    string `json:"uuid"`
	Message string `json:"message"`
	Error   bool   `json:"error,omitempty"` // something failed
}

// activity keeps what happened to the browsers, on screen and in files. Lines
// are never thrown away: a full file is set aside under the time it was closed.
type activity struct {
	path     string
	keep     int           // lines held for the screen
	maxBytes int64         // the file is set aside once it grows past this
	secret   func() string // the API key, kept out of every line
	sink     func(LogEntry)

	mu      sync.Mutex
	list    []LogEntry
	running map[string]bool // nil until the first observe
}

func openActivity(path string) *activity {
	a := &activity{path: path, keep: 3000, maxBytes: 5 << 20}
	f, err := os.Open(path)
	if err != nil {
		return a
	}
	defer f.Close()
	for lines := bufio.NewScanner(f); lines.Scan(); {
		var e LogEntry
		if json.Unmarshal(lines.Bytes(), &e) == nil {
			// lines of older versions carry no mark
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

const maxMessage = 2000

var (
	urlLogin  = regexp.MustCompile(`(\w+://)[^/\s@]+@`)
	wsAddress = regexp.MustCompile(`wss?://\S+`)
	debugPort = regexp.MustCompile(`(--remote-debugging-port=)\d+`)
)

// clean makes a message one line without passwords, the key or a way into a browser.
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

// fail notes something that went wrong.
func (a *activity) fail(uuid, message string) { a.note(uuid, message, true) }

// failed notes err, if there is one, as "<what> 실패: ..." and hands it back.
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

// write is best effort: a full disk must not stop the browsers.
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

// aside is a name no older file has: activity-20261215-143012.log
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

// observe notes which browsers turned on or off since the last list,
// whether 병무청 or somebody else did it.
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
