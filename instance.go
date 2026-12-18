package main

import (
	"time"
)

// 한 PC 에 병무청은 하나만 돈다. 둘이 돌면 같은 schedule.json 을 이어가고, 같은
// 토큰으로 하트비트를 보내고, 원격 명령을 서로 다른 기록으로 두 번 실행할 수 있다.
//
// 업데이트로 다시 켤 때(--relaunch)는 예전 프로세스가 아직 끝나는 중이라 잠금이
// 풀릴 때까지 relaunchWait 동안 기다린다. 그냥 두 번째로 켠 것이면 먼저 켜진 창을
// 앞으로 가져오고 바로 끝난다.
const (
	relaunchFlag = "--relaunch"
	relaunchWait = 30 * time.Second
	relaunchPoll = 500 * time.Millisecond
)

// instanceLock 은 PC 전체(같은 로그온 세션)에서 하나만 잡을 수 있는 잠금.
// tryLock 은 기다리지 않는다: 이미 누가 쥐고 있으면 false.
type instanceLock interface {
	tryLock() (bool, error)
}

// acquireInstance: true = 이 프로세스가 돈다.
// 잠금을 만들 수조차 없으면(드문 OS 오류) 앱이 아예 없는 것보다 낫기에 그냥 돈다.
func acquireInstance(l instanceLock, relaunch bool, sleep func(time.Duration)) bool {
	var waited time.Duration
	for {
		ok, err := l.tryLock()
		if err != nil {
			return true
		}
		if ok {
			return true
		}
		if !relaunch || waited >= relaunchWait {
			return false
		}
		sleep(relaunchPoll)
		waited += relaunchPoll
	}
}

// instanceName: 설치된 병무청은 버전과 관계없이 하나의 이름 (업데이트 전후가 같은 잠금).
// wails dev 는 따로: 개발 중에도 설치된 병무청과 같이 켤 수 있다.
func instanceName(ver string) string {
	if !semver.MatchString(ver) {
		return `Local\mma-wails-instance-dev`
	}
	return `Local\mma-wails-instance`
}

// hasFlag 는 args[0](exe 경로)을 빼고 flag 가 있는지 본다.
func hasFlag(args []string, flag string) bool {
	for _, a := range args[min(1, len(args)):] {
		if a == flag {
			return true
		}
	}
	return false
}

// singleInstance 는 main 맨 앞에서 부른다. false = 이 프로세스는 끝나야 한다.
func singleInstance(args []string) bool {
	if acquireInstance(newInstanceLock(instanceName(version)), hasFlag(args, relaunchFlag), time.Sleep) {
		return true
	}
	focusExistingWindow()
	return false
}
