package projects

import (
	"strings"
	"unicode/utf16"

	"github.com/ouijit/ouijit/ouid-go/internal/health"
	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
	"github.com/ouijit/ouijit/ouid-go/internal/store"
)

var allowedKeys = []string{"lastActiveView", "disableUpdates", "disableReadyAudio", "hasSeenWelcome", "lastSeenVersion"}

var allowedPrefixes = []string{
	"canvas:", "experimental:", "terminal:", "lastSession:", "ui:", "worktree:", "onboarding:",
	"defaultSandbox:", "runnerSandbox:", "sandboxCliAccess:", "chat:", "power:", "homeChat:",
}

func allowedKey(key string) bool {
	for _, k := range allowedKeys {
		if key == k {
			return true
		}
	}
	for _, p := range allowedPrefixes {
		if strings.HasPrefix(key, p) {
			return true
		}
	}
	return false
}

const maxSettingLength = 65536

func init() {
	ipc.Handle("settings:get-global", func(a ipc.Args) (any, error) {
		key := a.String(0)
		if !allowedKey(key) {
			return nil, nil
		}
		if v, ok := store.GlobalSetting(key); ok {
			return v, nil
		}
		return nil, nil
	})
	ipc.Handle("settings:set-global", func(a ipc.Args) (any, error) {
		key, value := a.String(0), a.String(1)
		if !allowedKey(key) || len(utf16.Encode([]rune(value))) > maxSettingLength {
			return map[string]any{"success": false}, nil
		}
		err := store.SetGlobalSetting(key, value)
		if err == nil && key == "power:keepAwake" {
			go health.UpdateKeepAwake(false)
		}
		return success(err), nil
	})
}
