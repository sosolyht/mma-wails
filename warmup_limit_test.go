package main

import "testing"

func TestWarmLimitDefaultsToThousand(t *testing.T) {
	t.Chdir(t.TempDir())
	n, err := (&App{}).warmLimit()
	if err != nil || n != 1000 {
		t.Fatalf("기본 동시 실행 한도: %d %v", n, err)
	}
}
