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

수동 `wails build`. CI/CD 미설정.
