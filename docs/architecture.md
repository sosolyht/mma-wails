# 나르 아키텍처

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
| `antibrow.go` | Node 브리지 클라이언트 (목록·시작·정지·스크린샷) |
| `bridge/` | 상주 Node 헬퍼 (`anti-detect-browser` SDK) |
| `credentials.go` | API 키 (.env 우선, 없으면 AppData) |
| `setup.go` | Node.js · Browser SDK 설치 |
| `frontend/` | React UI |
| `build/` | 아이콘·플랫폼 번들 자산 |

## 현재 상태

- Antibrow 로컬 프로필과 나르가 기억한 프로필을 3초마다 갱신해 표시 (`antibrow.go`, `store.go`)
- 행에 마우스를 올리면 브리지 CDP 스크린샷 미리보기, 시작·정지, 시작 방식(일반/headless) 설정
- 꺼진 프로필 전체 시작: 하나씩 켜고, 동시 실행 한도면 기다렸다가 이어서 켠다. 중지 가능 (`startall.go`)
- 아래 로그 패널: 시작·정지 요청과 실패, 켜짐·꺼짐 (`activity.go`, `Log.tsx`)
- 실행 때 Node.js·Browser SDK 설치 확인, API 키 입력(AppData), 로그 표시 (`setup.go`, `Setup.tsx`)
- 자격 증명은 바이너리에 넣지 않는다. 이후 서버 로그인 시 `loadAPIKey`를 토큰 조회로 교체 예정

## 브랜딩

- 표시 이름: 나르
- 아이콘: 얼굴 중심 원형 투명 `.ico` (`build/windows/icon.ico`)
