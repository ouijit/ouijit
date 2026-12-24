package cliapi

import (
	"crypto/rand"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/cliapi/sandbox"
	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
)

// AskFile is a script the command runs that the agent could have written, as the user is shown it.
type AskFile struct {
	Path     string `json:"path"`
	Contents string `json:"contents"`
	Size     int64  `json:"size"`
	Cut      bool   `json:"cut,omitempty"`
	Binary   bool   `json:"binary,omitempty"`
	Uncopied bool   `json:"uncopied,omitempty"`
}

// AskRun is what an ask would run on the host, resolved before the user sees it.
type AskRun struct {
	Command    string        `json:"command"`
	ScriptName string        `json:"scriptName,omitempty"`
	Cwd        string        `json:"cwd"`
	File       *AskFile      `json:"file,omitempty"`
	RunCommand string        `json:"runCommand,omitempty"`
	Wait       bool          `json:"wait,omitempty"`
	URL        string        `json:"url,omitempty"`
	Shell      bool          `json:"shell,omitempty"`
	Sandbox    *sandbox.Spec `json:"sandbox,omitempty"`
}

// Decision is an ask waiting on the user.
type Decision struct {
	ID        string `json:"id"`
	From      string `json:"from"`
	At        int64  `json:"at"`
	Kind      string `json:"kind"`
	Ask       AskRun `json:"ask"`
	Message   string `json:"message,omitempty"`
	Sandboxed bool   `json:"sandboxed,omitempty"`
}

type Choice struct {
	Kind      string `json:"kind"`
	Privately bool   `json:"privately,omitempty"`
}

// Answer is an ask as its asker hears it; run privately, it learns how the run ended and nothing it printed.
type Answer map[string]any

type askRecord struct {
	decision  Decision
	state     string
	privately bool
	exitCode  *int
	stopped   bool
	output    string
	startedAt int64
	endedAt   int64
	quiet     bool
	settle    func(Choice)
	onSettled func(Answer, bool)
	waiters   []chan struct{}
}

const askOutputLines = 100

var (
	asksMu sync.Mutex
	asks   = map[string]*askRecord{}
	order  []string
)

// AskChange is an ask as it stands after it moved.
type AskChange struct {
	Decision  Decision
	State     string
	Privately bool
	ExitCode  *int
	Stopped   bool
	Output    string
	StartedAt int64
	EndedAt   int64
}

// OnAskChange is set by chats: how the asking conversation shows the ask in its transcript.
var OnAskChange = func(AskChange) {}

// TellAsker is set by chats: how a conversation hears an ask it did not wait on came out.
var TellAsker = func(from string, ask AskRun, answer Answer, quiet bool) {}

func init() {
	ipc.Handle("decisions:list", func(ipc.Args) (any, error) { return pendingDecisions(), nil })
	ipc.Handle("decisions:decide", func(args ipc.Args) (any, error) {
		var choice Choice
		_ = args.Bind(1, &choice)
		return Decide(args.String(0), choice, false), nil
	})
	ipc.Handle("cli-asks:ended", func(args ipc.Args) (any, error) {
		var run struct {
			ExitCode *int   `json:"exitCode"`
			Output   string `json:"output"`
			Stopped  bool   `json:"stopped"`
		}
		_ = args.Bind(1, &run)
		ended(args.String(0), run.ExitCode, run.Output, run.Stopped)
		return nil, nil
	})
	ipc.Tap(func(channel string, _ []any) {
		if id, ok := strings.CutPrefix(channel, "pty:exit:"); ok {
			go DropDecisionsFrom(id)
		}
	})
}

func newID() string {
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:])
}

func pendingLocked() []Decision {
	out := []Decision{}
	for _, id := range order {
		if a := asks[id]; a.state == "pending" {
			out = append(out, a.decision)
		}
	}
	return out
}

func pendingDecisions() []Decision {
	asksMu.Lock()
	defer asksMu.Unlock()
	return pendingLocked()
}

func changeOf(a *askRecord) AskChange {
	return AskChange{Decision: a.decision, State: a.state, Privately: a.privately, ExitCode: a.exitCode,
		Stopped: a.stopped, Output: a.output, StartedAt: a.startedAt, EndedAt: a.endedAt}
}

func changed(change AskChange) {
	OnAskChange(change)
	ipc.Push("decisions:changed", pendingDecisions())
}

func answerOf(id string, a *askRecord) Answer {
	if a.state != "exited" {
		return Answer{"id": id, "status": a.state}
	}
	out := Answer{"id": id, "status": "exited", "exitCode": nil}
	if a.exitCode != nil {
		out["exitCode"] = *a.exitCode
	}
	if a.stopped {
		out["stopped"] = true
	}
	if a.privately {
		out["private"] = true
	} else {
		out["output"] = a.output
	}
	return out
}

// settledLocked wakes whoever waits on it; the caller tells onSettled after unlocking.
func settledLocked(a *askRecord) {
	for _, w := range a.waiters {
		close(w)
	}
	a.waiters = nil
}

func tellSettled(id string, a *askRecord) {
	asksMu.Lock()
	answer, quiet, on := answerOf(id, a), a.quiet, a.onSettled
	asksMu.Unlock()
	if on != nil {
		on(answer, quiet)
	}
}

// Hold keeps an ask until the user decides it; settle runs once with the choice.
func Hold(d Decision, settle func(Choice), onSettled func(Answer, bool)) string {
	id := newID()
	d.ID, d.At, d.Kind = id, time.Now().UnixMilli(), "ask"
	asksMu.Lock()
	a := &askRecord{decision: d, state: "pending", settle: settle, onSettled: onSettled}
	asks[id] = a
	order = append(order, id)
	change := changeOf(a)
	asksMu.Unlock()
	changed(change)
	return id
}

// Decide is once only: false when it was already decided, here or in another window.
func Decide(id string, choice Choice, quiet bool) bool {
	asksMu.Lock()
	a, ok := asks[id]
	if !ok || a.state != "pending" {
		asksMu.Unlock()
		return false
	}
	settle := a.settle
	a.settle = nil
	a.quiet = quiet
	if choice.Kind == "decline" {
		a.state = "declined"
		a.endedAt = time.Now().UnixMilli()
		settledLocked(a)
	} else {
		a.state = "running"
		a.privately = choice.Privately
		a.startedAt = time.Now().UnixMilli()
	}
	declined := a.state == "declined"
	change := changeOf(a)
	asksMu.Unlock()
	changed(change)
	if declined {
		tellSettled(id, a)
	}
	if settle != nil {
		settle(choice)
	}
	return true
}

func ended(id string, exitCode *int, output string, stopped bool) {
	asksMu.Lock()
	a, ok := asks[id]
	if !ok || a.state != "running" {
		asksMu.Unlock()
		return
	}
	a.state = "exited"
	a.exitCode = exitCode
	a.stopped = stopped
	if !a.privately {
		a.output = outputTail(output)
	}
	a.endedAt = time.Now().UnixMilli()
	settledLocked(a)
	change := changeOf(a)
	asksMu.Unlock()
	changed(change)
	tellSettled(id, a)
}

func outputTail(output string) string {
	lines := strings.Split(output, "\n")
	if len(lines) > askOutputLines {
		lines = lines[len(lines)-askOutputLines:]
	}
	return strings.TrimRight(strings.Join(lines, "\n"), " \t\n\r\v\f")
}

// StartedAs settles an approved ask that opened in a tab, or could not run at all.
func StartedAs(id, state string) {
	asksMu.Lock()
	a, ok := asks[id]
	if !ok || a.state != "running" {
		asksMu.Unlock()
		return
	}
	a.state = state
	a.endedAt = time.Now().UnixMilli()
	settledLocked(a)
	change := changeOf(a)
	asksMu.Unlock()
	changed(change)
	tellSettled(id, a)
}

func lookupAsk(id string) (Decision, Answer, bool) {
	asksMu.Lock()
	defer asksMu.Unlock()
	a, ok := asks[id]
	if !ok {
		return Decision{}, nil, false
	}
	return a.decision, answerOf(id, a), true
}

// AnswerWithin is its answer once declined, ended or opened, or as it stands after wait.
func AnswerWithin(id string, wait time.Duration) Answer {
	asksMu.Lock()
	a, ok := asks[id]
	if !ok {
		asksMu.Unlock()
		return Answer{"id": id}
	}
	if (a.state != "pending" && a.state != "running") || wait <= 0 {
		answer := answerOf(id, a)
		asksMu.Unlock()
		return answer
	}
	w := make(chan struct{})
	a.waiters = append(a.waiters, w)
	asksMu.Unlock()
	select {
	case <-w:
	case <-time.After(wait):
	}
	asksMu.Lock()
	defer asksMu.Unlock()
	return answerOf(id, a)
}

// DropDecisionsFrom declines what waits on a session that is gone.
func DropDecisionsFrom(from string) {
	asksMu.Lock()
	var ids []string
	for _, id := range order {
		if a := asks[id]; a.state == "pending" && a.decision.From == from {
			ids = append(ids, id)
		}
	}
	asksMu.Unlock()
	for _, id := range ids {
		Decide(id, Choice{Kind: "decline"}, true)
	}
}
