# 나르 (gnar)

Wails v2 + React(TypeScript) Windows 데스크톱 앱.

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

산출물: `build/bin/나르.exe`

## 프로젝트 구조

- `main.go` / `app.go` — Go 백엔드
- `frontend/` — React + Vite (TS)
- `wails.json` — 앱 이름·빌드 설정
- `build/appicon.png` — 앱 아이콘 원본
- `build/windows/icon.ico` — Windows 아이콘
- `assets/gnar-logo.png` — 브랜딩 로고

## 환경 변수

현재 `.env` 없음. 기능 추가 시 `.env`만 사용.

## 배포

수동 `wails build`. CI/CD 미설정.
