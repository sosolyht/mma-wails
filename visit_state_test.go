package main

import "testing"

func TestVisitStateIndependentOfObservation(t *testing.T) {
	ApplyExternalObservation(nil, "confirmed")
	for _, tc := range []struct {
		status int
		err    string
		class  string
	}{
		{200, "", "normal"},
		{200, "timeout", "timeout"},
		{0, "timeout", "timeout"},
		{301, "", "redirect"},
		{302, "", "redirect"},
		{307, "", "redirect"},
		{308, "", "redirect"},
		{403, "", "blocked"},
		{429, "", "blocked"},
		{503, "", "failed"},
		{200, "connection_reset", "failed"},
	} {
		attempt := EvaluateVisitAttempt(tc.status, tc.err, "policy")
		if attempt.ResponseClass != tc.class || attempt.CountedAsVisit != (tc.class == "normal") ||
			!attempt.ResourceBlocked || attempt.BlockReason != "policy" {
			t.Errorf("status=%d error=%q: %+v", tc.status, tc.err, attempt)
		}
		want := attempt
		for _, status := range []string{"confirmed", "not_reflected", "unknown"} {
			ApplyExternalObservation(&attempt, status)
			want.ObservedStatus = status
			if attempt != want {
				t.Errorf("observation=%q: got %+v, want %+v", status, attempt, want)
			}
		}
	}
}

func TestVisitLogKeepsDocumentAndResourceSeparate(t *testing.T) {
	action := map[string]any{
		"do":                   "place",
		"document_status":      float64(200),
		"document_error":       "timeout",
		"noncritical_resource": map[string]any{"block_reason": "policy"},
	}
	record := visitLogAction(action)
	if record["response_class"] != "failed" || record["document_error"] != "timeout" ||
		record["document_status"] != float64(200) || record["counted_as_visit"] != false ||
		record["resource_blocked"] != true || record["resource_block_reason"] != "policy" {
		t.Fatalf("잘못된 로그: %v", record)
	}
	if _, ok := action["noncritical_resource"]; !ok {
		t.Fatal("원본 동작 변경")
	}
	again := visitLogAction(record)
	if again["resource_blocked"] != true || again["resource_block_reason"] != "policy" {
		t.Fatalf("재직렬화 시 차단 정보 누락: %v", again)
	}
}
