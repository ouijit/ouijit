package core

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/paths"
)

// What an ouid does to the machine it runs on when another machine's ouid
// asks: keep running after the last login ends, and start at boot.

const (
	ouidUnit   = "ouijit-ouid.service"
	agentLabel = "com.ouijit.ouid.remote"
)

func succeeds(file string, args ...string) (string, bool) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, file, args...).Output()
	if err != nil {
		return "", false
	}
	return strings.TrimSpace(string(out)), true
}

var (
	lingerMu    sync.Mutex
	triedLinger bool
)

type lingerAnswer struct {
	Keeps   bool   `json:"keeps"`
	Command string `json:"command,omitempty"`
}

// linger: systemd ends a user's processes with their last login unless the
// user lingers. Asked for once without a password; where that is refused, the
// command an admin runs instead.
func linger() lingerAnswer {
	name := currentUser()
	lingers := func() bool {
		answer, ok := succeeds("loginctl", "show-user", name, "--property=Linger", "--value")
		if !ok {
			_, err := os.Stat("/var/lib/systemd/linger/" + name)
			return err == nil
		}
		return answer == "yes"
	}
	if _, ok := succeeds("sh", "-c", "command -v loginctl"); !ok {
		return lingerAnswer{Keeps: true}
	}
	if lingers() {
		return lingerAnswer{Keeps: true}
	}
	lingerMu.Lock()
	first := !triedLinger
	triedLinger = true
	lingerMu.Unlock()
	if first {
		succeeds("loginctl", "--no-ask-password", "enable-linger", "--", name)
		if lingers() {
			return lingerAnswer{Keeps: true}
		}
	}
	return lingerAnswer{Command: "sudo loginctl enable-linger " + name}
}

func currentUser() string {
	if u, err := user.Current(); err == nil {
		return u.Username
	}
	return os.Getenv("USER")
}

func unitFile() string {
	return filepath.Join(paths.Home(), ".config", "systemd", "user", ouidUnit)
}

func agentFile() string {
	return filepath.Join(paths.Home(), "Library", "LaunchAgents", agentLabel+".plist")
}

// startAtBoot: with systemd, a user unit, which starts at boot only for a user
// who lingers; on a Mac, a LaunchAgent, which starts at login.
func startAtBoot(on bool) error {
	if runtime.GOOS == "darwin" {
		if !on {
			_ = os.Remove(agentFile())
			return nil
		}
		if err := os.MkdirAll(filepath.Dir(agentFile()), 0o755); err != nil {
			return err
		}
		logFile := filepath.Join(paths.Home(), ".ouijit", "data", "ouid", "ouid.out.log")
		return os.WriteFile(agentFile(), []byte(ouidPlist(map[string]any{
			"Label":             agentLabel,
			"ProgramArguments":  []any{filepath.Join(paths.Home(), ".ouijit", "ouid", "ouid")},
			"RunAtLoad":         true,
			"StandardOutPath":   logFile,
			"StandardErrorPath": logFile,
		})), 0o644)
	}
	if !on {
		succeeds("systemctl", "--user", "disable", ouidUnit)
		_ = os.Remove(unitFile())
		succeeds("systemctl", "--user", "daemon-reload")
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
	succeeds("systemctl", "--user", "daemon-reload")
	if _, ok := succeeds("systemctl", "--user", "enable", ouidUnit); !ok {
		return errors.New("systemd would not enable the unit")
	}
	return nil
}

// ouidPlist is a launchd job kept alive only after a failed exit, which is how
// ouid asks to be started again after an update; its holders, in its process
// group, are abandoned rather than killed when it stops. Keys go in the order
// src/ouid/launch.ts writes them.
func ouidPlist(job map[string]any) string {
	base := []kv{
		{"KeepAlive", []kv{{"SuccessfulExit", false}}},
		{"AbandonProcessGroup", true},
		{"ProcessType", "Interactive"},
		{"ThrottleInterval", 2},
	}
	keys := make([]string, 0, len(job))
	for k := range job {
		keys = append(keys, k)
	}
	sort.Slice(keys, func(i, j int) bool { return plistOrder(keys[i]) < plistOrder(keys[j]) })
	for _, k := range keys {
		base = append(base, kv{k, job[k]})
	}
	return strings.Join([]string{
		`<?xml version="1.0" encoding="UTF-8"?>`,
		`<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">`,
		`<plist version="1.0">`,
		plistValue(base, ""),
		`</plist>`,
		``,
	}, "\n")
}

type kv struct {
	key   string
	value any
}

var jobKeyOrder = []string{"Label", "ProgramArguments", "RunAtLoad", "StandardOutPath", "StandardErrorPath"}

func plistOrder(key string) int {
	for i, k := range jobKeyOrder {
		if k == key {
			return i
		}
	}
	return len(jobKeyOrder)
}

func plistValue(value any, indent string) string {
	switch v := value.(type) {
	case string:
		return indent + "<string>" + plistEscape(v) + "</string>"
	case int:
		return fmt.Sprintf("%s<integer>%d</integer>", indent, v)
	case bool:
		return fmt.Sprintf("%s<%t/>", indent, v)
	case []any:
		lines := []string{indent + "<array>"}
		for _, item := range v {
			lines = append(lines, plistValue(item, indent+"  "))
		}
		return strings.Join(append(lines, indent+"</array>"), "\n")
	case []kv:
		lines := []string{indent + "<dict>"}
		for _, e := range v {
			lines = append(lines, indent+"  <key>"+plistEscape(e.key)+"</key>", plistValue(e.value, indent+"  "))
		}
		return strings.Join(append(lines, indent+"</dict>"), "\n")
	}
	return ""
}

func plistEscape(s string) string {
	return strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;").Replace(s)
}
