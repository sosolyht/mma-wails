package main

import (
	"bufio"
	"encoding/json"
	"os"
	"path/filepath"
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
}

// activity keeps what happened to the browsers, on screen and in a file.
type activity struct {
	path     string
	keep     int   // lines held for the screen
	maxBytes int64 // the file is set aside once it grows past this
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

func (a *activity) add(uuid, message string) {
	e := LogEntry{time.Now().UnixMilli(), uuid, strings.Join(strings.Fields(message), " ")}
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
		_ = os.Rename(a.path, a.path+".1")
	}
	f, err := os.OpenFile(a.path, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		return
	}
	defer f.Close()
	_, _ = f.Write(append(data, '\n'))
}

func (a *activity) entries() []LogEntry {
	a.mu.Lock()
	defer a.mu.Unlock()
	return append([]LogEntry{}, a.list...)
}

// observe notes which browsers turned on or off since the last list,
// whether 나르 or somebody else did it.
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
