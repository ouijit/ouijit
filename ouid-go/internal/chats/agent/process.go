package agent

import (
	"bufio"
	"errors"
	"io"
	"os/exec"
	"strings"
	"sync"
	"syscall"
	"time"
)

// Launch is a process as it will be run: sandboxed and with its whole environment.
type Launch struct {
	File string            `json:"file"`
	Args []string          `json:"args"`
	Cwd  string            `json:"cwd"`
	Env  map[string]string `json:"env"`
}

// Process is a running agent with piped stdio, leading its own process
// group so a kill takes its tools' subprocesses with it.
type Process struct {
	cmd    *exec.Cmd
	Stdin  io.WriteCloser
	Stdout io.Reader
	done   chan struct{}
	code   int
	mu     sync.Mutex
	tail   []byte
	stderr chan struct{}
}

const tailLimit = 4096

func StartProcess(l Launch) (*Process, error) {
	cmd := exec.Command(l.File, l.Args...)
	cmd.Dir = l.Cwd
	env := make([]string, 0, len(l.Env))
	for k, v := range l.Env {
		env = append(env, k+"="+v)
	}
	cmd.Env = env
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	p := &Process{cmd: cmd, Stdin: stdin, Stdout: stdout, done: make(chan struct{}), stderr: make(chan struct{})}
	go func() {
		buf := make([]byte, 4096)
		for {
			n, err := stderr.Read(buf)
			if n > 0 {
				p.mu.Lock()
				p.tail = append(p.tail, buf[:n]...)
				if len(p.tail) > tailLimit {
					p.tail = p.tail[len(p.tail)-tailLimit:]
				}
				p.mu.Unlock()
			}
			if err != nil {
				close(p.stderr)
				return
			}
		}
	}()
	go func() {
		err := cmd.Wait()
		code := 0
		var exit *exec.ExitError
		if errors.As(err, &exit) {
			code = exit.ExitCode()
		} else if err != nil {
			code = 1
		}
		p.mu.Lock()
		p.code = code
		p.mu.Unlock()
		close(p.done)
	}()
	return p, nil
}

func (p *Process) Pid() int { return p.cmd.Process.Pid }

func (p *Process) Done() <-chan struct{} { return p.done }

// ExitCode is -1 for a process a signal ended.
func (p *Process) ExitCode() int {
	<-p.done
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.code
}

func (p *Process) Exited() bool {
	select {
	case <-p.done:
		return true
	default:
		return false
	}
}

// StderrTail is the last few KB it printed to stderr, waiting a moment for the stream to close once it has exited.
func (p *Process) StderrTail() string {
	if p.Exited() {
		select {
		case <-p.stderr:
		case <-time.After(500 * time.Millisecond):
		}
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	return strings.TrimSpace(string(p.tail))
}

func (p *Process) Kill(sig syscall.Signal) {
	if p.Exited() {
		return
	}
	if err := syscall.Kill(-p.cmd.Process.Pid, sig); err != nil {
		_ = p.cmd.Process.Signal(sig)
	}
}

// Terminate asks it to go, and kills it after grace.
func (p *Process) Terminate(grace time.Duration) {
	if p.Exited() {
		return
	}
	p.Kill(syscall.SIGTERM)
	select {
	case <-p.done:
	case <-time.After(grace):
		p.Kill(syscall.SIGKILL)
		<-p.done
	}
}

// Lines calls handle with each line of r, split on LF alone, until r ends.
func Lines(r io.Reader, handle func(line string)) {
	reader := bufio.NewReaderSize(r, 1<<16)
	for {
		line, err := reader.ReadString('\n')
		line = strings.TrimSuffix(strings.TrimSuffix(line, "\n"), "\r")
		if strings.TrimSpace(line) != "" {
			handle(line)
		}
		if err != nil {
			return
		}
	}
}
