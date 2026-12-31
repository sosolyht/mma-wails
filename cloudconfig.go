package main

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
)

// 서버에 저장된 키·키워드의 이 PC 사본 (%AppData%\mma\config.json).
// 서버 값이 있으면 그 값을 쓰고, 서버에 닿지 않을 때는 마지막으로 받은 사본을 쓴다.
// 키워드·접미어는 Node 브리지가 읽을 수 있게 keywords.json · suffixes.json 으로도 쓴다.
type cloudConfig struct {
	Rev           string   `json:"rev"`
	Antibrow      string   `json:"antibrow"`
	Lightning     string   `json:"lightning"`
	Keywords      []string `json:"keywords"`
	Suffixes      []string `json:"suffixes"`
	SuffixesKnown bool     `json:"suffixesKnown"`
}

var (
	cloudMu  sync.Mutex
	cloudDir = appDir // 테스트에서 바꾼다
)

func cloudPath() string    { return filepath.Join(cloudDir(), "config.json") }
func keywordsPath() string { return filepath.Join(cloudDir(), "keywords.json") }
func suffixesPath() string { return filepath.Join(cloudDir(), "suffixes.json") }

func loadCloud() cloudConfig {
	cloudMu.Lock()
	defer cloudMu.Unlock()
	return loadCloudLocked()
}

func loadCloudLocked() cloudConfig {
	var c cloudConfig
	if data, err := os.ReadFile(cloudPath()); err == nil {
		_ = json.Unmarshal(data, &c)
	}
	return c
}

func saveCloud(c cloudConfig) error {
	cloudMu.Lock()
	defer cloudMu.Unlock()
	return saveCloudLocked(c)
}

func saveCloudLocked(c cloudConfig) error {
	if err := os.MkdirAll(cloudDir(), 0o700); err != nil {
		return err
	}
	if err := writeFileAtomic(keywordsPath(), mustJSON(nonNilStrings(c.Keywords))); err != nil {
		return err
	}
	sx := c.Suffixes
	if !c.SuffixesKnown {
		sx = defaultSuffixes()
	}
	if err := writeFileAtomic(suffixesPath(), mustJSON(nonNilStrings(sx))); err != nil {
		return err
	}
	return writeFileAtomic(cloudPath(), mustJSON(c))
}

func mustJSON(v any) []byte {
	data, _ := json.Marshal(v)
	return data
}

func nonNilStrings(s []string) []string {
	if s == nil {
		return []string{}
	}
	return s
}

func writeFileAtomic(path string, data []byte) error {
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

var jsQuoted = regexp.MustCompile(`'((?:[^'\\]|\\.)*)'`)

// defaultKeywords 는 앱에 들어 있는 기본 랜덤 키워드(bridge/keywords.js). 서버가 비어 있을 때 한 번 올린다.
func defaultKeywords() []string {
	data, err := bridgeFS.ReadFile("bridge/keywords.js")
	if err != nil {
		return nil
	}
	text := string(data)
	start := strings.Index(text, "DEFAULT_KEYWORDS = [")
	if start < 0 {
		return nil
	}
	text = text[start:]
	if end := strings.Index(text, "]"); end >= 0 {
		text = text[:end]
	}
	var out []string
	for _, m := range jsQuoted.FindAllStringSubmatch(text, -1) {
		if w := strings.TrimSpace(strings.ReplaceAll(m[1], `\'`, `'`)); w != "" {
			out = append(out, w)
		}
	}
	return out
}

func defaultSuffixes() []string {
	data, err := bridgeFS.ReadFile("bridge/suffixes.js")
	if err != nil {
		return nil
	}
	text := string(data)
	start := strings.Index(text, "DEFAULT_SUFFIXES = [")
	if start < 0 {
		return nil
	}
	text = text[start:]
	if end := strings.Index(text, "]"); end >= 0 {
		text = text[:end]
	}
	var out []string
	for _, m := range jsQuoted.FindAllStringSubmatch(text, -1) {
		if w := strings.TrimSpace(strings.ReplaceAll(m[1], `\'`, `'`)); w != "" {
			out = append(out, w)
		}
	}
	return out
}

// localKeys 는 이 PC에만 있는 (서버 사본이 아닌) 안티브라우저·프록시 키. 테스트에서 바꾼다.
var localKeys = func() (antibrow, lightning string) { return loadLocalAPIKey(), loadLocalProxyKey() }

type bootstrapResp struct {
	Status  string `json:"status"`
	Secrets struct {
		Antibrow  string `json:"antibrow"`
		Lightning string `json:"lightning"`
	} `json:"secrets"`
	Keywords  []string `json:"keywords"`
	Suffixes  []string `json:"suffixes"`
	ConfigRev string   `json:"configRev"`
}

// syncCloud 는 서버의 키·키워드를 받아 사본을 갱신한다. 서버가 비어 있으면 이 PC가 가진 값을 먼저 올린다.
func (a *App) syncCloud(ctx context.Context) error {
	if a.link == nil {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	var b bootstrapResp
	if err := a.link.do(ctx, http.MethodGet, "/bootstrap", nil, &b); err != nil {
		return err
	}
	if b.Status != "approved" {
		return nil
	}
	if a.importMissing(ctx, b) {
		b = bootstrapResp{}
		if err := a.link.do(ctx, http.MethodGet, "/bootstrap", nil, &b); err != nil {
			return err
		}
		if b.Status != "approved" {
			return nil
		}
	}
	next := cloudConfig{Rev: b.ConfigRev, Antibrow: b.Secrets.Antibrow, Lightning: b.Secrets.Lightning, Keywords: b.Keywords}
	if b.Suffixes != nil {
		next.Suffixes = b.Suffixes
		next.SuffixesKnown = true
	} else {
		prev := loadCloud()
		next.Suffixes = prev.Suffixes
		next.SuffixesKnown = prev.SuffixesKnown
	}
	return saveCloud(next)
}

// importMissing 은 서버에 없는 값만 올린다 (서버가 이미 가진 값은 /import 가 건드리지 않는다).
// 올렸으면 true.
func (a *App) importMissing(ctx context.Context, b bootstrapResp) bool {
	body := map[string]any{}
	secrets := map[string]string{}
	if b.Secrets.Antibrow == "" {
		if k, _ := localKeys(); k != "" {
			secrets["antibrow"] = k
		}
	}
	if b.Secrets.Lightning == "" {
		if _, k := localKeys(); k != "" {
			secrets["lightning"] = k
		}
	}
	if len(secrets) > 0 {
		body["secrets"] = secrets
	}
	if len(b.Keywords) == 0 {
		if kw := defaultKeywords(); len(kw) > 0 {
			body["keywords"] = kw
		}
	}
	if b.Suffixes != nil && len(b.Suffixes) == 0 {
		if sx := defaultSuffixes(); len(sx) > 0 {
			body["suffixes"] = sx
		}
	}
	if len(body) == 0 {
		return false
	}
	return a.link.do(ctx, http.MethodPost, "/import", body, nil) == nil
}

// pushSecret 은 키를 서버에 저장하고 사본을 맞춘다. 서버에 저장하지 못해도 이 PC 사본은 바꾼다.
func (a *App) pushSecret(name, value string) error {
	value = strings.TrimSpace(value)
	c := loadCloud()
	switch name {
	case "antibrow":
		c.Antibrow = value
	case "lightning":
		c.Lightning = value
	}
	if err := saveCloud(c); err != nil {
		return err
	}
	if a.link == nil {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	if err := a.link.do(ctx, http.MethodPut, "/secrets/"+name, map[string]string{"value": value}, nil); err != nil {
		return errServerSave(err)
	}
	return a.syncCloud(ctx)
}

type serverSaveError struct{ err error }

func (e serverSaveError) Error() string { return "서버에 저장하지 못했습니다 (이 PC에만 적용): " + e.err.Error() }
func errServerSave(err error) error     { return serverSaveError{err} }

// effectiveKeywords 는 쓰는 랜덤 키워드: 서버 사본, 없으면 앱 기본값.
func effectiveKeywords() []string {
	if kw := loadCloud().Keywords; len(kw) > 0 {
		return kw
	}
	return defaultKeywords()
}

func effectiveSuffixes() []string {
	c := loadCloud()
	if c.SuffixesKnown {
		return nonNilStrings(c.Suffixes)
	}
	return defaultSuffixes()
}

func (a *App) saveSuffixes(list []string) error {
	if a.link == nil {
		c := loadCloud()
		c.Suffixes = list
		c.SuffixesKnown = true
		return saveCloud(c)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	if err := a.link.do(ctx, http.MethodPut, "/suffixes", map[string]any{"suffixes": list}, nil); err != nil {
		return errServerSave(err)
	}
	return a.syncCloud(ctx)
}

// saveKeywords 는 키워드 목록을 서버에 저장한다 (빈 줄·중복은 서버가 정리한다).
func (a *App) saveKeywords(list []string) error {
	if a.link == nil {
		c := loadCloud()
		c.Keywords = list
		return saveCloud(c)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	if err := a.link.do(ctx, http.MethodPut, "/keywords", map[string]any{"keywords": list}, nil); err != nil {
		return errServerSave(err)
	}
	return a.syncCloud(ctx)
}
