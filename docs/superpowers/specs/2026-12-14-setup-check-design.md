# 첫 실행 설치 확인 설계

상태: 승인됨 (2026-12-14, "Node.js로")

## 목적

나르를 켰을 때 Octo Browser, Node.js, Playwright가 없으면 그 자리에서 설치하고, 과정을 로그로 본다.

## 접근

| 방법 | 장점 | 단점 |
|---|---|---|
| **winget + npm + 공식 설치 파일 (선택)** | 공식 배포 경로, 최신 버전 | 인터넷 필요 |
| 설치 파일을 나르에 동봉 | 오프라인 설치 | 용량이 크고 금방 낡음 |
| 안내 링크만 표시 | 단순 | 자동 설치가 아님 |

Python 대신 Node.js를 쓴다 (Octo 블로그 예제가 Node.js 기준).

## 동작

- 실행할 때마다 확인하고, 빠진 것이 있을 때만 설치 화면을 띄운다. 건너뛸 수 없고, 모두 설치되면 목록으로 넘어간다.
- "전체 설치" 버튼을 누르면 빠진 것을 Node.js → Playwright → Octo 순으로 설치하고, 실패하면 멈춘다.
- 나르는 관리자 권한으로 실행한다(매니페스트 `requireAdministrator`).
- `winget`이 없으면 Node.js 설치 전에 `Microsoft.WinGet.Client`의 `Repair-WinGetPackageManager`로 먼저 설치한다.
- 설치 출력은 화면에 실시간으로 보이고 `%AppData%\gnar\setup.log`에 남는다. 화면에서 난 오류도 같은 파일에 남는다.

| 항목 | 확인 | 설치 |
|---|---|---|
| Node.js | PATH 또는 `%ProgramFiles%\nodejs` | `winget install --id OpenJS.NodeJS.LTS` |
| Playwright | `%AppData%\gnar\playwright\node_modules\playwright` | `npm install playwright --prefix` (의존 패키지 포함) |
| Octo Browser | 설치 목록(레지스트리) | 공식 `Octo_Browser_latest_win.exe` 다운로드 → 서명 확인 → 실행 |

- Octo 설치 파일은 서명이 유효하고 게시자가 `BLACKBIRD SECURE BROWSING LTD`일 때만 실행한다.
- Chromium은 받지 않는다. Playwright는 켜져 있는 Octo 브라우저에 `connectOverCDP`로 붙는다.
