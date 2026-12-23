package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func TestWarmVisitLog(t *testing.T) {
	tests := []struct {
		name           string
		documentStatus int
		loadError      string
		resourceBlock  string
		external       string
		wantClass      string
		wantCounted    bool
	}{
		{"normal", 200, "", "", "confirmed", "normal", true},
		{"noncritical_resource_only", 200, "", "policy", "confirmed", "normal", true},
		{"document_timeout", 0, "timeout", "", "unknown", "failed", false},
		{"load_failed_after_headers", 200, "connection_reset", "", "unknown", "failed", false},
		{"document_server_error", 503, "", "", "unknown", "failed", false},
		{"document_forbidden", 403, "", "", "not_reflected", "blocked", false},
		{"document_rate_limited", 429, "", "", "unknown", "blocked", false},
		{"resource_does_not_mask_block", 403, "", "policy", "unknown", "blocked", false},
		{"resource_does_not_mask_failure", 0, "timeout", "policy", "unknown", "failed", false},
		{"external_flag_cannot_override_block", 403, "", "", "confirmed", "blocked", false},
		{"external_flag_cannot_override_failure", 0, "timeout", "", "confirmed", "failed", false},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			const started = "2026-01-01T00:00:00Z"
			action := map[string]any{
				"do":                   "place",
				"attempt_id":           tc.name,
				"attempted_at":         started,
				"document_status":      tc.documentStatus,
				"external_aggregation": tc.external,
			}
			if tc.loadError != "" {
				action["document_error"] = tc.loadError
			}
			if tc.resourceBlock != "" {
				action["noncritical_resource"] = map[string]any{"status": 403, "block_reason": tc.resourceBlock}
			}
			got := savedVisitActions(t, action)[0]
			if got["attempt_id"] != tc.name || got["attempted_at"] != started {
				t.Errorf("시도 기록 누락: %v", got)
			}
			if got["external_aggregation"] != tc.external {
				t.Errorf("외부 반영 상태가 변경됨: %v", got["external_aggregation"])
			}
			if got["response_class"] != tc.wantClass {
				t.Errorf("response_class = %v, want %s", got["response_class"], tc.wantClass)
			}
			// 필드 누락이나 null을 명시적인 false로 인정하지 않는다.
			if got["counted_as_visit"] != tc.wantCounted {
				t.Errorf("counted_as_visit = %v, want %t", got["counted_as_visit"], tc.wantCounted)
			}
			if reason, ok := got["resource_block_reason"]; ok != (tc.resourceBlock != "") || ok && reason != tc.resourceBlock {
				t.Errorf("resource_block_reason = %v, want %q", reason, tc.resourceBlock)
			}
			if _, ok := got["noncritical_resource"]; ok {
				t.Error("비핵심 리소스는 차단 사유만 저장해야 함")
			}
			if errText, ok := got["document_error"]; ok != (tc.loadError != "") || ok && errText != tc.loadError {
				t.Errorf("document_error = %v, want %q", errText, tc.loadError)
			}
		})
	}
}

func TestWarmVisitAttemptsStaySeparate(t *testing.T) {
	actions := savedVisitActions(t,
		map[string]any{"do": "place", "gdid": "123", "attempt_id": "first", "document_status": 403, "external_aggregation": "unknown"},
		map[string]any{"do": "place", "gdid": "123", "attempt_id": "second", "document_status": 200, "external_aggregation": "confirmed"},
	)
	if actions[0]["attempt_id"] != "first" || actions[0]["counted_as_visit"] != false || actions[0]["external_aggregation"] != "unknown" {
		t.Errorf("첫 시도의 차단 기록이 보존되지 않음: %v", actions[0])
	}
	if actions[1]["attempt_id"] != "second" || actions[1]["counted_as_visit"] != true || actions[1]["external_aggregation"] != "confirmed" {
		t.Errorf("두 번째 시도가 독립적으로 집계되지 않음: %v", actions[1])
	}
}

func savedVisitActions(t *testing.T, actions ...map[string]any) []map[string]any {
	t.Helper()
	base := t.TempDir()
	t.Setenv("APPDATA", base)
	t.Setenv("XDG_CONFIG_HOME", base)
	t.Setenv("HOME", base)
	if dir, err := os.UserConfigDir(); err != nil || !filepath.IsLocal(relativeConfigPath(t, base, dir)) {
		t.Fatalf("테스트 저장소 격리 실패: %q, %v", dir, err)
	}
	if err := writeWarmLog(WarmReport{Profile: "test", Actions: actions}); err != nil {
		t.Fatal(err)
	}
	dir := warmLogsDir()
	files, err := os.ReadDir(dir)
	if err != nil || len(files) != 1 {
		t.Fatalf("저장된 보고서 %d개, want 1: %v", len(files), err)
	}
	data, err := os.ReadFile(filepath.Join(dir, files[0].Name()))
	if err != nil {
		t.Fatal(err)
	}
	var saved struct {
		Actions []map[string]any `json:"actions"`
	}
	if err := json.Unmarshal(data, &saved); err != nil {
		t.Fatal(err)
	}
	if len(saved.Actions) != len(actions) {
		t.Fatalf("저장된 시도 %d건, want %d", len(saved.Actions), len(actions))
	}
	return saved.Actions
}

func relativeConfigPath(t *testing.T, base, dir string) string {
	t.Helper()
	rel, err := filepath.Rel(base, dir)
	if err != nil {
		t.Fatal(err)
	}
	return rel
}
