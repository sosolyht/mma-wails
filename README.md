# 병무청

Wails v2 + React(TypeScript) Windows 앱.

## 실행

```powershell
wails dev
```

## 빌드

```powershell
wails build
```

산출물: `build/bin/병무청.exe`


## 어디를 고치면 되나

| 바꾸고 싶은 것 | 파일 |
|------|------|
| 창 크기, 로그 보관 크기, 텔레그램 알림 간격 | `config.go` |
| 목록 새로고침 간격, 동시에 확인할 프록시 수 | `frontend/src/config.ts` |
| 왼쪽 메뉴 이름·순서 | `frontend/src/Menu.tsx` |
| 프로필 카드 모양 | `frontend/src/Card.tsx` |
| 프로필 화면 버튼·문구 | `frontend/src/App.tsx` |
| 만들기·수정 폼 | `frontend/src/ProfileForm.tsx` |
| 설정 화면 | `frontend/src/Settings.tsx` |
| 색, 글자 크기, 간격 | `frontend/src/style.css`, `frontend/src/App.css` |
| 프로필 기능 (Go) | `app_profiles.go` |
| 프록시 목록·배정 (Go) | `app_proxies.go` |
| 텔레그램 메시지 내용 | `telegram.go` |

`wails dev`로 켜 두면 화면 코드는 저장하는 즉시 반영된다.
