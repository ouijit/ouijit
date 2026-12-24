package sandbox

import (
	"bytes"
	"crypto/sha1"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"sync"

	"github.com/ouijit/ouijit/ouid-go/internal/cliapi/jsonorder"
	"github.com/ouijit/ouijit/ouid-go/internal/core"
	"github.com/ouijit/ouijit/ouid-go/internal/paths"
)

var profilePackages = []string{"nolabs-ai/claude", "nolabs-ai/codex", "nolabs-ai/opencode", "nolabs-ai/pi"}

func nonoConfigRoot() string { return filepath.Dir(nonoProfilesDir()) }

// NonoPath is the bundled nono, else "nono" for PATH.
func NonoPath() string { return paths.Bundled("nono") }

func nonoInstalled() bool {
	if p := NonoPath(); filepath.IsAbs(p) {
		return true
	}
	_, err := exec.LookPath("nono")
	return err == nil
}

// NonoUnsupported is why this machine cannot run nono, or "". An install
// that found no nono it could verify leaves a no-sandbox file beside ouid
// saying why; installing one later removes it while ouid runs.
func NonoUnsupported() string {
	if exe, err := os.Executable(); err == nil {
		if reason, _ := os.ReadFile(filepath.Join(filepath.Dir(exe), "no-sandbox")); len(bytes.TrimSpace(reason)) > 0 {
			return string(bytes.TrimSpace(reason))
		}
	}
	switch runtime.GOOS {
	case "darwin":
		return ""
	case "linux":
	default:
		return "nono supports macOS and Linux only"
	}
	release, err := os.ReadFile("/proc/sys/kernel/osrelease")
	if err != nil {
		return ""
	}
	m := regexp.MustCompile(`^(\d+)\.(\d+)`).FindSubmatch(release)
	if m == nil {
		return ""
	}
	major, _ := strconv.Atoi(string(m[1]))
	minor, _ := strconv.Atoi(string(m[2]))
	if major > 5 || (major == 5 && minor >= 13) {
		return ""
	}
	return fmt.Sprintf("Linux kernel 5.13+ required (found %d.%d)", major, minor)
}

// NonoUnavailable is why a nono launch would be refused, or "".
func NonoUnavailable() string {
	if reason := NonoUnsupported(); reason != "" {
		return reason
	}
	if !nonoInstalled() {
		return "Not installed"
	}
	return ""
}

// NonoEnv is what prepare adds for nono: no shell history, since nono denies
// the history file, and package caches pointed at the project's cache dir.
func NonoEnv(cacheRoot string) map[string]string {
	env := map[string]string{"OUIJIT_SANDBOX_NO_HISTORY": "1"}
	for k, sub := range map[string]string{
		"npm_config_cache": "npm", "YARN_CACHE_FOLDER": "yarn", "PIP_CACHE_DIR": "pip", "UV_CACHE_DIR": "uv",
		"DENO_DIR": "deno", "BUN_INSTALL_CACHE": "bun", "GOCACHE": "go-build", "GOMODCACHE": "go-mod",
	} {
		env[k] = filepath.Join(cacheRoot, sub)
	}
	return env
}

type unionMeta struct {
	Name        string `json:"name"`
	Description string `json:"description"`
}

type unionProfile struct {
	Meta     unionMeta         `json:"meta"`
	Extends  []string          `json:"extends"`
	Workdir  map[string]string `json:"workdir"`
	OpenURLs struct {
		AllowOrigins   []string `json:"allow_origins"`
		AllowLocalhost bool     `json:"allow_localhost"`
	} `json:"open_urls"`
}

func unionProfileJSON() []byte {
	p := unionProfile{
		Meta: unionMeta{
			Name: "ouijit",
			Description: "Ouijit task sandbox: unions nono per-agent profiles (claude, codex, opencode, pi) so any supported agent " +
				"authenticates and runs in place on a task worktree. Ouijit layers the worktree and git grants on top at spawn time.",
		},
		Extends: append([]string{"default"}, profilePackages...),
		Workdir: map[string]string{"access": "readwrite"},
	}
	p.OpenURLs.AllowOrigins = []string{"https://claude.ai", "https://claude.com", "https://api.anthropic.com",
		"https://platform.claude.com", "https://auth.openai.com", "https://github.com"}
	p.OpenURLs.AllowLocalhost = true
	out, _ := jsonorder.Marshal(p)
	return out
}

var (
	unionMu   sync.Mutex
	unionDone bool
)

// ensureUnionProfile installs the agent packs Ouijit's profile inherits, and
// the profile, once per process; a failure is tried again next time.
func ensureUnionProfile(nono string) error {
	unionMu.Lock()
	defer unionMu.Unlock()
	if unionDone {
		return nil
	}
	root := nonoConfigRoot()
	if err := ensurePacks(nono, root); err != nil {
		return err
	}
	file := filepath.Join(root, "profiles", "ouijit.json")
	desired := unionProfileJSON()
	if have, err := os.ReadFile(file); err != nil || !bytes.Equal(have, desired) {
		if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
			return err
		}
		if err := os.WriteFile(file, desired, 0o644); err != nil {
			return err
		}
	}
	unionDone = true
	return nil
}

// readLockfile is nono's packages/lockfile.json: nil when absent, and corrupt
// where nono itself would refuse it, which blocks `nono pull` too.
func readLockfile(file string) (lock *jsonorder.Object, packages *jsonorder.Object, corrupt bool) {
	raw, err := os.ReadFile(file)
	if err != nil {
		return nil, nil, false
	}
	var obj jsonorder.Object
	if json.Unmarshal(bytes.TrimSpace(raw), &obj) != nil || !bytes.HasPrefix(bytes.TrimSpace(raw), []byte("{")) {
		return nil, nil, true
	}
	version, ok := obj.Get("lockfile_version")
	var n float64
	if !ok || json.Unmarshal(version, &n) != nil {
		return nil, nil, true
	}
	pkgs := &jsonorder.Object{}
	if p, ok := obj.Get("packages"); ok {
		if !bytes.HasPrefix(bytes.TrimSpace(p), []byte("{")) || json.Unmarshal(p, pkgs) != nil {
			return nil, nil, true
		}
	} else {
		_ = json.Unmarshal([]byte("{}"), pkgs)
	}
	return &obj, pkgs, false
}

func exists(p string) bool {
	_, err := os.Stat(p)
	return err == nil
}

func ensurePacks(nono, root string) error {
	packagesDir := filepath.Join(root, "packages")
	lockPath := filepath.Join(packagesDir, "lockfile.json")
	lock, packages, corrupt := readLockfile(lockPath)

	var missing []string
	for _, pack := range profilePackages {
		locked := false
		if packages != nil {
			_, locked = packages.Get(pack)
		}
		if !locked || !exists(filepath.Join(packagesDir, pack)) {
			missing = append(missing, pack)
		}
	}
	if len(missing) == 0 {
		return nil
	}

	bundled := ""
	if r := paths.Resources(); r != "" && exists(filepath.Join(r, "share", "nono", "packages")) {
		bundled = filepath.Join(r, "share", "nono", "packages")
	}
	var bundledLock, bundledPackages *jsonorder.Object
	if bundled != "" {
		bundledLock, bundledPackages, _ = readLockfile(filepath.Join(bundled, "lockfile.json"))
	}
	if lock == nil {
		lock = &jsonorder.Object{}
		_ = json.Unmarshal([]byte("{}"), lock)
		version := json.RawMessage("4")
		if bundledLock != nil {
			if v, ok := bundledLock.Get("lockfile_version"); ok {
				version = v
			}
		}
		lock.Set("lockfile_version", version)
		if bundledLock != nil {
			if r, ok := bundledLock.Get("registry"); ok {
				lock.Set("registry", r)
			}
		}
		packages = &jsonorder.Object{}
		_ = json.Unmarshal([]byte("{}"), packages)
	}

	dirty := false
	var toPull []string
	for _, pack := range missing {
		var entry json.RawMessage
		if bundledPackages != nil {
			entry, _ = bundledPackages.Get(pack)
		}
		source := filepath.Join(bundled, pack)
		if entry == nil || bundled == "" || !exists(source) {
			toPull = append(toPull, pack)
			continue
		}
		dest := filepath.Join(packagesDir, pack)
		_ = os.RemoveAll(dest)
		if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil {
			return err
		}
		if err := os.CopyFS(dest, os.DirFS(source)); err != nil {
			return err
		}
		var fields jsonorder.Object
		if json.Unmarshal(entry, &fields) != nil {
			return errors.New("bundled nono lockfile entry is not an object")
		}
		fields.Set("wiring_record", json.RawMessage("[]"))
		packages.Set(pack, jsonorder.Raw(fields))
		dirty = true
	}
	if dirty || corrupt {
		lock.Set("packages", jsonorder.Raw(packages))
		out, err := jsonorder.Marshal(lock)
		if err != nil {
			return err
		}
		if err := os.MkdirAll(packagesDir, 0o755); err != nil {
			return err
		}
		tmp := lockPath + ".ouijit-tmp"
		if err := os.WriteFile(tmp, out, 0o644); err != nil {
			return err
		}
		if err := os.Rename(tmp, lockPath); err != nil {
			return err
		}
	}
	for _, pack := range toPull {
		if out, err := exec.Command(nono, "pull", pack).CombinedOutput(); err != nil {
			return fmt.Errorf("Could not install the nono agent profile '%s' (needed for sandboxing): %v %s", pack, err, bytes.TrimSpace(out))
		}
	}
	return nil
}

// hooksGuardProfile denies a checkout's git hooks to a sandbox granted the
// checkout itself. Seatbelt only: Landlock cannot deny inside a grant.
func hooksGuardProfile(checkout string) (string, error) {
	sum := sha1.Sum([]byte(checkout))
	name := "ouijit-hooks-guard-" + hex.EncodeToString(sum[:])[:10]
	hooks := filepath.Join(checkout, ".git", "hooks")
	guard := struct {
		Meta       map[string]string   `json:"meta"`
		Filesystem map[string][]string `json:"filesystem"`
	}{map[string]string{"name": name}, map[string][]string{"deny": {hooks, hooks + "/**"}}}
	desired, _ := jsonorder.Marshal(guard)
	file := filepath.Join(nonoProfilesDir(), name+".json")
	if have, err := os.ReadFile(file); err != nil || !bytes.Equal(have, desired) {
		if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
			return "", err
		}
		if err := os.WriteFile(file, desired, 0o644); err != nil {
			return "", err
		}
	}
	return name, nil
}

// nonoWrap is `nono run` under the project's profile with the task's own
// grants layered on: its worktree, the repo's git dir with only what its
// commits touch writable, and the Ouijit dir and API port the sandbox contract names.
func nonoWrap(launch Launch, ctx Context) (Launch, error) {
	if reason := NonoUnsupported(); reason != "" {
		return Launch{}, fmt.Errorf("nono is unavailable: %s", reason)
	}
	if !nonoInstalled() {
		return Launch{}, errors.New("nono is not installed. Install it, then reopen the terminal.")
	}
	nono := NonoPath()
	if err := ensureUnionProfile(nono); err != nil {
		return Launch{}, err
	}
	cache := CacheDir(ctx.ProjectPath)
	if err := os.MkdirAll(cache, 0o755); err != nil {
		return Launch{}, err
	}
	env := map[string]string{}
	for k, v := range launch.Env {
		env[k] = v
	}
	for k, v := range NonoEnv(cache) {
		env[k] = v
	}

	worktree := ctx.WorktreePath
	if worktree == "" {
		worktree = ctx.Cwd
	}
	dirs, files, gitDir, hasGit := gitGrants(ctx)
	args := []string{"run", "--profile", NonoProfile(ctx.Settings).Path, "--startup-timeout", "0", "--allow-cwd"}
	if hasGit && ctx.WorktreePath == "" && runtime.GOOS == "darwin" {
		checkout := filepath.Dir(gitDir)
		if exists(filepath.Join(checkout, ".git", "hooks")) {
			guard, err := hooksGuardProfile(checkout)
			if err != nil {
				return Launch{}, err
			}
			args = append(args, "--extends", guard)
		}
	}
	args = append(args, "--open-port", strconv.Itoa(ctx.APIPort), "--allow", worktree, "--allow", cache)
	if hasGit {
		args = append(args, "--read", gitDir)
		for _, d := range dirs {
			args = append(args, "--write", d)
		}
		for _, f := range files {
			args = append(args, "--write-file", f)
		}
	}
	for _, dir := range ctx.ReadPaths {
		// nono skips a grant for a missing path but stops on one it may not
		// look at; a guarded one is granted only once ouid has been let in.
		if core.IsProtected(dir) || exists(dir) {
			args = append(args, "--read", dir)
		}
	}
	args = append(args, "--read", paths.OuijitDir())
	if filepath.IsAbs(launch.File) {
		args = append(args, "--read-file", launch.File)
	}
	args = append(append(args, "--", launch.File), launch.Args...)
	return Launch{File: nono, Args: args, Env: env}, nil
}
