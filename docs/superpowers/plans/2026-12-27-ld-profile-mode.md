# LDPlayer 프로필 · 작업 방식 Implementation Plan

> **For agentic workers:** Implement task-by-task.

**Goal:** 테더링에서 작업 방식(Antibrow만/LD만/섞어서)을 고르고, LD를 프로필로 만들어 같은 목록에서 돌린다.

**Architecture:** `workMode`는 `state.json`. LD 프로필은 `ld-profiles.json` + `MMA-LD-*` 인스턴스. 쿠키쌓기는 작업 방식과 프로필 기기로 폰·대기열을 가른다.

**Tech Stack:** Go, Wails, React, ldconsole, ADB

## Global Constraints

- 테더링일 때만 LD 작업
- LD 쿠키는 크롬
- `workMode`: `antibrow` | `ld` | `mix`, 기본 `mix`
- 섞어서 · 폰 1대: LD만
- 커밋은 사용자가 요청할 때만

---

### Task 1: workMode · 폰 배정

- [ ] `splitPhones`에 작업 방식 반영, 테스트
- [ ] `state.json` 저장, 설정 API

### Task 2: LD 프로필 기록·생성

- [ ] `ld-profiles.json` CRUD, 이름 중복
- [ ] 만들기 때 인스턴스+지문

### Task 3: 목록·시작·쿠키쌓기

- [ ] Profiles에 LD 합치기
- [ ] Start/Stop/Delete/Warmup 분기

### Task 4: UI

- [ ] 설정 작업 방식, 프로필 기기 LD, 빠른 생성 LD, 카드

### Task 5: 문서·테스트

- [ ] architecture / cookie-bot / CLAUDE.md
- [ ] `go test`
