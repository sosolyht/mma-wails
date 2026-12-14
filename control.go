package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"time"

	"github.com/gorilla/websocket"
)

const (
	startTimeout      = 120 * time.Second
	screenshotTimeout = 4 * time.Second
)

// Start launches a profile with a debug port so that it can be previewed.
func (c *octoClient) Start(ctx context.Context, uuid string, headless bool) error {
	return c.noted(uuid, "시작", func() error {
		return c.post(ctx, "/api/profiles/start", map[string]any{
			"uuid": uuid, "headless": headless, "debug_port": true,
			"timeout": int(startTimeout.Seconds()),
		})
	})
}

// Stop closes a running profile.
func (c *octoClient) Stop(ctx context.Context, uuid string) error {
	return c.noted(uuid, "정지", func() error {
		return c.post(ctx, "/api/profiles/stop", map[string]any{"uuid": uuid})
	})
}

// noted logs a request and, if it did not work, why.
func (c *octoClient) noted(uuid, action string, run func() error) error {
	if c.note == nil {
		return run()
	}
	c.note(uuid, action+" 요청")
	err := run()
	if err != nil {
		c.note(uuid, action+" 실패: "+err.Error())
	}
	return err
}

func (c *octoClient) post(ctx context.Context, path string, body any) error {
	data, err := json.Marshal(body)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.localURL+path, bytes.NewReader(data))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	// starting a profile takes far longer than the list requests
	res, err := (&http.Client{Timeout: startTimeout + 10*time.Second}).Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusOK {
		return nil
	}
	if res.StatusCode == http.StatusTooManyRequests {
		return rateLimit(res)
	}

	var answer struct {
		Msg   string `json:"msg"`
		Error string `json:"error"`
	}
	_ = json.NewDecoder(res.Body).Decode(&answer)
	if msg := answer.Error + answer.Msg; msg != "" {
		return errors.New(msg)
	}
	return fmt.Errorf("octo local API: %s", res.Status)
}

// Screenshot returns what a running profile is showing, as a data URL.
func (c *octoClient) Screenshot(ctx context.Context, uuid string) (string, error) {
	c.portMu.Lock()
	port := c.ports[uuid]
	c.portMu.Unlock()
	if port == "" {
		return "", errors.New("no debug port")
	}

	ctx, cancel := context.WithTimeout(ctx, screenshotTimeout)
	defer cancel()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://127.0.0.1:"+port+"/json/list", nil)
	if err != nil {
		return "", err
	}
	res, err := c.http.Do(req)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	var targets []struct {
		Type string `json:"type"`
		WS   string `json:"webSocketDebuggerUrl"`
	}
	if err := json.NewDecoder(res.Body).Decode(&targets); err != nil {
		return "", err
	}
	// Chromium lists the most recently used page first.
	for _, t := range targets {
		if t.Type == "page" && t.WS != "" {
			return capture(ctx, t.WS)
		}
	}
	return "", errors.New("no page to capture")
}

// capture takes one JPEG of a page over the DevTools protocol.
func capture(ctx context.Context, url string) (string, error) {
	conn, _, err := websocket.DefaultDialer.DialContext(ctx, url, nil)
	if err != nil {
		return "", err
	}
	defer conn.Close()
	if deadline, ok := ctx.Deadline(); ok {
		_ = conn.SetReadDeadline(deadline)
		_ = conn.SetWriteDeadline(deadline)
	}

	if err := conn.WriteJSON(map[string]any{
		"id": 1, "method": "Page.captureScreenshot",
		"params": map[string]any{"format": "jpeg", "quality": 60},
	}); err != nil {
		return "", err
	}
	for {
		var answer struct {
			ID     int `json:"id"`
			Result struct {
				Data string `json:"data"`
			} `json:"result"`
		}
		if err := conn.ReadJSON(&answer); err != nil {
			return "", err
		}
		if answer.ID != 1 {
			continue // an event
		}
		if answer.Result.Data == "" {
			return "", errors.New("screenshot failed")
		}
		return "data:image/jpeg;base64," + answer.Result.Data, nil
	}
}
