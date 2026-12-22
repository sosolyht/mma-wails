package main

import (
	"slices"
	"testing"
)

// 골라서 시작한 반복은 그 프로필만, 매 사이클 전부 돌고 다시 켜도 이어진다.
func TestRepeatOfSelectedProfilesRunsExactlyThose(t *testing.T) {
	rig := newRepeatRig(t, targetsOf("a", "b", "c", "d"))
	rig.clock.block = make(chan struct{})
	if err := rig.a.StartRepeatProfiles([]string{"a", "c"}, 3, 30); err != nil {
		t.Fatal(err)
	}
	<-rig.clock.block // 첫 사이클을 마치고 휴식 중

	s, err := loadSchedule(rig.path)
	if err != nil || s == nil {
		t.Fatal(s, err)
	}
	rig.runner.mu.Lock()
	ran := slices.Clone(rig.runner.calls[0])
	rig.runner.mu.Unlock()
	slices.Sort(ran)
	if !slices.Equal(ran, []string{"a", "c"}) || !slices.Equal(s.Names, []string{"a", "c"}) {
		t.Fatalf("ran %v, names %v", ran, s.Names)
	}
	if label := rig.a.repeatLabel(); label != "선택 2개" {
		t.Fatal(label)
	}
	rig.a.StopRepeat()
	rig.wait(t)
}

func TestRepeatOfNothingSelectedIsRefused(t *testing.T) {
	rig := newRepeatRig(t, targetsOf("a"))
	if err := rig.a.StartRepeatProfiles(nil, 3, 30); err == nil {
		t.Fatal("started with no profiles")
	}
}
