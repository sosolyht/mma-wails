package main

import (
	"embed"
	"os"

	"github.com/wailsapp/wails/v2"
	"github.com/wailsapp/wails/v2/pkg/options"
	"github.com/wailsapp/wails/v2/pkg/options/assetserver"
	"github.com/wailsapp/wails/v2/pkg/options/windows"
)

//go:embed all:frontend/dist
var assets embed.FS

func main() {
	// 이미 켜져 있으면 그 창을 앞으로 가져오고 끝난다 (업데이트로 다시 켤 때는 잠시 기다린다)
	if !singleInstance(os.Args) {
		return
	}
	// wails dev 의 개발 서버(2.17.2~)는 앱 창의 주소 wails.localhost 를 거절해 화면이 빈다. 배포 빌드에는 개발 서버가 없다.
	if os.Getenv("WAILS_DEV_ALLOWED_HOSTS") == "" {
		_ = os.Setenv("WAILS_DEV_ALLOWED_HOSTS", "wails.localhost")
	}
	app := NewApp()

	state := options.Normal
	if startMinimized(os.Args) {
		state = options.Minimised // 로그온 자동 실행: 스플래시·업데이트는 그대로 돈다
	}

	err := wails.Run(&options.App{
		Title:            appName,
		Width:            windowWidth,
		Height:           windowHeight,
		MinWidth:         windowMinWidth,
		MinHeight:        windowMinHeight,
		WindowStartState: state,
		AssetServer: &assetserver.Options{
			Assets: assets,
		},
		BackgroundColour: &options.RGBA{R: 255, G: 255, B: 255, A: 255},
		Windows:          &windows.Options{Theme: windows.Light, WindowClassName: windowClass},
		OnStartup:        app.startup,
		OnBeforeClose:    app.beforeClose,
		OnShutdown:       app.shutdown,
		Bind: []interface{}{
			app,
		},
	})

	if err != nil {
		println("Error:", err.Error())
	}
}
