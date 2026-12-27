//go:build windows

package main

import (
	"unsafe"

	"golang.org/x/sys/windows"
)

func adapterDesc(ifIndex int) string {
	if ifIndex <= 0 {
		return ""
	}
	var size uint32
	err := windows.GetAdaptersAddresses(windows.AF_UNSPEC, 0, 0, nil, &size)
	if err != windows.ERROR_BUFFER_OVERFLOW && err != nil {
		return ""
	}
	buf := make([]byte, size)
	addr := (*windows.IpAdapterAddresses)(unsafe.Pointer(&buf[0]))
	if err := windows.GetAdaptersAddresses(windows.AF_UNSPEC, 0, 0, addr, &size); err != nil {
		return ""
	}
	for a := addr; a != nil; a = a.Next {
		if int(a.IfIndex) == ifIndex {
			if a.Description != nil {
				return windows.UTF16PtrToString(a.Description)
			}
			if a.FriendlyName != nil {
				return windows.UTF16PtrToString(a.FriendlyName)
			}
		}
	}
	return ""
}
