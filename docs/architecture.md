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

- 켜져 있는 Octo Browser 프로필 목록을 3초마다 갱신해 표시 (`octo.go`)
- 중지·프록시 교체 등은 이후 스펙에 따라 추가

## 브랜딩

- 표시 이름: 나르
- 아이콘: 얼굴 중심 원형 투명 `.ico` (`build/windows/icon.ico`)
