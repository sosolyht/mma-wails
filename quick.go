package main

import (
	"context"
	"fmt"
	"strings"
)

// quickName is the first of 복제#1, 복제#2, ... that no profile has.
func quickName(list []Profile) string {
	taken := map[string]bool{}
	for _, p := range list {
		taken[p.Name] = true
	}
	for n := 1; ; n++ {
		if name := fmt.Sprintf("복제#%d", n); !taken[name] {
			return name
		}
	}
}

// QuickCreate makes a Windows profile with no proxy on the newest Chrome, its
// fingerprint a random real machine from Antibrow's library, and returns its name.
func (c *antibrowClient) QuickCreate(ctx context.Context) (string, error) {
	list, err := c.ActiveProfiles(ctx)
	if err != nil {
		return "", err
	}
	name := quickName(list)
	params, err := formParams(ProfileForm{Name: name, CanvasNoise: true}, nil)
	if err != nil {
		return "", err
	}
	params["fingerprint"] = Fingerprint{Device: "desktop", Hardware: "real", Real: true}
	return name, c.CreateWith(ctx, params)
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
