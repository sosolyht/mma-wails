# 병무청 (mma-wails)

Wails v2 + React(TypeScript) Windows 데스크톱 앱. Antibrow(`anti-detect-browser`)로 프로필을 제어한다.

## 환경

- Go 1.26+
- Node.js 18+
- Wails CLI v2.17+ (`go install github.com/wailsapp/wails/v2/cmd/wails@latest`)
- Windows (WebView2)

## 실행

```powershell
# PATH에 %USERPROFILE%\go\bin 포함 필요
wails doctor
wails dev
```

프로덕션 빌드:

```powershell
wails build
```

산출물: `build/bin/병무청.exe`

병무청은 항상 관리자 권한으로 실행된다 (`build/windows/wails.exe.manifest`). `wails dev`는 관리자 터미널에서 실행한다.

## 프로젝트 구조

- `main.go` / `app.go` — Go 백엔드
- `antibrow.go` / `bridge/` — Antibrow Node 브리지
- `tether.go` / `tether_proxy.go` — ADB USB 테더링. 설정에서 프록시(기본)/테더링. 폰마다 로컬 프록시. 삼성은 `svc usb setFunctions rndis`로 켜고, 폰 usb0 대역으로 PC 어댑터를 맞춘다
- `ldplayer.go` / `ldnaver.go` / `ldprofiles.go` — 테더링에서 LDPlayer 프로필을 돌린다. 설정 작업 방식은 Antibrow만 / LD만 / 섞어서(기본). LD 프로필은 `%AppData%\mma\ld-profiles.json`에 두고 만들 때 `MMA-LD-<이름>` 인스턴스를 만든다. LD는 실폰 RNDIS에 브릿지하고 크롬으로 쿠키를 쌓는다
- `credentials.go` — API 키 로드·저장
- `frontend/` — React + Vite (TS)
- `wails.json` — 앱 이름·빌드 설정
- `build/appicon.png` — 앱 아이콘 원본
- `build/windows/icon.ico` — Windows 아이콘
- `assets/logo.png` — 브랜딩 로고

## 환경 변수 / 자격 증명

`.env`(실행 파일 폴더 또는 작업 폴더) 또는 `%AppData%\mma\credentials.json`.

- `ANTIBROW_API_KEY`: Antibrow API 키. 바이너리에 넣지 않는다. `.env`가 있으면 서버 사본·AppData보다 우선. 예전 `.env`의 `ANTIDETECT_API_KEY`는 다른 키가 없을 때만 읽는다.
- `SMARTPROXY_API_KEY`: 스마트프록시(smartproxy.kr) 앱 키(`sk-…`). 프록시를 받는 PC의 IP가 업체 허용 목록에 있어야 한다. 워밍은 사이클마다 새로 받아 `proxies.txt`를 갈아 끼운다.
- `MMA_API_KEY`: mma-server 공용 키. 서버가 `MMA_OPEN_REGISTER=true` 이면 **필요 없다**(없으면 키 없이 등록). 서버가 키를 요구하면 `.env`(exe 옆 또는 작업 폴더)에 넣는다. `MMA_SERVER`(선택)로 서버 주소를 바꾼다.
- 안티브라우저 키·프록시(스마트프록시, 서버 비밀 이름은 `lightning` 그대로) 키·랜덤 키워드는 **서버에 저장**된다 (설정 화면에서 바꾸면 모든 PC에 적용). PC는 하트비트의 `configRev` 가 바뀌면 `/bootstrap` 으로 받아 `%AppData%\mma\config.json`(사본)과 `keywords.json`(Node 브리지용)에 저장하고, 서버 값이 `.env`·`credentials.json` 보다 먼저 쓰인다. 서버가 비어 있으면 이 PC의 키와 기본 키워드(`bridge/keywords.js`)를 한 번 올린다 (`cloudconfig.go`).
- 그룹(키워드·플레이스 이름·gdid·워밍 설정)도 **서버가 기준**이다 (`regionsync.go`). `%AppData%\mma\regions.json` 은 마지막으로 받은 사본(그룹별 `version`, 전체 `rev`). 저장·삭제는 서버에 먼저 하고(버전 검사, 다른 PC가 먼저 바꿨으면 409 → 최신으로 불러오고 알림), 서버에 닿지 않으면 저장하지 않는다. 하트비트의 `regionsRev` 가 달라지면 다시 받고(`regions:changed` 이벤트로 화면 갱신), 처음 한 번은 서버에 없는 이 PC의 그룹(`version` 0)을 올린다. 개발 빌드(`dev`)는 서버 없이 로컬만 쓴다. 서버 DB에 `regions.places` 열이 있어야 플레이스 이름이 여러 PC에 남는다 (`mma-server` `db/migrate/003_region_places.sql`).
- 플레이스 창고는 `%AppData%\mma\places.json` 이고 서버 `places` 가 기준이다 (`placesync.go`). 스마트플레이스 JSON은 창고에만 넣고, 그룹 배정은 그룹의 `places` 다. 하트비트의 `placesRev` 가 달라지면 다시 받는다(`places:changed`). 서버 DB에 `places_rev` 가 있어야 한다 (`mma-server` `db/migrate/004_places_rev.sql`).
- 서버 알림용 `%AppData%\mma\telegram.json` 의 `chatId` 가 없는 PC는 직접 `getUpdates` 를 불러 서버 봇과 409 로 부딪힌다 → 서버 봇과 다른 봇을 쓰거나 `chatId` 를 저장해 둔다.

## 배포

`.\release.ps1 1.0.1` (PowerShell 7, NSIS 필요: `winget install NSIS.NSIS`): 서버 버전보다 높은 x.y.z 만 받는다. 처음 설치용 설치 파일도 같이 올린다 → 새 PC는 `https://delivision.co.kr/mma/releases/mma-setup.exe` 를 받아 설치. `wails.json` 의 productVersion 을 바꾸고, `-ldflags "-X main.version=<버전>"` 로 `build/bin/mma-release.exe` 를 빌드해 mma-server(`~/mma-server/releases`)에 올린다. `wails.json` 변경은 따로 커밋.

PC의 병무청은 스플래시에서 `https://delivision.co.kr/mma/releases/latest.json` 을 읽고, 더 새 버전이면 exe 를 받아 sha256 확인 → 실행 중인 exe 를 `병무청.old.exe` 로 이름 바꾸고 새 exe 를 넣은 뒤 다시 켠다 (`update.go`, `app_update.go`). 버전이 없는 빌드(`wails dev`, 그냥 `wails build`)는 `dev` 라서 확인하지 않는다.

정적 CDN 캐시 시드: 워밍을 돌린 PC에서 `.\pack-asset-cache.ps1` → `asset-cache.tgz` 를 releases 에 올린다. 캐시가 거의 비어 있는 PC는 워밍 시작 때 이 시드를 받아 `%AppData%\mma\asset-cache` 를 채운다.

## 반복 사이클·원격 제어·자동 실행 (1.1.0~)

- 반복: 워밍 화면의 '반복' (횟수·휴식 분). 상태는 `%AppData%\mma\schedule.json`, 서버가 보낸 명령 처리 기록은 `%AppData%\mma\server.json` (최근 100개, 명령 결과 포함). 앱이 꺼졌다 켜져도 `schedule.json` 으로 이어간다 (`repeat.go`, `schedule.go`, `commands.go`).
- 서버 연결: 30초마다 하트비트(상태·지역 목록·명령 결과 `acks`)를 보내고 명령(start·stop·finish_cycle·update)을 받는다. 서버 쪽은 텔레그램 봇 (`mma-server` 의 `internal/bot`). 시작의 `regionId` 는 전체면 빈 값, 그룹 하나면 그 ID, 여러 그룹이면 ID를 쉼표로 잇는다.
- 업데이트: 30초마다 `latest.json` 확인, 사이클 중이면 기다렸다가 휴식 때 설치 (`autoupdate.go`). 시작할 때는 업데이트를 먼저 확인한 뒤 이어간다. 재시작은 `--relaunch` 로 새 프로세스가 기존 프로세스가 끝나길 최대 30초 기다린다.
- 자동 실행: 작업 스케줄러 `MmaApp` (로그인 시, `--minimized`, 최고 권한, 72시간 제한·배터리 제한 없음). 앱이 직접 만들고(설정 → 'Windows 시작 시 자동 실행'), 설치 프로그램은 삭제만 한다. 경로가 바뀌면 앱이 시작할 때 고친다. 개발 빌드(`dev`)에서는 건드리지 않는다.
- 한 PC에 한 번만 실행된다 (이름 있는 뮤텍스). 두 번째 실행은 첫 창을 앞으로 가져오고 끝난다.
