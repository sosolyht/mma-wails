package main

import (
	"encoding/json"
	"errors"
	"strings"
	"unicode/utf8"
)

// PlaceImport 는 스마트플레이스 목록에서 그룹에 넣을 플레이스와 건너뛴 개수.
type PlaceImport struct {
	Places       []Place  `json:"places"`
	Skipped      int      `json:"skipped"`
	SkippedNames []string `json:"skippedNames"`
}

type smartPlaceItem struct {
	SmartplaceBusiness *smartPlaceBiz `json:"smartplaceBusiness"`
}

type smartPlaceBiz struct {
	ID               string `json:"id"`
	Name             string `json:"name"`
	PlaceStatusCode  string `json:"placeStatusCode"`
	IsHidden         bool   `json:"isHidden"`
	InspectionStatus *struct {
		Code string `json:"code"`
	} `json:"inspectionStatus"`
}

func skipSmartPlace(b *smartPlaceBiz) bool {
	if b == nil {
		return true
	}
	if b.IsHidden {
		return true
	}
	if code := strings.ToUpper(strings.TrimSpace(b.PlaceStatusCode)); code != "" && code != "APPROVED" {
		return true
	}
	if b.InspectionStatus != nil && strings.Contains(strings.ToUpper(b.InspectionStatus.Code), "SUSPEND") {
		return true
	}
	return false
}

func parsePlaceImport(raw string) (PlaceImport, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return PlaceImport{}, errors.New("스마트플레이스 JSON을 붙여 넣어 주세요")
	}
	var items []smartPlaceItem
	if strings.HasPrefix(raw, "[") {
		if err := json.Unmarshal([]byte(raw), &items); err != nil {
			return PlaceImport{}, errors.New("JSON을 읽지 못했습니다")
		}
	} else {
		var one smartPlaceItem
		if err := json.Unmarshal([]byte(raw), &one); err != nil {
			return PlaceImport{}, errors.New("JSON을 읽지 못했습니다")
		}
		items = []smartPlaceItem{one}
	}
	out := PlaceImport{Places: []Place{}, SkippedNames: []string{}}
	seen := map[string]bool{}
	for _, it := range items {
		b := it.SmartplaceBusiness
		if skipSmartPlace(b) {
			out.Skipped++
			if b != nil && strings.TrimSpace(b.Name) != "" {
				out.SkippedNames = append(out.SkippedNames, strings.TrimSpace(b.Name))
			}
			continue
		}
		gdid := strings.TrimSpace(b.ID)
		name := strings.Join(strings.Fields(b.Name), " ")
		if !digitsOnly(gdid) || utf8.RuneCountInString(gdid) > 20 || name == "" || seen[gdid] {
			out.Skipped++
			if name != "" {
				out.SkippedNames = append(out.SkippedNames, name)
			}
			continue
		}
		if utf8.RuneCountInString(name) > 100 {
			name = string([]rune(name)[:100])
		}
		seen[gdid] = true
		out.Places = append(out.Places, Place{Gdid: gdid, Name: name})
	}
	if len(out.Places) == 0 {
		return out, errors.New("넣을 플레이스가 없습니다")
	}
	return out, nil
}

// ParsePlaceImport 는 스마트플레이스 목록 JSON에서 공개된 업체만 고른다. 등록 중단·숨김은 뺀다.
func (a *App) ParsePlaceImport(raw string) (PlaceImport, error) {
	return parsePlaceImport(raw)
}
