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
| `antibrow.go` | Node 브리지 클라이언트 (목록·생성·삭제·시작·정지·라이브뷰) |
| `bridge/` | 상주 Node 헬퍼 (`anti-detect-browser` SDK) |
| `credentials.go` | API 키 (.env 우선, 없으면 AppData) |
| `setup.go` | Node.js · Browser SDK 설치 |
| `frontend/` | React UI |
| `build/` | 아이콘·플랫폼 번들 자산 |

## 현재 상태

- 프로필 목록·생성·삭제는 모두 SDK가 한다. 목록은 3초마다 SDK에서 다시 읽는다. 나르는 시작 방식만 저장한다 (`antibrow.go`, `bridge/`, `store.go`)
  - 생성: `getProfileDir` + `loadOrGeneratePersona` (폴더와 지문을 바로 만든다)
  - 삭제: 꺼진 프로필만. 폴더를 지우고, 클라우드 프로필이면 `deleteProfile`도 호출
- 이름 변경: 꺼진 프로필만. SDK 프로필 기록(`profile.json`)의 이름을 바꾸고, 클라우드 프로필이면 `updateProfile`도 호출
- 프록시: 목록은 `%AppData%\gnar\proxies.txt` (`proxy.go`). 프로필별 배정은 SDK 프로필 기록의 `proxy` (`{kind:'url'}`, Antibrow 데스크톱 앱과 같은 자리)에 두고, 시작할 때 `launch({proxy})`로 넘긴다. 자동 배정은 프록시 없는 프로필에 가장 적게 쓰인 것을 준다. 화면에는 주소:포트만 보낸다
- 일시정지: SDK에 없어서 각 탭에 CDP `Debugger.pause`. 스크립트·타이머가 멈추고 창은 열려 있다. `계속`으로 `Debugger.resume`
- 시작은 SDK `launch({liveView, restoreTabs:false})`
- 창 두 개 문제의 근본 원인: 나르는 관리자 권한으로 돈다. 관리자 권한으로 시작된 Chromium은 일반 권한으로 자신을 다시 띄우고(`--do-not-de-elevate`) 처음 프로세스는 끝난다. SDK는 이를 엔진이 죽은 것으로 보고 다시 띄우고, 이미 열린 브라우저가 그 실행을 받아 창을 하나 더 연다. 그래서 브리지(와 브라우저)는 Windows 탐색기를 부모로 해서 일반 사용자 권한으로 띄운다 (`elevation_windows.go`)
- 나르를 닫을 때 브리지에 `stopAll`을 보내 띄운 브라우저를 먼저 닫는다. Windows에서는 부모를 죽여도 브라우저가 남기 때문
- 이미 열린 프로필을 또 띄우는 경우: 이미 열린 프로필을 또 띄우면 Windows Chromium은 새 프로세스를 열린 브라우저에 넘기고, 그 브라우저가 창을 하나 더 연다. SDK의 "이미 열림" 검사는 Linux용 `SingletonLock`만 봐서 Windows에서는 막지 못한다. 그래서 브리지가 직접 막는다
  - `user-data/lockfile`이 잠겨 있으면(EBUSY) 시작을 거절한다 (Antibrow 앱이나 예전에 띄운 창이 열고 있음)
  - 같은 프로필의 시작이 진행 중이면 두 번째 시작은 새로 띄우지 않고 그 결과를 기다린다
  - 첫 시작은 엔진을 내려받느라 오래 걸리므로 나르가 15분까지 기다린다. 전에는 130초에 실패로 표시했지만 브리지는 계속 띄우고 있어, 다시 누르면 두 번 열렸다
  - 지난 탭 복원은 끈다. 한 번 창 두 개로 닫힌 프로필이 계속 두 개로 열리지 않게 유료 요금제면 SDK 라이브뷰 페이지 주소(`viewUrl`)가 생겨 행의 `라이브뷰` 버튼으로 연다
- 행에 마우스를 올리면 나르 안에서 실시간 화면: SDK가 연결한 CDP로 `Page.startScreencast`, 프레임을 `frame:<이름>` 이벤트로 보낸다 (`Preview.tsx`)
- 시작·정지, 시작 방식(일반/headless) 설정
- 꺼진 프로필 전체 시작: 하나씩 켜고, 동시 실행 한도면 기다렸다가 이어서 켠다. 중지 가능 (`startall.go`)
- 아래 로그 패널: 시작·정지 요청과 실패, 켜짐·꺼짐 (`activity.go`, `Log.tsx`)
- 실행 때 Node.js·Browser SDK 설치 확인, API 키 입력(AppData), 로그 표시 (`setup.go`, `Setup.tsx`)
- 자격 증명은 바이너리에 넣지 않는다. 이후 서버 로그인 시 `loadAPIKey`를 토큰 조회로 교체 예정

## 브랜딩

- 표시 이름: 나르
- 아이콘: 얼굴 중심 원형 투명 `.ico` (`build/windows/icon.ico`)
