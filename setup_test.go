package main

import (
	"context"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func testSetup(t *testing.T) (*setup, *[]string) {
	ran := &[]string{}
	s := newSetup(t.TempDir())
	s.nodePath = func() string { return "" }
	s.wingetPath = func() string { return "winget" }
	s.run = func(_ context.Context, _ func(string), name string, args ...string) error {
		*ran = append(*ran, name+" "+strings.Join(args, " "))
		return nil
	}
	s.writeBridge = func(dir string) error {
		*ran = append(*ran, "writeBridge "+dir)
		return os.MkdirAll(dir, 0o700)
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
	got := s.check(context.Background())
	want := []Dependency{
		{ID: "node", Name: "Node.js"},
		{ID: "antibrow", Name: "Browser SDK"},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("%+v", got)
	}
}

func writeFakeBridgeDeps(t *testing.T, root string) {
	t.Helper()
	for _, name := range requiredBridgeDeps() {
		pkg := filepath.Join(root, "bridge", "node_modules", name)
		if err := os.MkdirAll(pkg, 0o700); err != nil {
			t.Fatal(err)
		}
		ver := "0.0.1"
		if name == "anti-detect-browser" {
			ver = "3.4.0"
		}
		if err := os.WriteFile(filepath.Join(pkg, "package.json"), []byte(`{"version":"`+ver+`"}`), 0o600); err != nil {
			t.Fatal(err)
		}
	}
}

func TestCheckReadsAntibrowVersion(t *testing.T) {
	s, _ := testSetup(t)
	writeFakeBridgeDeps(t, s.dir)
	if got := s.check(context.Background())[1]; !got.Installed || got.Version != "3.4.0" {
		t.Fatalf("%+v", got)
	}
}

func TestCheckFailsWhenGhostCursorMissing(t *testing.T) {
	s, _ := testSetup(t)
	pkg := filepath.Join(s.dir, "bridge", "node_modules", "anti-detect-browser")
	os.MkdirAll(pkg, 0o700)
	os.WriteFile(filepath.Join(pkg, "package.json"), []byte(`{"version":"3.4.0"}`), 0o600)
	if got := s.check(context.Background())[1]; got.Installed || got.Version != "" {
		t.Fatalf("expected missing deps, got %+v", got)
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

func TestInstallAntibrowNeedsNode(t *testing.T) {
	s, ran := testSetup(t)
	if err := s.install(context.Background(), "antibrow", func(string) {}); err == nil || len(*ran) != 0 {
		t.Fatal(err, *ran)
	}
	nodeDir := t.TempDir()
	node := filepath.Join(nodeDir, "node.exe")
	cliDir := filepath.Join(nodeDir, "node_modules", "npm", "bin")
	os.MkdirAll(cliDir, 0o700)
	os.WriteFile(filepath.Join(cliDir, "npm-cli.js"), []byte(""), 0o600)
	s.nodePath = func() string { return node }
	if err := s.install(context.Background(), "antibrow", func(string) {}); err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(s.dir, "bridge")
	wantWrite := "writeBridge " + dir
	cli := filepath.Join(cliDir, "npm-cli.js")
	wantNpm := node + " " + cli + " install --prefix " + dir + " --no-fund --no-audit"
	if len(*ran) != 2 || (*ran)[0] != wantWrite || (*ran)[1] != wantNpm {
		t.Fatal(*ran)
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
