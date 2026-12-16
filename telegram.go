package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// telegram은 에러를 텔레그램으로 보낸다. 토큰은 AppData의 telegram.json에 둔다.
type telegram struct {
	path   string
	api    string // 테스트에서는 가짜 서버 주소로 바꾼다
	client *http.Client
	now    func() time.Time

	mu    sync.Mutex
	token string
	chat  string
	sent  map[string]time.Time // 메시지 -> 마지막으로 보낸 시각
}

func openTelegram(path string) *telegram {
	t := &telegram{
		path:   path,
		api:    "https://api.telegram.org",
		client: &http.Client{Timeout: telegramTimeout},
		now:    time.Now,
		sent:   map[string]time.Time{},
	}
	if data, err := os.ReadFile(path); err == nil {
		var body struct {
			Token  string `json:"token"`
			ChatID string `json:"chatId"`
		}
		if json.Unmarshal(data, &body) == nil {
			t.token, t.chat = strings.TrimSpace(body.Token), strings.TrimSpace(body.ChatID)
		}
	}
	return t
}

// notify는 에러만 보낸다. 토큰이 없으면 아무것도 하지 않는다. label은 프로필 이름.
func (t *telegram) notify(e LogEntry, label string) error {
	if !e.Error || t.token == "" {
		return nil
	}
	t.mu.Lock()
	now := t.now()
	if last, ok := t.sent[e.Message]; ok && now.Sub(last) < sameErrorEvery {
		t.mu.Unlock()
		return nil
	}
	t.sent[e.Message] = now
	for m, at := range t.sent { // 오래된 기록 정리
		if now.Sub(at) > sameErrorEvery {
			delete(t.sent, m)
		}
	}
	t.mu.Unlock()

	text := "🔴 " + appName
	if label != "" {
		text += " · " + label
	}
	text += "\n" + e.Message + "\n" + time.UnixMilli(e.Time).Format("2006-01-02 15:04:05")
	return t.send(text)
}

func (t *telegram) send(text string) error {
	chat, err := t.chatID()
	if err != nil {
		return err
	}
	_, err = t.call("sendMessage", url.Values{"chat_id": {chat}, "text": {text}})
	return err
}

// 저장된 채팅이 없으면 봇에게 마지막으로 말을 건 채팅을 쓴다.
func (t *telegram) chatID() (string, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.chat != "" {
		return t.chat, nil
	}
	data, err := t.call("getUpdates", url.Values{})
	if err != nil {
		return "", err
	}
	var body struct {
		Result []struct {
			Message struct {
				Chat struct {
					ID int64 `json:"id"`
				} `json:"chat"`
			} `json:"message"`
		} `json:"result"`
	}
	if json.Unmarshal(data, &body) != nil || len(body.Result) == 0 {
		return "", errors.New("텔레그램 봇에게 먼저 메시지를 보내 주세요 (채팅을 찾지 못함)")
	}
	t.chat = fmt.Sprint(body.Result[len(body.Result)-1].Message.Chat.ID)
	t.save()
	return t.chat, nil
}

func (t *telegram) save() {
	data, err := json.MarshalIndent(map[string]string{"token": t.token, "chatId": t.chat}, "", "  ")
	if err != nil || os.MkdirAll(filepath.Dir(t.path), 0o700) != nil {
		return
	}
	_ = os.WriteFile(t.path, data, 0o600)
}

// 오류 메시지에 토큰이 섞이지 않게 hide를 거친다.
func (t *telegram) call(method string, form url.Values) ([]byte, error) {
	res, err := t.client.PostForm(t.api+"/bot"+t.token+"/"+method, form)
	if err != nil {
		return nil, t.hide(fmt.Errorf("텔레그램 연결 실패: %w", err))
	}
	defer res.Body.Close()
	data, _ := io.ReadAll(io.LimitReader(res.Body, 1<<20))
	if res.StatusCode != http.StatusOK {
		return nil, t.hide(fmt.Errorf("텔레그램 전송 실패: %s %s", res.Status, strings.TrimSpace(string(data))))
	}
	return data, nil
}

func (t *telegram) hide(err error) error {
	return errors.New(strings.ReplaceAll(err.Error(), t.token, "***"))
}
