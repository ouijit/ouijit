// Package health finds which of the tools Ouijit runs are installed: git, the
// agent CLIs, nono and gh.
package health

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/core"
	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
	"github.com/ouijit/ouijit/ouid-go/internal/logx"
	"github.com/ouijit/ouijit/ouid-go/internal/paths"
)

var log = logx.Scope("health")

// minGhVersion is the first gh with `gh api --slurp`, which paginated reads depend on.
const minGhVersion = "2.48.0"

type Status struct {
	Git         bool   `json:"git"`
	Claude      bool   `json:"claude"`
	Codex       bool   `json:"codex"`
	Pi          bool   `json:"pi"`
	Opencode    bool   `json:"opencode"`
	Nono        bool   `json:"nono"`
	GitVersion  string `json:"gitVersion,omitempty"`
	Gh          bool   `json:"gh"`
	GhVersionOk bool   `json:"ghVersionOk"`
	GhVersion   string `json:"ghVersion,omitempty"`
}

var (
	mu       sync.Mutex
	cached   *Status
	cachedOn string
)

func init() {
	ipc.Handle("health:check", func(ipc.Args) (any, error) { return Check(), nil })
}

// Check probes every tool again.
func Check() Status {
	core.EnvLoaded.Wait()
	on := os.Getenv("PATH")
	var s Status
	var wg sync.WaitGroup
	run := func(f func()) {
		wg.Add(1)
		go func() { defer wg.Done(); f() }()
	}
	run(func() { s.Git, s.GitVersion = detectGit() })
	run(func() { s.Claude = detectAgent("claude") })
	run(func() { s.Codex = detectAgent("codex") })
	run(func() { s.Pi = detectAgent("pi") })
	run(func() { s.Opencode = detectAgent("opencode") })
	run(func() { s.Nono = BundledInstalled("nono") })
	run(func() { s.Gh, s.GhVersion, s.GhVersionOk = ProbeGh() })
	wg.Wait()
	mu.Lock()
	cached, cachedOn = &s, on
	mu.Unlock()
	log.Info("health probe", "git", s.Git, "claude", s.Claude, "codex", s.Codex, "pi", s.Pi,
		"opencode", s.Opencode, "nono", s.Nono, "gitVersion", s.GitVersion, "gh", s.Gh, "ghVersion", s.GhVersion)
	return s
}

// Current is the last probe, unless PATH has changed since.
func Current() Status {
	core.EnvLoaded.Wait()
	mu.Lock()
	c, on := cached, cachedOn
	mu.Unlock()
	if c != nil && on == os.Getenv("PATH") {
		return *c
	}
	return Check()
}

var gitVersion = regexp.MustCompile(`git version (\S+)`)

func detectGit() (bool, string) {
	out, err := output("git", "--version")
	if err != nil {
		return false, ""
	}
	if m := gitVersion.FindStringSubmatch(out); m != nil {
		return true, m[1]
	}
	return true, ""
}

var ghVersion = regexp.MustCompile(`gh version (\d+\.\d+\.\d+)`)

// ProbeGh runs `gh --version` only: no network, unlike `gh auth status`.
func ProbeGh() (installed bool, version string, ok bool) {
	out, err := output("gh", "--version")
	if err != nil {
		return false, "", false
	}
	if m := ghVersion.FindStringSubmatch(out); m != nil {
		return true, m[1], versionAtLeast(m[1], minGhVersion)
	}
	return true, "", false
}

// detectAgent looks past ~/.config/Ouijit/bin, whose wrapper for each agent is
// there whether or not the agent is, and counts a directory macOS guards as a
// maybe, since looking inside it would ask the user.
func detectAgent(binary string) bool {
	pathValue := withoutDir(os.Getenv("PATH"), paths.WrapperBinDir())
	if lookIn(binary, core.WithoutProtected(pathValue)) {
		return true
	}
	for _, dir := range filepath.SplitList(pathValue) {
		if core.IsProtected(dir) {
			return true
		}
	}
	return false
}

// BundledInstalled is whether the app bundles name, or it is on PATH outside a guarded directory.
func BundledInstalled(name string) bool {
	if paths.Bundled(name) != name {
		return true
	}
	core.EnvLoaded.Wait()
	return lookIn(name, core.WithoutProtected(os.Getenv("PATH")))
}

func lookIn(binary, pathValue string) bool {
	for _, dir := range filepath.SplitList(pathValue) {
		if dir == "" {
			continue
		}
		info, err := os.Stat(filepath.Join(dir, binary))
		if err == nil && !info.IsDir() && info.Mode()&0o111 != 0 {
			return true
		}
	}
	return false
}

func withoutDir(pathValue, dir string) string {
	drop := filepath.Clean(dir)
	var kept []string
	for _, d := range filepath.SplitList(pathValue) {
		if d != "" && filepath.Clean(d) != drop {
			kept = append(kept, d)
		}
	}
	return strings.Join(kept, string(filepath.ListSeparator))
}

func output(name string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	path, err := exec.LookPath(name)
	if err != nil {
		return "", err
	}
	out, err := exec.CommandContext(ctx, path, args...).Output()
	return string(out), err
}

func versionAtLeast(version, min string) bool {
	a, b := parts(version), parts(min)
	for i := 0; i < 3; i++ {
		if a[i] != b[i] {
			return a[i] > b[i]
		}
	}
	return true
}

func parts(v string) [3]int {
	var out [3]int
	for i, p := range strings.SplitN(v, ".", 3) {
		out[i], _ = strconv.Atoi(p)
	}
	return out
}
