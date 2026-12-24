// Package paths is where ouid keeps things on disk, matching src/paths.ts.
package paths

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"syscall"
)

var (
	userData   string
	worktrees  string
	resources  string
	automation string
)

func SetUserData(p string)  { userData = p }
func SetWorktrees(p string) { worktrees = p }
func SetResources(p string) { resources = p }

func Home() string {
	h, _ := os.UserHomeDir()
	return h
}

func UserData() string {
	if userData != "" {
		return userData
	}
	if v := os.Getenv("OUIJIT_USER_DATA"); v != "" {
		return v
	}
	if runtime.GOOS == "darwin" {
		return filepath.Join(Home(), "Library", "Application Support", "ouijit")
	}
	config := os.Getenv("XDG_CONFIG_HOME")
	if config == "" {
		config = filepath.Join(Home(), ".config")
	}
	return filepath.Join(config, "ouijit")
}

func Worktrees() string {
	if worktrees != "" {
		return worktrees
	}
	return filepath.Join(Home(), "Ouijit", "worktrees")
}

// Automations is `~/Ouijit/automations`, unless this ouid was given worktrees of its own.
func Automations() string {
	if automation != "" {
		return automation
	}
	if worktrees != "" {
		return filepath.Join(filepath.Dir(worktrees), "automations")
	}
	return filepath.Join(Home(), "Ouijit", "automations")
}

func SetAutomations(p string) { automation = p }

func DB() string { return filepath.Join(UserData(), "ouijit.db") }

// OuijitDir holds the agent wrapper scripts and the CLI reference.
func OuijitDir() string { return filepath.Join(Home(), ".config", "Ouijit") }

func WrapperBinDir() string { return filepath.Join(OuijitDir(), "bin") }

func ProjectIconsDir() string { return filepath.Join(UserData(), "project-icons") }

// OuidDir is ouid's own state, private to the user.
func OuidDir() string { return MustPrivate(filepath.Join(UserData(), "ouid")) }

// SocketDirFor is beside userData, unless that path would not fit in sun_path.
func SocketDirFor(ud string) string {
	beside := filepath.Join(ud, "ouid", "run")
	if len(beside) <= 76 {
		return beside
	}
	sum := sha256.Sum256([]byte(ud))
	return filepath.Join(fmt.Sprintf("/tmp/ouijit-%d", os.Getuid()), hex.EncodeToString(sum[:])[:12])
}

func SocketDir() string {
	dir := SocketDirFor(UserData())
	MustPrivate(filepath.Dir(dir))
	return MustPrivate(dir)
}

func SocketPath() string { return filepath.Join(SocketDir(), "ouid.sock") }

// Private makes a directory only this user can enter, refusing a symlink or another user's.
func Private(dir string) (string, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return dir, err
	}
	info, err := os.Lstat(dir)
	if err != nil {
		return dir, err
	}
	if info.Mode()&os.ModeSymlink != 0 || !info.IsDir() {
		return dir, fmt.Errorf("%s is not a directory", dir)
	}
	if st, ok := info.Sys().(*syscall.Stat_t); ok && int(st.Uid) != os.Getuid() {
		return dir, fmt.Errorf("%s belongs to another user", dir)
	}
	if info.Mode().Perm() != 0o700 {
		_ = os.Chmod(dir, 0o700)
	}
	return dir, nil
}

func MustPrivate(dir string) string {
	if _, err := Private(dir); err != nil {
		panic(err)
	}
	return dir
}

// Resources is the app's resources dir, holding bin/ouijit-holder and the bundled tools.
func Resources() string { return resources }

// Bundled resolves a bundled binary under resources/bin, else the bare name for PATH.
func Bundled(name string) string {
	if resources != "" {
		p := filepath.Join(resources, "bin", name)
		if info, err := os.Stat(p); err == nil && info.Mode()&0o111 != 0 {
			return p
		}
	}
	return name
}
