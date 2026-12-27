//go:build windows

package main

import (
	"syscall"

	"golang.org/x/sys/windows"
)

const (
	ipUnicastIf   = 31
	ipv6UnicastIf = 31
)

func bindControl(ifIndex int) func(network, address string, c syscall.RawConn) error {
	if ifIndex <= 0 {
		return nil
	}
	return func(network, address string, c syscall.RawConn) error {
		var serr error
		err := c.Control(func(fd uintptr) {
			if network == "tcp6" || network == "udp6" || network == "ip6" {
				serr = windows.SetsockoptInt(windows.Handle(fd), windows.IPPROTO_IPV6, ipv6UnicastIf, ifIndex)
				return
			}
			serr = windows.SetsockoptInt(windows.Handle(fd), windows.IPPROTO_IP, ipUnicastIf, int(htonl(uint32(ifIndex))))
		})
		if err != nil {
			return err
		}
		return serr
	}
}

func htonl(i uint32) uint32 {
	return i<<24 | i>>24 | (i&0xff00)<<8 | (i>>8)&0xff00
}
