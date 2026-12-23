package machines

import (
	"bufio"
	"encoding/json"
	"errors"
	"io"
	"sync"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/wire"
)

var errConnectionLost = errors.New("Connection to ouid lost")

type answer struct {
	ok  json.RawMessage
	err error
}

// conn is this ouid as a client of another's, over whatever carries its lines.
type conn struct {
	hello   wire.Hello
	out     io.WriteCloser
	in      io.Closer
	writeMu sync.Mutex

	mu      sync.Mutex
	nextID  int64
	pending map[int64]chan answer
	closed  bool
	onPush  func(channel string, args []json.RawMessage)
	onClose []func()
}

type incoming struct {
	Hello *wire.Hello       `json:"hello"`
	Push  string            `json:"push"`
	Args  []json.RawMessage `json:"args"`
	ID    *int64            `json:"id"`
	Call  string            `json:"call"`
	OK    json.RawMessage   `json:"ok"`
	Error *string           `json:"error"`
}

// dialConn waits for the far end's hello. Lines that are not ours, as a login
// shell may print before the command runs, are passed over.
func dialConn(in io.ReadCloser, out io.WriteCloser, timeout time.Duration) (*conn, error) {
	c := &conn{out: out, in: in, pending: map[int64]chan answer{}}
	hello := make(chan error, 1)
	go c.read(in, hello)
	select {
	case err := <-hello:
		if err != nil {
			c.close()
			return nil, err
		}
		return c, nil
	case <-time.After(timeout):
		c.close()
		return nil, errors.New("ouid did not answer")
	}
}

func (c *conn) read(in io.Reader, hello chan<- error) {
	scanner := bufio.NewScanner(in)
	scanner.Buffer(make([]byte, 64*1024), 256*1024*1024)
	greeted := false
	for scanner.Scan() {
		var msg incoming
		if json.Unmarshal(scanner.Bytes(), &msg) != nil {
			continue
		}
		switch {
		case msg.Hello != nil:
			c.hello = *msg.Hello
			if !greeted {
				greeted = true
				hello <- nil
			}
		case !greeted:
		case msg.Push != "":
			c.mu.Lock()
			listener := c.onPush
			c.mu.Unlock()
			if listener != nil {
				listener(msg.Push, msg.Args)
			}
		case msg.ID != nil && msg.Call == "":
			c.mu.Lock()
			waiting := c.pending[*msg.ID]
			delete(c.pending, *msg.ID)
			c.mu.Unlock()
			if waiting == nil {
				continue
			}
			if msg.Error != nil {
				waiting <- answer{err: errors.New(*msg.Error)}
			} else {
				ok := msg.OK
				if ok == nil {
					ok = json.RawMessage("null")
				}
				waiting <- answer{ok: ok}
			}
		}
	}
	if !greeted {
		hello <- errConnectionLost
	}
	c.close()
}

func (c *conn) write(v any) error {
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	_, err := c.out.Write(wire.Line(v))
	return err
}

func (c *conn) invoke(channel string, args []json.RawMessage) (json.RawMessage, error) {
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return nil, errConnectionLost
	}
	c.nextID++
	id := c.nextID
	waiting := make(chan answer, 1)
	c.pending[id] = waiting
	c.mu.Unlock()
	if args == nil {
		args = []json.RawMessage{}
	}
	if err := c.write(map[string]any{"id": id, "call": channel, "args": args}); err != nil {
		c.close()
	}
	a := <-waiting
	return a.ok, a.err
}

// call is invoke with arguments as Go values.
func (c *conn) call(channel string, args ...any) (json.RawMessage, error) {
	raw := make([]json.RawMessage, len(args))
	for i, a := range args {
		b, err := json.Marshal(a)
		if err != nil {
			return nil, err
		}
		raw[i] = b
	}
	return c.invoke(channel, raw)
}

func (c *conn) send(channel string, args []json.RawMessage) {
	if args == nil {
		args = []json.RawMessage{}
	}
	if c.isClosed() {
		return
	}
	if err := c.write(map[string]any{"send": channel, "args": args}); err != nil {
		c.close()
	}
}

func (c *conn) has(channel string) bool {
	for _, ch := range c.hello.Invoke {
		if ch == channel {
			return true
		}
	}
	return false
}

func (c *conn) setPush(f func(channel string, args []json.RawMessage)) {
	c.mu.Lock()
	c.onPush = f
	c.mu.Unlock()
}

func (c *conn) whenClosed(f func()) {
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		f()
		return
	}
	c.onClose = append(c.onClose, f)
	c.mu.Unlock()
}

func (c *conn) isClosed() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.closed
}

func (c *conn) close() {
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return
	}
	c.closed = true
	pending := c.pending
	c.pending = map[int64]chan answer{}
	listeners := c.onClose
	c.onClose = nil
	c.mu.Unlock()
	for _, waiting := range pending {
		waiting <- answer{err: errConnectionLost}
	}
	_ = c.out.Close()
	_ = c.in.Close()
	for _, f := range listeners {
		f()
	}
}
