package main

import (
	"errors"
	"fmt"
	"net/url"
	"strings"
)

// Fingerprint is what the create form chooses for a new profile's identity.
type Fingerprint struct {
	Device      string `json:"device"`      // desktop | android | ld
	Hardware    string `json:"hardware"`    // host | generated
	ScreenScale string `json:"screenScale"` // host | 100 | 125 | 150, generated hardware only
	Kernel      string `json:"kernel"`      // Chrome major, "" for the newest
	Real        bool   `json:"real"`        // a real machine from Antibrow's library, paid plans only
}

// ProfileForm is what the create and edit forms send.
type ProfileForm struct {
	Name               string         `json:"name"`
	Group              string         `json:"group"`
	Tags               []string       `json:"tags"`
	Note               string         `json:"note"`
	Proxy              string         `json:"proxy"`     // a saved proxy's host:port, a typed one, or "" for none
	KeepProxy          bool           `json:"keepProxy"` // the edit form left the proxy as it was
	CanvasNoise        bool           `json:"canvasNoise"`
	FollowExitLanguage bool           `json:"followExitLanguage"`
	Kernel             string         `json:"kernel"` // edit form: Chrome major to move to
	Fingerprint        Fingerprint    `json:"fingerprint"`
	Persona            map[string]any `json:"persona"` // create form: the identity it showed
}

// Identity is what the screen shows of a profile's fingerprint.
type Identity struct {
	Kernel     string   `json:"kernel"`
	Device     string   `json:"device"`
	OS         string   `json:"os"`
	Hardware   string   `json:"hardware"`
	HostScreen bool     `json:"hostScreen"`
	Screen     string   `json:"screen"`
	DPR        float64  `json:"dpr"`
	GPU        string   `json:"gpu"`
	Cores      int      `json:"cores"`
	Memory     float64  `json:"memory"`
	UA         string   `json:"ua"`
	Languages  []string `json:"languages"`
	Model      string   `json:"model"`
	// AndroidVersion is the Android major an Android identity claims.
	AndroidVersion int `json:"androidVersion"`
	// Real is set when the identity was taken from a real machine.
	Real         bool   `json:"real"`
	Manufacturer string `json:"manufacturer,omitempty"`
	IMEI         string `json:"imei,omitempty"`
	MAC          string `json:"mac,omitempty"`
	AndroidID    string `json:"androidId,omitempty"`
}

// Draft is a new identity the create form shows before it is saved.
type Draft struct {
	Persona  map[string]any `json:"persona"`
	Identity Identity       `json:"identity"`
}

// Kernel is one Chrome version a profile can run on.
type Kernel struct {
	Version   string `json:"version"`
	Android   bool   `json:"android"`
	Installed bool   `json:"installed"`
}

type KernelList struct {
	Kernels []Kernel `json:"kernels"`
	Default string   `json:"default"`
}

// ProxyCheck is the answer of a request sent through a proxy.
type ProxyCheck struct {
	Host        string `json:"host"` // host:port of the proxy, where known
	OK          bool   `json:"ok"`
	LatencyMs   int    `json:"latencyMs"`
	IP          string `json:"ip"`
	CountryCode string `json:"countryCode"`
	Country     string `json:"country"`
	City        string `json:"city"`
	Timezone    string `json:"timezone"`
	Error       string `json:"error"`
	At          int64  `json:"at"`
}

// bridgeDetail is the bridge's answer to "info"; its proxies are whole URLs.
type bridgeDetail struct {
	Name               string    `json:"name"`
	Running            bool      `json:"running"`
	Group              string    `json:"group"`
	Tags               []string  `json:"tags"`
	Note               string    `json:"note"`
	Proxy              string    `json:"proxy"`
	CanvasNoise        bool      `json:"canvasNoise"`
	FollowExitLanguage bool      `json:"followExitLanguage"`
	Identity           *Identity `json:"identity"`
}

// ProfileDetail is what the edit form shows. Proxies are host:port only.
type ProfileDetail bridgeDetail

func detailFromBridge(b bridgeDetail) ProfileDetail {
	b.Proxy = proxyLabel(b.Proxy)
	return ProfileDetail(b)
}

func proxyLabel(u string) string {
	if u == "" {
		return ""
	}
	if id, ok := strings.CutPrefix(u, managedScheme); ok {
		return managedLabel + id
	}
	if _, label, err := parseProxy(u); err == nil {
		return label
	}
	return "?"
}

// resolveProxy turns a saved proxy's host:port, or a proxy typed in any form the
// proxy list takes, into the URL the SDK needs.
func resolveProxy(text string, pool []proxy) (string, error) {
	text = strings.TrimSpace(text)
	if text == "" {
		return "", nil
	}
	for _, p := range pool {
		if p.Label == text {
			return p.URL, nil
		}
	}
	// 예전처럼 주소:포트만 적은 경우: 주소:포트가 같은 첫 프록시를 쓴다
	for _, p := range pool {
		if u, err := url.Parse(p.URL); err == nil && u.Host == text {
			return p.URL, nil
		}
	}
	if u, ok := managedURL(text); ok {
		return u, nil
	}
	u, _, err := parseProxy(text)
	return u, err
}

func cleanList(list []string) []string {
	out := []string{}
	seen := map[string]bool{}
	for _, s := range list {
		s = strings.TrimSpace(s)
		if s != "" && !seen[s] {
			seen[s] = true
			out = append(out, s)
		}
	}
	return out
}

// formParams checks a form and turns it into what the bridge takes. Proxies
// kept as they were are left out, so the bridge leaves them alone.
func formParams(f ProfileForm, pool []proxy) (map[string]any, error) {
	name := strings.TrimSpace(f.Name)
	if name == "" {
		return nil, errors.New("이름을 입력해 주세요")
	}
	p := map[string]any{
		"name":               name,
		"group":              strings.TrimSpace(f.Group),
		"tags":               cleanList(f.Tags),
		"note":               strings.TrimSpace(f.Note),
		"canvasNoise":        f.CanvasNoise,
		"followExitLanguage": f.FollowExitLanguage,
	}
	if !f.KeepProxy {
		u, err := resolveProxy(f.Proxy, pool)
		if err != nil {
			return nil, fmt.Errorf("프록시: %w", err)
		}
		p["proxy"] = u
	}
	return p, nil
}
