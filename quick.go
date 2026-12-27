package main

import (
	"context"
	"errors"
	"fmt"
	"strings"
)

// quickLimit is how many profiles of one kind can be made at once.
const quickLimit = 20

// QuickPlan is what 빠른 생성 was asked to make.
type QuickPlan struct {
	Windows int    `json:"windows"`
	Android int    `json:"android"`
	LD      int    `json:"ld"`
	Proxy   bool   `json:"proxy"`  // give each a saved proxy no profile has
	Region  string `json:"region"` // 지역 이름: 만든 프로필의 그룹(지역)으로 넣는다. 비면 없음
}

type QuickProgress struct {
	Done  int `json:"done"`
	Total int `json:"total"`
}

// QuickResult lists what was made, also when it ended early with an error.
type QuickResult struct {
	Names []string `json:"names"`
	Error string   `json:"error"`
}

func (p QuickPlan) check() error {
	if p.Windows < 0 || p.Android < 0 || p.LD < 0 || p.Windows+p.Android+p.LD == 0 {
		return errors.New("몇 개 만들지 정해 주세요")
	}
	if p.Windows > quickLimit || p.Android > quickLimit || p.LD > quickLimit {
		return fmt.Errorf("한 번에 종류마다 %d개까지 만들 수 있습니다", quickLimit)
	}
	return nil
}

// quickName is the first of 윈도우 복제#1, 윈도우 복제#2, ... that no profile has.
func quickName(list []Profile, device string) string {
	taken := map[string]bool{}
	for _, p := range list {
		taken[p.Name] = true
	}
	kind := "윈도우"
	if device == "android" {
		kind = "안드로이드"
	}
	if device == "ld" {
		kind = "LD"
	}
	for n := 1; ; n++ {
		if name := fmt.Sprintf("%s 복제#%d", kind, n); !taken[name] {
			return name
		}
	}
}

// freeProxies는 남은 프록시(host:port)다. 같은 줄이 여러 번 있으면 줄 수만큼
// 쓸 수 있어서, 프로필이 쓰는 만큼만 빼고 나머지는 남은 것으로 본다.
func freeProxies(list []Profile, pool []proxy) []string {
	used := map[string]int{}
	for _, p := range list {
		used[p.Proxy]++
		if p.NextProxy != p.Proxy {
			used[p.NextProxy]++ // 다음 시작에 바꿀 프록시도 쓰는 것으로 친다
		}
	}
	free := []string{}
	for _, p := range pool {
		if used[p.Label] > 0 {
			used[p.Label]--
			continue
		}
		free = append(free, p.Label)
	}
	return free
}

// QuickCreate makes the planned profiles one by one on the newest Chrome, each
// from a random real machine of Antibrow's library. It ends at the first
// failure, and between two profiles once stopped says so.
func (c *antibrowClient) QuickCreate(ctx context.Context, plan QuickPlan, pool []proxy, stopped func() bool, progress func(QuickProgress)) QuickResult {
	out := QuickResult{Names: []string{}}
	fail := func(err error) QuickResult {
		out.Error = err.Error()
		_ = c.failed("", "빠른 생성", err)
		return out
	}
	if err := plan.check(); err != nil {
		return fail(err)
	}
	total := plan.Windows + plan.Android
	if total == 0 {
		return out
	}
	for i := 0; i < total && !stopped(); i++ {
		// read again each time: names and proxies may have been taken meanwhile
		list, err := c.ActiveProfiles(ctx)
		if err != nil {
			return fail(err)
		}
		device := "desktop"
		if i >= plan.Windows {
			device = "android"
		}
		form := ProfileForm{Name: quickName(list, device), Group: strings.TrimSpace(plan.Region), CanvasNoise: true}
		if plan.Proxy {
			free := freeProxies(list, pool)
			if short := total - i - len(free); short > 0 {
				return fail(fmt.Errorf("안 쓰는 프록시가 %d개 모자랍니다", short))
			}
			form.Proxy = free[0]
		}
		params, err := formParams(form, pool)
		if err != nil {
			return fail(err)
		}
		params["fingerprint"] = Fingerprint{Device: device, Hardware: "real", Real: true}
		if err := c.CreateWith(ctx, params); err != nil {
			out.Error = err.Error() // CreateWith noted it
			return out
		}
		out.Names = append(out.Names, form.Name)
		if progress != nil {
			progress(QuickProgress{Done: i + 1, Total: total})
		}
	}
	return out
}

// nameLess sorts names the way people count: 복제#2 before 복제#10.
func nameLess(a, b string) bool {
	x, y := a, b
	for x != "" && y != "" {
		dx, dy := digits(x), digits(y)
		if dx > 0 && dy > 0 {
			nx, ny := strings.TrimLeft(x[:dx], "0"), strings.TrimLeft(y[:dy], "0")
			if len(nx) != len(ny) {
				return len(nx) < len(ny)
			}
			if nx != ny {
				return nx < ny
			}
			x, y = x[dx:], y[dy:]
			continue
		}
		if x[0] != y[0] {
			return x[0] < y[0]
		}
		x, y = x[1:], y[1:]
	}
	if x == "" && y == "" {
		return a < b // such as "a01" and "a1"
	}
	return x == ""
}

// digits counts the digits s starts with.
func digits(s string) int {
	n := 0
	for n < len(s) && s[n] >= '0' && s[n] <= '9' {
		n++
	}
	return n
}
