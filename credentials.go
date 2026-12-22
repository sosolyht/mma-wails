package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
)

// .env의 ANTIBROW_API_KEY를 먼저 보고, 없으면 AppData의 credentials.json을 읽는다.
func loadAPIKey() string {
	// 서버 사본에는 예전 Antibrow 키가 남아 있을 수 있어, .env 의 새 이름 키가 가장 먼저다.
	if v := overrideKey(); v != "" {
		return v
	}
	if v := loadCloud().Antibrow; v != "" {
		return v
	}
	return loadLocalAPIKey()
}

// overrideKey 는 서버 사본보다 먼저 쓰는 키. 테스트는 작업 폴더의 .env 를 읽지 않게 바꿔 끼운다.
var overrideKey = func() string { return envValue(envDirs(), "ANTIDETECT_API_KEY") }

// loadLocalAPIKey 는 서버 사본을 빼고 이 PC에만 있는 키.
func loadLocalAPIKey() string {
	for _, name := range []string{"ANTIDETECT_API_KEY", "ANTIBROW_API_KEY"} {
		if v := envValue(envDirs(), name); v != "" {
			return v
		}
	}
	return loadCredentialsFile(credentialsPath())
}

func envValue(dirs []string, want string) string {
	for _, dir := range dirs {
		data, err := os.ReadFile(filepath.Join(dir, ".env"))
		if err != nil {
			continue
		}
		for _, line := range strings.Split(strings.TrimPrefix(string(data), "\ufeff"), "\n") {
			key, value, ok := strings.Cut(line, "=")
			if ok && strings.TrimSpace(key) == want {
				if v := strings.Trim(strings.TrimSpace(value), `"'`); v != "" {
					return v
				}
			}
		}
	}
	return ""
}

// .env를 찾는 순서: 실행 파일 폴더, 작업 폴더
func envDirs() []string {
	dirs := []string{}
	if exe, err := os.Executable(); err == nil {
		dirs = append(dirs, filepath.Dir(exe))
	}
	return append(dirs, ".")
}

func credentialsPath() string {
	return filepath.Join(appDir(), "credentials.json")
}

func loadCredentialsFile(path string) string {
	data, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	var body struct {
		APIKey string `json:"apiKey"`
	}
	if json.Unmarshal(data, &body) != nil {
		return ""
	}
	return strings.TrimSpace(body.APIKey)
}

func saveAPIKey(key string) error {
	path := credentialsPath()
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	data, err := json.MarshalIndent(map[string]string{"apiKey": strings.TrimSpace(key)}, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(path, data, 0o600)
}

func maskKey(key string) string {
	key = strings.TrimSpace(key)
	if len(key) <= 8 {
		if key == "" {
			return ""
		}
		return "••••"
	}
	return key[:4] + "…" + key[len(key)-4:]
}
