package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// 스마트프록시(smartproxy.kr)에서 한국 프록시를 받아 온다.
// 받은 줄은 아이디·비밀번호 없는 host:port 이고, 이 PC의 IP가 업체 허용 목록에 있어야 한다.
//
// 키 우선순위: 서버 사본 → .env SMARTPROXY_API_KEY → AppData smartproxy.json.
// 키는 URL에 들어가므로 오류 메시지에 나가지 않게 가린다.

const smartProxyAPI = "https://www.smartproxy.kr/proxy-ip-extraction/get"

type smartProxy struct {
	api    string
	client *http.Client
	key    func() string
}

func newSmartProxy() *smartProxy {
	return &smartProxy{api: smartProxyAPI, client: &http.Client{Timeout: 30 * time.Second}, key: loadProxyKey}
}

// ---- 키 ----

func proxyKeyPath() string {
	return filepath.Join(appDir(), "smartproxy.json")
}

// 서버의 비밀 이름은 호환 때문에 lightning 그대로다. 거기 남은 예전 LightningProxies
// 키는 sk- 로 시작하지 않으므로 건너뛴다.
func loadProxyKey() string {
	if v := loadCloud().Lightning; strings.HasPrefix(v, "sk-") {
		return v
	}
	return loadLocalProxyKey()
}

// loadLocalProxyKey 는 서버 사본을 빼고 이 PC에만 있는 키.
func loadLocalProxyKey() string {
	if v := envValue(envDirs(), "SMARTPROXY_API_KEY"); v != "" {
		return v
	}
	data, err := os.ReadFile(proxyKeyPath())
	if err != nil {
		return ""
	}
	var body struct {
		APIKey string `json:"apiKey"`
	}
	_ = json.Unmarshal(data, &body)
	return strings.TrimSpace(body.APIKey)
}

func saveProxyKey(key string) error {
	data, err := json.MarshalIndent(map[string]string{"apiKey": strings.TrimSpace(key)}, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(appDir(), 0o700); err != nil {
		return err
	}
	return os.WriteFile(proxyKeyPath(), data, 0o600)
}

// ---- 프록시 받기 ----

// fetch는 한국 프록시를 count개까지 받는다. 한 줄은 minutes분(최대 120) 동안 같은 IP다.
func (s *smartProxy) fetch(ctx context.Context, count, minutes int) ([]string, error) {
	if count < 1 || count > 1000 {
		return nil, errors.New("개수는 1~1000개입니다")
	}
	if minutes < 1 || minutes > 120 {
		return nil, errors.New("유지 시간은 1~120분입니다")
	}
	key := s.key()
	if key == "" {
		return nil, errors.New("스마트프록시 앱 키가 없습니다")
	}
	hide := func(err error) error {
		return errors.New(strings.ReplaceAll(strings.ReplaceAll(err.Error(), url.QueryEscape(key), "***"), key, "***"))
	}

	q := url.Values{
		"app_key": {key}, "pt": {"9"}, "num": {strconv.Itoa(count)}, "cc": {"KR"},
		"life": {strconv.Itoa(minutes)}, "protocol": {"1"}, "format": {"txt"}, "lb": {`\n`},
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, s.api+"?"+q.Encode(), nil)
	if err != nil {
		return nil, hide(err)
	}
	res, err := s.client.Do(req)
	if err != nil {
		return nil, hide(fmt.Errorf("스마트프록시 연결 실패: %w", err))
	}
	defer res.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(res.Body, 8<<20))
	text := strings.TrimSpace(string(data))
	if res.StatusCode != http.StatusOK {
		return nil, hide(fmt.Errorf("스마트프록시: %s", res.Status))
	}
	// 오류는 format=txt 여도 HTTP 200 에 JSON 으로 온다
	if strings.HasPrefix(text, "{") {
		var body struct {
			Code int    `json:"code"`
			Msg  string `json:"msg"`
		}
		_ = json.Unmarshal(data, &body)
		if strings.Contains(body.Msg, "allow list") {
			return nil, errors.New("스마트프록시 허용 목록에 이 PC의 IP가 없습니다. 스마트프록시 사이트에서 등록해 주세요")
		}
		return nil, hide(fmt.Errorf("스마트프록시: %s (code %d)", body.Msg, body.Code))
	}

	// lb 를 글자 그대로의 \r \n 으로 주는 경우까지 줄바꿈으로 본다
	text = strings.NewReplacer(`\r`, "\n", `\n`, "\n").Replace(text)
	var lines []string
	for _, line := range strings.Fields(text) {
		if _, _, err := parseProxy(line); err == nil {
			lines = append(lines, line)
		}
	}
	if len(lines) == 0 {
		// 업체는 "userid=… no find user,please wait" 처럼 글자만 주기도 한다
		why := []rune(strings.Trim(text, `"`))
		if len(why) > 200 {
			why = why[:200]
		}
		return nil, hide(fmt.Errorf("스마트프록시가 프록시를 주지 않았습니다: %s", string(why)))
	}
	return lines, nil
}
