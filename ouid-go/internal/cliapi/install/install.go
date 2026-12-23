// Package install writes what agents and shells in ouid's sessions find in
// HOME: the agent wrappers and ouijit-hook in ~/.config/Ouijit/bin, the CLI
// reference for each sandbox and access level, the pi extension, the opencode
// plugin and the shell integration. home/ is what the TypeScript ouid writes,
// captured by scripts/capture-home.sh.
package install

import (
	"embed"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strings"

	"github.com/ouijit/ouijit/ouid-go/internal/cliapi/jsonorder"
	"github.com/ouijit/ouijit/ouid-go/internal/core"
	"github.com/ouijit/ouijit/ouid-go/internal/logx"
	"github.com/ouijit/ouijit/ouid-go/internal/paths"
)

//go:embed all:home
var home embed.FS

var log = logx.Scope("install")

func init() {
	core.AtRecover(func() {
		Install()
		MigrateFromSettingsHooks()
	})
}

// Install writes every file, over what is there.
func Install() {
	err := fs.WalkDir(home, "home", func(name string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		data, err := home.ReadFile(name)
		if err != nil {
			return err
		}
		dest := filepath.Join(paths.Home(), filepath.FromSlash(strings.TrimPrefix(name, "home/")))
		mode := os.FileMode(0o644)
		if path.Base(path.Dir(name)) == "bin" {
			mode = 0o755
		}
		if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil {
			return err
		}
		return os.WriteFile(dest, data, mode)
	})
	if err == nil {
		_ = os.Remove(filepath.Join(paths.WrapperBinDir(), "ouijit-plan-hook"))
		err = installExecutable(paths.Bundled("ouijit"), filepath.Join(paths.WrapperBinDir(), "ouijit"))
	}
	if err == nil {
		nono := filepath.Join(paths.WrapperBinDir(), "nono")
		if vendored := paths.Bundled("nono"); filepath.IsAbs(vendored) {
			err = installExecutable(vendored, nono)
		} else {
			_ = os.Remove(nono)
		}
	}
	if err != nil {
		log.Warn("failed to install wrapper", "error", err.Error())
	}
}

// installExecutable puts a copy of source at dest unless the same one is
// there. The copy is renamed over dest, so a session running the old one
// keeps it whole and the next run gets the new one.
func installExecutable(source, dest string) error {
	if !filepath.IsAbs(source) {
		return fmt.Errorf("No %s in this build", filepath.Base(dest))
	}
	from, err := os.Stat(source)
	if err != nil {
		return err
	}
	if there, err := os.Stat(dest); err == nil && there.Size() == from.Size() {
		if d := there.ModTime().Sub(from.ModTime()); d > -2e6 && d < 2e6 {
			return nil
		}
	}
	if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil {
		return err
	}
	partial := fmt.Sprintf("%s.%d.partial", dest, os.Getpid())
	if err := copyFile(source, partial); err != nil {
		return err
	}
	if err := os.Chmod(partial, 0o755); err != nil {
		return err
	}
	if err := os.Chtimes(partial, from.ModTime(), from.ModTime()); err != nil {
		return err
	}
	return os.Rename(partial, dest)
}

func copyFile(source, dest string) error {
	in, err := os.Open(source)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.Create(dest)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	return out.Close()
}

// MigrateFromSettingsHooks removes, once per user, the ouijit-hook entries
// versions before the wrappers wrote into ~/.claude/settings.json.
func MigrateFromSettingsHooks() {
	dir := paths.OuijitDir()
	sentinel := filepath.Join(dir, ".migrated-to-wrapper")
	if _, err := os.Stat(sentinel); err == nil {
		return
	}
	settingsPath := filepath.Join(paths.Home(), ".claude", "settings.json")
	if raw, err := os.ReadFile(settingsPath); err == nil {
		removeOuijitHooks(settingsPath, raw)
	}
	_ = os.Remove(filepath.Join(dir, "hooks-version"))
	_ = os.MkdirAll(dir, 0o755)
	_ = os.WriteFile(sentinel, nil, 0o644)
}

func removeOuijitHooks(settingsPath string, raw []byte) {
	var settings jsonorder.Object
	if json.Unmarshal(raw, &settings) != nil {
		return
	}
	hooksRaw, ok := settings.Get("hooks")
	if !ok {
		return
	}
	var hooks jsonorder.Object
	if json.Unmarshal(hooksRaw, &hooks) != nil {
		return
	}
	changed := false
	for _, event := range append([]string{}, hooks.Keys...) {
		eventRaw, _ := hooks.Get(event)
		var entries []json.RawMessage
		if json.Unmarshal(eventRaw, &entries) != nil {
			return
		}
		var kept []json.RawMessage
		for _, entry := range entries {
			var parsed struct {
				Hooks []struct {
					Command string `json:"command"`
				} `json:"hooks"`
			}
			_ = json.Unmarshal(entry, &parsed)
			ours := false
			for _, h := range parsed.Hooks {
				if strings.Contains(h.Command, "ouijit-hook") {
					ours = true
				}
			}
			if !ours {
				kept = append(kept, entry)
			}
		}
		if len(kept) != len(entries) {
			changed = true
			if len(kept) == 0 {
				hooks.Remove(event)
			} else {
				b := jsonorder.Raw(kept)
				hooks.Set(event, b)
			}
		}
	}
	if !changed {
		return
	}
	if len(hooks.Keys) == 0 {
		settings.Remove("hooks")
	} else {
		b := jsonorder.Raw(hooks)
		settings.Set("hooks", b)
	}
	out, err := jsonorder.Marshal(settings)
	if err != nil {
		return
	}
	tmp := settingsPath + ".tmp"
	if os.WriteFile(tmp, out, 0o644) == nil {
		_ = os.Rename(tmp, settingsPath)
		log.Info("migrated: removed old ouijit hooks from ~/.claude/settings.json")
	}
}
