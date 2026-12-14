package main

import (
	"bufio"
	"os/exec"
	"strconv"
	"strings"
	"testing"

	"golang.org/x/sys/windows"
)

func shellPID(t *testing.T) uint32 {
	var pid uint32
	if _, err := windows.GetWindowThreadProcessId(windows.GetShellWindow(), &pid); err != nil || pid == 0 {
		t.Skip("no Windows shell in this session")
	}
	return pid
}

// The child reports its parent, and the pipes still carry its input and output.
func TestTheBridgeStartsUnderTheShellAndKeepsItsPipes(t *testing.T) {
	node := nodePath()
	if node == "" {
		t.Skip("Node.js not installed")
	}
	want := shellPID(t)
	cmd := hidden(exec.Command(node, "-e",
		`process.stdin.once('data', d => { console.log(process.ppid + ' ' + String(d).trim()); process.exit(0) })`))
	stdin, _ := cmd.StdinPipe()
	stdout, _ := cmd.StdoutPipe()

	release, err := underShell(cmd, true)
	if err != nil {
		t.Fatal(err)
	}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	release()
	stdin.Write([]byte("hello\n"))
	line, _ := bufio.NewReader(stdout).ReadString('\n')
	cmd.Wait()

	got := strings.Fields(line)
	if len(got) != 2 || got[0] != strconv.Itoa(int(want)) || got[1] != "hello" {
		t.Fatalf("child said %q, shell is %d", line, want)
	}
}

func TestANormalUserRunNeedsNoChange(t *testing.T) {
	cmd := hidden(exec.Command("cmd.exe"))
	release, err := underShell(cmd, false)
	if err != nil {
		t.Fatal(err)
	}
	release()
	if cmd.SysProcAttr.ParentProcess != 0 {
		t.Fatal("parent changed without admin rights")
	}
}
