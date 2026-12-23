package main

import (
	"fmt"
	"maps"
	"strconv"
	"strings"
)

type VisitAttempt struct {
	ResponseClass   string
	CountedAsVisit  bool
	ResourceBlocked bool
	BlockReason     string
	ObservedStatus  string
}

func EvaluateVisitAttempt(documentStatus int, documentError, blockReason string) VisitAttempt {
	class := documentResponseClass(documentStatus, strings.TrimSpace(documentError))
	return VisitAttempt{
		ResponseClass:   class,
		CountedAsVisit:  class == "normal",
		ResourceBlocked: blockReason != "",
		BlockReason:     blockReason,
		ObservedStatus:  "unknown",
	}
}

func documentResponseClass(status int, loadError string) string {
	switch {
	case status == 403 || status == 429 || loadError == "blocked":
		return "blocked"
	case status == 408 || status == 504 || loadError == "timeout" || loadError == "context deadline exceeded":
		return "timeout"
	case loadError != "":
		return "failed"
	case status == 301 || status == 302 || status == 307 || status == 308:
		return "redirect"
	case status >= 200 && status < 300:
		return "normal"
	}
	return "failed"
}

func ApplyExternalObservation(attempt *VisitAttempt, status string) {
	if attempt == nil || status == "" {
		return
	}
	attempt.ObservedStatus = status
}

func visitLogAction(action map[string]any) map[string]any {
	if action["do"] != "place" {
		return action
	}
	loadError, _ := action["document_error"].(string)
	reason, _ := action["resource_block_reason"].(string)
	if resource, ok := action["noncritical_resource"].(map[string]any); ok {
		reason, _ = resource["block_reason"].(string)
	}
	observed, _ := action["external_aggregation"].(string)

	status := action["document_status"]
	code, err := strconv.Atoi(fmt.Sprint(status))
	if err != nil {
		code = 0
	}
	attempt := EvaluateVisitAttempt(code, loadError, reason)
	ApplyExternalObservation(&attempt, observed)

	record := maps.Clone(action)
	delete(record, "noncritical_resource")
	record["response_class"] = attempt.ResponseClass
	switch {
	case status == nil && loadError == "":
		record["response_class"] = "unknown"
	case attempt.ResponseClass == "timeout":
		// 기존 로그는 timeout을 failed로 저장하고 문서 오류·상태로 구분한다.
		record["response_class"] = "failed"
	}
	record["counted_as_visit"] = attempt.CountedAsVisit
	record["resource_blocked"] = attempt.ResourceBlocked
	if attempt.ResourceBlocked {
		record["resource_block_reason"] = attempt.BlockReason
	} else {
		delete(record, "resource_block_reason")
	}
	record["external_aggregation"] = attempt.ObservedStatus
	return record
}
