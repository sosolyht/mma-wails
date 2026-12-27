//go:build !windows

package main

import "syscall"

func bindControl(ifIndex int) func(network, address string, c syscall.RawConn) error {
	return nil
}
