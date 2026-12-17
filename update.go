package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// version 은 빌드할 때 release.ps1 이 -ldflags "-X main.version=1.2.3" 으로 넣는다.
// wails dev 나 그냥 wails build 는 dev 라서 업데이트를 확인하지 않는다.
var version = "dev"

// releasesURL 은 mma-server 가 새 버전을 내려주는 곳 (GET /releases/latest.json, /releases/mma-<버전>.exe).
const releasesURL = "https://delivision.co.kr/mma/releases/"

var (
	semver      = regexp.MustCompile(`^([0-9]+)\.([0-9]+)\.([0-9]+)$`)
	releaseName = regexp.MustCompile(`^mma-[0-9]+\.[0-9]+\.[0-9]+\.exe$`)
)

// release 는 서버의 latest.json.
type release struct {
	Version string `json:"version"`
	File    string `json:"file"`
	SHA256  string `json:"sha256"`
}

// newerVersion 은 latest 가 cur 보다 새 x.y.z 일 때만 true. 둘 중 하나라도 x.y.z 가 아니면 false.
func newerVersion(cur, latest string) bool {
	a, b := semver.FindStringSubmatch(cur), semver.FindStringSubmatch(latest)
	if a == nil || b == nil {
		return false
	}
	for i := 1; i <= 3; i++ {
		x, _ := strconv.Atoi(a[i])
		y, _ := strconv.Atoi(b[i])
		if x != y {
			return y > x
		}
	}
	return false
}

type updater struct {
	base   string
	client *http.Client
}

func newUpdater() updater {
	return updater{base: releasesURL, client: &http.Client{Timeout: 5 * time.Minute}}
}

func (u updater) get(ctx context.Context, name string) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.base+name, nil)
	if err != nil {
		return nil, err
	}
	resp, err := u.client.Do(req)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != http.StatusOK {
		resp.Body.Close()
		return nil, fmt.Errorf("%s: HTTP %d", name, resp.StatusCode)
	}
	return resp, nil
}

// latest 는 서버에 올라온 최신 버전을 읽는다.
func (u updater) latest(ctx context.Context) (release, error) {
	resp, err := u.get(ctx, "latest.json")
	if err != nil {
		return release{}, err
	}
	defer resp.Body.Close()
	var r release
	if err := json.NewDecoder(io.LimitReader(resp.Body, 64<<10)).Decode(&r); err != nil {
		return release{}, fmt.Errorf("latest.json: %w", err)
	}
	if !semver.MatchString(r.Version) || !releaseName.MatchString(r.File) || r.SHA256 == "" {
		return release{}, errors.New("latest.json 형식이 잘못됐습니다")
	}
	return r, nil
}

// download 는 새 exe 를 dst+".part" 로 받고, sha256 이 맞을 때만 dst 로 옮긴다.
// progress 는 0~100 (nil 이면 알리지 않는다).
func (u updater) download(ctx context.Context, r release, dst string, progress func(int)) (err error) {
	resp, err := u.get(ctx, r.File)
	if err != nil {
		return err
	}
	defer resp.Body.Close()

	part := dst + ".part"
	f, err := os.Create(part)
	if err != nil {
		return err
	}
	defer func() {
		if err != nil {
			f.Close()
			os.Remove(part)
		}
	}()

	h := sha256.New()
	w := io.MultiWriter(f, h)
	var done int64
	buf := make([]byte, 256<<10)
	for {
		n, rerr := resp.Body.Read(buf)
		if n > 0 {
			if _, err := w.Write(buf[:n]); err != nil {
				return err
			}
			done += int64(n)
			if progress != nil && resp.ContentLength > 0 {
				progress(int(done * 100 / resp.ContentLength))
			}
		}
		if rerr == io.EOF {
			break
		}
		if rerr != nil {
			return rerr
		}
	}
	if err := f.Close(); err != nil {
		return err
	}
	if got := hex.EncodeToString(h.Sum(nil)); !strings.EqualFold(got, r.SHA256) {
		return errors.New("받은 파일의 체크섬이 맞지 않습니다")
	}
	if progress != nil {
		progress(100)
	}
	return os.Rename(part, dst)
}

func exeSibling(exe, suffix string) string {
	return strings.TrimSuffix(exe, filepath.Ext(exe)) + suffix
}

// swapExe 는 실행 중인 exe 를 이름만 바꿔 두고(.old.exe) fresh 를 그 자리에 넣는다.
// 실행 중인 파일은 덮어쓸 수 없지만 이름은 바꿀 수 있다. 실패하면 원래 exe 를 되돌린다.
func swapExe(exe, fresh string) error {
	old := exeSibling(exe, ".old.exe")
	_ = os.Remove(old)
	if err := os.Rename(exe, old); err != nil {
		return err
	}
	if err := os.Rename(fresh, exe); err != nil {
		_ = os.Rename(old, exe)
		return err
	}
	return nil
}

// leftovers 는 지난 업데이트가 남긴 파일들. 새 버전이 켜지면 지운다.
func leftovers(exe string) []string {
	return []string{
		exeSibling(exe, ".old.exe"),
		exeSibling(exe, ".new.exe"),
		exeSibling(exe, ".new.exe.part"),
	}
}

// removeLeftovers 는 남은 파일을 지운다. 이전 프로세스가 아직 닫히는 중이면 잠깐 기다렸다 다시 해 본다.
func removeLeftovers(exe string) {
	for try := 0; try < 20; try++ {
		left := false
		for _, p := range leftovers(exe) {
			if err := os.Remove(p); err != nil && !os.IsNotExist(err) {
				left = true
			}
		}
		if !left {
			return
		}
		time.Sleep(500 * time.Millisecond)
	}
}
