# 병무청 아키텍처

## 개요

Wails v2 데스크톱 앱. Go가 네이티브 윈도우·시스템 API를 담당하고, React가 UI를 렌더링한다.

```
[Windows WebView2]
        ↑
   React (frontend/)
        ↕  bindings
   Go (main.go / app.go)
        ↕  stdio JSON
   Node bridge (anti-detect-browser)
        ↕
   Antibrow engine
```

## 구성요소

| 영역 | 역할 |
|------|------|
| `main.go` | 윈도우 옵션, 에셋 임베드, 앱 기동 |
| `app.go` | Go ↔ frontend 바인딩 메서드 |
| `antibrow.go` | Node 브리지 클라이언트 (목록·생성·수정·복제·내보내기·가져오기·프록시 확인·시작·정지) |
| `paid.go` / `bridge/paid.js` | 유료 기능: 요금제, Antibrow 프록시 |
| `bridge/files.js` | 프로필 폴더의 기록(`profile.json`, `mma.json`) 읽고 쓰기 |
| `profile_form.go` | 만들기·수정 폼 검사 (프록시 주소 해석) |
| `bridge/` | 상주 Node 헬퍼 (`anti-detect-browser` SDK) |
| `credentials.go` | API 키 (`ANTIBROW_API_KEY`는 .env 우선, 없으면 서버 사본·AppData. 예전 `ANTIDETECT_API_KEY`는 다른 키가 없을 때만) |
| `tether.go` / `tether_proxy.go` / `app_tether.go` | ADB USB 테더링, 폰마다 로컬 HTTP 프록시, 연결 방식. 테더링 어댑터를 찾을 때마다 메트릭을 9000으로 올려 PC 기본 인터넷이 폰 회선으로 넘어가지 않게 한다 |
| `setup.go` | Node.js · Browser SDK(`npm`·ghost-cursor 포함) 설치. embed `package.json` 의존성 전부 있는지 검사 |
| `regions.go` | 그룹 `%AppData%\mma\regions.json` (플레이스 이름·gdid 포함) |
| `catalog.go` / `places.go` | 플레이스 창고 `%AppData%\mma\places.json`. 스마트플레이스 JSON은 창고에만 넣고, 그룹은 옮기기로 배정 |
| `warmup.go` | 쿠키봇 대기열·동시 실행·`warm-logs/` |
| `bridge/humanize.js` | 세션 persona + PC는 ghost-cursor 클릭/타이핑/스크롤/검색. 안드로이드는 ghost-cursor를 만들지 않고 CDP 터치만 쓴다. 탭 좌표가 멈출 때까지 기다리고, 그 지점의 요소가 대상일 때만 누르며, 대상의 `click`이 들어와야 성공. 클릭이 끝났거나 페이지가 바뀌면 남은 재시도 탭을 멈춘다. 마우스 클릭으로 넘어가지 않는다. 검색은 이전 검색어를 끝까지 지우고, 입력한 검색어로 통합검색 결과에 도착했을 때만 성공이다. 한글은 `bridge/hangul.js`로 자모 조합과 Process 키(229)를 보낸다. 다른 탭이면 홈에서 다시 검색한다. 클릭 확인은 요소 속성을 남기지 않는다 (`setup.go` embed에 포함) |
| `bridge/hangul.js` | 한글 음절을 초성·중성·종성 조합 단계로 나누고, CDP `Input.imeSetComposition`과 Process 키로 입력한 뒤 같은 글자로 확정한다 |
| `bridge/os-click.js` | 데스크톱 gdid 목록만 OS 마우스. 경로 이동·80~180ms. 전역 직렬화. CSS 좌표는 `Chrome_RenderWidgetHostHWND` 화면 영역에 맞춰 배율을 적용한다 |
| `bridge/touch.js` | 안드로이드 CDP 터치 탭·스와이프. 탭은 누른 채 거의 안 움직이거나 1~3픽셀을 한두 번 옮긴 뒤 뗀다. 거리·방향·횟수·누른 시간은 탭마다 다르다. 스와이프는 가속·감속과 좌우 흔들림을 두고, 좌표는 화면 안에 둔다. 가로 스와이프와 두 손가락 확대·축소도 같은 터치로 보낸다. 성공 여부는 `humanize`가 대상 `click`으로 판정 |
| `bridge/place-browse.js` | 모바일 상세에서 지도는 밀거나 두 손가락으로 확대·축소하고, 사진은 보이는 장을 열어 옆으로 넘긴 뒤 닫으며, 정보는 소개를 펼친 뒤 짧게 밀어 읽는다. 전화·길찾기·예약은 누르지 않는다 |
| `bridge/page-read.js` | 목록·상세 판정을 격리 월드에서 읽는다 |
| `bridge/persona.js` | 세션마다 상황 22가지와 연령대·기분·탐색 성향·타자 실력·손잡이·시간대를 섞어 속도·체류·스크롤·검색어·탭 선택·새로고침·앞뒤 이동 빈도를 정한다 |
| `bridge/open-url.js` | 창 포커스를 건드리지 않고 CDP `Page.navigate`로 홈 주소를 연다 |
| `bridge/reveal.js` | 클릭 전에 휠·스와이프로 요소를 화면 안으로 올린다. 모바일 플레이스 목록은 `#_list_scroll_container` 안에서 민다. 목록이 화면 아래까지 먼저 그려져 있으면 카드가 보일 때까지 계속 민다 |
| `bridge/warm.js` | 둘러보기 → 목표 gdid 시나리오 (`humanize` 호출). 목표 탐색은 광고를 뺀 일반 업체를 100곳까지 목록을 내려가며 찾는다. 목록 끝에 닿고 새 업체가 없으면 그 검색을 멈추고, 시간이 남아 있으면 다른 검색어로 다시 찾는다. 방문이 끝나면 그대로 두거나 뒤로가기를 여러 번 눌러 나간다. 작업 중에 새 탭이 열리면 그 탭을 닫고 원래 탭으로 돌아간다. 목록 스크롤 거리는 짧은 구간과 긴 구간을 섞는다 |
| `bridge/suffixes.js` | 그룹 검색어 접미어. 탐색 때 원래 검색어와, 접미어를 띄우거나 붙인 검색어를 섞어 쓴다 |
| `frontend/` | React UI |
| `build/` | 아이콘·플랫폼 번들 자산. 설치 위치는 `C:\Program Files\병무청\병무청.exe`, 바탕화면 바로가기는 설치한 사용자 `Desktop`에 만든다 |

## 화면

- 왼쪽 메뉴: 프로필, 그룹(`Regions.tsx`), 프록시(`Proxies.tsx`), 사용량(`Traffic.tsx`), 로그(`Log.tsx`), 설정(`Settings.tsx`). 설정 **연결 방식**은 프록시(기본) / 테더링. 설정 **검색 접미어**는 그룹 검색어 뒤에 붙이는 말이고 서버에 저장된다. 테더링이면 연결된 폰·IP·상태를 보여 준다. 사용량은 `warm-logs`의 세션별 proxy 바이트·유형·상위 URL을 보여 준다(`TrafficLogs`, 초기화=`ClearTrafficLogs`). 워밍은 브라우저가 요청을 그대로 보낸다. 광고·이미지·지도도 막거나 캐시로 바꿔 주지 않는다. 로고의 점은 Antibrow 연결 상태, 아래에는 요금제. 프록시 화면은 Lightning 목록만 다룬다(Antibrow 프록시 탭 없음).
- **작업대는 프로필**: 메인 CTA가 `전체 봇 시작`/`봇 시작`(`WarmSheet.tsx`). 카드 ▶는 팝오버로 **브라우저 열기** / **봇 시작**. 실행 중 모달은 **숨기기** 가능 — 우하단 독. UI 표기는 Antibrow→Browser, Lightning→프록시. 설정에 프록시 잔여 GB(`ProxyBandwidth`). 그룹 화면은 세 칸이다. 왼쪽 그룹, 가운데 가져온 플레이스(JSON·직접 입력·찾기), 오른쪽 고른 그룹의 키워드·소속 플레이스·세션 설정. JSON은 창고에만 들어가고, 버튼이나 끌어다 놓기로 그룹에 옮긴다. 한 플레이스는 그룹 하나에만 들어간다. JSON의 `smartplaceBusiness.id`가 gdid이고, `placeStatusCode`가 APPROVED가 아니거나 검수가 SUSPEND·숨김이면 건너뛴다. 창고는 서버 `places`와 맞추고, 하트비트 `placesRev`가 바뀌면 다시 받는다(`places:changed`). 프로필/그룹/프록시/설정 비주얼은 Superdesign 초안 톤(둥근 카드 리스트·시트·레일 chosen 상태).
- 프로필 화면은 3단이다. 카드 목록(`App.tsx`), 만들기·수정 폼(`ProfileForm.tsx`), 프로필 정보. 만들기 기기는 Windows 데스크톱 / 안드로이드 폰. 카드 아이콘으로 기기를 구분한다.
- 프로필 폼의 **그룹**은 SDK `group`과 같다. 그룹 화면 이름과 맞으면 쿠키 쌓기 대상이 된다. 태그는 화면에 없고, 이미 있던 값은 수정해도 그대로 저장한다.
- 저장하지 않은 내용이 있을 때 다른 프로필을 누르면 먼저 묻는다. 메뉴를 옮겨도 쓰던 내용은 남는다.
- 로그(`Log.tsx`)는 메뉴 **로그** 탭 전체 화면. 전체/선택 프로필·에러만 필터, 헤더에 CPU·RAM. 최근 `LOG_PANEL`줄(메모리는 `LOG_LINES`). 시간·등급(정보/성공/주의/오류)·프로필·단계·내용 열(줄바꿈 허용). `logFormat.ts`가 메시지를 단계와 내용으로 나누고 등급을 정한다. 주의는 화면에서만 구분하고 텔레그램으로 보내지 않으며, 에러만 필터에 함께 나온다. 탭을 열 때마다 최신 줄로 내려간다. 글꼴은 D2Coding(npm `d2coding`, OFL). 숨긴 봇 진행 독(`warm-dock`)은 좌하단(레일 옆).
- 입력칸에는 예시 글자(placeholder)를 넣지 않는다. 설명이 필요하면 라벨이나 칸 아래에 쓴다.

## 프로필 설정이 저장되는 곳

- 지문: SDK의 `persona.json`. 만들 때 정한다. 워밍이 6회 끝나면 다시 만든다 (`docs/session-reuse.md`). 만들기 폼은 `draft`로 미리 만든 지문을 보여 주고, 만들기를 누르면 그 지문을 그대로 저장한다.
- 그룹·태그·프록시: SDK의 `profile.json` (`group`, `tags`, `proxy`). Antibrow 앱과 같은 자리다.
- 병무청만 쓰는 값: 프로필 폴더의 `mma.json`. 메모, 캔버스 노이즈, 언어 따라가기, 마지막 프록시 확인 결과(`geo`), 쿠키봇 요약(`warm`)이 들어간다. 시작할 때 `launch()` 옵션으로 넘긴다.
- 프록시 확인은 SDK `probeProxyExit`로 실제로 프록시를 거쳐 접속해 본다. 결과는 확인한 프록시의 host:port와 함께 저장한다. 프록시가 바뀌면 지난 결과는 보이지 않는다.
- 내보내기(`.fpprofile`)에는 지문, 쿠키, 로그인 정보, 프록시 주소, `mma.json` 설정이 함께 들어간다.
- 탭 다시 열기는 넣지 않았다. SDK `launch()`가 `saveTabs`를 넘기지 않아서, 병무청에서 연 탭은 저장되지 않는다.

## 유료 기능

- 요금제: `getAccount`로 읽는다. 이메일은 화면에 보내지 않는다. SDK는 라이선스를 하루까지 임시 폴더에 두므로, 요금제와 다르면 그 파일을 지워 바로 반영한다.
- 실제 기기 지문: `fetchRealDevice`로 받은 기기를 `generatePersona`에 넘긴다. `mma.json`의 `real`로 표시하고, 복제하면 다른 실제 기기를 받는다. 안드로이드는 항상 실제 기기다.
- Antibrow 프록시: 브리지에서는 `managed://<id>`, 화면과 폼에서는 `antibrow:<id>`. 시작할 때 `launch({proxyId})`로 넘긴다. 확인할 때는 표를 받아 쓰고 바로 돌려준다. 교체하면 쓰던 프로필도 새 프록시로 옮긴다. 쓰는 프로필이 있으면 반납할 수 없다. 내보내기 파일에는 넣지 않는다.
- 클라우드 동기화는 쓰지 않는다. SDK 기본값은 유료 요금제에서 이름이 같은 클라우드 프로필로 이 PC의 데이터를 덮어쓰고, 닫을 때 올린다. 그래서 `launch`에 항상 폴더(`userDataDir`)와 `sync: false`를 준다.
- 테스트: `bridge/paid.test.mjs`. 가짜 서버와 임시 홈 폴더를 쓴다. 실행 방법은 파일 첫머리에 있다.

## 현재 상태

- Antibrow 프로필 목록·생성·삭제는 SDK가 한다. 목록은 3초마다 다시 읽는다. 병무청은 시작 방식·연결 방식을 `state.json`에 저장한다 (`antibrow.go`, `bridge/`, `store.go`)
  - 생성: `getProfileDir` + `loadOrGeneratePersona` (폴더와 지문을 바로 만든다)
  - 삭제: 꺼진 프로필만. 폴더를 지우고, 클라우드 프로필이면 `deleteProfile`도 호출
- 빠른 생성 (`quick.go`, `QuickCreate.tsx`): 윈도우·안드로이드를 각각 20개까지 하나씩 만든다. 이름은 `윈도우 복제#1`, `안드로이드 복제#1`처럼 종류마다 비어 있는 첫 번호. Antibrow 지문은 실제 기기에서 무작위로 받는다
  - 프록시 자동 배정은 어떤 프로필도 쓰지 않는 것만 넣는다(켜져 있는 프로필은 지금 쓰는 것과 다음 시작에 쓸 것 모두). 모자라면 겹쳐 넣지 않고 만들지 않는다
  - 중간에 실패하거나 중지하면 만든 것은 남는다
- 이름 변경: 꺼진 프로필만. SDK 프로필 기록(`profile.json`)의 이름을 바꾸고, 클라우드 프로필이면 `updateProfile`도 호출
- 테더링: 설정이 테더링이면 USB ADB 폰마다 USB 테더링을 켜고, 폰 어댑터에 묶인 `127.0.0.1` 로컬 프록시를 프로필에 붙인다. 삼성 등은 `cmd connectivity start-tethering`이 없어서 `svc usb setFunctions rndis`로 켠다. USB 모드가 바뀌면 ADB가 잠깐 끊기므로 다시 붙을 때까지 기다리고, 폰 `usb0` 주소와 같은 대역의 PC 어댑터를 짝짓는다. 끄기는 `svc usb setFunctions`(인자 없음)다. 프로필 하나에 폰 하나, 동시 실행은 준비된 폰 수. 세션이 끝나면 그 폰만 비행기 모드로 공인 IP를 바꾸고, 이전과 달라질 때까지 최대 8회 다시 한다. 원래 프로필 프록시는 `%AppData%\mma\tether-orig.json`에 적어 두고 프록시 모드로 돌아가면 되돌린다. 카드에는 `테더링 · IP` 또는 `테더링 · 대기`. 모드는 이 PC `state.json`에만 둔다. 테더링 세션은 브라우저 요청을 전부 그 로컬 프록시(폰 데이터)로 보낸다. 준비에 실패하면 폰별 상태(`테더링 실패`·`네트워크 없음`·`인터넷 없음`)를 같이 남긴다. ADB의 `emulator-`·`127.0.0.1:` 는 에뮬레이터로 보고 테더링하지 않는다. 준비된 실폰은 전부 Antibrow 프로필에 붙인다. 세션이 끝나면 그 폰 IP를 바꾼다.
- 프록시: 목록은 `%AppData%\mma\proxies.txt` (`proxy.go`). 프로필별 배정은 SDK 프로필 기록의 `proxy` (`{kind:'url'}`, Antibrow 데스크톱 앱과 같은 자리)에 두고, 시작할 때 `launch({proxy})`로 넘긴다. 자동 배정은 프록시 없는 프로필에 가장 적게 쓰인 것을 준다. 화면에는 주소:포트만 보낸다. 전체삭제는 목록을 비우고 저장한다
- 일시정지: SDK에 없어서 각 탭에 CDP `Debugger.pause`. 스크립트·타이머가 멈추고 창은 열려 있다. `계속`으로 `Debugger.resume`
- 시작은 SDK `launch({restoreTabs:false})`. SDK의 라이브뷰(Antibrow 웹페이지)는 켜지 않는다. **헤드(창 보임) 모드**면 `bridge/window-tile.js`: **창 크기(지문)는 유지**하고 위치만 선반(테트리스) 패킹. 작업 영역에 안 들어가는 창은 최소화 없이 뒤 캐스케이드. CDP `setWindowBounds`는 left/top만. headless·창 없으면 스킵. 창 열림/닫힘 때 재배치.
- 창 두 개 문제의 근본 원인: 병무청은 관리자 권한으로 돈다. 관리자 권한으로 시작된 Chromium은 일반 권한으로 자신을 다시 띄우고(`--do-not-de-elevate`) 처음 프로세스는 끝난다. SDK는 이를 엔진이 죽은 것으로 보고 다시 띄우고, 이미 열린 브라우저가 그 실행을 받아 창을 하나 더 연다. 그래서 브리지(와 브라우저)는 Windows 탐색기를 부모로 해서 일반 사용자 권한으로 띄운다 (`elevation_windows.go`)
- 병무청을 닫을 때 브리지에 `stopAll`을 보내 띄운 브라우저를 먼저 닫는다. Windows에서는 부모를 죽여도 브라우저가 남기 때문
- 이미 열린 프로필을 또 띄우는 경우: 이미 열린 프로필을 또 띄우면 Windows Chromium은 새 프로세스를 열린 브라우저에 넘기고, 그 브라우저가 창을 하나 더 연다. SDK의 "이미 열림" 검사는 Linux용 `SingletonLock`만 봐서 Windows에서는 막지 못한다. 그래서 브리지가 직접 막는다
  - `user-data/lockfile`이 잠겨 있으면(EBUSY) 시작을 거절한다 (Antibrow 앱이나 예전에 띄운 창이 열고 있음)
  - 같은 프로필의 시작이 진행 중이면 두 번째 시작은 새로 띄우지 않고 그 결과를 기다린다
  - 첫 시작은 엔진을 내려받느라 오래 걸리므로 병무청이 15분까지 기다린다. 전에는 130초에 실패로 표시했지만 브리지는 계속 띄우고 있어, 다시 누르면 두 번 열렸다
  - 지난 탭 복원은 끈다. 한 번 창 두 개로 닫힌 프로필이 계속 두 개로 열리지 않게 한다
- 시작·정지, 시작 방식(일반/headless) 설정
- 꺼진 프로필 전체 시작: 하나씩 켜고, 동시 실행 한도면 기다렸다가 이어서 켠다. 중지 가능 (`startall.go`)
- 로그 (`activity.go`, `Log.tsx`): 요청, 켜짐·꺼짐, 모든 실패를 로그 탭과 `%AppData%\mma\activity.log`(한 줄에 JSON 하나)에 남긴다. 워밍 로그는 `단계 · 내용` 형식. 네트워크는 이동 실패와 문서 응답 4xx/5xx만 `연결 ·`로 남긴다. 프록시 배정 중의 확인은 결과를 한 번만 남긴다. 목표 gdid 발견 시 목록 누적 순위·추정 페이지(`rank`/`page`/`listed`)를 로그·warm-logs에 남김(스크롤·다음페이지 병합).
  - 실패는 `error: true`로 표시한다. 화면의 "에러만"이 이 값을 보고, 텔레그램으로도 보낸다 (`telegram.go`, `%AppData%\mma\telegram.json`의 token·chatId). 토큰이 거부되면 `텔레그램 봇 토큰이 거부되었습니다`만 남긴다. 프록시 확인 실패와 `프록시로 페이지를 열 수 없습니다`는 한 줄씩 보내지 않고, 사이클에서 한 번 `프록시를 쓸 수 없습니다`로 로그만 남긴다. 화면 모달은 띄우지 않는다. 연결 확인이 전부 실패하면 브라우저를 켜지 않는다
  - 5MB가 넘으면 `activity-날짜-시각.log`로 옮겨 두고 새로 쓴다. 지우지 않는다
  - 프록시 비밀번호, API 키, 브라우저 접속 주소는 `clean`에서 가린다
  - 프로필을 켤 때마다 프록시를 확인해 안 되면 "프록시 연결 실패"를 남긴다 (Antibrow 프록시는 확인한 적 없을 때만)
- 실행 때 Node.js·Browser SDK 설치 확인(embed `package.json`의 ghost-cursor 등 전부), 빠지면 Setup에서 자동 `npm install`, API 키 입력(AppData) (`setup.go`, `Setup.tsx`). 시작 시 `refreshBridge`로 스크립트·package.json을 맞춘 뒤 검사한다. Go는 빌드 PC에만 필요(사용자 PC 불필요).
- 자격 증명은 바이너리에 넣지 않는다. 이후 서버 로그인 시 `loadAPIKey`를 토큰 조회로 교체 예정
- 쿠키봇 (`regions.go`, `warmup.go`, `bridge/warm.js`, `WarmSheet.tsx`, `Regions.tsx`): **WIP.** 실행은 프로필 화면(`WarmSheet`). 그룹 화면은 설정만. **전체실행**(`StartWarmup("*")`)은 대상 프로필을 한 배치로 돌린다. 원격 시작의 `regionId` 는 비우면 전체, 그룹 ID 하나면 그 그룹, 쉼표로 이으면 그 그룹들만 돈다. 반복은 같은 값을 `schedule.json` 에 남겨 다시 켜도 이어간다. 한 번에 돌리는 수는 기본 1000이고, `.env`의 `MMA_MAX_BROWSERS`가 있으면 그 값을 쓴다. 대상이 한도를 넘으면 `동시실행 한도가 N개입니다`로 거절(모달 동시실행 입력 없음). 시작 직전 `proxies.txt`에서 대상 프로필 프록시를 **중복 없이** 재배정·확인(`phase: proxy`). 쓴 주소는 목록 **맨 아래**로 내려 다음엔 위를 먼저 씀. Check 지연 8초 초과는 버림. 확인이 전부 실패하면 사이클을 시작하지 않고 로그·텔레그램으로 알린다. 세션: 둘러보기(~65%) → 목표 gdid → stop. `done`·`skipped`마다 `warm.uses`를 올리고, 6회째가 끝난 뒤에만 쿠키·스토리지 삭제와 `generatePersona`. 브라우저가 열려 있으면 초기화를 미룬다. 프록시 모드는 `done` 뒤 스마트프록시 새 주소를 붙이고(`resetWarmProxy`), 테더링 모드는 결과와 관계없이 폰 IP를 교체한다. 세션 재사용: `docs/session-reuse.md`. 중지는 ctx cancel + 실행 중 프로필 `stop` + Node `AbortSignal`. `warm` RPC가 기한 초과·취소·실패로 끝나면 Go가 그 프로필을 `stop`한다. 페이지 조회가 멈춰 응답이 없어도 브라우저를 닫고, 끊긴 조회가 풀리면 세션 정리가 이어진다. 둘러보기: 랜덤 키워드 검색 → 스크롤(짧은 휠·가끔 위로·멈춤) → 결과 클릭(구글 10%·네이버 90%, 유튜브 제외). 구글 쿠키 동의 창은 `dismissGoogleConsent`(거부 우선). 네이버「서비스 접속 불가」등은 `pageLooksBlocked`로 본문 감지 후 스킵. 목표 gdid는 그룹 키워드. 접미어가 있으면 원래 검색어와 `일산도어락 수리`·`일산도어락수리`처럼 붙인 검색어를 같이 쓴다. 광고를 뺀 일반 업체는 100곳까지 찾고, 목록이 먼저 끝나면 다른 검색어로 다시 찾는다. 타자·멈춤·스크롤은 `persona.js`가 세션마다 정하고, 세션 안에서도 속도가 조금씩 흔들린다. 체류는 설정 범위 안에서 상황에 맞는 구간을 쓰고, 목표가 있으면 급한 상황일수록 둘러보기를 줄인다. 둘러보기 검색어는 키워드 목록 중 상황에 맞는 것을 주로 고른다. 성격에 따라 가끔 새로고침하거나 뒤로 갔다가 앞으로 오고, 뒤로 간 뒤 다시 앞으로 가거나 다른 검색어로 다시 찾는다. 상세 홈에서도 새로고침·앞뒤 이동을 하며, 그 업체로 돌아오지 못하면 탭 둘러보기를 멈춘다. Place 진입 전 `geolocation` 권한 자동 허용. 좌표는 프록시 geo(`mma.json`) 근처로 흩뿌리고, 없으면 setGeolocation을 건너뛴다. 모바일 home은 전화와 길찾기를 누르지 않는다. 홈 주소는 창을 앞으로 가져오지 않고 브라우저 안에서 연다. 이미 그 홈에 있으면 다시 열지 않는다. 검색은 검색창에만 입력한다. 검색 결과 화면에 있으면 그 화면의 검색창을 쓰고, 모바일 네이버 홈은 가짜 검색창을 먼저 누른다. 실패하면 홈에서 한 번 더 시도한다. 목록·상세 판정은 격리 월드에서 읽는다. 클릭 전에는 `scrollIntoView` 대신 휠·스와이프로 요소를 화면 안에 올린다. 탐색이 DOM에서 목표를 찾아도 카드가 화면 밖이면, 목록을 밀어 카드가 보인 뒤 누른다. 목록 클릭 제한은 30초다. 실패하면 `화면 밖`·`가려짐`·`링크 위치 없음`·`탭 후 이동 없음`을 로그에 남긴다. 검색창은 Backspace로 비운다. 한글은 자모 조합과 Process 키로 넣는다. 안드로이드 탭은 누른 채 거의 안 움직이거나 1~3픽셀을 한두 번 옮긴 뒤 떼고, 스와이프는 가속·감속과 좌우 흔들림이 있는 터치 이동이다. 스크롤 거리는 짧은 밀기와 긴 밀기를 섞고, 손가락 시작 위치도 매번 같지 않다. 상세 방문이 끝나면 플레이스에 머문 채 끄거나, 뒤로가기를 2~5번 눌러 나간다. 워밍은 `page.route`로 요청을 가로채지 않는다. 광고(`ader.naver`·`nad-a*`·`is_ad`·카드「광고」표기)는 클릭 안 함. 목표 플레이스는 검색→더보기→목록에서 스크롤·lazyload·페이지네이션으로 gdid **일반**만 클릭(다른 업체·광고·goto 금지). 데스크톱 gdid 목록 클릭만 Windows 실제 마우스(`bridge/os-click.js`)로 한다. 커서가 하나라 전 세션이 한 번에 하나씩, 현재 위치에서 경로를 타고 옮긴 뒤 80~180ms 누른다. 안드로이드는 OS 마우스를 쓰지 않고 CDP `Input.dispatchTouchEvent`로 탭한다. 탭 전에 박스가 멈출 때까지 기다리고, `elementFromPoint`가 대상(또는 그 자식)일 때만 누르며, 대상 `click`이 들어와야 성공으로 본다. 빗나가면 터치로 다시 누른다. 헤드리스·창을 앞으로 못 가져오면 기존 클릭으로 돌아간다. m.place 목록은 처음에 지도 화면이라 `#_list_scroll_container` 한가운데 스와이프가 지도를 건드린다. `목록보기`가 보이면 눌러 목록을 연 뒤, 안드로이드는 목록 아래쪽에서 터치 스와이프, 데스크톱은 wheel로 내린다. 스와이프 뒤에도 목록이 안 내려가면 같은 스와이프를 한 번 더 한다. 목록 진입은 검색 후 보이는 `a.MW2VZ`「펼쳐서 더보기」→ 필터 없는 list 링크 **실클릭**(`openMobilePlaceList`). 펼침 클릭은 `href="#"`이라 같은 페이지에서 GraphQL로 목록만 늘어난다. 클릭은 `noWaitAfter`·12초 상한으로 하고, 성공은 클릭 반환값이 아니라 화면으로 본다. 펼침이 안 되면 대상을 다시 잡아 한 번 더 누른다. 펼침은 `a.MW2VZ`가 사라지고 필터 없는 `a._rbL3`가 보이면 성공, 목록은 필터 없는 `rest/list` URL이면 성공. 0×0 숨은 `a.kwd_more_btn`·「영업중」등 필터 칩(`filterOpentime` 등)은 건너뜀. 헌트 로그에 펼침/목록 후보·선택 박스·URL을 남김. 목록·둘러보기 진입에 `goto` 폴백 없음. `waitPlaceListReady`는 Apollo 하이드레이션으로 「조건에 맞는 업체가 없습니다」가 잠깐 뜨는 플래시를 1.5초 유지될 때만 진짜 empty로 본다. 작업 중 새 탭이 열리면 닫고 원래 탭으로 돌아간다. 둘러보기 결과도 페이지 안 링크 **실클릭**(`openHref`, 실패 시 스킵). 클릭 대상은 격리 월드에서 찾는다. 클릭 성공은 Playwright 반환값만이 아니라, 상한 안에 그 요소의 페이지 `click`이 들어왔는지로도 본다. 클릭 확인은 요소에 속성을 남기지 않는다. 페이지가 응답하지 않으면 제한 시간 안에 뒤로 가고, 탭 조회도 6초 안에 끊는다. 휠/터치가 2.5초 안에 안 끝나면 같은 제스처를 한 번 더 한다. 상세 탭은 상황별로 선호하는 순서와 개수로 열고, 탭 클릭이 실패하면 같은 방식으로 재시도한다. 모바일 홈과 지도는 지도를 밀거나 두 손가락으로 확대·축소하고, 사진은 보이는 장을 열어 옆으로 넘기며, 정보는 소개를 펼친 뒤 짧게 밀어 읽는다. 둘러본 탭은 `플레이스 둘러보기`로 남긴다. 중지 로그는 네트워크 기록 횟수를 연결 실패로 적지 않는다. 연결 실패 횟수는 `연결 실패`로 시작하는 기록만 세고, 헌트 진행 로그는 넣지 않는다. 세션이 끝나도 그 횟수는 에러로 남기지 않아 텔레그램으로 가지 않는다. `gotoSafe`는 `nav-interrupted` 재시도. 쇼핑·`nid.naver` 클릭 금지. `advancePlaceList`는 페이지네이션만. 같은 gdid 광고+일반이면 일반 제목만. 헌트 로그에 `목록 클릭 진입`/`via:click|goto`·등수·`targetStatus`. 랜딩이 `/photo`·`/review`면 실패로 뒤로가기. `nid.naver.com/nidlogin` 랜딩은 즉시 뒤로가기. `goto` 타임아웃·프록시 끊김은 엔진 전환/스킵 후 연속 실패 시 종료. 워밍 중 연결 실패는 브리지 `note` 이벤트로 활동 로그에 남김. 세션 종료 시 CDP로 `traffic.proxyBytes`·`byType`·`top` URL을 재고 `warm-logs/` JSON에 넣음. 상세 `warm-logs/`, UX: `docs/cookie-bot-ux.md`, 루틴: `docs/cookie-bot.md`
- 프록시 공급 (`smartproxy.go`, `app_proxies.go`): 스마트프록시에서 한국 IP를 받아 `proxies.txt`에 넣는다. 서버 비밀 이름은 예전 호환으로 `lightning`. 받은 주소 하나는 60분 동안 같은 IP다. 워밍 사이클마다 목록을 새로 받아 다시 배정하고, `done` 뒤 `resetWarmProxy`가 새 주소 1개를 프로필에 붙인다.

## 워밍 결과와 통계

- `bridge/warm.js`는 상세 경로·문서 로딩·화면에 표시된 제목과 업체 정보를 모두 확인한다. 모바일 업체명 `h1`은 `main` 밖 헤더에 있어도 보이는지만 본다. `tel:` 링크가 보이면 전화번호로 확인한다. 모바일은 복구 이후에도 동일한 상세 화면과 홈 탭을 재확인한다. 실패·시간 초과·미확인 시 `placeSkip`에 단계와 이유, `counted_as_visit: false`를 기록하고 대상 처리를 종료한다. 이때 `lastResult`는 `skipped`이며 해당 업체는 `targetsHit`에 추가하지 않는다. 이 검사는 스마트플레이스 집계를 보증하지 않는다.
- 워밍 중 네트워크 실패는 `bridge/net-diag.js`가 `requestfailed`·HTTP 4xx/5xx를 활동 로그에 남긴다. 요청을 abort하거나 캐시로 채워 주지 않는다.
- 프로필 설정과 `warm:progress`의 `actionCount`는 검색·실패·건너뛰기를 포함한 동작 수다. 이전 `visits` 값은 다음 결과 저장 때 제거한다. 기존 활동 로그는 소급 변경하지 않는다.
- 위치 (`bridge/proxy-probe.js`, `bridge/index.js`, `bridge/warm.js`): SDK 프록시 확인에는 좌표가 없어 `checkProfile`이 출구 IP로 `coordsOf`를 불러 `lat`/`lon`을 저장한다. 워밍은 실행 직후의 확인을 기다려 좌표를 지정하고, 좌표가 있을 때만 위치 권한을 준다. 모바일 목록은 최대 12초 기다린 뒤에만 빈 목록으로 판정한다.
- `warmup.go`는 `targetsHit`를 집계 미확인인 목표 진입 수로 표시한다. `WarmSheet`의 `완료`는 실행 종료를 뜻하며 완료 상태의 툴팁과 활동 로그에 같은 요약을 표시한다. 네이버 측 유입 수는 조회하지 않으므로 0이나 성공으로 추정하지 않는다.
- `writeWarmLog`는 `place` 동작 사본에 `warmup_visit.go`의 로컬 판정을 기록한다. `EvaluateVisitAttempt`는 문서 상태와 오류를 `normal`, `blocked`, `timeout`, `redirect`, `failed`로 분류하며 `normal`만 `counted_as_visit=true`다. 기존 로그 형식에서는 시간 초과를 `failed`로 쓰고 `document_status`·`document_error`를 보존한다. 문서 정보가 없으면 `unknown`이며 방문으로 세지 않는다.
- 비핵심 리소스의 `resource_blocked`·`resource_block_reason`은 문서 판정과 독립적이다. `ApplyExternalObservation`은 `ObservedStatus`(`external_aggregation`)만 변경한다. 상세 로그 저장 실패는 완료 메시지에 표시한다.

## 브랜딩

- 표시 이름: 병무청
- 아이콘: 얼굴 중심 원형 투명 `.ico` (`build/windows/icon.ico`)
