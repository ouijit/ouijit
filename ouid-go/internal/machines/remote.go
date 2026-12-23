package machines

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/core"
	"github.com/ouijit/ouijit/ouid-go/internal/paths"
)

// What the ouid another machine installed takes from where it sits: where it
// keeps its data, its version, and how the bridge starts it so it outlives the login.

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
