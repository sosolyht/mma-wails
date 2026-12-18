package main

import (
	"context"
	"errors"
	"os/exec"
	"strings"
	"time"
)

const schtasksTimeout = 20 * time.Second

// runSchtasks runs the real schtasks.exe without a console window. The error
// carries schtasks' own one-line message, not the exit status alone.
func runSchtasks(args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), schtasksTimeout)
	defer cancel()
	out, err := hidden(exec.CommandContext(ctx, "schtasks", args...)).CombinedOutput()
	text := strings.TrimSpace(string(out))
	if ctx.Err() != nil {
		return text, errors.New("schtasks: 응답이 없어 중단했습니다")
	}
	if err != nil {
		if line, _, _ := strings.Cut(text, "\n"); strings.TrimSpace(line) != "" {
			return text, errors.New("schtasks: " + strings.TrimSpace(line))
		}
		return text, err
	}
	return text, nil
}
