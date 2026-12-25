# 그룹과 쿠키봇 설계

상태: **WIP.** — 전체실행 · 작업 모달 · 중지(abort+stop) · warm 기한 초과·실패 시 프로필 stop · 성공 후 클린+지문 재생성+Lightning IP 초기화 · 느린 타자 · 일반 키워드 풀  
UI/UX: `docs/cookie-bot-ux.md`

참고 행동 기록:

- `activity-2026-12-15T10-45-34-364Z.json` — PC 지도(`map.naver.com`) 플레이스·탭
- `activity-2026-12-15T10-49-17-324Z.json` — **모바일 UI** 포함 (`m.search.naver.com`, `m.place.naver.com`, `m.blog.naver.com`)

프로필 기기(윈도우 / 안드로이드)에 따라 **PC UI와 모바일 UI 둘 다** 루틴 대상이다.

## 1. 목적

도어락 마케팅에 쓰는 프로필을 그룹으로 묶고, 쓰기 전에 **사람처럼 이것저것 보다가** 쿠키와 방문 기록을 쌓는다. 마지막에 목표 플레이스(`gdid`)를 찾아 들어간다.

- 그룹을 직접 만든다 (`군자 사업자` 등)
- 그룹마다 키워드·목표 플레이스(상호 + `gdid`)·쌓는 시간을 저장한다
- 플레이스는 이름과 id를 직접 넣거나, 스마트플레이스 목록 JSON을 붙여 창고에 가져온다. 등록 중단·숨김·미승인은 빠진다. 가져온 뒤 그룹으로 옮기거나 끌어다 넣는다
- 프로필을 만들 때 그룹을 고른다
- 그룹을 골라 쿠키봇을 돌린다
- 지금은 이 PC에 저장하고, 나중에 설정만 서버에 올린다

**핵심:** 프로필을 70개 만들면 **70개 전부** 각자 일을 한다. 경로·키워드·머무는 곳은 프로필마다 **무작위**지만, 큰 흐름(둘러보기 → 목표 플레이스)은 같다.

### 한 프로필이 하는 일 (목표 루틴)

대략 **4~9분** 한 세션. 실제 기록처럼 **한 번에 플레이스만 뚫지 않는다.**

#### A. 둘러보기 (세션 앞부분, 대략 절반 이상)

랜덤 키워드로 검색하고, 결과에서 링크를 열어 스크롤·읽기를 반복한다. 검색 엔진은 **구글 ~40% · 네이버 ~60%**. 구글 결과에선 디시·펨코·유튜브도 들어간다. **프록시는 마케팅 필수만**(네이버 HTML·쿠키 API·nlog/ntm/lcs/wcs). 정적·구글·wtm·pstatic은 Node 직행(+공개 정적만 캐시). 페이헬프·고객센터 등은 안 들어간다.

예 (기록에서 본 흐름):

1. 네이버 `#query`에 `일산 정발산동 도어락` 입력 → 검색
2. 구글로 이동 → `도어락 리셋방법`, `도어락 가격 비교` 등 검색
3. 네이버 블로그·카페 글 열어 스크롤
4. 다른 검색어로 다시 구글/네이버
5. (가끔) 관련 영상·커뮤니티·스토어 한두 곳

광고 클릭은 하지 않는다. “정보 찾다 보니 여러 곳을 본” 느낌이 목적이다.

#### B. 목표 플레이스 (세션 뒷부분)

다시 네이버(PC 또는 모바일)로 가서 지역 키워드로 검색하고, 플레이스 목록에서 **목표 `gdid`가 나올 때까지** 스크롤·다음 키워드를 시도한다. 나오면 상세로 들어가 **그 업체에 실제로 있는 탭만** 골라 둘러본다.

- 어떤 `gdid`는 리뷰·피드·예약 등 **탭이 없거나 적다.** 없는 탭을 누르려 하지 않는다. 화면에 보이는 탭을 읽은 뒤 그중 여러 개를 무작위 순서로 연다.
- 세션이 끝나면 **무슨 작업을 했는지**를 결과물로 남긴다 (§3 작업 기록).

시간이 다 되기 전에 목표를 못 찾으면 둘러보기만으로 끝내고 기록에 `targetMiss`를 남긴다.

### 하지 않는 것

- **광고 클릭.** 파워링크·`ader.naver.com`·`nad-a*` 등은 건너뛴다. `nidlogin` 랜딩은 즉시 뒤로가기.
- **캡차 풀기, 로그인, 글쓰기.** 나오면 그 페이지를 떠나고 로그에 남긴다.
- **제외 사이트 목록.** `exclude: ["우리업체.com"]` 같은 설정은 두지 않는다. 광고만 걸러 낸다.

## 2. 전체 구조

```
플레이스 창고                            %AppData%\mma\places.json
 └─ [{gdid, name}, …]  JSON·직접 입력. 그룹에 없는 것이 미배정

그룹 (군자 사업자)                       %AppData%\mma\regions.json
 ├─ 키워드: 군자 도어락, 도어락 순위 …
 ├─ 플레이스: [{gdid, name}, …]  창고에서 옮긴 것만. name은 스마트플레이스 상호
 └─ 쿠키 설정: 프로필당 4~9분 …
      │
      │ group = "군자 사업자"
      ▼
프로필들 × N (70개면 70개 전부)          Antibrow 프로필
 └─ warm 기록: 시간, 방문 수, 목표 성공 여부
```

```
React  그룹 화면 · 프로필 목록
  ↕ Wails
Go     regions.go · warmup.go
  ↕ stdio JSON
Node   bridge (Antibrow SDK) — 둘러보기 → 목표 gdid
  ↕ Playwright
프로필 브라우저
```

Go는 배치·한도 검사, Node/SDK는 프로필 하나 세션. 요금제 동시실행 한도를 넘으면 시작하지 않는다.

## 3. 저장 구조

### 그룹: `%AppData%\mma\regions.json`

```json
{
  "version": 1,
  "regions": [
    {
      "id": "b1f0c6d2-…",
      "name": "군자 사업자",
      "keywords": [
        "군자 도어락",
        "도어락 순위",
        "도어락 리셋방법",
        "도어락 가격 비교"
      ],
      "targetGdids": ["3703002852"],
      "places": [{"gdid": "3703002852", "name": "군자24시출장도어락설치열쇠고장현관문수리잠긴문열기"}],
      "warm": {
        "minutesMin": 4,
        "minutesMax": 9,
        "wanderRatio": 0.65,
        "stayMin": 12,
        "stayMax": 55,
        "images": false
      },
      "updatedAt": "2026-12-15T19:40:00+09:00"
    }
  ]
}
```

| 값 | 뜻 | 기본값 | 범위 |
|---|---|---|---|
| `id` | 고정 번호 | 자동 | |
| `name` | 그룹 이름. 겹칠 수 없다 | 없음 | 1~50자 |
| `keywords` | 검색어(동네·일반 섞어도 됨). 저장 시 빈 줄·중복 제거 | 없음 | 200개까지 |
| `places` | 목표 플레이스. `gdid`는 `smartplaceBusiness.id`, `name`은 상호 | 없음 | 200개까지 |
| `targetGdids` | `places`의 gdid. 예전 데이터는 gdid만 있어도 된다 | 없음 | 숫자 문자열 |
| `minutesMin`, `minutesMax` | 한 세션 길이(분). 사이에서 무작위 | **4, 9** | 1~60 |
| `wanderRatio` | 세션 중 둘러보기 비율(희망). **목표 gdid가 있으면** 헌트에 최소 ~2.5분·세션의 35%를 먼저 확보하고 나머지만 둘러보기. 목표 발견 후에는 진입 끝날 때까지 시계 연장 | 0.65 | 0.4~0.85 |
| `stayMin`, `stayMax` | 글·업체 하나에 머무는 초 | 12, 55 | 5~300 |
| `images` | 끄면 image/media/font/stylesheet 요청 abort(프록시 절약) | **끔** | |
| (내부) 프록시 | `mustProxyNaver`: HTML·ping·nlog/ntm/lcs/wcs·네이버 1st-party xhr/fetch. **캐시 안 함** | 항상 | |
| (내부) 직행/캐시 | 그 외 GET은 Node 직행. 공개 CDN(pstatic/gstatic/wtm)만 디스크 캐시. 직행 실패 시 script 등은 **abort**(프록시 금지) | 항상 | |
| (내부) abort | 광고·지도·에디터·쇼핑·페북/GTM·`help.pay.naver` | 항상 | |

- `exclude` / `sites` 필드는 **없다.**
- 파일은 임시 파일에 쓴 뒤 이름을 바꾼다. 깨진 파일은 빈 목록으로 덮지 않는다.
- 동시 실행 한도는 기본 1000. `.env`의 `MMA_MAX_BROWSERS`가 있으면 그 값을 쓴다. 대상이 한도를 넘으면 시작 거절.

### 키워드 구분 (구현 힌트)

키워드를 두 바구니으로 써도 되고, 한 목록에서 무작위로 뽑아도 된다.

| 종류 | 예 | 주로 쓰는 단계 |
|---|---|---|
| 지역+업종 | `일산 도어락`, `정발산동 도어락` | 네이버 검색, 목표 gdid 탐색 |
| 일반/정보 | `도어락 순위`, `도어락 리셋방법`, `도어락 가격` | 구글·네이버 둘러보기 |

### 프로필 지역 · 요약

- 프로필 `group` = 그룹 이름. 기기(desktop / android)에 따라 PC·모바일 루틴을 고른다.
- `mma.json` 요약 예:

```json
{
  "warm": {
    "seconds": 420,
    "visits": 11,
    "targetsHit": 1,
    "lastAt": 1797292800,
    "lastResult": "done"
  }
}
```

`lastResult`: `done` | `stopped` | `failed`. 목표를 못 찾았어도 시간은 쌓였으면 `done` + `targetsHit: 0`.

### 작업 기록 (세션 결과물)

매 세션마다 **무슨 일을 했는지**를 파일로 남긴다. 요약만 `mma.json`에 두고, 상세는 프로필 폴더 또는 `%AppData%\mma\warm-logs\`에 JSON 한 줄/파일로 저장한다.

```json
{
  "profile": "일산서구 안드로이드#3",
  "region": "일산서구",
  "device": "android",
  "ui": "mobile",
  "startedAt": "2026-12-15T19:36:18+09:00",
  "endedAt": "2026-12-15T19:49:15+09:00",
  "seconds": 777,
  "seed": 1847291,
  "lastResult": "done",
  "actions": [
    { "do": "search", "engine": "naver", "ui": "pc", "query": "일산 정발산동 도어락" },
    { "do": "search", "engine": "google", "query": "도어락 리셋방법" },
    { "do": "open", "kind": "blog", "url": "https://m.blog.naver.com/…" },
    { "do": "open", "kind": "cafe_or_community", "url": "…" },
    { "do": "search", "engine": "naver", "ui": "mobile", "query": "일산 도어락" },
    {
      "do": "place",
      "gdid": "2000096662",
      "target": true,
      "ui": "mobile",
      "entry": "https://m.place.naver.com/place/2000096662/home",
      "tabsPresent": ["home", "feed", "ticket", "review", "photo", "location", "around", "information"],
      "tabsVisited": ["home", "feed", "review", "photo", "information"],
      "tabsMissing": []
    }
  ],
  "targetsHit": ["2000096662"],
  "targetsMissed": []
}
```

| 필드 | 뜻 |
|---|---|
| `ui` | `pc` \| `mobile` — 그 행동이 PC/모바일 화면인지 |
| `actions[]` | 시간순 작업 목록 (검색·오픈·플레이스 등) |
| `tabsPresent` | 상세 진입 후 **화면에 있던** 탭 (업체마다 다름) |
| `tabsVisited` | 그중 실제로 열어 본 탭 |
| `tabsMissing` | 열어 보려다 없거나 실패한 탭(선택) |
| `target` | 목표 `gdid` 목록에 있는 업체인지 |

활동 로그에는 짧게: `쿠키 쌓기 끝: 7분, 방문 11, 목표 2000096662 (리뷰·사진·정보)`. 목표 발견 시 `목표 발견 · {gdid} · 일반 3위 · 3/24 · 광고 5건 · ~1p · 키워드` (순위는 **광고 제외**, 광고 카드면 `광고`). 페이지 안 네트워크 실패는 `네트워크 · …`. 상세는 `warm-logs`의 `rank`/`ad`/`adCount`.

## 4. 화면

```
┌ 그룹 ────────┬ 가져온 플레이스 ──────┬ 군자 사업자 ──────────┐
│ 군자 사업자  │ JSON 가져오기         │ 키워드                 │
│ 수원 사업자  │ 미배정 목록           │ 이 그룹 플레이스       │
│              │ [이 그룹에 넣기]      │ 쌓는 시간 [4]~[9]분    │
│ + 그룹       │ 끌어다 그룹에 놓기    │                        │
└──────────────┴───────────────────────┴────────────────────────┘
```

- 쿠키 쌓기 N개 = 해당 지역 프로필(한도 이내).
- 진행: `12/70 · 이 프로필 둘러보기 3분` / `목표 찾는 중` / `리뷰 보는 중`.

## 5. 쿠키봇 동작

### 프로필 하나 세션

1. Antibrow SDK로 켠다 (병무청 시작 방식).
2. 이번 길이 `T` = 4~9분 사이 무작위. 둘러보기 예산 ≈ `T × wanderRatio`, 단 목표가 있으면 헌트 최소 시간을 뺀 뒤. 헌트 직전·목표 발견 시 필요하면 `hardStop` 연장.
3. **둘러보기**가 끝날 때까지 §5-A.
4. 남은 시간 동안 **목표 탐색** §5-B.
5. 탭 정리, 기록 저장. 봇이 켠 프로필만 끈다.

### 5-A. 둘러보기 (구글 ↔ 네이버 ↔ 글) — PC·모바일

기록과 같은 **결**. 안드로이드 프로필은 모바일 URL·뷰포트를 쓴다.

사람 행동은 `bridge/humanize.js` (세션별 persona + `ghost-cursor-playwright`). 검색은 홈 → 체류 → 검색창 타이핑이 기본.

| 행동 | PC | 모바일 (예) |
|---|---|---|
| 네이버 검색 | `www.naver.com` `#query` | `m.naver.com` `#query` |
| 블로그 | `blog.naver.com` | `m.blog.naver.com` |
| 결과 클릭 | 비광고 블로그·카페·일반 글 | 동일 |
| 곁가지 | 디시·펨코·유튜브(직행) | 구글 결과에서 우선 |

한글 입력은 조합 흉내. 같은 URL 재방문 없음. 광고 클릭 없음. 매 행동은 `actions[]`에 남긴다.

### 5-B. 목표 gdid — PC·모바일, 탭은 “있는 것만”

1. 네이버 검색 (PC 통합검색 또는 `m.search` / 플레이스 목록).
2. 후보에서 `targetGdids` 매칭 → 클릭.
3. **진입 URL 예**
   - PC: `map.naver.com/p/entry/place/{gdid}` 또는 검색 결과 place 경로
   - 모바일: `m.naver` 검색 →「더보기」로 목록 → 같은 목록에서 스크롤·다음페이지로 gdid **일반** 카드만 찾아 클릭(광고·다른 업체·goto 금지). 이 gdid 목록 클릭만 PC 실제 마우스로, 한 번에 하나씩. 클릭 좌표는 페이지 CSS 위치를 실제 렌더 영역 크기에 맞춰 옮긴다. 진입 URL에 gdid 없으면 뒤로가기. 상세 팝업(나중에/30일) 닫고 탭 클릭.
   - PC: 검색 결과에서 동일하게 깊게 페이지네이션 후 목표만 클릭. gdid 목록 클릭은 위와 같이 OS 마우스.
4. 상세에서 **탭 목록을 DOM/링크로 수집**한다. 업체마다 다르다.

| 탭 후보 (이름) | PC path 예 | 모바일 path 예 |
|---|---|---|
| home | `/home` | `/place/{id}/home` |
| feed | `/feed` | `/feed` |
| review | `/review` | `/review/visitor` |
| photo | `/photo` | `/photo` |
| information | `/information` | `/information` |
| ticket | `/ticket` | `/ticket` |
| location | — | `/location` |
| around | — | `/around` |

5. `tabsPresent`에만 있는 탭 중 **2~5개**를 연다. 사진 탭이 있으면 홈 다음에 넣고, 나머지는 무작위. 각 탭에서 스크롤·체류. 남은 시간을 탭 수로 나눠 세션 제한을 넘기지 않는다. 연 탭은 활동 로그 `플레이스 둘러보기`에 남긴다.
6. **없는 탭은 스킵.** 미리 고정 목록을 강제 클릭하지 않는다. (어떤 gdid는 탭이 거의 없음.)
7. `actions`에 `place` 한 건으로 `tabsPresent` / `tabsVisited`를 기록한다.

```html
<!-- PC 검색 -->
<input id="query" name="query" class="search_input" type="search" …>
<div id="place-main-section-root"> … gdid … </div>

<!-- 모바일 플레이스 예 -->
<!-- https://m.place.naver.com/place/2000096662/home -->
<!-- …/feed …/review/visitor …/photo …/information … -->
```

### 행동 랜덤화

AI 없음. 프로필마다 버릇(타자·스크롤·읽는 속도)을 한 번 뽑아 유지하고, 세션마다 키워드·엔진·곁가지를 다시 뽑는다. 70개가 같은 시각에 같은 검색어로 몰리지 않게 시작을 어긋낸다.

시드 번호를 로그에 남겨 재현 가능하게 한다.

### 루틴 파일 (`%AppData%\mma\routines.json`)

큰 덩어리를 루틴으로 두고 weight로 섞는다.

| id (예) | 역할 | device | weight |
|---|---|---|---|
| `wander-google` | 구글 검색 → 글 읽기 | any | 3 |
| `wander-naver-pc` | 네이버 PC 검색 → 블로그/카페 | desktop | 3 |
| `wander-naver-m` | 네이버 모바일 검색 → m.blog 등 | android | 3 |
| `wander-aside` | 곁가지 | any | 1 |
| `hunt-place-pc` | PC 지도/플레이스 → 있는 탭만 | desktop | 후반 필수 |
| `hunt-place-m` | `m.place` → 있는 탭만 | android | 후반 필수 |

셀렉터·`device`는 루틴 JSON에 둔다. PC/모바일 화면이 바뀌면 파일만 고친다.

### 여러 프로필

- 한 번에 시작하는 개수가 동시 실행 한도(기본 1000)를 넘으면 시작하지 않고 에러.
- 한도 이하면 그 배치를 한꺼번에 수행.
- 하나 실패해도 나머지 계속.

### 문제가 생겼을 때

| 상황 | 처리 |
|---|---|
| 페이지 30초 타임아웃 | 다른 엔진 재시도 → bout 스킵. 연속 3회면 프록시 실패로 종료. `연결 실패`만 세고 활동 로그에 남긴다(앞 8회+25회마다). 헌트 진행·둘러보기 클릭 실패는 횟수에 넣지 않는다. 세션 끝 횟수도 에러가 아니라서 텔레그램으로 보내지 않는다. 헌트 `goto` 실패 시 대기 후 재시도, 5회면 헌트 중단 |
| 프록시 Check OK인데 브라우징 실패 | CheckProxy는 짧은 HTTP 프로브일 뿐. 동시 실행↑·죽은 IP면 구글/네이버 `ERR_TIMED_OUT` 다발 |
| 구글 고객센터(`support.google.com` 등) | 클릭·체류 금지. 랜딩/리다이렉트 시 bout 실패 처리. 실패 후 구글 즉시 재시도 없음(쉬고 네이버만) |
| 구글 쿠키 동의(`모두 수락/거부`) | URL은 google.com이라 junk로 안 잡힘 → `dismissGoogleConsent`으로 **모두 거부** 우선 클릭 후 진행 |
| 구글 고급검색(`advanced_search`) | junk — 클릭·체류 금지, 랜딩 시 이탈 |
| 네이버「현재 서비스 접속이 불가합니다」 | URL은 정상처럼 보여도 본문으로 감지(`pageLooksBlocked`) → 이탈·스킵 |
| 네이버 홈↔검색 왕복 | 금지. `search.naver.com` / `m.search` / `m.place` URL 직접. 결과에서 플레이스 링크 우선 |
| 쓴 프록시 | `proxies.txt`에서 해당 줄을 **맨 아래**로 이동 (위에서부터 다시 소진) |
| 프록시로 네이버조차 안 열림 | 시작 직후 probe 실패 → `프록시로 페이지를 열 수 없습니다` |
| 전체실행/쿠키쌓기 시작 | 저장된 `proxies.txt`로 대상 프로필 프록시 강제 재배정·체크(모달: 프록시 갈아엎는중). 죽은 프록시는 최대 5회 교체 시도 |
| Place 위치 권한 팝업 | `grantPermissions(geolocation)` + `setGeolocation`으로 자동 허용 (수동 클릭 불필요) |
| 모바일 플레이스 home | **무조건** 전화 탭 → 8~13초 → 길찾기. `nmap`/`launchApp`/`tel`은 클릭만 하고 앱 실행·이동 차단(Chromium "앱 열기" 팝업 방지). Playwright 클릭이 끝나지 않아도 페이지가 그 요소의 click을 받았으면 성공. 이어서 홈을 읽고 사진 등 있는 탭을 연다 |
| 휠이 끝나지 않음 | 2.5초 뒤 페이지 스크롤로 읽고 다음 탭으로 간다. 탭 클릭이 실패하면 링크를 직접 누른다 |
| 세션 중지 | `쿠키 쌓기 중지`. 네트워크 기록 횟수를 연결 실패로 적지 않는다. 기한 초과는 Go가 `context deadline exceeded`로 남긴다 |
| 캡차(검색) | 10분 쉬고 1회 재시도. 또 나오면 프로필 실패 |
| 캡차·로그인(글/상세) | 그 페이지만 이탈 |
| 목표 gdid를 시간 내 못 찾음 | `targetsMissed`에 남기고 정상 종료 가능 |
| 상세에 탭이 거의 없음 | home만 스크롤. `tabsVisited: ["home"]`로 기록 |
| 특정 탭 셀렉터 실패 | 실클릭 뒤에도 안 열리면 그 탭만 스킵, `tabsMissing`에 이름 기록 |
| 플레이스 블록 연속 실패 | 로그. PC/모바일 셀렉터 점검 알림 |
| 중지·창 닫힘 | `stopped`, 경과 시간 저장 |
| 병무청 종료 | 브라우저 닫음. 자동 이어하기 없음 |

로그 예: `쿠키 쌓기 끝: 7분, 방문 11, 목표 1`.

## 6. 코드 구성

| 파일 | 할 일 |
|---|---|
| `regions.go` | 그룹·키워드·플레이스·4~9분 설정 |
| `places.go` / `catalog.go` | 스마트플레이스 JSON을 창고에 가져오기 (중단·숨김 제외). 그룹 배정은 옮기기 |
| `warmup.go` | N개 대기열, 동시 실행, 진행, **작업 기록 JSON** 저장 |
| bridge + Antibrow SDK | 세션 기동, PC/모바일 루틴, Live View |
| `routines` / `human` | 구글·네이버(PC·m)·`m.place` 탭 탐지, 입력·스크롤 |
| frontend 프로필 화면 | 전체실행/쿠키쌓기(`WarmSheet`), 그룹 필터 |
| frontend 그룹 화면 | 그룹, 가져온 플레이스 목록, 옮기기·끌어놓기, 키워드, 세션 설정 |

```go
StartWarmup(regionID string, names []string) error // names 비면 그 그룹 전체. regionID 는 전체(`""`/`"*"`), 그룹 ID 하나, 또는 쉼표로 이은 여러 ID
StopWarmup()
```

## 7. 서버

그룹(이름·키워드·플레이스·워밍 설정)은 서버가 기준이다. 쿠키·프로필은 올리지 않는다. 플레이스 이름은 `regions.places`에 둔다.

## 8. 만드는 순서

1. 지역그룹 + `targetGdids` + 작업 기록 스키마
2. 둘러보기 (구글↔네이버 PC) + 결과 JSON
3. 모바일 둘러보기·`m.place` 목표 탐색 (탭 동적 탐지)
4. PC 지도 목표 탐색 + 탭 동적 탐지
5. N개 대기열 (70 전부) → 서버

## 9. 정할 것

| 질문 | 기본안 |
|---|---|
| 세션 길이 | **4~9분** |
| 엔진 | 구글~40%·네이버~60% 둘러보기(유튜브·디시·펨코 OK·직행), 목표는 네이버 플레이스(프록시) |
| 70개 | 한도(기본 1000) 초과면 거절. 나눠서 시작 |
| 제외 도메인 | **없음** |
| 매일 자동 | 안 함. 버튼 시작 |

## 10. 구현하면서 확인할 것

- 실기록처럼 한글 `#query` 조합 입력.
- 구글/네이버 광고·쇼핑 영역 제외.
- 블로그·카페 모바일/PC URL.
- PC `#place-main-section-root` / `map.naver.com` vs 모바일 `m.place.naver.com`.
- 업체마다 다른 탭 집합 — 없는 탭 클릭 금지, `tabsPresent` 기준.
- iframe·새 탭 전환.
- 목표 gdid가 1페이지에 없을 때 스크롤·키워드 변경.
- 작업 기록 JSON이 나중에 화면·서버에서 읽기 좋은지.
- 프록시 지역과 검색 지역 키워드 불일치 시 카드에 프록시 도시 표시.
