package main

import "time"

// 자주 바꾸는 값은 여기서 고친다.
const (
	appName = "병무청"

	windowWidth     = 1240
	windowHeight    = 820
	windowMinWidth  = 1000
	windowMinHeight = 640

	logKeepLines = 3000    // 화면에 보여 줄 로그 줄 수
	logMaxBytes  = 5 << 20 // 로그 파일이 이 크기(5MB)를 넘으면 새 파일로 바꾼다
	maxMessage   = 2000    // 로그 한 줄의 최대 글자 수

	telegramTimeout = 15 * time.Second
	sameErrorEvery  = time.Minute // 같은 에러는 이 간격으로 한 번만 보낸다
)
