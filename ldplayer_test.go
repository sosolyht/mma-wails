package main

import (
	"errors"
	"math/rand"
	"strings"
	"testing"
)

func TestRealPhonesSkipEmulators(t *testing.T) {
	devs := parseAdbDevices("List of devices attached\nR3CX10SFGFX\tdevice product:e2s model:SM_S926N\nemulator-5554\tdevice product:SM-S9260 model:SM_S9260\n127.0.0.1:5555\tdevice\n")
	got := realPhones(devs)
	if len(got) != 1 || got[0].Serial != "R3CX10SFGFX" {
		t.Fatalf("%+v", got)
	}
	lds := ldDevices(devs)
	if len(lds) != 2 {
		t.Fatalf("ld %+v", lds)
	}
}

func TestSplitPhonesByWorkMode(t *testing.T) {
	anti, ld := splitPhones([]string{"B", "A"}, true, "mix")
	if len(anti) != 1 || anti[0] != "A" || len(ld) != 1 || ld[0] != "B" {
		t.Fatalf("mix anti=%v ld=%v", anti, ld)
	}
	anti, ld = splitPhones([]string{"ONLY"}, true, "mix")
	if len(anti) != 0 || len(ld) != 1 || ld[0] != "ONLY" {
		t.Fatalf("mix one anti=%v ld=%v", anti, ld)
	}
	anti, ld = splitPhones([]string{"A", "B"}, true, "antibrow")
	if len(anti) != 2 || len(ld) != 0 {
		t.Fatalf("antibrow anti=%v ld=%v", anti, ld)
	}
	anti, ld = splitPhones([]string{"A", "B"}, true, "ld")
	if len(anti) != 0 || len(ld) != 2 {
		t.Fatalf("ld anti=%v ld=%v", anti, ld)
	}
	anti, ld = splitPhones([]string{"A", "B"}, false, "mix")
	if len(anti) != 2 || len(ld) != 0 {
		t.Fatalf("no ld anti=%v ld=%v", anti, ld)
	}
}

func TestRandomIMEIHasLuhnChecksum(t *testing.T) {
	r := rand.New(rand.NewSource(1))
	imei := randomIMEI(r)
	if len(imei) != 15 || !luhnOK(imei) {
		t.Fatalf("imei %s", imei)
	}
}

func TestPickDeviceMostlySamsungWithRealSize(t *testing.T) {
	r := rand.New(rand.NewSource(2))
	samsung := 0
	for i := 0; i < 200; i++ {
		d := pickDevice(r)
		if d.Width < 720 || d.Height < 1280 || d.DPI < 240 {
			t.Fatalf("toy resolution %+v", d)
		}
		if strings.EqualFold(d.Manufacturer, "samsung") {
			samsung++
			if !strings.HasPrefix(d.Model, "SM-") {
				t.Fatalf("samsung model %s", d.Model)
			}
		}
	}
	if samsung < 140 || samsung > 180 {
		t.Fatalf("samsung count %d/200", samsung)
	}
}

func TestLdAddOKWhenConsoleReturnsNonZero(t *testing.T) {
	list := []ldInstance{{Index: 2, Name: "MMA-LD-ASD"}}
	got, err := ldAdded("MMA-LD-ASD", list, errors.New("exit status 2"))
	if err != nil || got.Index != 2 {
		t.Fatalf("got %+v err %v", got, err)
	}
	if _, err := ldAdded("MMA-LD-ASD", nil, errors.New("exit status 2")); err == nil {
		t.Fatal("missing instance accepted")
	}
}

func TestParseLdList2(t *testing.T) {
	got := parseLdList2("0,LDPlayer,1,2,1,10,11,540,960,240\n1,MMA-LD-1,0,0,0,0,0,1080,2340,480\n")
	if len(got) != 2 || got[0].Name != "LDPlayer" || !got[0].Running || got[1].Name != "MMA-LD-1" || got[1].Running {
		t.Fatalf("%+v", got)
	}
}

func TestNaverAppURLs(t *testing.T) {
	if got := naverSearchURL("군자 도어락"); !strings.Contains(got, "m.search.naver.com") || !strings.Contains(got, "%EA%B5%B0%EC%9E%90") {
		t.Fatalf("%s", got)
	}
	if got := naverPlaceURL("12345"); got != "https://m.place.naver.com/place/12345" {
		t.Fatalf("%s", got)
	}
}

func TestUiFindTapChromeDismiss(t *testing.T) {
	xml := `<node text="계정 없이 사용" resource-id="com.android.chrome:id/signin_fre_dismiss_button" clickable="true" bounds="[36,749][504,821]" />`
	x, y, ok := uiFindTap(xml, "계정 없이 사용")
	if !ok || x != 270 || y != 785 {
		t.Fatalf("tap %d,%d ok=%v", x, y, ok)
	}
	if _, _, ok := uiFindTap(xml, "기기에 계정 추가"); ok {
		t.Fatal("should not match missing label")
	}
}
