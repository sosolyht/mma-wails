package main

import (
	"encoding/json"
	"testing"
)

func TestWarmProgressDoesNotReportVisits(t *testing.T) {
	report := WarmReport{
		Seconds: 120,
		Actions: []map[string]any{
			{"do": "search"}, {"do": "wanderSkip"}, {"do": "huntMiss"},
		},
	}
	progress := report.completion()
	if progress.Phase != "done" || progress.Message != "쿠키 쌓기 끝: 2분, 동작 3건, 대상 URL 기록 0건 · 스마트플레이스 집계 미확인" {
		t.Fatalf("잘못된 완료 요약: %+v", progress)
	}
	data, err := json.Marshal(progress)
	if err != nil {
		t.Fatal(err)
	}
	var event map[string]any
	if err := json.Unmarshal(data, &event); err != nil {
		t.Fatal(err)
	}
	if _, ok := event["visits"]; ok {
		t.Fatalf("집계 미확인을 방문 수로 전달함: %s", data)
	}
	if event["actionCount"] != float64(3) {
		t.Fatalf("동작 수 누락: %s", data)
	}
}

func TestWarmTargetIsNotConfirmedTraffic(t *testing.T) {
	report := WarmReport{
		Seconds:    60,
		Actions:    []map[string]any{{"do": "placeTap"}, {"do": "place"}},
		TargetsHit: []string{"123"},
	}
	if got := report.completion().Message; got != "쿠키 쌓기 끝: 1분, 동작 2건, 대상 URL 기록 1건 · 스마트플레이스 집계 미확인" {
		t.Fatal(got)
	}
}
