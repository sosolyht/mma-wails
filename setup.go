package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"

	"golang.org/x/sys/windows/registry"
)

const (
	octoInstallerURL = "https://binaries.octobrowser.net/releases/installer/Octo_Browser_latest_win.exe"
	octoSigner       = "CN=BLACKBIRD SECURE BROWSING LTD, O=BLACKBIRD SECURE BROWSING LTD"
)

// bootstrapWinget installs winget with Microsoft's own PowerShell module.
const bootstrapWinget = `[Console]::OutputEncoding=[Text.Encoding]::UTF8; $ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; ` +
	`[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; ` +
	`Write-Output 'NuGet 공급자 설치'; Install-PackageProvider -Name NuGet -Force | Out-Null; ` +
	`Write-Output 'Microsoft.WinGet.Client 모듈 설치'; Install-Module -Name Microsoft.WinGet.Client -Repository PSGallery -Force; ` +
	`Write-Output 'winget 설치'; Repair-WinGetPackageManager -AllUsers; Write-Output 'winget 설치 완료'`

// Dependency is a program 나르 needs on this computer.
type Dependency struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	Installed bool   `json:"installed"`
	Version   string `json:"version"`
}

type setup struct {
	dir          string // where Playwright and the log live
	installerURL string
	busy         sync.Mutex

	// replaced in tests
	octoVersion func() string
	nodePath    func() string
	wingetPath  func() string
	run         func(ctx context.Context, log func(string), name string, args ...string) error
	signer      func(ctx context.Context, path string) (string, error)
	launch      func(ctx context.Context, log func(string), path string) error
}

func newSetup(dir string) *setup {
	return &setup{
		dir: dir, installerURL: octoInstallerURL,
		octoVersion: octoVersion, nodePath: nodePath, wingetPath: wingetPath,
		run: runLogged, signer: signer, launch: launchInstaller,
	}
}

// check reports each dependency, in the order the UI lists them.
func (s *setup) check(ctx context.Context) []Dependency {
	octo := Dependency{ID: "octo", Name: "Octo Browser", Version: s.octoVersion()}
	node := Dependency{ID: "node", Name: "Node.js"}
	if path := s.nodePath(); path != "" {
		out, err := hidden(exec.CommandContext(ctx, path, "--version")).Output()
		if err == nil {
			node.Version = strings.TrimPrefix(strings.TrimSpace(string(out)), "v")
		}
	}
	playwright := Dependency{ID: "playwright", Name: "Playwright"}
	var pkg struct {
		Version string `json:"version"`
	}
	data, err := os.ReadFile(filepath.Join(s.dir, "playwright", "node_modules", "playwright", "package.json"))
	if err == nil && json.Unmarshal(data, &pkg) == nil {
		playwright.Version = pkg.Version
	}

	all := []Dependency{octo, node, playwright}
	for i := range all {
		all[i].Installed = all[i].Version != ""
	}
	return all
}

// install installs one dependency, sending every output line to show and setup.log.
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
	case "playwright":
		node := s.nodePath()
		if node == "" {
			return errors.New("Node.js를 먼저 설치해 주세요")
		}
		// npm is run through node: npm.cmd needs a shell, and PATH is stale right after installing
		npm := filepath.Join(filepath.Dir(node), "node_modules", "npm", "bin", "npm-cli.js")
		return s.run(ctx, log, node, npm, "install", "playwright", "--prefix", filepath.Join(s.dir, "playwright"))
	case "octo":
		return s.installOcto(ctx, log)
	}
	return fmt.Errorf("unknown dependency %q", id)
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

// logError saves an error from the screen, which would otherwise be lost.
func (s *setup) logError(message string) {
	file, err := s.openLog()
	if err != nil {
		return
	}
	defer file.Close()
	writeLog(file, "화면 오류: "+message[:min(len(message), 4000)])
}

func (s *setup) installOcto(ctx context.Context, log func(string)) error {
	// a fresh folder, so nothing else can be picked up beside the installer
	dir, err := os.MkdirTemp("", "gnar-octo-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	path := filepath.Join(dir, "Octo_Browser_setup.exe")

	log("내려받는 곳: " + s.installerURL)
	if err := download(ctx, s.installerURL, path, log); err != nil {
		return err
	}
	subject, err := s.signer(ctx, path)
	if err != nil {
		return fmt.Errorf("서명을 확인할 수 없어 실행하지 않았습니다: %w", err)
	}
	if !strings.HasPrefix(subject, octoSigner+",") && subject != octoSigner {
		return fmt.Errorf("게시자가 달라 실행하지 않았습니다: %s", subject)
	}
	log("서명 확인됨. 설치 창에서 설치를 마쳐 주세요.")
	return s.launch(ctx, log, path)
}

type progress struct {
	total, done int64
	shown       int64 // last percentage logged
	log         func(string)
}

func (p *progress) Write(b []byte) (int, error) {
	p.done += int64(len(b))
	if p.total > 0 {
		if pct := p.done * 100 / p.total; pct >= p.shown+10 {
			p.shown = pct
			p.log(fmt.Sprintf("내려받는 중 %d%% (%d / %d MB)", pct, p.done>>20, p.total>>20))
		}
	}
	return len(b), nil
}

func download(ctx context.Context, url, path string, log func(string)) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return err
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return fmt.Errorf("내려받기 실패: %s", res.Status)
	}
	file, err := os.Create(path)
	if err != nil {
		return err
	}
	_, err = io.Copy(file, io.TeeReader(res.Body, &progress{total: res.ContentLength, log: log}))
	return errors.Join(err, file.Close())
}

// lineWriter turns program output into lines; progress redraws end in \r.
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
	// skip blank lines and winget's spinner frames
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
	// an inherited PowerShell 7 module path breaks Windows PowerShell
	cmd.Env = append(os.Environ(), "PSModulePath=")
	// npm's install scripts look for node on PATH
	if filepath.IsAbs(name) {
		cmd.Env = append(cmd.Env, "PATH="+filepath.Dir(name)+";"+os.Getenv("PATH"))
	}
	w := &lineWriter{emit: log}
	cmd.Stdout, cmd.Stderr = w, w // one writer for both: exec serialises the calls
	err := cmd.Run()
	w.flush()
	return err
}

// powershell runs a script; path arrives as $env:GNAR_FILE so it is never parsed.
func powershell(ctx context.Context, script, path string) *exec.Cmd {
	cmd := hidden(exec.CommandContext(ctx, "powershell.exe", "-NoProfile", "-NonInteractive", "-Command",
		"[Console]::OutputEncoding=[Text.Encoding]::UTF8; $ErrorActionPreference='Stop'; "+script))
	// an inherited PowerShell 7 module path stops Windows PowerShell from loading its own modules
	cmd.Env = append(os.Environ(), "GNAR_FILE="+path, "PSModulePath=")
	return cmd
}

// signer returns the subject of a valid Authenticode signature.
func signer(ctx context.Context, path string) (string, error) {
	out, err := powershell(ctx, `$s = Get-AuthenticodeSignature -LiteralPath $env:GNAR_FILE; `+
		`if ($s.Status -ne 'Valid') { throw $s.Status }; $s.SignerCertificate.Subject`, path).Output()
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(out)), nil
}

// launchInstaller opens the installer window (with the administrator prompt) and waits.
func launchInstaller(ctx context.Context, log func(string), path string) error {
	w := &lineWriter{emit: log}
	cmd := powershell(ctx, `$p = Start-Process -FilePath $env:GNAR_FILE -PassThru -Wait; exit $p.ExitCode`, path)
	cmd.Stdout, cmd.Stderr = w, w
	err := cmd.Run()
	w.flush()
	return err
}

// nodePath finds node.exe; PATH is not refreshed for a running program after an install.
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

// wingetPath finds winget.exe, also right after it has been installed.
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

// octoVersion reads the installed version from Windows' list of programs.
func octoVersion() string {
	const uninstall = `Software\Microsoft\Windows\CurrentVersion\Uninstall`
	for _, root := range []registry.Key{registry.CURRENT_USER, registry.LOCAL_MACHINE} {
		for _, view := range []uint32{registry.WOW64_64KEY, registry.WOW64_32KEY} {
			list, err := registry.OpenKey(root, uninstall, registry.ENUMERATE_SUB_KEYS|view)
			if err != nil {
				continue
			}
			names, _ := list.ReadSubKeyNames(-1)
			list.Close()
			for _, name := range names {
				key, err := registry.OpenKey(root, uninstall+`\`+name, registry.QUERY_VALUE|view)
				if err != nil {
					continue
				}
				display, _, _ := key.GetStringValue("DisplayName")
				version, _, _ := key.GetStringValue("DisplayVersion")
				key.Close()
				if display == "Octo Browser" {
					if version == "" {
						return "설치됨"
					}
					return version
				}
			}
		}
	}
	return ""
}
