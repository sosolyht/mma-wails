package main

import (
	"errors"
	"fmt"
	"net/url"
	"strings"
)

// Fingerprint is what the create form chooses for a new profile's identity.
type Fingerprint struct {
	Device      string `json:"device"`      // desktop | android
	Hardware    string `json:"hardware"`    // host | generated
	ScreenScale string `json:"screenScale"` // host | 100 | 125 | 150, generated hardware only
	Kernel      string `json:"kernel"`      // Chrome major, "" for the newest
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
	ProxyBypass        []string       `json:"proxyBypass"`
	SplitProxy         string         `json:"splitProxy"`
	KeepSplitProxy     bool           `json:"keepSplitProxy"`
	SplitHosts         []string       `json:"splitHosts"`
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
	ProxyBypass        []string  `json:"proxyBypass"`
	SplitProxy         string    `json:"splitProxy"`
	SplitHosts         []string  `json:"splitHosts"`
	Identity           *Identity `json:"identity"`
}

// ProfileDetail is what the edit form shows. Proxies are host:port only.
type ProfileDetail bridgeDetail

func detailFromBridge(b bridgeDetail) ProfileDetail {
	b.Proxy = proxyLabel(b.Proxy)
	b.SplitProxy = proxyLabel(b.SplitProxy)
	return ProfileDetail(b)
}

func proxyLabel(u string) string {
	if u == "" {
		return ""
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
		"proxyBypass":        cleanList(f.ProxyBypass),
		"splitHosts":         cleanList(f.SplitHosts),
	}
	if !f.KeepProxy {
		u, err := resolveProxy(f.Proxy, pool)
		if err != nil {
			return nil, fmt.Errorf("프록시: %w", err)
		}
		p["proxy"] = u
	}
	hosts := p["splitHosts"].([]string)
	if !f.KeepSplitProxy {
		u, err := resolveProxy(f.SplitProxy, pool)
		if err != nil {
			return nil, fmt.Errorf("다른 프록시: %w", err)
		}
		if u != "" {
			if parsed, _ := url.Parse(u); parsed.Scheme != "http" && parsed.Scheme != "https" {
				return nil, errors.New("다른 프록시는 http나 https 프록시만 됩니다")
			}
		}
		if u == "" && len(hosts) > 0 {
			return nil, errors.New("사이트를 보낼 다른 프록시 주소를 넣어 주세요")
		}
		p["splitProxy"] = u
	}
	if len(p["proxyBypass"].([]string)) > 0 && len(hosts) > 0 {
		return nil, errors.New(`"프록시를 거치지 않을 사이트"와 "다른 프록시로 보낼 사이트"는 함께 쓸 수 없습니다`)
	}
	return p, nil
}
