package terminals

import (
	"bufio"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"sync"
	"syscall"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/paths"
)

// The holder's side of src/ouid/holder.c, which documents the frames.
const (
	frameHello   = 1
	frameInput   = 3
	frameResize  = 4
	frameSignal  = 5
	frameRelease = 6
	frameWelcome = 101
	frameTail    = 102
	frameOutput  = 103
	frameExited  = 106
)

// The holder reads a frame into a 64 KiB buffer.
const maxInput = 32 * 1024

type welcome struct {
	Version int  `json:"version"`
	Pid     int  `json:"pid"`
	Cols    int  `json:"cols"`
	Rows    int  `json:"rows"`
	Exited  bool `json:"exited"`
	Code    int  `json:"code"`
	Signal  int  `json:"signal"`
}

type exit struct {
	Code   int `json:"code"`
	Signal int `json:"signal"`
}

func (e exit) status() int {
	if e.Signal != 0 {
		return 128 + e.Signal
	}
	return e.Code
}

// A link is ouid's connection to one holder. Output and the exit arrive on
// the reader goroutine Start begins; close is called once the socket goes.
type link struct {
	conn    net.Conn
	reader  *bufio.Reader
	writeMu sync.Mutex
	evMu    sync.Mutex
	ev      linkEvents
}

type linkEvents struct {
	// output is called with every OUTPUT frame; more is whether another frame is already buffered.
	output func(data []byte, more bool)
	exited func(exit)
	closed func()
}

// holderBinary is the one beside ouid's own executable on a Mac, since that
// one is signed as ouid and its terminals share ouid's privacy grants.
func holderBinary() string {
	if runtime.GOOS == "darwin" {
		if exe, err := os.Executable(); err == nil {
			beside := filepath.Join(filepath.Dir(exe), "ouijit-holder")
			if _, err := os.Stat(beside); err == nil {
				return beside
			}
		}
	}
	return paths.Bundled("ouijit-holder")
}

type holderSpawn struct {
	socket     string
	cols, rows int
	cwd        string
	file       string
	args       []string
	env        []string
}

// spawnHolder starts a holder in a session of its own, so it outlives ouid,
// and attaches to it.
func spawnHolder(spec holderSpawn) (*link, welcome, []byte, error) {
	argv := append([]string{spec.socket, fmt.Sprint(spec.cols), fmt.Sprint(spec.rows), spec.cwd, "--", spec.file}, spec.args...)
	cmd := exec.Command(holderBinary(), argv...)
	cmd.Env = spec.env
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := cmd.Start(); err != nil {
		return nil, welcome{}, nil, err
	}
	exited := make(chan error, 1)
	go func() { exited <- cmd.Wait() }()
	deadline := time.Now().Add(5 * time.Second)
	for {
		l, w, tail, err := attachHolder(spec.socket)
		if err == nil {
			return l, w, tail, nil
		}
		select {
		case werr := <-exited:
			return nil, welcome{}, nil, fmt.Errorf("terminal holder exited with %s", exitDescription(werr))
		default:
		}
		if time.Now().After(deadline) || !notListening(err) {
			return nil, welcome{}, nil, err
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func exitDescription(err error) string {
	var ee *exec.ExitError
	if errors.As(err, &ee) {
		return fmt.Sprint(ee.ExitCode())
	}
	if err == nil {
		return "0"
	}
	return err.Error()
}

func notListening(err error) bool {
	return errors.Is(err, syscall.ENOENT) || errors.Is(err, syscall.ECONNREFUSED)
}

// attachHolder attaches to the holder at socket; any client it had is let go.
func attachHolder(socket string) (*link, welcome, []byte, error) {
	conn, err := net.DialTimeout("unix", socket, 3*time.Second)
	if err != nil {
		return nil, welcome{}, nil, err
	}
	l := &link{conn: conn, reader: bufio.NewReaderSize(conn, 64*1024)}
	l.frame(frameHello, nil)
	_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	var w *welcome
	for {
		kind, payload, err := l.next()
		if err != nil {
			conn.Close()
			return nil, welcome{}, nil, err
		}
		if kind == frameWelcome {
			w = &welcome{}
			if err := json.Unmarshal(payload, w); err != nil {
				conn.Close()
				return nil, welcome{}, nil, err
			}
		} else if kind == frameTail && w != nil {
			_ = conn.SetReadDeadline(time.Time{})
			return l, *w, payload, nil
		}
	}
}

func (l *link) next() (byte, []byte, error) {
	var header [5]byte
	if _, err := io.ReadFull(l.reader, header[:]); err != nil {
		return 0, nil, err
	}
	payload := make([]byte, binary.LittleEndian.Uint32(header[1:]))
	if _, err := io.ReadFull(l.reader, payload); err != nil {
		return 0, nil, err
	}
	return header[0], payload, nil
}

// start delivers output and the exit, beginning with what arrived since the handshake.
func (l *link) start(ev linkEvents) {
	l.on(ev)
	go func() {
		for {
			kind, payload, err := l.next()
			ev := l.events()
			if err != nil {
				l.conn.Close()
				if ev.closed != nil {
					ev.closed()
				}
				return
			}
			switch kind {
			case frameOutput:
				if ev.output != nil {
					ev.output(payload, l.reader.Buffered() >= 5)
				}
			case frameExited:
				var e exit
				_ = json.Unmarshal(payload, &e)
				if ev.exited != nil {
					ev.exited(e)
				}
			}
		}
	}()
}

// on replaces whoever hears this link's events.
func (l *link) on(ev linkEvents) {
	l.evMu.Lock()
	l.ev = ev
	l.evMu.Unlock()
}

func (l *link) events() linkEvents {
	l.evMu.Lock()
	defer l.evMu.Unlock()
	return l.ev
}

func (l *link) frame(kind byte, payload []byte) {
	buf := make([]byte, 5+len(payload))
	buf[0] = kind
	binary.LittleEndian.PutUint32(buf[1:], uint32(len(payload)))
	copy(buf[5:], payload)
	l.writeMu.Lock()
	defer l.writeMu.Unlock()
	_ = l.conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
	_, _ = l.conn.Write(buf)
}

func (l *link) input(data []byte) {
	for at := 0; at < len(data); at += maxInput {
		l.frame(frameInput, data[at:min(at+maxInput, len(data))])
	}
}

func (l *link) resize(cols, rows int) {
	var p [4]byte
	binary.LittleEndian.PutUint16(p[0:], uint16(cols))
	binary.LittleEndian.PutUint16(p[2:], uint16(rows))
	l.frame(frameResize, p[:])
}

func (l *link) signal(sig syscall.Signal) {
	var p [4]byte
	binary.LittleEndian.PutUint32(p[:], uint32(int32(sig)))
	l.frame(frameSignal, p[:])
}

// release ends the holder: hanging up a program still running, or after its exit has been heard.
func (l *link) release() {
	l.frame(frameRelease, nil)
	if uc, ok := l.conn.(*net.UnixConn); ok {
		_ = uc.CloseWrite()
	}
}

// detach lets go without ending anything; the holder waits for the next ouid.
func (l *link) detach() { l.conn.Close() }
