package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
)

// loadAPIKey returns ANTIBROW_API_KEY from .env (first hit), else AppData credentials.json.
func loadAPIKey() string {
	if v := envValue(envDirs(), "ANTIBROW_API_KEY"); v != "" {
		return v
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

// envDirs is where .env is looked for: next to the executable, then the working directory.
func envDirs() []string {
	dirs := []string{}
	if exe, err := os.Executable(); err == nil {
		dirs = append(dirs, filepath.Dir(exe))
	}
	return append(dirs, ".")
}

func credentialsPath() string {
	dir, err := os.UserConfigDir()
	if err != nil {
		dir = "."
	}
	return filepath.Join(dir, "gnar", "credentials.json")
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
