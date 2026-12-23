// Package window asks the app's window for what only it holds: a terminal's
// tags and panels, opening a terminal, an ask the user answers. ouid pushes
// `cli:<kind>-op` with a request id, and the window settles it with
// `cli-<kind>s:respond`.
package window

import (
	"encoding/json"
	"sync"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
)

// Timeout is the window's terminal-ready wait plus two seconds.
const Timeout = 12 * time.Second

type Response map[string]any

func (r Response) OK() bool { ok, _ := r["ok"].(bool); return ok }

func (r Response) Error() string { e, _ := r["error"].(string); return e }

var (
	mu      sync.Mutex
	next    int64 = 1
	pending       = map[int64]chan Response{}
)

func settle(args ipc.Args) (any, error) {
	id := args.Int(0)
	var response Response
	_ = args.Bind(1, &response)
	mu.Lock()
	ch, ok := pending[id]
	delete(pending, id)
	mu.Unlock()
	if ok {
		ch <- response
	}
	return nil, nil
}

func init() {
	for _, channel := range []string{"cli-panels:respond", "cli-tags:respond", "cli-terminals:respond", "cli-asks:respond", "capture:shot"} {
		ipc.Handle(channel, settle)
	}
}

// Request pushes `push` with op and a request id, and waits for the window's
// answer; with no window connected, or none in time, it answers not ok.
// timeoutResponse, when given, is what a request that times out answers.
func Request(push string, op map[string]any, timeout time.Duration, timeoutResponse Response) Response {
	if !ipc.HasClients() {
		return Response{"ok": false, "error": "Ouijit window is not available"}
	}
	if timeout == 0 {
		timeout = Timeout
	}
	ch := make(chan Response, 1)
	mu.Lock()
	id := next
	next++
	pending[id] = ch
	mu.Unlock()
	payload := map[string]any{"requestId": id}
	for k, v := range op {
		payload[k] = v
	}
	ipc.Push(push, payload)
	select {
	case r := <-ch:
		if r == nil {
			r = Response{"ok": false}
		}
		return r
	case <-time.After(timeout):
		mu.Lock()
		delete(pending, id)
		mu.Unlock()
		if timeoutResponse != nil {
			return timeoutResponse
		}
		return Response{"ok": false, "error": "Ouijit window did not respond — try again in a moment"}
	}
}

func Panel(op map[string]any) Response    { return Request("cli:panel-op", op, 0, nil) }
func Terminal(op map[string]any) Response { return Request("cli:terminal-op", op, 0, nil) }
func Tag(op map[string]any) Response      { return Request("cli:tag-op", op, 0, nil) }
func AskRun(op map[string]any) Response   { return Request("cli:ask-op", op, 0, nil) }

// Decode reads a response field into v.
func (r Response) Decode(key string, v any) error {
	b, err := json.Marshal(r[key])
	if err != nil {
		return err
	}
	return json.Unmarshal(b, v)
}
