package agent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"syscall"
	"time"
)

// pi's own lock on its trust store is proper-lockfile's: a directory beside the file.
const piLockTries = 50

// piMcp is pi's MCP servers. RPC mode reports none of them, so `pi mcp list`
// is asked, in the session's own sandbox since it starts the servers to check
// them. pi reads its config only when it starts, so a change relaunches it.
type piMcp struct {
	ctx    Context
	binary string
}

func (m *piMcp) do(action map[string]any) (string, error) {
	a := J(action)
	scope := a.S("scope")
	switch a.S("kind") {
	case "refresh":
		m.refresh()
		return "", nil
	case "add":
		return "", m.add(a.Obj("spec"), scope)
	case "remove":
		return "", m.remove(a.S("name"), scope)
	case "approve":
		return "", m.approve()
	case "sign-in":
		m.signIn(a.S("name"))
		return "", nil
	}
	return "", fmt.Errorf("unknown MCP action %s", a.S("kind"))
}

// run is a pi command in the session's sandbox, failing with what it printed.
func (m *piMcp) run(args ...string) (string, error) {
	proc, err := m.ctx.Spawn(Spawn{Command: m.binary, Args: args, Cwd: m.ctx.Cwd})
	if err != nil {
		return "", err
	}
	timer := time.AfterFunc(30*time.Second, func() { proc.Kill(syscall.SIGTERM) })
	defer timer.Stop()
	_ = proc.Stdin.Close()
	out, _ := io.ReadAll(proc.Stdout)
	if code := proc.ExitCode(); code != 0 {
		if tail := proc.StderrTail(); tail != "" {
			return "", errors.New(tail)
		}
		if text := strings.TrimSpace(string(out)); text != "" {
			return "", errors.New(text)
		}
		return "", fmt.Errorf("%s exited (code %s)", m.binary, exitWords(code))
	}
	return string(out), nil
}

func (m *piMcp) refresh() {
	out, err := m.run("mcp", "list", "--json")
	var listed struct {
		Servers []J `json:"servers"`
	}
	if err == nil {
		err = json.Unmarshal([]byte(out), &listed)
	}
	if err != nil {
		m.ctx.Sink.Log("pi mcp list failed", "error", err.Error())
		return
	}
	servers := []any{}
	names := map[string]bool{}
	for _, server := range listed.Servers {
		state := "failed"
		switch server.S("state") {
		case "connected", "needs-auth":
			state = server.S("state")
		}
		if v, ok := server["enabled"].(bool); ok && !v {
			state = "disabled"
		}
		scope := "project"
		if server.S("scope") == "global" {
			scope = "user"
		}
		entry := map[string]any{"name": server.S("name"), "scope": scope, "state": state}
		if e, ok := server.Str("error"); ok && state == "failed" && e != "" {
			entry["error"] = e
		}
		names[server.S("name")] = true
		servers = append(servers, entry)
	}
	for _, name := range m.untrusted() {
		if !names[name] {
			servers = append(servers, map[string]any{"name": name, "scope": "project", "state": "needs-approval"})
		}
	}
	m.ctx.Sink.Session(Patch{"mcp": map[string]any{"servers": servers}})
}

func (m *piMcp) projectServers() map[string]any {
	b, err := os.ReadFile(filepath.Join(m.ctx.Cwd, ".pi", "mcp.json"))
	if err != nil {
		return nil
	}
	var config struct {
		McpServers map[string]any `json:"mcpServers"`
	}
	_ = json.Unmarshal(b, &config)
	return config.McpServers
}

// untrusted is a project's servers while pi does not trust the project, and so loads none of them.
func (m *piMcp) untrusted() []string {
	if trusted, decided := m.decision(m.ctx.Cwd); decided && trusted {
		return nil
	}
	var names []string
	for name := range m.projectServers() {
		names = append(names, name)
	}
	sort.Strings(names)
	return names
}

func piTrustFile() string { return filepath.Join(piAgentDir(), "trust.json") }

func readPiTrust() map[string]any {
	store := map[string]any{}
	if b, err := os.ReadFile(piTrustFile()); err == nil {
		_ = json.Unmarshal(b, &store)
	}
	return store
}

// decision is pi's: the nearest folder at or above this one with one.
func (m *piMcp) decision(folder string) (trusted bool, decided bool) {
	store := readPiTrust()
	dir, err := filepath.EvalSymlinks(folder)
	if err != nil {
		dir = folder
	}
	for {
		if v, ok := store[dir]; ok && v != nil {
			return v == true, true
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return false, false
		}
		dir = parent
	}
}

// inheritTrust copies the project's trust to a worktree with no decision of
// its own before pi starts there, since pi knows nothing of worktrees.
func (m *piMcp) inheritTrust() error {
	if _, decided := m.decision(m.ctx.Cwd); decided {
		return nil
	}
	if trusted, _ := m.decision(m.ctx.ProjectPath); trusted {
		return m.trust(m.ctx.Cwd)
	}
	return nil
}

func (m *piMcp) add(spec J, scope string) error {
	args := []string{"mcp", "add", spec.S("name")}
	if scope == "project" {
		args = append(args, "-l")
	}
	if url, ok := spec.Str("url"); ok && url != "" {
		args = append(args, "--url", url)
	} else {
		args = append(args, "--", spec.S("command"))
		for _, a := range spec.Arr("args") {
			args = append(args, fmt.Sprint(a))
		}
	}
	if _, err := m.run(args...); err != nil {
		return err
	}
	if scope == "project" {
		if err := m.trust(m.ctx.ProjectPath); err != nil {
			return err
		}
	}
	m.ctx.Sink.Relaunch()
	return nil
}

func (m *piMcp) remove(name, scope string) error {
	args := []string{"mcp", "remove", name}
	if scope == "project" {
		args = append(args, "-l")
	}
	if _, err := m.run(args...); err != nil {
		return err
	}
	m.ctx.Sink.Relaunch()
	return nil
}

// approve trusts the project whole, as pi does: its settings, extensions and skills as well as its servers.
func (m *piMcp) approve() error {
	if err := m.trust(m.ctx.ProjectPath); err != nil {
		return err
	}
	m.ctx.Sink.Relaunch()
	return nil
}

// signIn runs on the host, since pi opens the page itself and waits for the browser.
func (m *piMcp) signIn(name string) {
	args := []string{"mcp", "login", name}
	if _, ok := m.projectServers()[name]; ok {
		args = append(args, "-l")
	}
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
		defer cancel()
		cmd := exec.CommandContext(ctx, m.binary, args...)
		cmd.Dir = m.ctx.Cwd
		if out, err := cmd.CombinedOutput(); err != nil {
			m.ctx.Sink.Log("pi mcp sign-in failed", "error", strings.TrimSpace(string(out)+" "+err.Error()))
			return
		}
		m.ctx.Sink.Relaunch()
	}()
}

func (m *piMcp) trust(folder string) error {
	file := piTrustFile()
	key, err := filepath.EvalSymlinks(folder)
	if err != nil {
		return err
	}
	lock := file + ".lock"
	if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
		return err
	}
	for tries := 0; ; tries++ {
		err := os.Mkdir(lock, 0o755)
		if err == nil {
			break
		}
		if !os.IsExist(err) || tries >= piLockTries {
			return err
		}
		time.Sleep(20 * time.Millisecond)
	}
	defer os.Remove(lock)
	store := readPiTrust()
	store[key] = true
	b, err := json.MarshalIndent(store, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(file, append(b, '\n'), 0o644)
}
