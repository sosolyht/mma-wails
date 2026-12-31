package main

import (
	"bytes"
	"context"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"
)

//go:embed bridge/index.js bridge/paid.js bridge/files.js bridge/warm.js bridge/humanize.js bridge/hangul.js bridge/keywords.js bridge/suffixes.js bridge/net-diag.js bridge/window-tile.js bridge/os-click.js bridge/proxy-probe.js bridge/touch.js bridge/page-read.js bridge/persona.js bridge/open-url.js bridge/reveal.js bridge/place-browse.js bridge/package.json
var bridgeFS embed.FS

// winget이 없는 PC에서 winget을 설치하는 PowerShell 명령
const bootstrapWinget = `[Console]::OutputEncoding=[Text.Encoding]::UTF8; $ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; ` +
	`[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; ` +
	`Write-Output 'NuGet 공급자 설치'; Install-PackageProvider -Name NuGet -Force | Out-Null; ` +
	`Write-Output 'Microsoft.WinGet.Client 모듈 설치'; Install-Module -Name Microsoft.WinGet.Client -Repository PSGallery -Force; ` +
	`Write-Output 'winget 설치'; Repair-WinGetPackageManager -AllUsers; Write-Output 'winget 설치 완료'`

// Dependency는 실행에 필요한 프로그램이다.
type Dependency struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Installed bool   `json:"installed"`
	Version   string `json:"version"`
}

type setup struct {
	dir  string // %AppData%\mma. bridge 폴더와 setup.log가 들어간다
	busy sync.Mutex

	nodePath    func() string
	wingetPath  func() string
	run         func(ctx context.Context, log func(string), name string, args ...string) error
	writeBridge func(dir string) error
}

func newSetup(dir string) *setup {
	return &setup{
		dir: dir, nodePath: nodePath, wingetPath: wingetPath,
		run: runLogged, writeBridge: writeBridgeFiles,
	}
}

// check는 화면에 보이는 순서대로 설치 상태를 돌려준다.
func (s *setup) check(ctx context.Context) []Dependency {
	node := Dependency{ID: "node", Name: "Node.js"}
	if path := s.nodePath(); path != "" {
		out, err := hidden(exec.CommandContext(ctx, path, "--version")).Output()
		if err == nil {
			node.Version = strings.TrimPrefix(strings.TrimSpace(string(out)), "v")
		}
	}
	antibrow := Dependency{ID: "antibrow", Name: "Browser SDK", Version: antibrowVersion(s.dir)}

	all := []Dependency{node, antibrow}
	for i := range all {
		all[i].Installed = all[i].Version != ""
	}
	return all
}

// install은 하나를 설치하면서 출력을 화면(show)과 setup.log에 남긴다.
func (s *setup) install(ctx context.Context, id string, show func(string)) (err error) {
	if !s.busy.TryLock() {
		return errors.New("다른 설치가 진행 중입니다")
	}
	defer s.busy.Unlock()

	file, err := s.openLog()
	if err != nil {
		return err
	}
	defer file.Close()
	var mu sync.Mutex
	log := func(line string) {
		mu.Lock()
		defer mu.Unlock()
		writeLog(file, line)
		show(line)
	}

	log("설치 시작: " + id)
	defer func() {
		if err != nil {
			log("설치 실패: " + err.Error())
		} else {
			log("설치 끝: " + id)
		}
	}()

	switch id {
	case "node":
		winget := s.wingetPath()
		if winget == "" {
			log("winget이 없어 먼저 설치합니다")
			if err := s.run(ctx, log, "powershell.exe", "-NoProfile", "-NonInteractive", "-Command", bootstrapWinget); err != nil {
				return fmt.Errorf("winget 설치 실패: %w", err)
			}
			if winget = s.wingetPath(); winget == "" {
				return errors.New("winget을 설치했지만 찾을 수 없습니다. Windows를 다시 시작해 주세요")
			}
		}
		return s.run(ctx, log, winget, "install", "--id", "OpenJS.NodeJS.LTS", "-e",
			"--accept-package-agreements", "--accept-source-agreements", "--disable-interactivity")
	case "antibrow":
		node := s.nodePath()
		if node == "" {
			return errors.New("Node.js를 먼저 설치해 주세요")
		}
		dir := filepath.Join(s.dir, "bridge")
		if err := s.writeBridge(dir); err != nil {
			return err
		}
		name, args, err := npmInstallArgs(node, dir)
		if err != nil {
			return err
		}
		return s.run(ctx, log, name, args...)
	}
	return fmt.Errorf("unknown dependency %q", id)
}

// 이 빌드 package.json 기준. 디스크에 옛 package.json만 있어도 빠진 모듈을 잡는다.
func requiredBridgeDeps() []string {
	data, err := bridgeFS.ReadFile("bridge/package.json")
	if err != nil {
		return nil
	}
	var pkg struct {
		Dependencies map[string]string `json:"dependencies"`
	}
	if json.Unmarshal(data, &pkg) != nil {
		return nil
	}
	out := make([]string, 0, len(pkg.Dependencies))
	for name := range pkg.Dependencies {
		out = append(out, name)
	}
	return out
}

func bridgeDepsOK(bridgeDir string) bool {
	deps := requiredBridgeDeps()
	if len(deps) == 0 {
		return false
	}
	for _, name := range deps {
		if _, err := os.Stat(filepath.Join(bridgeDir, "node_modules", name, "package.json")); err != nil {
			return false
		}
	}
	return true
}

func npmInstallArgs(node, dir string) (name string, args []string, err error) {
	nodeDir := filepath.Dir(node)
	cli := filepath.Join(nodeDir, "node_modules", "npm", "bin", "npm-cli.js")
	install := []string{"install", "--prefix", dir, "--no-fund", "--no-audit"}
	if _, err := os.Stat(cli); err == nil {
		return node, append([]string{cli}, install...), nil
	}
	npmCmd := filepath.Join(nodeDir, "npm.cmd")
	if _, err := os.Stat(npmCmd); err == nil {
		return npmCmd, install, nil
	}
	if p, err := exec.LookPath("npm.cmd"); err == nil {
		return p, install, nil
	}
	if p, err := exec.LookPath("npm"); err == nil {
		return p, install, nil
	}
	return "", nil, errors.New("npm을 찾을 수 없습니다. Node.js를 다시 설치해 주세요")
}

func writeBridgeFiles(dir string) error {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	return fs.WalkDir(bridgeFS, "bridge", func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		data, err := bridgeFS.ReadFile(path)
		if err != nil {
			return err
		}
		rel, err := filepath.Rel("bridge", path)
		if err != nil {
			return err
		}
		return os.WriteFile(filepath.Join(dir, rel), data, 0o600)
	})
}

func (s *setup) openLog() (*os.File, error) {
	if err := os.MkdirAll(s.dir, 0o700); err != nil {
		return nil, err
	}
	return os.OpenFile(filepath.Join(s.dir, "setup.log"), os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
}

func writeLog(w io.Writer, line string) {
	fmt.Fprintf(w, "%s %s\n", time.Now().Format("2006-01-02 15:04:05"), line)
}

// 화면(React)에서 난 오류를 setup.log에 남긴다.
func (s *setup) logError(message string) {
	file, err := s.openLog()
	if err != nil {
		return
	}
	defer file.Close()
	writeLog(file, "화면 오류: "+message[:min(len(message), 4000)])
}

// lineWriter는 프로그램 출력을 한 줄씩 나눈다. 진행률 표시는 \r로 끝난다.
type lineWriter struct {
	emit func(string)
	rest []byte
}

func (w *lineWriter) Write(b []byte) (int, error) {
	w.rest = append(w.rest, b...)
	for {
		i := bytes.IndexAny(w.rest, "\r\n")
		if i < 0 {
			return len(b), nil
		}
		w.send(w.rest[:i])
		w.rest = w.rest[i+1:]
	}
}

func (w *lineWriter) flush() {
	w.send(w.rest)
	w.rest = nil
}

func (w *lineWriter) send(line []byte) {
	if strings.Trim(string(line), " -\\|/") != "" {
		w.emit(strings.TrimRight(string(line), " "))
	}
}

func hidden(cmd *exec.Cmd) *exec.Cmd {
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x08000000} // CREATE_NO_WINDOW
	return cmd
}

func runLogged(ctx context.Context, log func(string), name string, args ...string) error {
	log("> " + filepath.Base(name) + " " + strings.Join(args, " "))
	cmd := hidden(exec.CommandContext(ctx, name, args...))
	cmd.Env = append(os.Environ(), "PSModulePath=")
	if filepath.IsAbs(name) {
		cmd.Env = append(cmd.Env, "PATH="+filepath.Dir(name)+";"+os.Getenv("PATH"))
	}
	w := &lineWriter{emit: log}
	cmd.Stdout, cmd.Stderr = w, w
	err := cmd.Run()
	w.flush()
	return err
}

// 설치 직후에는 PATH에 아직 없어서 기본 설치 폴더도 확인한다.
func nodePath() string {
	if path, err := exec.LookPath("node"); err == nil {
		return path
	}
	path := filepath.Join(os.Getenv("ProgramFiles"), "nodejs", "node.exe")
	if _, err := os.Stat(path); err == nil {
		return path
	}
	return ""
}

// nodePath와 같은 이유로 기본 설치 폴더도 확인한다.
func wingetPath() string {
	if path, err := exec.LookPath("winget"); err == nil {
		return path
	}
	path := filepath.Join(os.Getenv("LOCALAPPDATA"), "Microsoft", "WindowsApps", "winget.exe")
	if _, err := os.Lstat(path); err == nil {
		return path
	}
	return ""
}
