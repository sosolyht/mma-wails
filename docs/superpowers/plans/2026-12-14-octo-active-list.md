# 작업 중인 Octo 프로필 목록 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** 켜져 있는 Octo 프로필을 나르에 3초마다 갱신해 보여준다.

**Architecture:** Go가 로컬 API를 읽고, 토큰이 있으면 공개 API로 이름을 붙인다. React는 바인딩 `ActiveProfiles()`만 호출한다.

**Tech Stack:** Go 표준 라이브러리, Wails v2, React 19

**Spec:** `docs/superpowers/specs/2026-12-14-octo-active-list-design.md`

## Global Constraints

- 새 의존성 없음. 설정은 `.env`의 `OCTO_API_TOKEN`만.
- 토큰과 `ws_endpoint`는 화면·로그에 내보내지 않는다.

## Review Focus

- 잘못된 토큰(401/403): 3초마다 재요청하지 않고 60초 쉰다.
- 켜진 프로필 0개: `null`이 아닌 빈 배열.
- `connection_data` 없음: 행은 보이고 IP·국가만 빈다.
- `.env`의 BOM·따옴표: 토큰이 정상으로 읽힌다.
- 로컬 API가 200이 아님: 빈 목록이 아닌 오류.

---

### Task 1: Go 백엔드

**Files:** Create `octo.go`, `octo_test.go`. Modify `app.go`.

**Produces:**
- `type Profile struct` (json: `uuid`, `name`, `state`, `ip`, `country`, `startTime`)
- `newOctoClient(localURL, publicURL, token string) *octoClient`
- `(*octoClient).ActiveProfiles(ctx context.Context) ([]Profile, error)`
- `loadToken(dirs ...string) string`
- `(*App).ActiveProfiles() ([]Profile, error)`

- [ ] `octo_test.go` 작성 (목록·이름 저장·토큰 없음·403 대기·429·빈 목록·오류·`.env`)
- [ ] `go test ./...` 실패 확인
- [ ] 구현 후 통과 확인

### Task 2: 화면

**Files:** Modify `frontend/src/App.tsx`, `frontend/src/App.css`, `frontend/wailsjs/*`(자동 생성), `docs/architecture.md`, `CLAUDE.md`.

- [ ] 목록 화면: 헤더(로고·「나르」·「작업 중 N」), 행(상태 점·이름·국가·IP·시작 시각)
- [ ] 문구: "작업 중인 프로필이 없습니다", "Octo Browser에 연결할 수 없습니다"
- [ ] 이전 호출이 끝난 뒤 3초 후 다시 호출

### Task 3: 검증

- [ ] `go test ./...`, `go vet ./...`, `wails build`
- [ ] 빌드한 앱에서 `naver_test`(또는 UUID 8자리)가 보이는지 확인
