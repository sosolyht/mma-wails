package main

import (
	"context"
	"regexp"
	"strings"
	"time"
)

// The paid side of Antibrow: the account and its own proxies.

// Account is the plan of the API key. The account's email is never asked for.
type Account struct {
	Plan        string `json:"plan"`
	ExpiresAt   string `json:"expiresAt"`
	Concurrency int    `json:"concurrency"` // browsers at once; Antidetect does not say
	Balance     *int   `json:"balance"`     // points left; nil until known
}

// ManagedProxy is one of Antibrow's own proxies held by the account.
type ManagedProxy struct {
	ID       string   `json:"id"`
	Protocol string   `json:"protocol"`
	Status   string   `json:"status"`
	UsedBy   []string `json:"usedBy"`
}

type ProxyQuota struct {
	Limit     int `json:"limit"`
	Used      int `json:"used"` // this month
	Remaining int `json:"remaining"`
	Held      int `json:"held"`
	HoldCap   int `json:"holdCap"`
}

type ManagedProxies struct {
	Proxies []ManagedProxy `json:"proxies"`
	Quota   ProxyQuota     `json:"quota"`
}

// An Antibrow proxy is antibrow:<id> on the screen and managed://<id> to the bridge.
const (
	managedLabel  = "antibrow:"
	managedScheme = "managed://"
)

var managedID = regexp.MustCompile(`^[\w-]+$`)

func managedURL(label string) (string, bool) {
	id, ok := strings.CutPrefix(label, managedLabel)
	return managedScheme + id, ok && managedID.MatchString(id)
}

func (c *antibrowClient) Account(ctx context.Context) (Account, error) {
	var out Account
	err := c.ask(ctx, time.Minute, "account", map[string]any{"key": c.key()}, &out)
	return out, c.failed("", "요금제 읽기", err)
}

func (c *antibrowClient) ManagedProxies(ctx context.Context) (ManagedProxies, error) {
	var out ManagedProxies
	err := c.ask(ctx, time.Minute, "managedProxies", map[string]any{"key": c.key()}, &out)
	return out, c.failed("", "Antibrow 프록시 목록 받기", err)
}

func (c *antibrowClient) ClaimProxy(ctx context.Context) error {
	return c.noted("", "Antibrow 프록시 받기", func() error {
		return c.ask(ctx, time.Minute, "claimProxy", map[string]any{"key": c.key()}, nil)
	})
}

func (c *antibrowClient) SwapProxy(ctx context.Context, id string) error {
	return c.noted("", "Antibrow 프록시 교체", func() error {
		return c.ask(ctx, 3*time.Minute, "swapProxy", map[string]any{"id": id, "key": c.key()}, nil)
	})
}

func (c *antibrowClient) ReleaseProxy(ctx context.Context, id string) error {
	return c.noted("", "Antibrow 프록시 반납", func() error {
		return c.ask(ctx, time.Minute, "releaseProxy", map[string]any{"id": id, "key": c.key()}, nil)
	})
}

// Account is the plan the screen shows: browsers at once and expiry.
func (a *App) Account() (Account, error) { return a.ab.Account(a.ctx) }

func (a *App) ManagedProxies() (ManagedProxies, error) { return a.ab.ManagedProxies(a.ctx) }

func (a *App) ClaimProxy() error { return a.ab.ClaimProxy(a.ctx) }

func (a *App) SwapProxy(id string) error { return a.ab.SwapProxy(a.ctx, id) }

func (a *App) ReleaseProxy(id string) error { return a.ab.ReleaseProxy(a.ctx, id) }
