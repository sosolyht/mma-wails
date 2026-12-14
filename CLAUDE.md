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

나르는 항상 관리자 권한으로 실행된다 (`build/windows/wails.exe.manifest`). `wails dev`는 관리자 터미널에서 실행한다.

## 프로젝트 구조

- `main.go` / `app.go` — Go 백엔드
- `frontend/` — React + Vite (TS)
- `wails.json` — 앱 이름·빌드 설정
- `build/appicon.png` — 앱 아이콘 원본
- `build/windows/icon.ico` — Windows 아이콘
- `assets/gnar-logo.png` — 브랜딩 로고

## 환경 변수

`.env`만 사용. 실행 파일 폴더, 없으면 작업 폴더에서 읽는다.

- `OCTO_API_TOKEN` (선택): 프로필 이름을 공개 API에서 가져온다. 없으면 Octo 창 제목을 쓴다.

## 배포

수동 `wails build`. CI/CD 미설정.
