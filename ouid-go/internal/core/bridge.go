package core

import (
	"bufio"
	"errors"
	"io"
	"net"
	"os"
	"os/exec"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/paths"
	"github.com/ouijit/ouijit/ouid-go/internal/wire"
)

// StartServer starts this machine's ouid for a bridge that found none
// running; machines replaces it where ouid has to outlive an SSH login.
var StartServer = func(exe string, args []string) error {
	cmd := exec.Command(exe, args...)
	if err := cmd.Start(); err != nil {
		return err
	}
	return cmd.Process.Release()
}

// RunBridge connects stdin and stdout to this machine's ouid, starting it
// first if it is not running. A local ouid reaches a remote one this way, over SSH.
func RunBridge(o Options) error {
	Configure(o)
	socket := paths.SocketPath()
	if !Running(socket) {
		exe, err := os.Executable()
		if err != nil {
			return err
		}
		args := []string{}
		for _, a := range os.Args[1:] {
			if a != "--bridge" {
				args = append(args, a)
			}
		}
		if err := StartServer(exe, args); err != nil {
			return err
		}
		deadline := time.Now().Add(20 * time.Second)
		for !Running(socket) {
			if time.Now().After(deadline) {
				return errors.New("ouid did not start")
			}
			time.Sleep(100 * time.Millisecond)
		}
	}
	// ssh sets this only for a connection that forwards the user's agent.
	if agent := os.Getenv("SSH_AUTH_SOCK"); agent != "" {
		offerAgent(socket, agent)
	}
	conn, err := net.Dial("unix", socket)
	if err != nil {
		return err
	}
	go func() {
		_, _ = io.Copy(conn, os.Stdin)
		if uc, ok := conn.(*net.UnixConn); ok {
			_ = uc.CloseWrite()
		}
	}()
	_, _ = io.Copy(os.Stdout, conn)
	return nil
}

func offerAgent(socket, agent string) {
	conn, err := net.DialTimeout("unix", socket, 3*time.Second)
	if err != nil {
		return
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(10 * time.Second))
	_, _ = conn.Write(wire.Line(map[string]any{"id": 1, "call": "ouid:agent-socket", "args": []string{agent}}))
	reader := bufio.NewReader(conn)
	for i := 0; i < 2; i++ {
		if _, err := reader.ReadBytes('\n'); err != nil {
			return
		}
	}
}
