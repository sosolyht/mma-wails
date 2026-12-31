package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

func useCloudDir(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	old := cloudDir
	cloudDir = func() string { return dir }
	oldKeys := localKeys
	localKeys = func() (string, string) { return os.Getenv("TEST_LOCAL_ANTIBROW"), "" }
	t.Cleanup(func() { cloudDir = old; localKeys = oldKeys })
	return dir
}

func TestDefaultSuffixesOnlyReadsTheArray(t *testing.T) {
	sx := defaultSuffixes()
	if len(sx) < 20 {
		t.Fatalf("too few: %d", len(sx))
	}
	for _, w := range sx {
		if strings.Contains(w, "node:") || w == "" {
			t.Fatalf("bad suffix %q", w)
		}
	}
}

func TestDefaultKeywordsOnlyReadsTheArray(t *testing.T) {
	kw := defaultKeywords()
	if len(kw) < 30 {
		t.Fatalf("too few: %d", len(kw))
	}
	for _, w := range kw {
		if strings.Contains(w, "node:") || w == "utf8" || w == "" {
			t.Fatalf("bad keyword %q", w)
		}
	}
}

func TestCloudSavesKeywordsFileForBridge(t *testing.T) {
	dir := useCloudDir(t)
	if err := saveCloud(cloudConfig{Rev: "r1", Antibrow: "ab", Keywords: []string{"가", "나"}}); err != nil {
		t.Fatal(err)
	}
	c := loadCloud()
	if c.Rev != "r1" || c.Antibrow != "ab" || len(c.Keywords) != 2 {
		t.Fatalf("%+v", c)
	}
	data := readFile(t, filepath.Join(dir, "keywords.json"))
	var kw []string
	if json.Unmarshal(data, &kw) != nil || len(kw) != 2 {
		t.Fatalf("keywords.json = %s", data)
	}
	if loadAPIKey() != "ab" {
		t.Fatal("서버 사본의 키를 써야 한다")
	}
}

// fakeServer 는 /bootstrap, /import, /secrets, /keywords 를 흉내 낸다.
type fakeServer struct {
	mu       sync.Mutex
	antibrow string
	keywords []string
	suffixes []string
	imports  int
	register int
	auth     []string
}

func (f *fakeServer) handler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()
		body, _ := io.ReadAll(r.Body)
		switch {
		case r.URL.Path == "/pcs/register":
			f.register++
			f.auth = append(f.auth, r.Header.Get("Authorization"))
			_, _ = w.Write([]byte(`{"token":"tok","status":"approved"}`))
		case r.URL.Path == "/bootstrap":
			sx := f.suffixes
			if sx == nil {
				sx = []string{}
			}
			out := map[string]any{"status": "approved", "configRev": "rev-" + f.antibrow,
				"secrets": map[string]string{"antibrow": f.antibrow, "lightning": ""}, "keywords": append([]string{}, f.keywords...),
				"suffixes": append([]string{}, sx...)}
			_ = json.NewEncoder(w).Encode(out)
		case r.URL.Path == "/import":
			f.imports++
			var in struct {
				Secrets  map[string]string `json:"secrets"`
				Keywords []string          `json:"keywords"`
				Suffixes []string          `json:"suffixes"`
			}
			_ = json.Unmarshal(body, &in)
			if f.antibrow == "" {
				f.antibrow = in.Secrets["antibrow"]
			}
			if len(f.keywords) == 0 {
				f.keywords = in.Keywords
			}
			if len(f.suffixes) == 0 {
				f.suffixes = in.Suffixes
			}
			_, _ = w.Write([]byte(`{}`))
		case r.URL.Path == "/secrets/antibrow" && r.Method == http.MethodPut:
			var in struct{ Value string }
			_ = json.Unmarshal(body, &in)
			f.antibrow = in.Value
			w.WriteHeader(204)
		case r.URL.Path == "/keywords" && r.Method == http.MethodPut:
			var in struct{ Keywords []string }
			_ = json.Unmarshal(body, &in)
			f.keywords = in.Keywords
			w.WriteHeader(204)
		case r.URL.Path == "/suffixes" && r.Method == http.MethodPut:
			var in struct{ Suffixes []string }
			_ = json.Unmarshal(body, &in)
			f.suffixes = in.Suffixes
			w.WriteHeader(204)
		default:
			w.WriteHeader(404)
		}
	})
}

func newCloudApp(t *testing.T, f *fakeServer) (*App, func()) {
	t.Helper()
	srv := httptest.NewServer(f.handler())
	dir := t.TempDir()
	a := &App{log: openActivity(filepath.Join(dir, "activity.log"))}
	a.link = newServerLink(dir, srv.Client(), srv.URL, func() string { return "" }, "1.0.0")
	return a, srv.Close
}

// 서버가 비어 있으면 이 PC가 가진 키와 기본 키워드를 올리고, 그 값을 사본으로 받는다.
func TestSyncUploadsLocalWhenServerEmpty(t *testing.T) {
	useCloudDir(t)
	t.Setenv("TEST_LOCAL_ANTIBROW", "local-key")
	f := &fakeServer{}
	a, stop := newCloudApp(t, f)
	defer stop()
	if err := a.syncCloud(context.Background()); err != nil {
		t.Fatal(err)
	}
	if f.imports != 1 || f.antibrow != "local-key" || len(f.keywords) < 30 || len(f.suffixes) < 5 {
		t.Fatalf("imports=%d antibrow=%q kw=%d sx=%d", f.imports, f.antibrow, len(f.keywords), len(f.suffixes))
	}
	if c := loadCloud(); c.Antibrow != "local-key" || len(c.Keywords) != len(f.keywords) || c.Rev == "" {
		t.Fatalf("%+v", c)
	}
	if f.auth[0] != "" {
		t.Fatalf("키 없이 등록해야 한다: %q", f.auth[0])
	}
}

// 서버에 값이 있으면 그 값이 이기고 아무것도 올리지 않는다.
func TestSyncServerWins(t *testing.T) {
	useCloudDir(t)
	t.Setenv("TEST_LOCAL_ANTIBROW", "local-key")
	f := &fakeServer{antibrow: "server-key", keywords: []string{"서버키워드"}, suffixes: []string{"서버접미"}}
	a, stop := newCloudApp(t, f)
	defer stop()
	if err := a.syncCloud(context.Background()); err != nil {
		t.Fatal(err)
	}
	if f.imports != 0 {
		t.Fatalf("올리면 안 된다 (%d)", f.imports)
	}
	if loadAPIKey() != "server-key" {
		t.Fatalf("키 = %q", loadAPIKey())
	}
	if kw := effectiveKeywords(); len(kw) != 1 || kw[0] != "서버키워드" {
		t.Fatalf("%v", kw)
	}
	if sx := effectiveSuffixes(); len(sx) != 1 || sx[0] != "서버접미" {
		t.Fatalf("%v", sx)
	}
}

// 설정에서 바꾸면 서버에 저장되고 곧바로 쓴다.
func TestPushSecretAndSaveKeywords(t *testing.T) {
	useCloudDir(t)
	f := &fakeServer{antibrow: "old", keywords: []string{"x"}, suffixes: []string{"수리"}}
	a, stop := newCloudApp(t, f)
	defer stop()
	if err := a.syncCloud(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err := a.pushSecret("antibrow", " new-key "); err != nil {
		t.Fatal(err)
	}
	if f.antibrow != "new-key" || loadAPIKey() != "new-key" {
		t.Fatalf("server=%q local=%q", f.antibrow, loadAPIKey())
	}
	if err := a.saveKeywords([]string{"가", "나"}); err != nil {
		t.Fatal(err)
	}
	if len(f.keywords) != 2 || len(effectiveKeywords()) != 2 {
		t.Fatalf("server=%v local=%v", f.keywords, effectiveKeywords())
	}
	if err := a.saveSuffixes([]string{"출장", "24시간"}); err != nil {
		t.Fatal(err)
	}
	if len(f.suffixes) != 2 || len(effectiveSuffixes()) != 2 {
		t.Fatalf("server=%v local=%v", f.suffixes, effectiveSuffixes())
	}
}

// 서버에 저장하지 못해도 이 PC에서는 바로 쓰고, 오류로 알린다.
func TestPushSecretServerDownKeepsLocal(t *testing.T) {
	useCloudDir(t)
	a := &App{}
	a.link = newServerLink(t.TempDir(), nil, "http://127.0.0.1:1", func() string { return "" }, "1.0.0")
	a.link.token = "x"
	a.link.loaded = true
	err := a.pushSecret("antibrow", "k1")
	if err == nil || !strings.Contains(err.Error(), "서버에 저장하지 못했습니다") {
		t.Fatalf("err=%v", err)
	}
	if loadAPIKey() != "k1" {
		t.Fatal("이 PC 사본은 바뀌어야 한다")
	}
}

func readFile(t *testing.T, path string) []byte {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return data
}
