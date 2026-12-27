# LDPlayer 네이버 앱 Implementation Plan

> **For agentic workers:** Implement task-by-task. Steps use checkbox syntax.

**Goal:** 테더링 모드에서 실폰을 Antibrow와 LDPlayer에 나눠 동시에 돌리고, LD는 네이버 앱 쿠키 루틴을 탄다.

**Architecture:** ADB 목록에서 실폰과 emulator를 가른다. 실폰만 USB 테더링한다. 폰 2대 이상이면 시리얼 순으로 Antibrow/LD를 번갈아 배정한다. LD는 해당 폰 RNDIS에 브릿지한 뒤 네이버 앱을 ADB로 조작한다.

**Tech Stack:** Go, ADB, ldconsole, Wails

## Global Constraints

- 테더링 모드에서만 LD 작업
- LD는 USB 테더링·비행기 모드 대상이 아님
- Antibrow 세션 끝 처리는 그대로
- LD 지문: 삼성 80%, IMEI·Android ID·MAC 전부 변경, 실제 해상도
- 커밋은 사용자가 요청할 때만

---

### Task 1: 장치 구분·배정·지문

- [ ] `ldplayer_test.go`에 실폰/LD 구분, 1대/2대 배정, IMEI 체크섬, 삼성 비율 테스트
- [ ] `ldplayer.go`에 순수 함수 구현
- [ ] `go test` 통과

### Task 2: 테더링은 실폰만

- [ ] `tether.go` `ensure`/`devices`에서 LD 시리얼 제외
- [ ] 폰에 어댑터 이름·설명 저장
- [ ] 기존 tether 테스트 유지

### Task 3: LD 제어

- [ ] ldconsole 탐색, list2, launch/quit/add
- [ ] 브릿지 config, ADB 대기, 공인 IP
- [ ] `pm clear` 네이버·크롬·브라우저
- [ ] 지문 modify 후 재시작

### Task 4: 네이버 루틴 + 워밍

- [ ] 검색·플레이스 URL을 네이버 앱으로 열고 스크롤
- [ ] `warmup.go`에서 Antibrow/LD 동시 실행
- [ ] LD 실패는 그 작업만, 폰 IP 교체

### Task 5: 문서

- [ ] `docs/architecture.md`, `docs/cookie-bot.md`, `CLAUDE.md`
- [ ] `go test ./...`
