package automations

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strings"
	"sync"
	"syscall"

	"github.com/ouijit/ouijit/ouid-go/internal/api"
	"github.com/ouijit/ouijit/ouid-go/internal/auth"
	"github.com/ouijit/ouijit/ouid-go/internal/core"
	"github.com/ouijit/ouijit/ouid-go/internal/paths"
)

const outputKept = 64 * 1024

type commandResult struct {
	code   *int
	signal string
	stdout string
	output string
}

type runningCommand struct{ cmd *exec.Cmd }

// stop ends the command's process group, so what it started goes too.
func (c *runningCommand) stop() {
	if c.cmd.Process == nil {
		return
	}
	if err := syscall.Kill(-c.cmd.Process.Pid, syscall.SIGTERM); err != nil {
		_ = c.cmd.Process.Signal(syscall.SIGTERM)
	}
}

type tail struct {
	mu       *sync.Mutex
	stdout   *[]byte
	output   *[]byte
	isStdout bool
}

func keep(b []byte) []byte {
	if len(b) > outputKept {
		return b[len(b)-outputKept:]
	}
	return b
}

func (t tail) Write(p []byte) (int, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.isStdout {
		*t.stdout = keep(append(*t.stdout, p...))
	}
	*t.output = keep(append(*t.output, p...))
	return len(p), nil
}

// sessionEnv is the OUIJIT_* contract every session process gets: its id and
// API token, so the ouijit CLI inside it reaches the API as that session.
func sessionEnv(sessionID, token string) []string {
	core.EnvLoaded.Wait()
	wrapper := paths.WrapperBinDir()
	env := []string{}
	for _, kv := range os.Environ() {
		if !strings.HasPrefix(kv, "OUIJIT_") && !strings.HasPrefix(kv, "PATH=") {
			env = append(env, kv)
		}
	}
	return append(env,
		"OUIJIT_SESSION_ID="+sessionID,
		fmt.Sprintf("OUIJIT_API_URL=http://127.0.0.1:%d", api.Port()),
		"OUIJIT_API_TOKEN="+token,
		"OUIJIT_WRAPPER_DIR="+wrapper,
		"PATH="+wrapper+":"+os.Getenv("PATH"),
		"OUIJIT_USER_DATA="+paths.UserData(),
	)
}

func tokenScope(d *Definition) auth.Scope {
	if sandboxSpec(d) != nil {
		return auth.Sandbox
	}
	return auth.Host
}

func shellCommand(d *Definition, script string, env []string) (*exec.Cmd, error) {
	argv, dir := []string{"/bin/sh", "-c", script}, startIn(d)
	if spec := sandboxSpec(d); spec != nil {
		if SandboxLaunch == nil {
			return nil, errors.New("Sandboxed commands aren’t available on this machine")
		}
		project := d.projectPath()
		if project == "" {
			project = dir
		}
		var err error
		if argv, env, dir, err = SandboxLaunch(argv, env, spec, project, dir); err != nil {
			return nil, err
		}
	}
	cmd := exec.Command(argv[0], argv[1:]...)
	cmd.Dir = dir
	cmd.Env = env
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	return cmd, nil
}

// runCommand runs a run's command where its agent would: the same folder and CLI access.
func runCommand(d *Definition, runID string, extra []string, started func(*runningCommand)) (commandResult, error) {
	token := auth.Issue(runID, tokenScope(d))
	defer auth.Revoke(runID)
	cmd, err := shellCommand(d, d.Command, append(sessionEnv(runID, token), extra...))
	if err != nil {
		return commandResult{}, err
	}
	var mu sync.Mutex
	var stdout, output []byte
	cmd.Stdout = tail{mu: &mu, stdout: &stdout, output: &output, isStdout: true}
	cmd.Stderr = tail{mu: &mu, stdout: &stdout, output: &output}
	if err := cmd.Start(); err != nil {
		return commandResult{}, err
	}
	started(&runningCommand{cmd})
	err = cmd.Wait()
	result := commandResult{stdout: string(stdout), output: string(output)}
	var exit *exec.ExitError
	if err != nil && !errors.As(err, &exit) {
		return result, err
	}
	state := cmd.ProcessState
	if ws, ok := state.Sys().(syscall.WaitStatus); ok && ws.Signaled() {
		result.signal = signalName(ws.Signal())
		return result, nil
	}
	code := state.ExitCode()
	result.code = &code
	return result, nil
}

func signalName(s syscall.Signal) string {
	names := map[syscall.Signal]string{syscall.SIGTERM: "SIGTERM", syscall.SIGKILL: "SIGKILL",
		syscall.SIGINT: "SIGINT", syscall.SIGHUP: "SIGHUP", syscall.SIGQUIT: "SIGQUIT", syscall.SIGABRT: "SIGABRT",
		syscall.SIGPIPE: "SIGPIPE", syscall.SIGSEGV: "SIGSEGV"}
	if n, ok := names[s]; ok {
		return n
	}
	return fmt.Sprintf("signal %d", int(s))
}

func lastLine(text string) string {
	lines := strings.Split(text, "\n")
	for i := len(lines) - 1; i >= 0; i-- {
		if strings.TrimSpace(lines[i]) != "" {
			return cut(strings.TrimSpace(lines[i]), 200)
		}
	}
	return ""
}
