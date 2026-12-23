// Package server serves ouid's socket: a hello first, then calls, sends and
// pushes, one JSON message per line.
package server

import (
	"bufio"
	"encoding/json"
	"net"
	"os"
	"sync"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
	"github.com/ouijit/ouijit/ouid-go/internal/wire"
)

const (
	// A client whose backlog has not shrunk for this long has stopped reading; it reconnects and catches up.
	stallAfter = 15 * time.Second
	maxBacklog = 512 * 1024 * 1024

	recentCallTTL   = 5 * time.Minute
	recentCallLimit = 2000
	// A result this big is not kept once sent: it comes from a read, which can run again.
	keepResultBytes = 1024 * 1024
)

type Options struct {
	Version  string
	Draining func() bool
	// Closing, once true, leaves calls unanswered, so a client retries them on the next ouid.
	Closing func() bool
	// Gate holds a call until what it needs is ready.
	Gate func(channel string)
	// Route sends a call somewhere else first; handled false falls through to the local handler.
	Route func(channel string, args ipc.Args) (result any, err error, handled bool)
	// SendRoute likewise for sends.
	SendRoute func(channel string, args ipc.Args) bool
	// ExtraInvoke names channels answered by Route rather than a handler.
	ExtraInvoke func() []string
}

type reply struct {
	line []byte
	err  bool
}

type recentCall struct {
	done  chan struct{}
	reply reply
	at    time.Time
}

var (
	recentMu sync.Mutex
	recent   = map[string]*recentCall{}
	order    []string
)

// answerOnce runs a call a client retried after losing its reply only once.
func answerOnce(rid string, run func() reply) reply {
	if rid == "" {
		return run()
	}
	recentMu.Lock()
	now := time.Now()
	for len(order) > 0 {
		head := recent[order[0]]
		if head != nil && now.Sub(head.at) < recentCallTTL && len(order) <= recentCallLimit {
			break
		}
		delete(recent, order[0])
		order = order[1:]
	}
	if seen, ok := recent[rid]; ok {
		recentMu.Unlock()
		<-seen.done
		return seen.reply
	}
	entry := &recentCall{done: make(chan struct{}), at: now}
	recent[rid] = entry
	order = append(order, rid)
	recentMu.Unlock()
	entry.reply = run()
	close(entry.done)
	if len(entry.reply.line) > keepResultBytes {
		recentMu.Lock()
		delete(recent, rid)
		recentMu.Unlock()
	}
	return entry.reply
}

func Hello(opts Options, id string) wire.Hello {
	host, _ := os.Hostname()
	invoke := ipc.InvokeChannels()
	if opts.ExtraInvoke != nil {
		seen := map[string]bool{}
		for _, c := range invoke {
			seen[c] = true
		}
		for _, c := range opts.ExtraInvoke() {
			if !seen[c] {
				invoke = append(invoke, c)
				seen[c] = true
			}
		}
	}
	draining := false
	if opts.Draining != nil {
		draining = opts.Draining()
	}
	return wire.Hello{
		Generation: wire.Generation,
		ID:         id,
		Version:    opts.Version,
		Pid:        os.Getpid(),
		Host:       host,
		Invoke:     invoke,
		Send:       ipc.SendChannels(),
		Draining:   draining,
	}
}

// writer queues lines toward one client, and gives up on one that stopped reading.
type writer struct {
	mu       sync.Mutex
	cond     *sync.Cond
	queue    [][]byte
	bytes    int
	progress time.Time
	closed   bool
	conn     net.Conn
}

func newWriter(conn net.Conn) *writer {
	w := &writer{conn: conn, progress: time.Now()}
	w.cond = sync.NewCond(&w.mu)
	go w.pump()
	return w
}

func (w *writer) write(line []byte) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.closed {
		return
	}
	if w.bytes == 0 {
		w.progress = time.Now()
	}
	if w.bytes > maxBacklog || time.Since(w.progress) > stallAfter {
		w.closed = true
		w.conn.Close()
		w.cond.Broadcast()
		return
	}
	w.queue = append(w.queue, line)
	w.bytes += len(line)
	w.cond.Signal()
}

func (w *writer) pump() {
	for {
		w.mu.Lock()
		for len(w.queue) == 0 && !w.closed {
			w.cond.Wait()
		}
		if w.closed {
			w.mu.Unlock()
			return
		}
		line := w.queue[0]
		w.queue = w.queue[1:]
		w.mu.Unlock()
		if _, err := w.conn.Write(line); err != nil {
			w.close()
			return
		}
		w.mu.Lock()
		w.bytes -= len(line)
		w.progress = time.Now()
		w.mu.Unlock()
	}
}

func (w *writer) close() {
	w.mu.Lock()
	w.closed = true
	w.cond.Broadcast()
	w.mu.Unlock()
}

var (
	writersMu sync.Mutex
	writers   = map[*writer]bool{}
)

func track(w *writer) func() {
	writersMu.Lock()
	writers[w] = true
	writersMu.Unlock()
	return func() {
		writersMu.Lock()
		delete(writers, w)
		writersMu.Unlock()
	}
}

// Flush waits until what is queued toward every client is written, or timeout.
func Flush(timeout time.Duration) {
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		writersMu.Lock()
		pending := false
		for w := range writers {
			w.mu.Lock()
			if !w.closed && w.bytes > 0 {
				pending = true
			}
			w.mu.Unlock()
		}
		writersMu.Unlock()
		if !pending {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
}

// Serve talks to one client until it goes.
var (
	clientsMu  sync.Mutex
	clients    int
	clientSeen = time.Now()
)

// Clients is how many clients are connected, and when one last connected or left.
func Clients() (int, time.Time) {
	clientsMu.Lock()
	defer clientsMu.Unlock()
	return clients, clientSeen
}

func countClient(delta int) {
	clientsMu.Lock()
	clients += delta
	clientSeen = time.Now()
	clientsMu.Unlock()
}

func Serve(conn net.Conn, opts Options, id string) {
	countClient(1)
	defer countClient(-1)
	w := newWriter(conn)
	defer track(w)()
	w.write(wire.Line(map[string]any{"hello": Hello(opts, id)}))
	unsubscribe := ipc.OnPush(func(channel string, args []any) { w.write(wire.Push(channel, args)) })
	defer func() {
		unsubscribe()
		w.close()
		conn.Close()
	}()
	scanner := bufio.NewScanner(conn)
	scanner.Buffer(make([]byte, 64*1024), 256*1024*1024)
	for scanner.Scan() {
		line := scanner.Bytes()
		if len(line) == 0 {
			continue
		}
		var msg wire.Incoming
		if json.Unmarshal(line, &msg) != nil {
			continue
		}
		if msg.Call != "" && msg.ID != nil {
			if opts.Closing != nil && opts.Closing() {
				continue
			}
			id := *msg.ID
			go func() {
				r := answerOnce(msg.Rid, func() reply { return call(opts, id, msg.Call, ipc.Args(msg.Args)) })
				if r.err && opts.Closing != nil && opts.Closing() {
					return
				}
				w.write(r.line)
			}()
		} else if msg.Send != "" {
			args := ipc.Args(msg.Args)
			if opts.SendRoute != nil && opts.SendRoute(msg.Send, args) {
				continue
			}
			ipc.Send(msg.Send, args)
		}
	}
}

func call(opts Options, id int64, channel string, args ipc.Args) (r reply) {
	defer func() {
		if p := recover(); p != nil {
			r = reply{line: wire.ReplyError(id, toMessage(p)), err: true}
		}
	}()
	if opts.Gate != nil {
		opts.Gate(channel)
	}
	var result any
	var err error
	handled := false
	if opts.Route != nil {
		result, err, handled = opts.Route(channel, args)
	}
	if !handled {
		result, err = ipc.Invoke(channel, args)
	}
	if err != nil {
		return reply{line: wire.ReplyError(id, err.Error()), err: true}
	}
	return reply{line: wire.Reply(id, result)}
}

func toMessage(p any) string {
	if e, ok := p.(error); ok {
		return e.Error()
	}
	if s, ok := p.(string); ok {
		return s
	}
	return "internal error"
}

// Listen serves socketPath, private to this user.
func Listen(socketPath string, opts Options, id string) (net.Listener, error) {
	_ = os.Remove(socketPath)
	ln, err := net.Listen("unix", socketPath)
	if err != nil {
		return nil, err
	}
	_ = os.Chmod(socketPath, 0o600)
	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			go Serve(conn, opts, id)
		}
	}()
	return ln, nil
}
