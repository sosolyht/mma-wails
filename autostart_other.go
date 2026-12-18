//go:build !windows

package main

import "errors"

// runSchtasks: there is no Windows task scheduler here.
func runSchtasks(args ...string) (string, error) {
	return "", errors.New("schtasks is only available on Windows")
}
