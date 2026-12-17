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

// proxy는 프록시 목록의 한 줄이다. Label은 화면에 보이는 이름("아이디@주소:포트"
// 또는 "주소:포트")이고, 비밀번호는 URL에만 있다.
type proxy struct {
	URL   string
	Label string
}

// parseProxy는 아래 형식을 모두 읽는다. 스킴을 빼면 http로 본다.
//
//	host:port
//	host:port:user:pass
//	user:pass@host:port
//	http://host:port:user:pass   (https, socks5도 같음)
//	http://user:pass@host:port
func parseProxy(line string) (string, string, error) {
	scheme, rest, ok := strings.Cut(strings.TrimSpace(line), "://")
	if !ok {
		scheme, rest = "http", scheme
	}
	scheme = strings.ToLower(scheme)
	switch scheme {
	case "http", "https", "socks5":
	default:
		return "", "", errors.New("http, https, socks5만 됩니다")
	}

	u := url.URL{Scheme: scheme}
	if at := strings.LastIndex(rest, "@"); at >= 0 {
		// user:pass@host:port — 비밀번호에 @가 있을 수 있어서 마지막 @로 나눈다
		user, pass, _ := strings.Cut(rest[:at], ":")
		u.User = url.UserPassword(user, pass)
		u.Host = rest[at+1:]
	} else {
		// host:port 또는 host:port:user:pass — 비밀번호에 :가 있을 수 있다
		parts := strings.SplitN(rest, ":", 4)
		switch len(parts) {
		case 2:
		case 4:
			u.User = url.UserPassword(parts[2], parts[3])
		default:
			return "", "", errors.New("주소:포트 형식이 아닙니다")
		}
		u.Host = net.JoinHostPort(parts[0], parts[1])
	}

	port, err := strconv.Atoi(u.Port())
	if u.Hostname() == "" || err != nil || port < 1 || port > 65535 {
		return "", "", errors.New("주소나 포트가 잘못되었습니다")
	}
	return u.String(), labelOf(u), nil
}

// labelOf는 화면에 보이는 프록시 이름이다. 비밀번호는 넣지 않는다.
// 주소가 같고 아이디만 다른 프록시(LightningProxies의 sid 등)도 구분되도록
// 아이디가 있으면 "아이디@주소:포트"로 쓴다.
func labelOf(u url.URL) string {
	if u.User != nil && u.User.Username() != "" {
		return u.User.Username() + "@" + u.Host
	}
	return u.Host
}

// parseProxyList는 읽을 수 있는 줄과 읽지 못한 줄을 나눈다.
// 같은 줄도 합치지 않는다. 접속할 때마다 IP가 바뀌는 프록시는 같은 줄을
// 여러 번 넣어서 그 수만큼 프로필에 나눠 준다.
func parseProxyList(text string) ([]proxy, []string) {
	list, bad := []proxy{}, []string{}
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
		list = append(list, proxy{u, label})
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

// moveProxiesToBottom rewrites proxies.txt so used labels sink to the end
// (다음에 안 쓰이다가, 위에서부터 다시 쓸 때 나중에 돌아옴).
func moveProxiesToBottom(path string, usedLabels []string) error {
	if len(usedLabels) == 0 {
		return nil
	}
	pool := loadProxies(path)
	if len(pool) == 0 {
		return nil
	}
	sink := map[string]bool{}
	for _, label := range usedLabels {
		if label != "" {
			sink[label] = true
		}
	}
	var head, tail []proxy
	seen := map[string]bool{}
	for _, p := range pool {
		if seen[p.Label] {
			continue
		}
		seen[p.Label] = true
		if sink[p.Label] {
			tail = append(tail, p)
		} else {
			head = append(head, p)
		}
	}
	out := make([]string, 0, len(head)+len(tail))
	for _, p := range head {
		out = append(out, p.URL)
	}
	for _, p := range tail {
		out = append(out, p.URL)
	}
	return saveProxies(path, strings.Join(out, "\n")+"\n")
}

// takeUniqueProxy picks the next label not in claimed (list order = priority).
func takeUniqueProxy(order []string, claimed map[string]bool) string {
	for _, label := range order {
		if claimed[label] {
			continue
		}
		claimed[label] = true
		return label
	}
	return ""
}
