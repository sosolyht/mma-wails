# 병무청 (mma-wails)

Wails v2 + React(TypeScript) Windows 데스크톱 앱. Antibrow(anti-detect-browser)로 프로필을 제어한다.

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
- `credentials.go` — API 키 로드·저장
- `frontend/` — React + Vite (TS)
- `wails.json` — 앱 이름·빌드 설정
- `build/appicon.png` — 앱 아이콘 원본
- `build/windows/icon.ico` — Windows 아이콘
- `assets/logo.png` — 브랜딩 로고

## 환경 변수 / 자격 증명

`.env`(실행 파일 폴더 또는 작업 폴더) 또는 `%AppData%\mma\credentials.json`.

- `ANTIBROW_API_KEY`: Antibrow API 키. 바이너리에 넣지 않는다. `.env`가 있으면 AppData보다 우선.

## 배포

`.\release.ps1 1.0.1` (PowerShell 7, NSIS 필요: `winget install NSIS.NSIS`): 서버 버전보다 높은 x.y.z 만 받는다. 처음 설치용 설치 파일도 같이 올린다 → 새 PC는 `https://delivision.co.kr/mma/releases/mma-setup.exe` 를 받아 설치. `wails.json` 의 productVersion 을 바꾸고, `-ldflags "-X main.version=<버전>"` 로 `build/bin/mma-release.exe` 를 빌드해 mma-server(`~/mma-server/releases`)에 올린다. `wails.json` 변경은 따로 커밋.

PC의 병무청은 스플래시에서 `https://delivision.co.kr/mma/releases/latest.json` 을 읽고, 더 새 버전이면 exe 를 받아 sha256 확인 → 실행 중인 exe 를 `병무청.old.exe` 로 이름 바꾸고 새 exe 를 넣은 뒤 다시 켠다 (`update.go`, `app_update.go`). 버전이 없는 빌드(`wails dev`, 그냥 `wails build`)는 `dev` 라서 확인하지 않는다.

정적 CDN 캐시 시드: 워밍을 돌린 PC에서 `.\pack-asset-cache.ps1` → `asset-cache.tgz` 를 releases 에 올린다. 캐시가 거의 비어 있는 PC는 워밍 시작 때 이 시드를 받아 `%AppData%\mma\asset-cache` 를 채운다.
