package agent

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"sync"
)

type RPCError struct {
	Code    int             `json:"code"`
	Message string          `json:"message"`
	Data    json.RawMessage `json:"data,omitempty"`
}

func (e *RPCError) Error() string { return e.Message }

type RPCHandlers struct {
	// Notification runs on the reading goroutine, in order with responses.
	Notification func(method string, params json.RawMessage)
	// Request runs on a goroutine of its own; an *RPCError replies with that error.
	Request func(method string, params json.RawMessage) (any, error)
}

// RPC is JSON-RPC 2.0 over newline-delimited stdio. codex app-server leaves
// "jsonrpc" off and accepts ours without it, so Envelope decides whether we send one.
type RPC struct {
	w        io.Writer
	handlers RPCHandlers
	envelope bool
	log      func(string, ...any)
	mu       sync.Mutex
	nextID   int64
	pending  map[string]func(json.RawMessage, error)
	closed   error
}

func NewRPC(proc *Process, handlers RPCHandlers, envelope bool, log func(string, ...any)) *RPC {
	r := &RPC{w: proc.Stdin, handlers: handlers, envelope: envelope, log: log, nextID: 1, pending: map[string]func(json.RawMessage, error){}}
	go func() {
		Lines(proc.Stdout, r.receive)
		<-proc.Done()
		r.fail(fmt.Errorf("agent exited (code %s)", exitWords(proc.ExitCode())))
	}()
	return r
}

func exitWords(code int) string {
	if code < 0 {
		return "signal"
	}
	return fmt.Sprint(code)
}

// Go sends a request and calls done with its result on the reading goroutine.
func (r *RPC) Go(method string, params any, done func(json.RawMessage, error)) {
	r.mu.Lock()
	if r.closed != nil {
		err := r.closed
		r.mu.Unlock()
		done(nil, err)
		return
	}
	id := r.nextID
	r.nextID++
	r.pending[fmt.Sprint(id)] = done
	r.mu.Unlock()
	msg := map[string]any{"id": id, "method": method}
	if params != nil {
		msg["params"] = params
	}
	r.write(msg)
}

// Call sends a request and waits for its result. Never call it from a notification.
func (r *RPC) Call(method string, params any) (json.RawMessage, error) {
	ch := make(chan struct {
		v   json.RawMessage
		err error
	}, 1)
	r.Go(method, params, func(v json.RawMessage, err error) {
		ch <- struct {
			v   json.RawMessage
			err error
		}{v, err}
	})
	res := <-ch
	return res.v, res.err
}

func (r *RPC) Notify(method string, params any) {
	r.mu.Lock()
	closed := r.closed != nil
	r.mu.Unlock()
	if closed {
		return
	}
	msg := map[string]any{"method": method}
	if params != nil {
		msg["params"] = params
	}
	r.write(msg)
}

func (r *RPC) Dispose() { r.fail(errors.New("session closed")) }

func (r *RPC) write(msg map[string]any) {
	if r.envelope {
		msg["jsonrpc"] = "2.0"
	}
	b, err := json.Marshal(msg)
	if err != nil {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	_, _ = r.w.Write(append(b, '\n'))
}

func (r *RPC) fail(err error) {
	r.mu.Lock()
	if r.closed != nil {
		r.mu.Unlock()
		return
	}
	r.closed = err
	pending := r.pending
	r.pending = map[string]func(json.RawMessage, error){}
	r.mu.Unlock()
	for _, done := range pending {
		done(nil, err)
	}
}

func (r *RPC) receive(line string) {
	var msg struct {
		ID     json.RawMessage `json:"id"`
		Method string          `json:"method"`
		Params json.RawMessage `json:"params"`
		Result json.RawMessage `json:"result"`
		Error  *RPCError       `json:"error"`
	}
	if err := json.Unmarshal([]byte(line), &msg); err != nil {
		if r.log != nil {
			r.log("non-JSON line from agent", "line", truncate(line, 200))
		}
		return
	}
	hasID := len(msg.ID) > 0 && string(msg.ID) != "null"
	switch {
	case msg.Method != "" && hasID:
		go r.answer(msg.ID, msg.Method, msg.Params)
	case msg.Method != "":
		if r.handlers.Notification != nil {
			r.handlers.Notification(msg.Method, msg.Params)
		}
	case hasID:
		key := idKey(msg.ID)
		r.mu.Lock()
		done, ok := r.pending[key]
		delete(r.pending, key)
		r.mu.Unlock()
		if !ok {
			return
		}
		if msg.Error != nil {
			done(nil, msg.Error)
		} else {
			if len(msg.Result) == 0 {
				msg.Result = json.RawMessage("null")
			}
			done(msg.Result, nil)
		}
	}
}

func idKey(raw json.RawMessage) string {
	var v any
	if json.Unmarshal(raw, &v) != nil {
		return string(raw)
	}
	switch t := v.(type) {
	case float64:
		return fmt.Sprint(int64(t))
	default:
		return fmt.Sprint(t)
	}
}

func (r *RPC) answer(id json.RawMessage, method string, params json.RawMessage) {
	var result any
	var err error
	if r.handlers.Request != nil {
		result, err = r.handlers.Request(method, params)
	} else {
		err = &RPCError{Code: -32601, Message: "no handler for " + method}
	}
	r.mu.Lock()
	closed := r.closed != nil
	r.mu.Unlock()
	if closed {
		return
	}
	if err != nil {
		var rpcErr *RPCError
		if !errors.As(err, &rpcErr) {
			rpcErr = &RPCError{Code: -32603, Message: err.Error()}
		}
		r.write(map[string]any{"id": id, "error": rpcErr})
		return
	}
	if result == nil {
		result = json.RawMessage("null")
	}
	r.write(map[string]any{"id": id, "result": result})
}

func truncate(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[:n]
}
