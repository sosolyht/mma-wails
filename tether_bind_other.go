//go:build !windows

package main

import (
	"context"
	"syscall"
)

func demoteAdapter(context.Context, int) {}

func bindControl(ifIndex int) func(network, address string, c syscall.RawConn) error {
	return nil
}
