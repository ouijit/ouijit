// Package owner retires ouid once the app that runs it is gone: deleting the
// app, or putting back one from before ouid, leaves no resources named `ouid`
// and nothing that will ever connect again, so ouid would otherwise hold its
// terminals until logout and launchd start it again at login.
package owner

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/core"
	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
	"github.com/ouijit/ouijit/ouid-go/internal/paths"
	"github.com/ouijit/ouijit/ouid-go/internal/server"
)

const idle = 10 * time.Minute

var (
	mu        sync.Mutex
	resources string
)

func init() {
	ipc.Handle("ouid:owner", func(a ipc.Args) (any, error) {
		set(a.String(0))
		return nil, nil
	})
	core.AtRecover(func() {
		set(core.ParseArgs(os.Args[1:]).AppResources)
		go watch(idleAfter())
	})
}

// vanishesOnQuit: macOS runs a quarantined app from a randomised copy (App
// Translocation), and one opened from a disk image from /Volumes; either path
// goes away when the app quits while the app itself is still there.
func vanishesOnQuit(dir string) bool {
	return strings.Contains(dir, "/AppTranslocation/") || strings.HasPrefix(dir, "/Volumes/")
}

func set(dir string) {
	if dir == "" || vanishesOnQuit(dir) {
		return
	}
	mu.Lock()
	resources = dir
	mu.Unlock()
}

func gone() (string, bool) {
	mu.Lock()
	dir := resources
	mu.Unlock()
	if dir == "" {
		return "", false
	}
	_, err := os.Stat(filepath.Join(dir, "ouid"))
	return dir, os.IsNotExist(err)
}

func idleAfter() time.Duration {
	if core.E2E {
		if ms, err := strconv.Atoi(os.Getenv("OUIJIT_RETIRE_IDLE_MS")); err == nil && ms > 0 {
			return time.Duration(ms) * time.Millisecond
		}
	}
	return idle
}

func watch(after time.Duration) {
	for range time.Tick(min(after, time.Minute)) {
		connected, seen := server.Clients()
		if connected > 0 || time.Since(seen) < after {
			continue
		}
		if dir, ok := gone(); ok {
			removeServer()
			core.StopFor(core.Shutdown, fmt.Sprintf("its app at %s no longer runs a server", dir))
			return
		}
	}
}

// label is src/ouid/launch.ts's localLabel.
func label() string {
	sum := sha256.Sum256([]byte(paths.UserData()))
	return "com.ouijit.ouid." + hex.EncodeToString(sum[:])[:8]
}

// removeServer removes what the app installed and started for this ouid; its user data stays.
func removeServer() {
	l := label()
	_ = os.RemoveAll(filepath.Join(paths.UserData(), "ouid", "install"))
	_ = os.Remove(filepath.Join(paths.UserData(), "ouid", "launchd", l+".plist"))
	if runtime.GOOS != "darwin" {
		return
	}
	_ = os.Remove(filepath.Join(paths.Home(), "Library", "LaunchAgents", l+".plist"))
	// launchd ends this process with the job; it would otherwise start it again at login.
	cmd := exec.Command("/bin/launchctl", "bootout", fmt.Sprintf("gui/%d/%s", os.Getuid(), l))
	if cmd.Start() == nil {
		go cmd.Wait()
	}
}
