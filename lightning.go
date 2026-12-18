package main

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

// LightningProxies 주거용 프록시(한국)를 받아 온다.
// API 문서: https://app.lightningproxies.net/docs/api/residential
//
// 키 우선순위: .env LIGHTNING_API_KEY → AppData lightning.json → 하드코딩.
// 키는 URL 경로에 들어가므로 오류 메시지에 나가지 않게 hide를 거친다.

const lightningAPI = "https://app.lightningproxies.net/api/v1/residential-v2"

// ponytail: 하드코딩. 나중에 credentials로 옮기면 됨.
const lightningHardKey = "jsq1L5eGgi5kQmvYtcKy4XzckmH8xrdJBpvszYOqVM"

type lightning struct {
	api    string
	client *http.Client
	key    func() string
}

func newLightning() *lightning {
	return &lightning{api: lightningAPI, client: &http.Client{Timeout: 30 * time.Second}, key: loadLightningKey}
}

// ---- 키 ----

func lightningKeyPath() string {
	return filepath.Join(appDir(), "lightning.json")
}

func loadLightningKey() string {
	if v := loadCloud().Lightning; v != "" {
		return v
	}
	return loadLocalLightningKey()
}

// loadLocalLightningKey 는 서버 사본을 빼고 이 PC에만 있는 키.
func loadLocalLightningKey() string {
	if v := envValue(envDirs(), "LIGHTNING_API_KEY"); v != "" {
		return v
	}
	data, err := os.ReadFile(lightningKeyPath())
	if err == nil {
		var body struct {
			APIKey string `json:"apiKey"`
		}
		_ = json.Unmarshal(data, &body)
		if k := strings.TrimSpace(body.APIKey); k != "" {
			return k
		}
	}
	return lightningHardKey
}

func saveLightningKey(key string) error {
	data, err := json.MarshalIndent(map[string]string{"apiKey": strings.TrimSpace(key)}, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(appDir(), 0o700); err != nil {
		return err
	}
	return os.WriteFile(lightningKeyPath(), data, 0o600)
}

// ---- API 호출 ----

// call은 GET /{path}/{key}?query 를 부르고 응답 JSON 전체를 out에 넣는다.
// 대부분 data 안에 내용이 있지만 active-subscriptions는 맨 위에 있다.
func (l *lightning) call(ctx context.Context, path string, query url.Values, out any) error {
	key := l.key()
	if key == "" {
		return errors.New("LightningProxies API 키가 없습니다")
	}
	hide := func(err error) error { return errors.New(strings.ReplaceAll(err.Error(), key, "***")) }

	u := l.api + "/" + path + "/" + url.PathEscape(key)
	if len(query) > 0 {
		u += "?" + query.Encode()
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return hide(err)
	}
	req.Header.Set("Accept", "application/json")
	res, err := l.client.Do(req)
	if err != nil {
		return hide(fmt.Errorf("LightningProxies 연결 실패: %w", err))
	}
	defer res.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(res.Body, 8<<20))

	var body struct {
		Success *bool  `json:"success"`
		Message string `json:"message"`
	}
	_ = json.Unmarshal(data, &body)
	if res.StatusCode != http.StatusOK || (body.Success != nil && !*body.Success) {
		why := body.Message
		if why == "" {
			why = res.Status
		}
		return hide(fmt.Errorf("LightningProxies: %s", why))
	}
	if err := json.Unmarshal(data, out); err != nil {
		return fmt.Errorf("LightningProxies 응답을 읽지 못했습니다: %w", err)
	}
	return nil
}

// ---- 프록시 받기 ----

// fetch는 한국에서 나가는 프록시를 count개 만든다. 줄마다 세션(sid)이 달라서
// 서로 다른 IP를 받고, 한 줄은 minutes분 동안 같은 IP를 유지한다.
// API는 한 번만 부르고, 받은 아이디의 sid만 바꿔서 나머지 줄을 만든다.
func (l *lightning) fetch(ctx context.Context, count, minutes int) ([]string, error) {
	if count < 1 || count > 1000 {
		return nil, errors.New("개수는 1~1000개입니다")
	}
	if minutes < 1 || minutes > 1440 {
		return nil, errors.New("유지 시간은 1~1440분입니다")
	}
	sub, err := l.subscription(ctx)
	if err != nil {
		return nil, err
	}
	q := url.Values{
		"subscriptionId": {sub}, "country": {"kr"}, "count": {"1"},
		"ttl": {fmt.Sprintf("%dm", minutes)}, "format_type": {"json"},
	}
	var got struct {
		Data struct {
			Proxies []struct {
				Host     string `json:"host"`
				Port     int    `json:"port"`
				Username string `json:"username"`
				Password string `json:"password"`
			} `json:"proxies"`
		} `json:"data"`
	}
	if err := l.call(ctx, "get-proxy", q, &got); err != nil {
		return nil, err
	}
	if len(got.Data.Proxies) == 0 {
		return nil, errors.New("LightningProxies가 프록시를 주지 않았습니다")
	}
	p := got.Data.Proxies[0]
	sid := sidPattern.FindStringSubmatch(p.Username)
	if sid == nil {
		return nil, errors.New("LightningProxies 아이디에 세션(sid)이 없습니다")
	}
	lines := make([]string, count)
	for i := range lines {
		user := strings.Replace(p.Username, sid[0], "-sid-"+newSid(), 1)
		lines[i] = fmt.Sprintf("%s:%d:%s:%s", p.Host, p.Port, user, p.Password)
	}
	return lines, nil
}

var sidPattern = regexp.MustCompile(`-sid-[a-z0-9]+`)

// newSid는 업체 규칙(소문자·숫자 10자)에 맞는 새 세션 이름이다.
func newSid() string {
	const chars = "abcdefghijklmnopqrstuvwxyz0123456789"
	b := make([]byte, 10)
	_, _ = rand.Read(b)
	for i := range b {
		b[i] = chars[int(b[i])%len(chars)]
	}
	return string(b)
}

type lightningSubs struct {
	Subscriptions []struct {
		ID        string `json:"id"`
		Resources struct {
			BandwidthLeft float64 `json:"bandwidthLeft"`
		} `json:"resources"`
	} `json:"subscriptions"`
}

func (l *lightning) activeSubs(ctx context.Context) (lightningSubs, error) {
	var got lightningSubs
	err := l.call(ctx, "active-subscriptions", nil, &got)
	return got, err
}

// subscription은 데이터가 남은 첫 구독의 id다.
func (l *lightning) subscription(ctx context.Context) (string, error) {
	got, err := l.activeSubs(ctx)
	if err != nil {
		return "", err
	}
	for _, s := range got.Subscriptions {
		if s.Resources.BandwidthLeft > 0 {
			return s.ID, nil
		}
	}
	return "", errors.New("데이터가 남은 프록시 구독이 없습니다")
}

// bandwidthLeftGB는 활성 구독 잔여 대역폭 합(GB).
func (l *lightning) bandwidthLeftGB(ctx context.Context) (float64, error) {
	got, err := l.activeSubs(ctx)
	if err != nil {
		return 0, err
	}
	var sum float64
	for _, s := range got.Subscriptions {
		if s.Resources.BandwidthLeft > 0 {
			sum += s.Resources.BandwidthLeft
		}
	}
	return sum, nil
}
