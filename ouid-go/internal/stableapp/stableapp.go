// Package stableapp is what an app from before ouid left open when it quit to
// update to one with ouid. It could not keep its terminals and chats running,
// so they start again once, as ones a reboot ended do.
package stableapp

import (
	"encoding/json"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/ouijit/ouijit/ouid-go/internal/paths"
	"github.com/ouijit/ouijit/ouid-go/internal/store"
)

const snapshotKey = "lastSession:snapshot"

type Terminal struct {
	PtyID           string  `json:"ptyId"`
	ProjectPath     string  `json:"projectPath"`
	TaskNumber      *int    `json:"taskNumber"`
	WorktreePath    *string `json:"worktreePath"`
	SandboxProvider string  `json:"sandboxProvider"`
	Surface         string  `json:"surface"`
	Label           *string `json:"label"`
}

// Cwd is where the terminal ran.
func (t Terminal) Cwd() string {
	if t.WorktreePath != nil && *t.WorktreePath != "" {
		return *t.WorktreePath
	}
	return t.ProjectPath
}

// Take returns the terminals to start again, in the sandbox each names ("none"
// when it names none), and the ids of the chats to resume, and forgets them,
// so they come back only once. A terminal in a folder macOS asks about is
// left for its task to open, as this server has no grant there yet.
func Take() (terminals []Terminal, chats []string) {
	stored, ok := store.GlobalSetting(snapshotKey)
	if !ok {
		return nil, nil
	}
	_ = store.DeleteGlobalSetting(snapshotKey)
	var snapshot struct {
		Terminals []Terminal `json:"terminals"`
	}
	if json.Unmarshal([]byte(stored), &snapshot) != nil {
		return nil, nil
	}
	for _, t := range snapshot.Terminals {
		switch {
		case t.Surface == "chat":
			if t.PtyID != "" {
				chats = append(chats, t.PtyID)
			}
		case !protected(t.Cwd()):
			if t.SandboxProvider == "" {
				t.SandboxProvider = "none"
			}
			terminals = append(terminals, t)
		}
	}
	pendingChats = chats
	return terminals, chats
}

var pendingChats []string

// TakeChats is the chats the last Take found, once: terminals take the snapshot
// as they come back, and chats resume only after them.
func TakeChats() []string {
	chats := pendingChats
	pendingChats = nil
	return chats
}

// protected is src/protectedPaths.ts's isProtected: macOS asks before an app reads inside these.
func protected(target string) bool {
	if runtime.GOOS != "darwin" {
		return false
	}
	home := paths.Home()
	roots := []string{"/Volumes"}
	for _, dir := range []string{"Desktop", "Documents", "Downloads", "Library/Mobile Documents", "Library/CloudStorage"} {
		roots = append(roots, filepath.Join(home, dir))
	}
	resolved, _ := filepath.Abs(target)
	for _, root := range roots {
		if resolved == root || strings.HasPrefix(resolved, root+string(filepath.Separator)) {
			return true
		}
	}
	return false
}
