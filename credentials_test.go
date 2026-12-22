package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestEnvValueReadsAntibrowKey(t *testing.T) {
	dir := t.TempDir()
	os.WriteFile(filepath.Join(dir, ".env"), []byte("\ufeff# comment\r\nOTHER=1\r\nANTIBROW_API_KEY = \"abc\"\r\n"), 0o600)
	empty := t.TempDir()
	if got := envValue([]string{empty, dir}, "ANTIBROW_API_KEY"); got != "abc" {
		t.Fatal(got)
	}
	if got := envValue([]string{empty}, "ANTIBROW_API_KEY"); got != "" {
		t.Fatal(got)
	}
}

func TestCredentialsFileRoundTrip(t *testing.T) {
	path := filepath.Join(t.TempDir(), "credentials.json")
	if err := os.WriteFile(path, []byte(`{"apiKey":"secret-key"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if got := loadCredentialsFile(path); got != "secret-key" {
		t.Fatal(got)
	}
}

func TestMaskKey(t *testing.T) {
	if maskKey("") != "" || maskKey("short") != "••••" {
		t.Fatal(maskKey(""), maskKey("short"))
	}
	if got := maskKey("abcdxxxxwxyz"); got != "abcd…wxyz" {
		t.Fatal(got)
	}
}

// 개발 PC의 .env 가 테스트 결과를 바꾸지 않게 한다.
func init() { overrideKey = func() string { return "" } }
