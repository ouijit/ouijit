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
// the system's PATH, and none of what ~/.zshrc exports.

const envMark = "__OUIJIT_ENV__"

var notImported = map[string]bool{"PWD": true, "OLDPWD": true, "SHLVL": true, "_": true, "TERM": true,
	"COLUMNS": true, "LINES": true, "ZSH_EXECUTION_STRING": true}

// quiet keeps oh-my-zsh and tmux plugins from updating, or starting tmux, inside a shell no one sees.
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

var (
	envMu      sync.Mutex
	imported   = map[string]bool{}
	readAt     time.Time
	refreshing sync.Mutex
)

// SandboxedEnv is what a sandboxed session starts from: the launch environment
// and the shell's PATH. A secret reaches a sandbox through its own credentials,
// not its environment.
func SandboxedEnv() map[string]string {
	out := make(map[string]string, len(LaunchEnv)+1)
	for k, v := range LaunchEnv {
		out[k] = v
	}
	out["PATH"] = os.Getenv("PATH")
	return out
}

// keepsLaunchEnv: the e2e suite's PATH starts with stub agents, which the shell's own PATH would put behind real ones.
func keepsLaunchEnv() bool { return os.Getenv("OUIJIT_E2E_STUB_AGENTS") == "1" }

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

func runShell(args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, loginShell(), args...)
	env := make([]string, 0, len(LaunchEnv)+len(quiet))
	for k, v := range LaunchEnv {
		if _, isQuiet := quiet[k]; !isQuiet {
			env = append(env, k+"="+v)
		}
	}
	for k, v := range quiet {
		env = append(env, k+"="+v)
	}
	cmd.Env = env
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
	if keepsLaunchEnv() {
		return
	}
	if !readShell() {
		return
	}
	log.Info("shell environment read")
}

// readShell runs the login shell, interactive as well, which is what makes zsh and bash read their rc files.
func readShell() bool {
	envMu.Lock()
	readAt = time.Now()
	envMu.Unlock()
	out, err := runShell("-ilc", "printf '"+envMark+"'; /usr/bin/env -0; printf '"+envMark+"'")
	if err != nil {
		log.Warn("shell environment not read", "shell", loginShell(), "error", err.Error())
		return false
	}
	body, ok := between(out)
	if !ok {
		log.Warn("shell printed no environment", "shell", loginShell())
		return false
	}
	shell := map[string]string{}
	for _, entry := range strings.Split(body, "\x00") {
		if eq := strings.IndexByte(entry, '='); eq > 0 {
			shell[entry[:eq]] = entry[eq+1:]
		}
	}
	apply(shell, readLoginPath())
	return true
}

func readLoginPath() string {
	out, err := runShell("-lc", "printf '"+envMark+"'; command printenv PATH; printf '"+envMark+"'")
	if err != nil {
		log.Warn("login PATH not read", "shell", loginShell(), "error", err.Error())
		return ""
	}
	p, _ := between(out)
	return strings.TrimSpace(p)
}

func apply(shell map[string]string, loginPath string) {
	envMu.Lock()
	defer envMu.Unlock()
	next := map[string]bool{}
	for k, v := range shell {
		if notImported[k] || strings.HasPrefix(k, "ELECTRON_") || strings.HasPrefix(k, "OUIJIT_") {
			continue
		}
		if _, isQuiet := quiet[k]; isQuiet {
			if _, launched := LaunchEnv[k]; !launched {
				continue
			}
		}
		if launched, ok := LaunchEnv[k]; ok && launched == v {
			continue
		}
		os.Setenv(k, v)
		next[k] = true
	}
	for k := range imported {
		if next[k] {
			continue
		}
		if launched, ok := LaunchEnv[k]; ok {
			os.Setenv(k, launched)
		} else {
			os.Unsetenv(k)
		}
	}
	imported = next
	var bundled []string
	if runtime.GOOS == "darwin" {
		for _, d := range appBundleBinDirs {
			if _, err := os.Stat(d); err == nil {
				bundled = append(bundled, d)
			}
		}
	}
	// The login shell's PATH goes ahead of what the interactive setup adds: a
	// directory only .zshrc adds, such as a version manager's shims, can shadow
	// the real tool for a process that runs outside that setup, as a sandbox's
	// credential helper does.
	os.Setenv("PATH", ProtectedLast(joinPath(loginPath, shell["PATH"], LaunchEnv["PATH"], strings.Join(bundled, ":"))))
}

// RefreshUserEnv reads the shell again if a startup file changed since the
// last read, so an agent started after the user exports a key has it.
func RefreshUserEnv() {
	EnvLoaded.Wait()
	if keepsLaunchEnv() {
		return
	}
	refreshing.Lock()
	defer refreshing.Unlock()
	envMu.Lock()
	last := readAt
	envMu.Unlock()
	if !lastChanged().After(last) {
		return
	}
	if readShell() {
		log.Info("shell environment read again", "shell", loginShell())
	}
}

func startupFiles() []string {
	home, _ := os.UserHomeDir()
	zdot := os.Getenv("ZDOTDIR")
	if zdot == "" {
		zdot = home
	}
	var files []string
	for _, f := range []string{".zshenv", ".zprofile", ".zshrc", ".zlogin"} {
		files = append(files, filepath.Join(zdot, f))
	}
	for _, f := range []string{".bash_profile", ".bashrc", ".profile"} {
		files = append(files, filepath.Join(home, f))
	}
	return append(files, filepath.Join(home, ".config", "fish", "config.fish"))
}

func lastChanged() time.Time {
	var latest time.Time
	for _, f := range startupFiles() {
		if info, err := os.Stat(f); err == nil && info.ModTime().After(latest) {
			latest = info.ModTime()
		}
	}
	return latest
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
