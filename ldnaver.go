package main

import (
	"context"
	"errors"
	"fmt"
	"math/rand"
	"strconv"
	"sync"
	"time"
)

func openNaverURL(ctx context.Context, serial, raw string) error {
	_, err := adbShell(ctx, serial, "am", "start", "-a", "android.intent.action.VIEW", "-d", raw, naverPkg)
	return err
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
	if !hasPackage(ctx, serial, naverPkg) {
		return errors.New("네이버 앱이 없습니다")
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
	_, _ = adbShell(ctx, serial, "monkey", "-p", naverPkg, "-c", "android.intent.category.LAUNCHER", "1")
	if err := stay(ctx, 3*time.Second); err != nil {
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
	if a.tether == nil || len(tasks) == 0 {
		return
	}
	phones := a.tether.ldReady()
	if len(phones) == 0 {
		return
	}
	insts, err := ensureLdCount(ctx, len(phones))
	if err != nil {
		a.log.fail("", "LD 준비 실패: "+err.Error())
		return
	}
	rng := rand.New(rand.NewSource(time.Now().UnixNano()))
	for i, phone := range phones {
		if i >= len(insts) {
			break
		}
		inst := insts[i]
		p := phone
		wg.Add(1)
		go func() {
			defer wg.Done()
			a.runOneLdWarm(ctx, p, inst, tasks, rng)
		}()
	}
}

func (a *App) runOneLdWarm(ctx context.Context, phone *tetherPhone, inst ldInstance, tasks []warmTask, rng *rand.Rand) {
	name := "LD · " + ldLogName(inst)
	held := a.tether.holdLD(phone.Serial, name)
	if held == nil {
		return
	}
	defer a.releaseTether(name)
	region := pickWarmRegion(tasks)
	fp := newFingerprint(rng)
	a.log.add("", fmt.Sprintf("LD · %s · %s · %s", ldLogName(inst), held.Serial, held.IP))
	serial, err := prepareLd(ctx, inst, held, fp)
	if err != nil {
		a.log.fail(name, "LD 준비 실패: "+err.Error())
		finishLd(context.Background(), inst, serial, rng)
		return
	}
	if err := runNaverWarm(ctx, serial, region, fp.Width, fp.Height); err != nil && ctx.Err() == nil {
		a.log.fail(name, "LD 네이버 작업 실패: "+err.Error())
	} else if ctx.Err() == nil {
		a.log.add(name, "LD 쿠키 쌓기 끝 · "+region.Name)
	}
	finishLd(context.Background(), inst, serial, rng)
}

func ldLogName(inst ldInstance) string {
	if inst.Name != "" {
		return inst.Name
	}
	return fmt.Sprintf("LD-%d", inst.Index)
}
