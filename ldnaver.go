package main

import (
	"context"
	"errors"
	"fmt"
	"math/rand"
	"strconv"
	"strings"
	"sync"
	"time"
)

func openNaverURL(ctx context.Context, serial, raw string) error {
	_, err := adbShell(ctx, serial, "am", "start", "-a", "android.intent.action.VIEW", "-d", raw, chromePkg)
	return err
}

func uiFindTap(xml, label string) (int, int, bool) {
	for _, key := range []string{`text="` + label + `"`, `content-desc="` + label + `"`} {
		i := strings.Index(xml, key)
		if i < 0 {
			continue
		}
		node := xml[i:]
		if end := strings.Index(node, ">"); end >= 0 {
			node = node[:end]
		}
		b := strings.Index(node, `bounds="[`)
		if b < 0 {
			start := i - 240
			if start < 0 {
				start = 0
			}
			node = xml[start:i]
			b = strings.LastIndex(node, `bounds="[`)
			if b < 0 {
				continue
			}
		}
		var x1, y1, x2, y2 int
		if _, err := fmt.Sscanf(node[b:], `bounds="[%d,%d][%d,%d]"`, &x1, &y1, &x2, &y2); err != nil {
			continue
		}
		return (x1 + x2) / 2, (y1 + y2) / 2, true
	}
	return 0, 0, false
}

var chromeFreTaps = []string{
	"계정 없이 사용",
	"Use without an account",
	"Accept & continue",
	"동의하고 계속",
	"No thanks",
	"No, thanks",
	"사용하지 않음",
}

func dumpLdUI(ctx context.Context, serial string) string {
	_, _ = adbShell(ctx, serial, "uiautomator", "dump", "/sdcard/mma-ui.xml")
	out, _ := adbShell(ctx, serial, "cat", "/sdcard/mma-ui.xml")
	return out
}

func skipChromeFirstRun(ctx context.Context, serial string) error {
	_, _ = adbShell(ctx, serial, "monkey", "-p", chromePkg, "-c", "android.intent.category.LAUNCHER", "1")
	if err := stay(ctx, 2*time.Second); err != nil {
		return err
	}
	for i := 0; i < 8; i++ {
		xml := dumpLdUI(ctx, serial)
		tapped := false
		for _, label := range chromeFreTaps {
			if x, y, ok := uiFindTap(xml, label); ok {
				_, _ = adbShell(ctx, serial, "input", "tap", strconv.Itoa(x), strconv.Itoa(y))
				tapped = true
				break
			}
		}
		if !tapped {
			if strings.Contains(xml, "com.android.chrome:id/url_bar") || strings.Contains(xml, "ChromeTabbedActivity") {
				return nil
			}
			if !strings.Contains(xml, "com.android.chrome") {
				return nil
			}
		}
		if err := stay(ctx, time.Second); err != nil {
			return err
		}
	}
	return nil
}

func ldSwipe(ctx context.Context, serial string, w, h int) {
	x := w / 2
	y1 := h * 3 / 4
	y2 := h / 3
	_, _ = adbShell(ctx, serial, "input", "swipe",
		strconv.Itoa(x), strconv.Itoa(y1), strconv.Itoa(x), strconv.Itoa(y2), strconv.Itoa(400+rand.Intn(300)))
}

func stay(ctx context.Context, d time.Duration) error {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-t.C:
		return nil
	}
}

func runNaverWarm(ctx context.Context, serial string, region Region, w, h int) error {
	if !hasPackage(ctx, serial, chromePkg) {
		return errors.New("크롬이 없습니다")
	}
	mins := region.Warm.MinutesMin
	if region.Warm.MinutesMax > mins {
		mins += rand.Intn(region.Warm.MinutesMax - region.Warm.MinutesMin + 1)
	}
	if mins < 1 {
		mins = 4
	}
	deadline := time.Now().Add(time.Duration(mins) * time.Minute)
	wanderUntil := time.Now().Add(time.Duration(float64(mins)*region.Warm.WanderRatio) * time.Minute)
	if region.Warm.WanderRatio <= 0 {
		wanderUntil = time.Now().Add(time.Duration(mins) * time.Minute * 65 / 100)
	}
	keys := region.Keywords
	if len(keys) == 0 {
		keys = defaultKeywords()
	}
	if len(keys) == 0 {
		return errors.New("키워드가 없습니다")
	}
	if err := skipChromeFirstRun(ctx, serial); err != nil {
		return err
	}
	for time.Now().Before(wanderUntil) && time.Now().Before(deadline) {
		kw := keys[rand.Intn(len(keys))]
		if err := openNaverURL(ctx, serial, naverSearchURL(kw)); err != nil {
			return err
		}
		if err := stay(ctx, time.Duration(4+rand.Intn(5))*time.Second); err != nil {
			return err
		}
		for i := 0; i < 3+rand.Intn(3); i++ {
			ldSwipe(ctx, serial, w, h)
			if err := stay(ctx, time.Duration(1500+rand.Intn(2000))*time.Millisecond); err != nil {
				return err
			}
		}
		_, _ = adbShell(ctx, serial, "input", "tap", strconv.Itoa(w/2), strconv.Itoa(h/2))
		if err := stay(ctx, time.Duration(3+rand.Intn(4))*time.Second); err != nil {
			return err
		}
		_, _ = adbShell(ctx, serial, "input", "keyevent", "4")
	}
	places := region.Places
	if len(places) == 0 {
		for _, g := range region.TargetGdids {
			places = append(places, Place{Gdid: g})
		}
	}
	if len(places) == 0 {
		return nil
	}
	p := places[rand.Intn(len(places))]
	if p.Name != "" && len(keys) > 0 {
		q := keys[rand.Intn(len(keys))]
		_ = openNaverURL(ctx, serial, naverSearchURL(q+" "+p.Name))
		_ = stay(ctx, 4*time.Second)
	}
	if p.Gdid == "" {
		return errors.New("목표 플레이스가 없습니다")
	}
	if err := openNaverURL(ctx, serial, naverPlaceURL(p.Gdid)); err != nil {
		return err
	}
	for time.Now().Before(deadline) {
		ldSwipe(ctx, serial, w, h)
		if err := stay(ctx, time.Duration(2+rand.Intn(3))*time.Second); err != nil {
			return err
		}
	}
	return nil
}

func pickWarmRegion(tasks []warmTask) Region {
	if len(tasks) == 0 {
		return Region{}
	}
	return tasks[rand.Intn(len(tasks))].region
}

func (a *App) startLdWarms(ctx context.Context, tasks []warmTask, wg *sync.WaitGroup) {
	if len(tasks) == 0 || a.workMode() == "antibrow" {
		return
	}
	skip := func(why string) {
		a.log.fail("", why)
		for range tasks {
			a.warmDone()
		}
	}
	if a.tether == nil {
		skip("테더링이 없어 LD 작업을 건너뜁니다")
		return
	}
	if findLdConsole() == "" {
		skip("LDPlayer가 없어 LD 작업을 건너뜁니다")
		return
	}
	phones := a.tether.ldReady()
	if len(phones) == 0 {
		for _, t := range tasks {
			a.log.fail(t.profile, "LD 폰이 없습니다")
			a.warmDone()
		}
		return
	}
	jobs := make(chan warmTask, len(tasks))
	for _, t := range tasks {
		jobs <- t
	}
	close(jobs)
	rng := rand.New(rand.NewSource(time.Now().UnixNano()))
	for _, phone := range phones {
		p := phone
		wg.Add(1)
		go func() {
			defer wg.Done()
			for task := range jobs {
				if ctx.Err() != nil {
					a.warmDone()
					continue
				}
				a.runOneLdWarm(ctx, p, task, rng)
			}
		}()
	}
}

func (a *App) runOneLdWarm(ctx context.Context, phone *tetherPhone, task warmTask, rng *rand.Rand) {
	name := task.profile
	a.trackWarm(name, true)
	defer a.trackWarm(name, false)
	defer a.warmDone()
	prof, ok := a.lds.get(name)
	if !ok {
		a.log.fail(name, "LD 프로필이 없습니다")
		return
	}
	held, err := a.waitLdPhone(ctx, name)
	if err != nil {
		a.log.fail(name, "LD 폰 배정 실패: "+err.Error())
		return
	}
	defer a.releaseTether(name)
	_ = phone
	inst, err := findLdNamed(ctx, name, prof.Index)
	if err != nil {
		a.log.fail(name, "LD 인스턴스 없음: "+err.Error())
		return
	}
	fp := fingerprintOf(prof)
	a.log.add("", fmt.Sprintf("LD · %s · %s · %s", name, held.Serial, held.IP))
	serial, err := prepareLd(ctx, inst, held, fp)
	if err != nil {
		a.log.fail(name, "LD 준비 실패: "+err.Error())
		next := finishLd(context.Background(), inst, serial, rng)
		_ = a.lds.setFingerprint(name, next)
		return
	}
	if err := runNaverWarm(ctx, serial, task.region, fp.Width, fp.Height); err != nil && ctx.Err() == nil {
		a.log.fail(name, "LD 크롬 작업 실패: "+err.Error())
	} else if ctx.Err() == nil {
		a.log.add(name, "LD 쿠키 쌓기 끝 · "+task.region.Name)
	}
	next := finishLd(context.Background(), inst, serial, rng)
	_ = a.lds.setFingerprint(name, next)
}

func ldLogName(inst ldInstance) string {
	if inst.Name != "" {
		return inst.Name
	}
	return fmt.Sprintf("LD-%d", inst.Index)
}
