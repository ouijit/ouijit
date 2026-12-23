package core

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
	"syscall"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/paths"
	"github.com/ouijit/ouijit/ouid-go/internal/server"
)

// The resources of the app that runs this ouid. Deleting the app, or putting
// back one from before ouid, leaves none named `ouid`, and nothing that will
// ever connect again: ouid would otherwise hold its terminals until logout,
// and launchd start it again at login.
var (
	ownerMu        sync.Mutex
	ownerResources string
)

const ouidLabel = "com.ouijit.ouid"

// SetOwner records the app's resources, unless macOS runs the app from a path
// that goes away when it quits while the app is still there: a randomised copy
// of a quarantined app (App Translocation), or a mounted disk image.
func SetOwner(resources string) {
	if resources == "" || strings.Contains(resources, "/AppTranslocation/") || strings.HasPrefix(resources, "/Volumes/") {
		return
	}
	ownerMu.Lock()
	ownerResources = resources
	ownerMu.Unlock()
}

func ownerGone() (string, bool) {
	ownerMu.Lock()
	r := ownerResources
	ownerMu.Unlock()
	if r == "" {
		return "", false
	}
	_, err := os.Stat(filepath.Join(r, "ouid"))
	return r, os.IsNotExist(err)
}

func retireIdle() time.Duration {
	if E2E {
		if ms, err := strconv.Atoi(os.Getenv("OUIJIT_RETIRE_IDLE_MS")); err == nil && ms > 0 {
			return time.Duration(ms) * time.Millisecond
		}
	}
	return 10 * time.Minute
}

// watchOwner retires ouid once its app is gone and no client has been connected for idle.
func watchOwner(idle time.Duration) {
	for range time.Tick(min(idle, time.Minute)) {
		if server.Idle() < idle {
			continue
		}
		if r, gone := ownerGone(); gone {
			if !beginStop(fmt.Sprintf("its app at %s no longer runs a server", r)) {
				return
			}
			removeServer()
			finishStop(Shutdown)
			return
		}
	}
}

func localLabel(userData string) string {
	sum := sha256.Sum256([]byte(userData))
	return ouidLabel + "." + hex.EncodeToString(sum[:])[:8]
}

// removeServer removes what the app installed and started for this ouid; its user data stays.
func removeServer() {
	userData := paths.UserData()
	label := localLabel(userData)
	_ = os.RemoveAll(filepath.Join(userData, "ouid", "install"))
	_ = os.Remove(filepath.Join(userData, "ouid", "launchd", label+".plist"))
	if runtime.GOOS != "darwin" {
		return
	}
	_ = os.Remove(filepath.Join(paths.Home(), "Library", "LaunchAgents", label+".plist"))
	// launchd ends this process with the job; it would otherwise start it again at login.
	cmd := exec.Command("/bin/launchctl", "bootout", fmt.Sprintf("gui/%d/%s", os.Getuid(), label))
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	_ = cmd.Start()
}
