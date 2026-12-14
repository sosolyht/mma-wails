package main

import (
	"context"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func testSetup(t *testing.T) (*setup, *[]string) {
	ran := &[]string{}
	s := newSetup(t.TempDir())
	s.octoVersion = func() string { return "" }
	s.nodePath = func() string { return "" }
	s.wingetPath = func() string { return "winget" }
	s.run = func(_ context.Context, _ func(string), name string, args ...string) error {
		*ran = append(*ran, name+" "+strings.Join(args, " "))
		return nil
	}
	s.signer = func(context.Context, string) (string, error) { return octoSigner, nil }
	s.launch = func(_ context.Context, _ func(string), path string) error {
		*ran = append(*ran, "launch "+filepath.Base(path))
		return nil
	}
	return s, ran
}

func TestLinesAreSplitAndSpinnersDropped(t *testing.T) {
	var got []string
	w := &lineWriter{emit: func(l string) { got = append(got, l) }}
	w.Write([]byte("Found Node\r\n  - \r  \\ \r  ██▒▒ 1 MB\radded 2 pac"))
	w.Write([]byte("kages\nlast"))
	w.flush()
	want := []string{"Found Node", "  ██▒▒ 1 MB", "added 2 packages", "last"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("%q", got)
	}
}

func TestCheckReportsWhatIsMissing(t *testing.T) {
	s, _ := testSetup(t)
	s.octoVersion = func() string { return "3.2.7" }
	got := s.check(context.Background())
	want := []Dependency{
		{ID: "octo", Name: "Octo Browser", Installed: true, Version: "3.2.7"},
		{ID: "node", Name: "Node.js"},
		{ID: "playwright", Name: "Playwright"},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("%+v", got)
	}
}

func TestCheckReadsPlaywrightVersion(t *testing.T) {
	s, _ := testSetup(t)
	pkg := filepath.Join(s.dir, "playwright", "node_modules", "playwright")
	os.MkdirAll(pkg, 0o700)
	os.WriteFile(filepath.Join(pkg, "package.json"), []byte(`{"version":"1.60.0"}`), 0o600)
	if got := s.check(context.Background())[2]; !got.Installed || got.Version != "1.60.0" {
		t.Fatalf("%+v", got)
	}
}

func TestInstallNodeUsesWinget(t *testing.T) {
	s, ran := testSetup(t)
	if err := s.install(context.Background(), "node", func(string) {}); err != nil {
		t.Fatal(err)
	}
	if len(*ran) != 1 || !strings.HasPrefix((*ran)[0], "winget install --id OpenJS.NodeJS.LTS -e ") {
		t.Fatal(*ran)
	}
}

func TestInstallPlaywrightNeedsNode(t *testing.T) {
	s, ran := testSetup(t)
	if err := s.install(context.Background(), "playwright", func(string) {}); err == nil || len(*ran) != 0 {
		t.Fatal(err, *ran)
	}
	s.nodePath = func() string { return `C:\n\node.exe` }
	if err := s.install(context.Background(), "playwright", func(string) {}); err != nil {
		t.Fatal(err)
	}
	want := `C:\n\node.exe C:\n\node_modules\npm\bin\npm-cli.js install playwright --prefix ` + filepath.Join(s.dir, "playwright")
	if (*ran)[0] != want {
		t.Fatal((*ran)[0])
	}
}

func TestInstallOctoRunsOnlyASignedInstaller(t *testing.T) {
	for name, tc := range map[string]struct {
		signer string
		ok     bool
	}{
		"octo":       {octoSigner, true},
		"other":      {"CN=Someone Else, O=Someone Else", false},
		"look-alike": {"CN=BLACKBIRD SECURE BROWSING LTD FAKE, O=x", false},
	} {
		t.Run(name, func(t *testing.T) {
			s, ran := testSetup(t)
			s.installerURL = server(t, reply("MZ fake"))
			s.signer = func(context.Context, string) (string, error) { return tc.signer, nil }
			err := s.install(context.Background(), "octo", func(string) {})
			if (err == nil) != tc.ok || (len(*ran) == 1) != tc.ok {
				t.Fatal(err, *ran)
			}
		})
	}
}

func TestInstallOctoFailsOnBadDownload(t *testing.T) {
	s, ran := testSetup(t)
	s.installerURL = server(t, func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(404) })
	if err := s.install(context.Background(), "octo", func(string) {}); err == nil || len(*ran) != 0 {
		t.Fatal(err, *ran)
	}
}

func TestInstallKeepsALog(t *testing.T) {
	s, _ := testSetup(t)
	var shown []string
	s.install(context.Background(), "node", func(l string) { shown = append(shown, l) })
	data, err := os.ReadFile(filepath.Join(s.dir, "setup.log"))
	if err != nil || len(shown) == 0 || !strings.Contains(string(data), shown[0]) {
		t.Fatal(err, shown, string(data))
	}
}

func TestOnlyOneInstallAtATime(t *testing.T) {
	s, _ := testSetup(t)
	s.busy.Lock()
	defer s.busy.Unlock()
	if err := s.install(context.Background(), "node", func(string) {}); err == nil {
		t.Fatal("want error")
	}
}

func TestInstallNodeInstallsWingetFirstWhenMissing(t *testing.T) {
	s, ran := testSetup(t)
	installed := ""
	s.wingetPath = func() string { return installed }
	record := s.run
	s.run = func(ctx context.Context, log func(string), name string, args ...string) error {
		installed = "winget"
		return record(ctx, log, name, args...)
	}
	if err := s.install(context.Background(), "node", func(string) {}); err != nil {
		t.Fatal(err)
	}
	if len(*ran) != 2 || !strings.Contains((*ran)[0], "Repair-WinGetPackageManager") || !strings.HasPrefix((*ran)[1], "winget install ") {
		t.Fatal(*ran)
	}
}

func TestInstallNodeFailsWhenWingetStillMissing(t *testing.T) {
	s, ran := testSetup(t)
	s.wingetPath = func() string { return "" }
	if err := s.install(context.Background(), "node", func(string) {}); err == nil || len(*ran) != 1 {
		t.Fatal(err, *ran)
	}
}

func TestScreenErrorsAreSaved(t *testing.T) {
	s, _ := testSetup(t)
	s.logError("TypeError: d is not a function")
	data, err := os.ReadFile(filepath.Join(s.dir, "setup.log"))
	if err != nil || !strings.Contains(string(data), "화면 오류: TypeError: d is not a function") {
		t.Fatal(err, string(data))
	}
}
