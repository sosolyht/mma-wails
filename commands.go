package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"regexp"
	"strings"
	"sync"
)

const (
	maxAcksPerBeat   = 20 // the server reads at most 20 acks per heartbeat
	maxAcksQueued    = 50 // unsent acks kept in memory; the oldest are dropped
	maxAckMessage    = 200
	commandQueueSize = 32
)

// commandAck is one entry of the heartbeat's "acks". ID stays a JSON string:
// a number makes the server reject the whole heartbeat.
type commandAck struct {
	ID      string `json:"id"`
	OK      bool   `json:"ok"`
	Message string `json:"message"`
}

type regionReport struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// commandHooks lets tests replace what a command does. nil = the real thing.
type commandHooks struct {
	start  func(regionID string, cycles, restMin int) error // repeat (cycles != 1)
	warmup func(regionID string) error                      // one plain run (cycles == 1)
	stop   func()
	finish func()
	update func() (string, error) // nil = requestUpdate (autoupdate.go)
}

type queuedAck struct {
	seq uint64
	ack commandAck
}

// commandState: remote commands from the heartbeat, run one at a time by a
// single worker (in arrival order) so the heartbeat never waits on them.
type commandState struct {
	hooks commandHooks

	once  sync.Once
	queue chan remoteCommand
	wg    sync.WaitGroup // commands queued or running (tests wait on it)

	mu          sync.Mutex
	inflight    map[string]bool // ids queued or running: not acked until they finish
	acks        []queuedAck
	seq         uint64
	regionsHash string // last regions list the server accepted

	after func() // set by a command to run once its ack is queued (worker goroutine only)
}

func (c *commandState) addAck(k commandAck) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.seq++
	c.acks = append(c.acks, queuedAck{seq: c.seq, ack: k})
	if n := len(c.acks); n > maxAcksQueued {
		c.acks = append([]queuedAck(nil), c.acks[n-maxAcksQueued:]...)
	}
}

// takeAcks copies the oldest n unsent acks; they stay queued until ackSent.
func (c *commandState) takeAcks(n int) ([]commandAck, []uint64) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if n > len(c.acks) {
		n = len(c.acks)
	}
	acks := make([]commandAck, n)
	seqs := make([]uint64, n)
	for i, q := range c.acks[:n] {
		acks[i], seqs[i] = q.ack, q.seq
	}
	return acks, seqs
}

func (c *commandState) pendingSeqs() []uint64 {
	c.mu.Lock()
	defer c.mu.Unlock()
	out := make([]uint64, len(c.acks))
	for i, q := range c.acks {
		out[i] = q.seq
	}
	return out
}

// ackSent drops acks a successful heartbeat carried.
func (c *commandState) ackSent(seqs []uint64) {
	if len(seqs) == 0 {
		return
	}
	done := make(map[uint64]bool, len(seqs))
	for _, s := range seqs {
		done[s] = true
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	kept := c.acks[:0]
	for _, q := range c.acks {
		if !done[q.seq] {
			kept = append(kept, q)
		}
	}
	c.acks = kept
}

// regionsReport is the regions list for the heartbeat, or nil when it is what
// the server already has (or cannot be read). hash goes to regionsSent after
// the beat succeeded.
func (a *App) regionsReport() (*[]regionReport, string) {
	if a.regions == nil {
		return nil, ""
	}
	list, err := a.regions.list()
	if err != nil {
		return nil, ""
	}
	out := make([]regionReport, 0, len(list))
	for _, r := range list {
		out = append(out, regionReport{ID: r.ID, Name: r.Name})
	}
	data, _ := json.Marshal(out)
	sum := sha256.Sum256(data)
	hash := hex.EncodeToString(sum[:])
	a.cmd.mu.Lock()
	same := a.cmd.regionsHash == hash
	a.cmd.mu.Unlock()
	if same {
		return nil, ""
	}
	return &out, hash
}

func (a *App) regionsSent(hash string) {
	if hash == "" {
		return
	}
	a.cmd.mu.Lock()
	a.cmd.regionsHash = hash
	a.cmd.mu.Unlock()
}

// receiveCommands takes the heartbeat's commands. It only sorts them and
// queues them for the worker, so the heartbeat never blocks.
//   - already executed (server.json): not run again, but acked again so the
//     server stops resending (its earlier ack was lost) — with the saved
//     result, or "결과 모름" when the app ended before the result was saved.
//   - queued or running: nothing now; the ack goes out when it finishes.
//   - new: handed to the worker.
func (a *App) receiveCommands(cs []remoteCommand) {
	c := &a.cmd
	c.once.Do(func() {
		c.queue = make(chan remoteCommand, commandQueueSize)
		go a.commandWorker()
	})
	for _, cmd := range cs {
		if cmd.ID == "" {
			continue
		}
		c.mu.Lock()
		busy := c.inflight[cmd.ID]
		c.mu.Unlock()
		if busy {
			continue
		}
		if a.link != nil {
			if e, ok := a.link.executedResult(cmd.ID); ok {
				if e.Done {
					c.addAck(commandAck{ID: cmd.ID, OK: e.OK, Message: e.Message})
				} else {
					c.addAck(commandAck{ID: cmd.ID, OK: false, Message: "실행 중 앱이 종료됨 (결과 모름)"})
				}
				continue
			}
		}
		c.mu.Lock()
		if c.inflight == nil {
			c.inflight = map[string]bool{}
		}
		c.inflight[cmd.ID] = true
		c.mu.Unlock()
		c.wg.Add(1)
		select {
		case c.queue <- cmd:
		default:
			// full: drop without an ack; the server resends it after 2 minutes
			c.mu.Lock()
			delete(c.inflight, cmd.ID)
			c.mu.Unlock()
			c.wg.Done()
		}
	}
}

func (a *App) commandWorker() {
	for cmd := range a.cmd.queue {
		a.execCommand(cmd)
		a.cmd.mu.Lock()
		delete(a.cmd.inflight, cmd.ID)
		a.cmd.mu.Unlock()
		a.cmd.wg.Done()
	}
}

// execCommand runs one new command at most once: the id is saved to
// server.json BEFORE it runs, and it runs only if that save worked. If the app
// dies between the save and the run (or mid-run), the command is lost — the
// redelivery finds the id (Done=false) and is acked "결과 모름" instead of run.
// That is the at-most-once trade-off: a lost start/stop is safer than one run
// twice. The result is saved after the run (best effort) so a redelivery
// after a restart re-sends the real outcome.
func (a *App) execCommand(cmd remoteCommand) {
	summary := commandSummary(cmd)
	a.log.add("", "원격 명령 받음: "+summary)
	ok, msg, marked := false, "저장 실패", false
	if a.link != nil && a.link.markExecuted(cmd.ID) == nil {
		marked = true
		ok, msg = a.runCommand(cmd)
	}
	msg = ackMessage(a.redact(msg)) // every kind: no secret or URL query leaves the app
	if marked {
		if err := a.link.finishExecuted(cmd.ID, ok, msg); err != nil {
			a.log.fail("", "원격 명령 결과 저장 실패: "+err.Error())
		}
	}
	a.cmd.addAck(commandAck{ID: cmd.ID, OK: ok, Message: msg})
	if f := a.cmd.after; f != nil {
		a.cmd.after = nil
		if ok {
			go f() // e.g. the update: its last heartbeat carries this ack
		}
	}
	if ok {
		a.log.add("", fmt.Sprintf("원격 명령 완료: %s · %s", cmd.Kind, msg))
	} else {
		a.log.fail("", fmt.Sprintf("원격 명령 실패: %s · %s", cmd.Kind, msg))
	}
}

type startArgs struct {
	RegionID string `json:"regionId"`
	Cycles   int    `json:"cycles"`
	RestMin  int    `json:"restMin"`
}

// commandSummary is the kind plus short args for the log (no raw dump).
func commandSummary(cmd remoteCommand) string {
	if cmd.Kind != "start" {
		return cmd.Kind
	}
	var s startArgs
	if json.Unmarshal(cmd.Args, &s) != nil {
		return "start"
	}
	region := "전체"
	if ids := splitRegionIDs(s.RegionID); len(ids) == 1 {
		region = "그룹 " + clipRunes(ids[0], 64)
	} else if len(ids) > 1 {
		region = fmt.Sprintf("그룹 %d개", len(ids))
	}
	if s.Cycles == 1 {
		return fmt.Sprintf("start (%s · 한 번)", region)
	}
	return fmt.Sprintf("start (%s · %s · 휴식 %d분)", region, cyclesText(s.Cycles), s.RestMin)
}

// runCommand does what one command asks and returns its ack.
func (a *App) runCommand(cmd remoteCommand) (bool, string) {
	if a.blocked.Load() {
		return false, "차단됨"
	}
	h := a.cmd.hooks
	switch cmd.Kind {
	case "start":
		var s startArgs
		if len(cmd.Args) > 0 && json.Unmarshal(cmd.Args, &s) != nil {
			return false, "잘못된 명령"
		}
		if s.Cycles < 0 || s.Cycles > 1000 || s.RestMin < 0 || s.RestMin > 1440 {
			return false, "잘못된 명령"
		}
		if ids := splitRegionIDs(s.RegionID); len(ids) > 0 {
			if a.regions == nil {
				return false, "그룹을 찾을 수 없습니다"
			}
			for _, id := range ids {
				if _, ok := a.regions.get(id); !ok {
					return false, "그룹을 찾을 수 없습니다"
				}
			}
		}
		if a.currentWork().Phase != "idle" {
			return false, "이미 실행 중"
		}
		var err error
		if s.Cycles == 1 {
			if h.warmup != nil {
				err = h.warmup(s.RegionID)
			} else {
				err = a.StartWarmup(s.RegionID, nil)
			}
		} else if h.start != nil {
			err = h.start(s.RegionID, s.Cycles, s.RestMin)
		} else {
			err = a.StartRepeat(s.RegionID, s.Cycles, s.RestMin)
		}
		switch {
		case err == nil:
			return true, "시작함"
		case errors.Is(err, errRunning), errors.Is(err, errResuming),
			strings.Contains(err.Error(), "이미 쿠키 쌓기가 진행 중"):
			return false, "이미 실행 중"
		}
		return false, err.Error()
	case "stop":
		was := a.warmActive()
		_, statErr := os.Stat(a.rep.file())
		leftover := statErr == nil
		// StopRepeat also stops a one-shot run and a waiting resume.
		if h.stop != nil {
			h.stop()
		} else {
			a.StopRepeat()
		}
		if !was {
			if leftover {
				return true, "남은 반복 기록 지움"
			}
			return true, "실행 중이 아님"
		}
		return true, "중지함"
	case "finish_cycle":
		if !a.repeatOn() {
			return false, "반복 중이 아님"
		}
		if h.finish != nil {
			h.finish()
		} else {
			a.FinishCycleThenStop()
		}
		return true, "이번 사이클 끝나면 멈춤"
	case "update":
		msg, err := a.requestUpdate()
		if err != nil {
			return false, err.Error()
		}
		return true, msg
	}
	return false, "알 수 없는 명령"
}

// warmActive: a repeat (running, resting, starting, resuming) or a one-shot
// cookie-bot is on — what the stop command stops.
func (a *App) warmActive() bool {
	if _, ok := a.repeatStatus(); ok {
		return true
	}
	a.warm.mu.Lock()
	defer a.warm.mu.Unlock()
	return a.warm.busy
}

var urlQuery = regexp.MustCompile(`(https?://[^\s?#]*)[?#]\S*`)

// redact strips URL query strings and the loaded secrets (MMA_API_KEY, PC
// token, Antibrow key) from an error text before it goes to the server.
func (a *App) redact(s string) string {
	s = urlQuery.ReplaceAllString(s, "${1}")
	var secrets []string
	if a.link != nil {
		secrets = a.link.secrets()
	}
	if a.ab != nil && a.ab.key != nil {
		secrets = append(secrets, strings.TrimSpace(a.ab.key()))
	}
	for _, k := range secrets {
		if len(k) >= 4 {
			s = strings.ReplaceAll(s, k, "***")
		}
	}
	return s
}

// ackMessage is one line of at most 200 runes (the server and Telegram limit).
func ackMessage(s string) string {
	s = strings.Join(strings.Fields(s), " ")
	return clipRunes(s, maxAckMessage)
}

func clipRunes(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n])
}
