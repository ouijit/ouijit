package board

import (
	"bytes"
	"fmt"
	"os"
	"os/exec"
	"strings"
)

// hardened are settings no repository can override on a host git call: a
// sandboxed agent writes the worktrees these calls run in, and each key names
// a program for git to run.
var hardened = []string{
	"-c", "core.fsmonitor=false",
	"-c", "core.hooksPath=/dev/null",
	"-c", "protocol.ext.allow=never",
	"-c", "core.sshCommand=ssh",
}

func git(dir string, args ...string) (string, error) {
	return gitEnv(dir, nil, args...)
}

func gitEnv(dir string, env []string, args ...string) (string, error) {
	cmd := exec.Command("git", append(append([]string{}, hardened...), args...)...)
	cmd.Dir = dir
	if env != nil {
		cmd.Env = append(os.Environ(), env...)
	}
	var stdout, stderr bytes.Buffer
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	if err := cmd.Run(); err != nil {
		return stdout.String(), fmt.Errorf("Command failed: git %s\n%s", strings.Join(args, " "), stderr.String())
	}
	return stdout.String(), nil
}

func gitOK(dir string, args ...string) bool {
	_, err := git(dir, args...)
	return err == nil
}

// gitTrim is git's output trimmed, or "" when it fails.
func gitTrim(dir string, args ...string) (string, bool) {
	out, err := git(dir, args...)
	if err != nil {
		return "", false
	}
	return strings.TrimSpace(out), true
}
