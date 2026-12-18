package main

import (
	"errors"
	"os/exec"
	"strings"
)

// runSchtasks runs the real schtasks.exe without a console window. The error
// carries schtasks' own one-line message, not the exit status alone.
func runSchtasks(args ...string) (string, error) {
	out, err := hidden(exec.Command("schtasks", args...)).CombinedOutput()
	text := strings.TrimSpace(string(out))
	if err != nil {
		if line, _, _ := strings.Cut(text, "\n"); strings.TrimSpace(line) != "" {
			return text, errors.New("schtasks: " + strings.TrimSpace(line))
		}
		return text, err
	}
	return text, nil
}
