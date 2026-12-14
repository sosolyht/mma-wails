# 미리보기·시작 방식 설계

상태: 승인됨 (2026-12-14, "토큰 없이")

## 목적

브라우저를 headless로 돌리면서도, 필요할 때 마우스를 올려 화면을 확인한다.

## 접근

| 방법 | 장점 | 단점 |
|---|---|---|
| A. 일반 모드로 켜고 창 숨기기 | 진짜 창을 띄움 | headless가 아님 |
| B. headless를 끄고 일반 모드로 재시작 | 단순 | 하던 작업이 끊김 |
| **C. 나르 안에서 화면 캡처 보기 (선택)** | 재시작 없음 | 실제 창이 아님 |

## 동작

- 행에 마우스를 올리면(또는 포커스) 미리보기 카드가 뜨고, 떠 있는 동안만 약 1초마다 화면을 갱신한다.
- 시작 방식(일반 / headless)을 고르면 저장되고, 나르의 시작 버튼에 적용된다.
- 나르는 시작할 때 `debug_port: true`를 보낸다. `debug_port` 없이 켜진 브라우저는 미리보기가 없다고 알린다.
- 프로필 목록은 토큰 없이, 나르가 켜진 것을 한 번이라도 본 프로필을 기억한다 (`%AppData%\gnar\state.json`: uuid, 이름, 시작 방식). 일회용 프로필은 기억하지 않는다.
- `debug_port`와 `ws_endpoint`는 화면과 로그에 내보내지 않는다.

## API

- 시작: `POST /api/profiles/start` `{uuid, headless, debug_port: true, timeout: 120}`
- 정지: `POST /api/profiles/stop` `{uuid}`
- 화면: `http://127.0.0.1:<debug_port>/json/list`의 첫 page에 CDP `Page.captureScreenshot`

## 범위 밖

미리보기에서 클릭·입력, 프로필 만들기·삭제, 꺼져 있는 프로필의 전체 목록(토큰 필요).
