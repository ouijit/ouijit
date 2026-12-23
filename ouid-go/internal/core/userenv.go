package core

import (
	"context"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

// The environment the user's own login shell builds, read into os.Environ so
// everything ouid starts finds what a terminal would: launchd gives ouid only
// the system's PATH.

const envMark = "__OUIJIT_ENV__"

var notImported = map[string]bool{"PWD": true, "OLDPWD": true, "SHLVL": true, "_": true, "TERM": true,
	"COLUMNS": true, "LINES": true, "ZSH_EXECUTION_STRING": true}

var quiet = map[string]string{"DISABLE_AUTO_UPDATE": "true", "ZSH_TMUX_AUTOSTARTED": "true", "ZSH_TMUX_AUTOSTART": "false"}

var appBundleBinDirs = []string{
	"/Applications/Visual Studio Code.app/Contents/Resources/app/bin",
	"/Applications/Visual Studio Code - Insiders.app/Contents/Resources/app/bin",
	"/Applications/VSCodium.app/Contents/Resources/app/bin",
	"/Applications/Cursor.app/Contents/Resources/app/bin",
	"/Applications/Zed.app/Contents/MacOS",
}

// LaunchEnv is what ouid was started with, before any shell was read into it.
var LaunchEnv = func() map[string]string {
	out := map[string]string{}
	for _, kv := range os.Environ() {
		if i := strings.IndexByte(kv, '='); i > 0 {
			out[kv[:i]] = kv[i+1:]
		}
	}
	return out
}()

var envMu sync.Mutex

func loginShell() string {
	if s := LaunchEnv["SHELL"]; s != "" {
		return s
	}
	if u, err := user.Current(); err == nil {
		if s := shellOf(u.Username); s != "" {
			return s
		}
	}
	return "/bin/sh"
}

func shellOf(name string) string {
	if runtime.GOOS == "darwin" {
		out, err := exec.Command("/usr/bin/dscl", ".", "-read", "/Users/"+name, "UserShell").Output()
		if err == nil {
			if f := strings.Fields(string(out)); len(f) == 2 {
				return f[1]
			}
		}
		return ""
	}
	b, err := os.ReadFile("/etc/passwd")
	if err != nil {
		return ""
	}
	for _, line := range strings.Split(string(b), "\n") {
		f := strings.Split(line, ":")
		if len(f) >= 7 && f[0] == name {
			return f[6]
		}
	}
	return ""
}

func shellEnv() []string {
	env := os.Environ()
	for k, v := range quiet {
		env = append(env, k+"="+v)
	}
	return env
}

func runShell(args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, loginShell(), args...)
	cmd.Env = shellEnv()
	out, err := cmd.Output()
	return string(out), err
}

func between(s string) (string, bool) {
	parts := strings.Split(s, envMark)
	if len(parts) < 3 {
		return "", false
	}
	return parts[1], true
}

func loadUserEnv() {
	defer EnvLoaded.Reach()
	if os.Getenv("OUIJIT_E2E_STUB_AGENTS") == "1" {
		return
	}
	out, err := runShell("-ilc", "printf '"+envMark+"'; /usr/bin/env -0; printf '"+envMark+"'")
	if err != nil {
		log.Warn("shell environment not read", "error", err.Error())
		return
	}
	body, ok := between(out)
	if !ok {
		log.Warn("shell printed no environment")
		return
	}
	shell := map[string]string{}
	for _, entry := range strings.Split(body, "\x00") {
		if eq := strings.IndexByte(entry, '='); eq > 0 {
			shell[entry[:eq]] = entry[eq+1:]
		}
	}
	loginPath := ""
	if out, err := runShell("-lc", "printf '"+envMark+"'; command printenv PATH; printf '"+envMark+"'"); err == nil {
		if p, ok := between(out); ok {
			loginPath = strings.TrimSpace(p)
		}
	}
	envMu.Lock()
	defer envMu.Unlock()
	for k, v := range shell {
		if notImported[k] || strings.HasPrefix(k, "ELECTRON_") || strings.HasPrefix(k, "OUIJIT_") {
			continue
		}
		if _, isQuiet := quiet[k]; isQuiet {
			if _, launched := LaunchEnv[k]; !launched {
				continue
			}
		}
		if LaunchEnv[k] == v {
			continue
		}
		os.Setenv(k, v)
	}
	var bundled []string
	if runtime.GOOS == "darwin" {
		for _, d := range appBundleBinDirs {
			if _, err := os.Stat(d); err == nil {
				bundled = append(bundled, d)
			}
		}
	}
	os.Setenv("PATH", joinPath(loginPath, shell["PATH"], LaunchEnv["PATH"], strings.Join(bundled, ":")))
}

func joinPath(lists ...string) string {
	seen := map[string]bool{}
	var out []string
	for _, list := range lists {
		for _, dir := range filepath.SplitList(list) {
			if dir != "" && !seen[dir] {
				seen[dir] = true
				out = append(out, dir)
			}
		}
	}
	return strings.Join(out, ":")
}
