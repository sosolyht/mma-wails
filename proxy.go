package main

import (
	"errors"
	"math/rand"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// proxy is one line of the proxy list. Label is host:port, the only part the
// screen shows; URL may carry a password.
type proxy struct {
	URL   string
	Label string
}

// parseProxy reads "host:port", "host:port:user:pass" or "scheme://[user:pass@]host:port".
func parseProxy(line string) (string, string, error) {
	line = strings.TrimSpace(line)
	if !strings.Contains(line, "://") {
		parts := strings.SplitN(line, ":", 4)
		if len(parts) != 2 && len(parts) != 4 {
			return "", "", errors.New("주소:포트 형식이 아닙니다")
		}
		u := url.URL{Scheme: "http", Host: net.JoinHostPort(parts[0], parts[1])}
		if len(parts) == 4 {
			u.User = url.UserPassword(parts[2], parts[3])
		}
		line = u.String()
	}
	u, err := url.Parse(line)
	if err != nil {
		return "", "", errors.New("주소를 읽을 수 없습니다")
	}
	switch u.Scheme {
	case "http", "https", "socks5":
	default:
		return "", "", errors.New("http, https, socks5만 됩니다")
	}
	port, err := strconv.Atoi(u.Port())
	if u.Hostname() == "" || err != nil || port < 1 || port > 65535 {
		return "", "", errors.New("주소나 포트가 잘못되었습니다")
	}
	return u.String(), u.Host, nil
}

// parseProxyList keeps the good lines once each and returns the bad ones.
func parseProxyList(text string) ([]proxy, []string) {
	list, bad := []proxy{}, []string{}
	seen := map[string]bool{}
	for _, line := range strings.Split(text, "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		u, label, err := parseProxy(line)
		if err != nil {
			bad = append(bad, line)
			continue
		}
		if !seen[label] {
			seen[label] = true
			list = append(list, proxy{u, label})
		}
	}
	return list, bad
}

func loadProxies(path string) []proxy {
	data, err := os.ReadFile(path)
	if err != nil {
		return []proxy{}
	}
	list, _ := parseProxyList(string(data))
	return list
}

// saveProxies keeps the list in AppData, never next to the program.
func saveProxies(path, text string) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	return os.WriteFile(path, []byte(text), 0o600)
}

// assignProxies picks a proxy for each profile that has none (or one no longer
// in the pool), always the one fewest profiles use. Returns name → label.
func assignProxies(profiles []Profile, pool []string) map[string]string {
	out := map[string]string{}
	if len(pool) == 0 {
		return out
	}
	uses := map[string]int{}
	for _, p := range pool {
		uses[p] = 0
	}
	var need []string
	for _, p := range profiles {
		if strings.HasPrefix(p.Proxy, managedLabel) {
			continue // one of Antibrow's own proxies, chosen on purpose
		}
		if _, ok := uses[p.Proxy]; ok {
			uses[p.Proxy]++
		} else {
			need = append(need, p.Name)
		}
	}
	for _, name := range need {
		best := pool[0]
		for _, p := range pool[1:] {
			if uses[p] < uses[best] {
				best = p
			}
		}
		uses[best]++
		out[name] = best
	}
	return out
}

// reshuffleProxies assigns every name a proxy from the pool (강제 갈아엎기).
// Pool is shuffled first so repeats of the same warm run get different picks.
func reshuffleProxies(names []string, pool []string) map[string]string {
	out := map[string]string{}
	if len(pool) == 0 || len(names) == 0 {
		return out
	}
	order := append([]string(nil), pool...)
	rand.Shuffle(len(order), func(i, j int) { order[i], order[j] = order[j], order[i] })
	for i, name := range names {
		out[name] = order[i%len(order)]
	}
	return out
}
