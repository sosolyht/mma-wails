# Humanize 모듈 설계

상태: 승인됨 (2026-12-17)

## 문제

쿠키봇 Playwright 세션이 기계적으로 느껴진다.

- 네이버 홈 진입 직후 검색 URL로 `goto` (검색창 타이핑 없음)
- 홈 체류·망설임 없음
- `context.newPage()`로 불필요 새 탭
- 구글 고객센터·계정·정책 등 junk 유입

## 목표

1. `bridge/humanize.js`에 사람처럼 행동하는 API를 모은다.
2. 세션마다 persona(성격)를 뽑아 템포·오타·스크롤·마우스 습관을 다르게 한다.
3. `ghost-cursor-playwright`로 곡선 마우스 이동을 쓴다.
4. 검색은 홈 → 체류 → 검색창 클릭 → 느린 타이핑 → Enter (구글/네이버).
5. 기존 탭 재사용, junk 강화 차단.

## 비목표

- `slowMo` 전역 사용
- Puppeteer용 원본 `ghost-cursor` (Playwright 포트 사용)
- 캡차 풀기·로그인

## API

```js
const human = await createHuman(page, rng, signal)
// persona: pace, typoRate, thinkPause, scrollStyle, mouse overshoot…

await human.arrive()           // 도착 후 짧은 둘러보기
await human.click(sel)
await human.type(sel, text)    // 오타·백스페이스 포함
await human.scroll(bursts?)
await human.search(engine, query, { mobile })
await human.read(stayMin, stayMax)
await human.bailIfJunk()       // junk면 true + 이탈 유도
```

`warm.js`는 시나리오(wander/hunt)만 남기고 입력·이동은 `human.*`만 호출한다.

## Persona

시드(`mulberry32`)로 세션당 1회:

| 필드 | 범위 | 영향 |
|------|------|------|
| pace | slow/normal/fast | 전체 딜레이 배수 |
| typoRate | 0.02–0.12 | 타이핑 오타 |
| thinkMin/Max | pace 연동 | 행동 사이 멈춤 |
| scrollStyle | flick/read/skim | 휠 크기·읽기 멈춤 |
| mouse | overshootSpread/Radius | ghost-cursor 옵션 |

## 패키지

- `ghost-cursor-playwright` (Node ≥20)
- `createCursor(page)`는 **첫 `goto` 전**에 호출

## 탭

`context.pages()[0]` 재사용. 없을 때만 `newPage()`. 여분 탭은 닫지 않되 새로 열지 않는다.

## Junk

기존 `isJunkHref` 확장: support/accounts/policies/consent/help/고객센터 패턴. 랜딩·클릭 후보 모두 검사, 걸리면 즉시 이탈.

## 테스트

프록시 없는 프로필 1개로 headed 워밍 스모크 (짧은 warm 설정).
