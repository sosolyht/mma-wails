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

// telegram sends what went wrong to a Telegram chat. The token and chat live
// in telegram.json next to the other settings, never in the program or in git.
type telegram struct {
	path   string
	api    string // https://api.telegram.org, a test points it elsewhere
	client *http.Client
	now    func() time.Time

	mu    sync.Mutex
	token string
	chat  string
	sent  map[string]time.Time // message -> when it last went out
}

const sameErrorEvery = time.Minute

func openTelegram(path string) *telegram {
	t := &telegram{
		path:   path,
		api:    "https://api.telegram.org",
		client: &http.Client{Timeout: 15 * time.Second},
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

// notify sends e when it is an error. label is the profile's name, if any.
// Without a token it does nothing; the same error goes out once a minute.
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
	for m, at := range t.sent { // keep the map small
		if now.Sub(at) > sameErrorEvery {
			delete(t.sent, m)
		}
	}
	t.mu.Unlock()

	text := "🔴 병무청"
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

// chatID is the saved chat, or the last one that wrote to the bot.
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

// call asks Telegram and hands the answer back. Errors never carry the token.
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
