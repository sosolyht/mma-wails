//go:build !windows

package main

// 병무청은 Windows 전용이다. 다른 OS(테스트 빌드 등)에서는 잠그지 않는다.
const windowClass = ""

type noLock struct{}

func (noLock) tryLock() (bool, error) { return true, nil }

func newInstanceLock(string) instanceLock { return noLock{} }

func focusExistingWindow() {}
