package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	octoLocalURL  = "http://localhost:58888"
	octoPublicURL = "https://app.octobrowser.net"
	retryDelay    = time.Minute
)

// Profile is an Octo Browser profile as shown in the UI.
// ws_endpoint and debug_port are deliberately not carried over.
type Profile struct {
	UUID      string `json:"uuid"`
	Name      string `json:"name"`
	State     string `json:"state"`
	IP        string `json:"ip"`
	Country   string `json:"country"`
	StartTime int64  `json:"startTime"`
	Running   bool   `json:"running"`
	Preview   bool   `json:"preview"` // started with a debug port
	oneTime   bool
}

type octoClient struct {
	localURL, publicURL, token string
	http                       *http.Client
	now                        func() time.Time
	title                      func(pid int) string // window title of a browser process

	mu          sync.Mutex
	names       map[string]string
	retryAt     map[string]time.Time
	pausedUntil time.Time

	note func(uuid, message string) // activity log, may be nil

	portMu sync.Mutex
	ports  map[string]string // uuid → debug port of running profiles
}

func newOctoClient(localURL, publicURL, token string) *octoClient {
	return &octoClient{
		localURL:  localURL,
		publicURL: publicURL,
		token:     token,
		http:      &http.Client{Timeout: 5 * time.Second},
		now:       time.Now,
		title:     windowTitle,
		names:     map[string]string{},
		retryAt:   map[string]time.Time{},
	}
}

// ActiveProfiles lists the profiles running on this computer, oldest first.
func (c *octoClient) ActiveProfiles(ctx context.Context) ([]Profile, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.localURL+"/api/profiles/active", nil)
	if err != nil {
		return nil, err
	}
	res, err := c.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("octo local API: %s", res.Status)
	}

	var active []struct {
		UUID      string `json:"uuid"`
		State     string `json:"state"`
		StartTime int64  `json:"start_time"`
		PID       int    `json:"browser_pid"`
		DebugPort string `json:"debug_port"`
		OneTime   bool   `json:"one_time"`
		Conn      struct {
			IP      string `json:"ip"`
			Country string `json:"country"`
		} `json:"connection_data"`
	}
	if err := json.NewDecoder(res.Body).Decode(&active); err != nil {
		return nil, fmt.Errorf("octo local API: %w", err)
	}

	profiles := make([]Profile, 0, len(active))
	ports := map[string]string{}
	for _, a := range active {
		// digits only: the value becomes part of a URL
		if _, err := strconv.ParseUint(a.DebugPort, 10, 16); err == nil {
			ports[a.UUID] = a.DebugPort
		}
		profiles = append(profiles, Profile{
			UUID: a.UUID, Name: c.name(ctx, a.UUID, a.PID), State: a.State,
			IP: a.Conn.IP, Country: a.Conn.Country, StartTime: a.StartTime,
			Running: true, Preview: ports[a.UUID] != "", oneTime: a.OneTime,
		})
	}
	c.portMu.Lock()
	c.ports = ports
	c.portMu.Unlock()
	sort.SliceStable(profiles, func(i, j int) bool { return profiles[i].StartTime < profiles[j].StartTime })
	return profiles, nil
}

// name returns the profile title from the public API, else from the browser's
// window title, else the start of the UUID.
func (c *octoClient) name(ctx context.Context, uuid string, pid int) string {
	if name := c.apiName(ctx, uuid); name != "" {
		return name
	}
	// Octium titles its window "<profile name> - Octium", whatever tab is open.
	if name, ok := strings.CutSuffix(c.title(pid), " - Octium"); ok && name != "" {
		return name
	}
	return shortUUID(uuid)
}

func shortUUID(uuid string) string { return uuid[:min(8, len(uuid))] }

// apiName returns the title from the public API, or "" when it cannot be had.
func (c *octoClient) apiName(ctx context.Context, uuid string) string {
	c.mu.Lock()
	defer c.mu.Unlock()

	if name, ok := c.names[uuid]; ok {
		return name
	}
	now := c.now()
	if c.token == "" || now.Before(c.pausedUntil) || now.Before(c.retryAt[uuid]) {
		return ""
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.publicURL+"/api/v2/automation/profiles/"+uuid, nil)
	if err != nil {
		return ""
	}
	req.Header.Set("X-Octo-Api-Token", c.token)
	res, err := c.http.Do(req)
	if err != nil {
		c.retryAt[uuid] = now.Add(retryDelay)
		return ""
	}
	defer res.Body.Close()

	if res.StatusCode == http.StatusTooManyRequests {
		wait := retryDelay
		if s, err := strconv.Atoi(res.Header.Get("Retry-After")); err == nil && s > 0 {
			wait = time.Duration(s) * time.Second
		}
		c.pausedUntil = now.Add(wait)
		return ""
	}

	var body struct {
		Data struct {
			Title string `json:"title"`
		} `json:"data"`
	}
	// An error response carries "data": "", which fails to decode into the struct.
	if res.StatusCode != http.StatusOK || json.NewDecoder(res.Body).Decode(&body) != nil || body.Data.Title == "" {
		c.retryAt[uuid] = now.Add(retryDelay)
		return ""
	}
	c.names[uuid] = body.Data.Title
	return body.Data.Title
}

// loadToken reads OCTO_API_TOKEN from the first .env found in dirs that sets it.
func loadToken(dirs ...string) string {
	for _, dir := range dirs {
		data, err := os.ReadFile(filepath.Join(dir, ".env"))
		if err != nil {
			continue
		}
		for _, line := range strings.Split(strings.TrimPrefix(string(data), "\ufeff"), "\n") {
			key, value, ok := strings.Cut(line, "=")
			if ok && strings.TrimSpace(key) == "OCTO_API_TOKEN" {
				if v := strings.Trim(strings.TrimSpace(value), `"'`); v != "" {
					return v
				}
			}
		}
	}
	return ""
}

// envDirs is where .env is looked for: next to the executable, then the working directory.
func envDirs() []string {
	dirs := []string{}
	if exe, err := os.Executable(); err == nil {
		dirs = append(dirs, filepath.Dir(exe))
	}
	return append(dirs, ".")
}
