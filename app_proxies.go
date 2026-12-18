package main

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// CheckProxy는 저장된 프록시(host:port)나 직접 입력한 주소를 확인한다.
func (a *App) CheckProxy(text string) (ProxyCheck, error) {
	u, err := resolveProxy(text, loadProxies(a.proxiesPath()))
	if err != nil {
		return ProxyCheck{}, a.log.failed("", "프록시 확인", err)
	}
	if u == "" {
		return ProxyCheck{}, errors.New("프록시 주소를 넣어 주세요")
	}
	return a.ab.CheckProxy(a.ctx, u)
}

// 확인 결과는 저장돼서 목록에도 보인다.
func (a *App) CheckProfileProxy(name string) (ProxyCheck, error) {
	return a.ab.CheckProfile(a.ctx, name)
}

// ProxySave는 저장한 개수와 읽지 못한 줄이다.
type ProxySave struct {
	Count int      `json:"count"`
	Bad   []string `json:"bad"`
}

func (a *App) proxiesPath() string {
	return filepath.Join(filepath.Dir(statePath()), "proxies.txt")
}

func (a *App) ProxyText() string {
	data, _ := os.ReadFile(a.proxiesPath())
	return string(data)
}

// 읽을 수 있는 줄만 저장하고, 나머지는 Bad로 돌려준다.
func (a *App) SetProxyText(text string) (ProxySave, error) {
	list, bad := parseProxyList(text)
	good := make([]string, 0, len(list))
	for _, p := range list {
		good = append(good, p.URL)
	}
	if err := saveProxies(a.proxiesPath(), strings.Join(good, "\n")+"\n"); err != nil {
		return ProxySave{}, a.log.failed("", "프록시 목록 저장", err)
	}
	a.log.add("", fmt.Sprintf("프록시 목록 저장 %d개", len(list)))
	if len(bad) > 0 {
		a.log.fail("", fmt.Sprintf("프록시 목록에서 읽지 못한 줄 %d개", len(bad)))
	}
	return ProxySave{Count: len(list), Bad: bad}, nil
}

// 비밀번호가 화면에 나가지 않게 host:port만 돌려준다.
func (a *App) ProxyLabels() []string {
	labels := []string{}
	for _, p := range loadProxies(a.proxiesPath()) {
		labels = append(labels, p.Label)
	}
	return labels
}

// label은 host:port, 프록시를 빼려면 "".
func (a *App) SetProfileProxy(name, label string) error {
	if label == "" {
		return a.ab.SetProxy(a.ctx, name, "")
	}
	for _, p := range loadProxies(a.proxiesPath()) {
		if p.Label == label {
			return a.ab.SetProxy(a.ctx, name, p.URL)
		}
	}
	return a.log.failed(name, "프록시 배정", errors.New("프록시 목록에 없는 주소입니다"))
}

// 프록시가 없는 프로필에 가장 적게 쓰인 것을 배정하고, 배정한 개수를 돌려준다.
func (a *App) AssignProxies() (int, error) {
	profiles, err := a.ab.ActiveProfiles(a.ctx)
	if err != nil {
		return 0, a.log.failed("", "프록시 자동 배정", err)
	}
	labels := a.ProxyLabels()
	if len(labels) == 0 {
		return 0, a.log.failed("", "프록시 자동 배정", errors.New("먼저 프록시 목록을 저장해 주세요"))
	}
	done := 0
	for name, label := range assignProxies(profiles, labels) {
		if err := a.SetProfileProxy(name, label); err != nil {
			return done, err
		}
		done++
	}
	if done > 0 {
		a.log.add("", fmt.Sprintf("프록시 자동 배정 %d개", done))
	}
	return done, nil
}

// ---- LightningProxies에서 받아오기 ----

// LightningReady는 LightningProxies API 키가 있는지 알려 준다.
func (a *App) LightningReady() bool {
	return loadLightningKey() != ""
}

// LightningKeyMasked 는 가린 프록시 키 (없으면 빈 문자열).
func (a *App) LightningKeyMasked() string {
	if k := loadLightningKey(); k != "" {
		return maskKey(k)
	}
	return ""
}

func (a *App) SetLightningKey(key string) error {
	if err := saveLightningKey(key); err != nil {
		return a.log.failed("", "LightningProxies 키 저장", err)
	}
	return a.log.failed("", "LightningProxies 키 저장", a.pushSecret("lightning", key))
}

// LightningRequest는 받아오기 창의 개수. Minutes는 무시하고 60분 sticky로 고정한다.
type LightningRequest struct {
	Count   int `json:"count"`
	Minutes int `json:"minutes"` // 호환용, 서버는 항상 60 사용
}

const lightningFetchTTL = 60

// ProxyBandwidth는 설정 화면에 보여줄 프록시 잔여 용량(GB).
type ProxyBandwidth struct {
	LeftGB float64 `json:"leftGb"`
	OK     bool    `json:"ok"`
	Error  string  `json:"error,omitempty"`
}

func (a *App) ProxyBandwidth() ProxyBandwidth {
	left, err := a.lp.bandwidthLeftGB(a.ctx)
	if err != nil {
		return ProxyBandwidth{Error: err.Error()}
	}
	return ProxyBandwidth{LeftGB: left, OK: true}
}

// FetchLightningProxies는 한국 프록시를 받아 프록시 목록 끝에 붙여 저장한다.
func (a *App) FetchLightningProxies(req LightningRequest) (ProxySave, error) {
	lines, err := a.lp.fetch(a.ctx, req.Count, lightningFetchTTL)
	if err != nil {
		return ProxySave{}, a.log.failed("", "프록시 받아오기", err)
	}
	text := strings.TrimRight(a.ProxyText(), "\r\n")
	if text != "" {
		text += "\n"
	}
	saved, err := a.SetProxyText(text + strings.Join(lines, "\n"))
	if err == nil {
		a.log.add("", fmt.Sprintf("프록시 받아오기: %d개 (%d분 유지)", len(lines), lightningFetchTTL))
	}
	return saved, err
}
