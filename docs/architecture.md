# 나르 아키텍처

## 개요

Wails v2 데스크톱 앱. Go가 네이티브 윈도우·시스템 API를 담당하고, React가 UI를 렌더링한다.

```
[Windows WebView2]
        ↑
   React (frontend/)
        ↕  bindings
   Go (main.go / app.go)
```

## 구성요소

| 영역 | 역할 |
|------|------|
| `main.go` | 윈도우 옵션, 에셋 임베드, 앱 기동 |
| `app.go` | Go ↔ frontend 바인딩 메서드 |
| `frontend/` | React UI |
| `build/` | 아이콘·플랫폼 번들 자산 |

## 현재 상태

- 켜져 있는 Octo Browser 프로필과 나르가 본 적 있는 꺼진 프로필을 3초마다 갱신해 표시 (`octo.go`, `store.go`)
- 행에 마우스를 올리면 CDP 스크린샷 미리보기, 시작·정지, 시작 방식(일반/headless) 설정 (`control.go`, `Preview.tsx`)
- 꺼진 프로필 전체 시작: 하나씩 켜고, Octo 호출 제한(429)이면 `Retry-After`만큼 기다렸다가 이어서 켠다. 중지 가능 (`startall.go`)
- 아래 로그 패널: 시작·정지 요청과 실패, 켜짐·꺼짐, 전체 시작 대기를 `%AppData%\gnar\activity.log`에 남긴다. 행을 누르면 그 브라우저 것만 표시 (`activity.go`, `Log.tsx`)
- 실행 때 Octo Browser·Node.js·Playwright 설치 확인, 빠진 것은 버튼으로 설치하고 로그 표시 (`setup.go`, `Setup.tsx`)
- 프록시 교체 등은 이후 스펙에 따라 추가

## 브랜딩

- 표시 이름: 나르
- 아이콘: 얼굴 중심 원형 투명 `.ico` (`build/windows/icon.ico`)
