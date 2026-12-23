package machines

import (
	"context"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/core"
	"github.com/ouijit/ouijit/ouid-go/internal/paths"
	"github.com/ouijit/ouijit/ouid-go/internal/store"
)

// What an ouid does on a machine another one reaches over SSH: where it keeps
// its data, how the bridge starts it so it outlives the login, the agent a
// connection forwards, and keeping running past logout and starting at boot.

const (
	ouidUnit   = "ouijit-ouid.service"
	agentLabel = "com.ouijit.ouid.remote"
)

func installedDir() string { return filepath.Join(paths.Home(), remoteDir) }

func launcher() string { return filepath.Join(installedDir(), "ouid") }

// installedThere is whether this executable is the one another machine installed under ~/.ouijit/ouid.
func installedThere() bool {
	exe, err := os.Executable()
	if err != nil {
		return false
	}
	exe, _ = filepath.EvalSymlinks(exe)
	want, _ := filepath.EvalSymlinks(launcher())
	return want != "" && exe == want
}

func remoteUserData() string { return filepath.Join(paths.Home(), ".ouijit", "data") }

// configureInstalled sets what the installed ouid takes from where it sits:
// its data under ~/.ouijit/data, and the version stamped beside it.
func configureInstalled() {
	paths.SetUserData(remoteUserData())
	core.StartServer = startDetached
	core.BeforeListen = append(core.BeforeListen, func() {
		if b, err := os.ReadFile(filepath.Join(installedDir(), "version")); err == nil {
			core.Version = strings.TrimSpace(string(b))
		}
	})
}

// startDetached starts ouid from an SSH login so that it outlives it: on
// Linux as a unit of the user's systemd manager, outside the login's own scope, which ends with it.
func startDetached(exe string, args []string) error {
	_ = os.MkdirAll(paths.UserData(), 0o700)
	command := append([]string{exe}, args...)
	if !hasArg(args, "--user-data=") {
		command = append(command, "--user-data="+paths.UserData())
	}
	if runtime.GOOS == "linux" {
		if startsAtBoot() && quietly("systemctl", "--user", "start", ouidUnit) == nil {
			return nil
		}
		// KillMode=process: its holders stay when it stops, as they do under launchd.
		unit := append([]string{"--user", "--quiet", "--collect", "--setenv=HOME", "-p", "KillMode=process",
			fmt.Sprintf("--unit=ouijit-ouid-%d", os.Getpid())}, command...)
		if quietly("systemd-run", unit...) == nil {
			return nil
		}
	}
	logFile, err := os.OpenFile(filepath.Join(paths.UserData(), "ouid.out.log"), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return err
	}
	defer logFile.Close()
	cmd := exec.Command(command[0], command[1:]...)
	cmd.Stdout, cmd.Stderr = logFile, logFile
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := cmd.Start(); err != nil {
		return err
	}
	return cmd.Process.Release()
}

func hasArg(args []string, prefix string) bool {
	for _, a := range args {
		if strings.HasPrefix(a, prefix) {
			return true
		}
	}
	return false
}

func quietly(name string, args ...string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	return exec.CommandContext(ctx, name, args...).Run()
}

func succeeds(name string, args ...string) (string, bool) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, name, args...).Output()
	return strings.TrimSpace(string(out)), err == nil
}

// bridgeAgent hands the agent ssh forwarded to the ouid the bridge reaches; ssh sets it only for a connection that forwards one.
func bridgeAgent(socket string) {
	agent := os.Getenv("SSH_AUTH_SOCK")
	if agent == "" {
		return
	}
	s, err := net.DialTimeout("unix", socket, 3*time.Second)
	if err != nil {
		return
	}
	c, err := dialConn(s, s.(*net.UnixConn), 15*time.Second)
	if err != nil {
		return
	}
	defer c.close()
	_, _ = c.call("ouid:agent-socket", agent)
}

func roots() []string {
	out := []string{paths.Home(), paths.Worktrees()}
	rows, err := store.DB().Query(`SELECT path FROM projects ORDER BY sort_order ASC, added_at ASC`)
	if err != nil {
		return out
	}
	defer rows.Close()
	for rows.Next() {
		var p string
		if rows.Scan(&p) == nil {
			out = append(out, p)
		}
	}
	return out
}

var triedLinger bool

type lingerAnswer struct {
	Keeps   bool   `json:"keeps"`
	Command string `json:"command,omitempty"`
}

// linger: systemd ends a user's processes with their last login unless the
// user lingers. Asked for once without a password; where that is refused, the
// command an admin runs instead.
func linger() lingerAnswer {
	user := username()
	lingers := func() bool {
		answer, ok := succeeds("loginctl", "show-user", user, "--property=Linger", "--value")
		if !ok {
			return exists("/var/lib/systemd/linger/" + user)
		}
		return answer == "yes"
	}
	if _, ok := succeeds("sh", "-c", "command -v loginctl"); !ok {
		return lingerAnswer{Keeps: true}
	}
	if lingers() {
		return lingerAnswer{Keeps: true}
	}
	if !triedLinger {
		triedLinger = true
		_, _ = succeeds("loginctl", "--no-ask-password", "enable-linger", "--", user)
		if lingers() {
			return lingerAnswer{Keeps: true}
		}
	}
	return lingerAnswer{Command: "sudo loginctl enable-linger " + user}
}

func unitFile() string { return filepath.Join(paths.Home(), ".config", "systemd", "user", ouidUnit) }

func agentFile() string {
	return filepath.Join(paths.Home(), "Library", "LaunchAgents", agentLabel+".plist")
}

func startsAtBoot() bool {
	if runtime.GOOS == "darwin" {
		return exists(agentFile())
	}
	return exists(unitFile())
}

func plistEscape(s string) string {
	return strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;").Replace(s)
}

// agentPlist is a job kept alive only after a failed exit, which is how ouid
// asks to be started again after an update; its holders, in its process
// group, are abandoned rather than killed when it stops.
func agentPlist(program, log string) string {
	return fmt.Sprintf(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>AbandonProcessGroup</key>
  <true/>
  <key>ProcessType</key>
  <string>Interactive</string>
  <key>ThrottleInterval</key>
  <integer>2</integer>
  <key>Label</key>
  <string>%s</string>
  <key>ProgramArguments</key>
  <array>
    <string>%s</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>StandardOutPath</key>
  <string>%s</string>
  <key>StandardErrorPath</key>
  <string>%s</string>
</dict>
</plist>
`, agentLabel, plistEscape(program), plistEscape(log), plistEscape(log))
}

// startAtBoot: with systemd, a user unit, which starts at boot only for a
// user who lingers; on a Mac, a LaunchAgent, which starts at login.
func startAtBoot(on bool) error {
	if runtime.GOOS == "darwin" {
		if !on {
			_ = os.Remove(agentFile())
			return nil
		}
		if err := os.MkdirAll(filepath.Dir(agentFile()), 0o755); err != nil {
			return err
		}
		log := filepath.Join(paths.Home(), ".ouijit", "data", "ouid", "ouid.out.log")
		return os.WriteFile(agentFile(), []byte(agentPlist(launcher(), log)), 0o644)
	}
	if !on {
		_, _ = succeeds("systemctl", "--user", "disable", ouidUnit)
		_ = os.Remove(unitFile())
		_, _ = succeeds("systemctl", "--user", "daemon-reload")
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(unitFile()), 0o755); err != nil {
		return err
	}
	// KillMode=process: its terminals' holders stay when it stops.
	unit := "[Unit]\nDescription=Ouijit\n\n[Service]\nExecStart=%h/.ouijit/ouid/ouid\nRestart=on-failure\nKillMode=process\n\n[Install]\nWantedBy=default.target\n"
	if err := os.WriteFile(unitFile(), []byte(unit), 0o644); err != nil {
		return err
	}
	_, _ = succeeds("systemctl", "--user", "daemon-reload")
	if _, ok := succeeds("systemctl", "--user", "enable", ouidUnit); !ok {
		return fmt.Errorf("systemd would not enable the unit")
	}
	return nil
}

// The SSH agent a connection forwards, at one path that outlives it. Each SSH
// login gets its own SSH_AUTH_SOCK, gone when that login ends, but a terminal
// started under one runs on after it. So sessions are given
// `<ouid dir>/agent.sock`, a symlink kept pointed at a live agent: the newest
// connection's that still answers, else a path that does not exist, so ssh in
// a session fails as it would with no agent rather than hanging.

var (
	agentMu      sync.Mutex
	agents       []string
	agentWatcher sync.Once
)

func agentSocketPath() string { return filepath.Join(paths.OuidDir(), "agent.sock") }

func agentAnswers(socket string) bool {
	info, err := os.Stat(socket)
	if err != nil || info.Mode()&os.ModeSocket == 0 {
		return false
	}
	if st, ok := info.Sys().(*syscall.Stat_t); !ok || int(st.Uid) != os.Getuid() {
		return false
	}
	c, err := net.DialTimeout("unix", socket, time.Second)
	if err != nil {
		return false
	}
	c.Close()
	return true
}

// publishAgent puts the link in place in one rename, so a session never reads it half made.
func publishAgent(target string) {
	link := agentSocketPath()
	if current, err := os.Readlink(link); err == nil && current == target {
		return
	}
	next := filepath.Join(filepath.Dir(link), fmt.Sprintf(".agent.%d.new", os.Getpid()))
	_ = os.Remove(next)
	if os.Symlink(target, next) == nil {
		_ = os.Rename(next, link)
	}
}

func refreshAgent() {
	agentMu.Lock()
	defer agentMu.Unlock()
	for i := len(agents) - 1; i >= 0; i-- {
		if agentAnswers(agents[i]) {
			publishAgent(agents[i])
			return
		}
		agents = append(agents[:i], agents[i+1:]...)
	}
	publishAgent(agentSocketPath() + ".unavailable")
}

// registerAgent: sshd removes the socket when that login ends, which is how it is let go.
func registerAgent(socket string) {
	agentMu.Lock()
	for i, s := range agents {
		if s == socket {
			agents = append(agents[:i], agents[i+1:]...)
			break
		}
	}
	agents = append(agents, socket)
	agentMu.Unlock()
	agentWatcher.Do(func() {
		go func() {
			for range time.Tick(5 * time.Second) {
				refreshAgent()
			}
		}()
	})
	refreshAgent()
	go func() {
		core.EnvLoaded.Wait()
		_ = os.Setenv("SSH_AUTH_SOCK", agentSocketPath())
	}()
}

// SessionAgentSocket is the stable path for a session's SSH_AUTH_SOCK, once any connection has brought an agent.
func SessionAgentSocket() string {
	if _, err := os.Readlink(agentSocketPath()); err == nil {
		return agentSocketPath()
	}
	return ""
}
