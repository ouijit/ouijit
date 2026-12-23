package agent

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/paths"
)

func realpath(p string) string {
	if r, err := filepath.EvalSymlinks(p); err == nil {
		return r
	}
	return p
}

// ResolveBinary finds the agent's own binary on PATH, skipping Ouijit's wrapper
// of the same name: a chat takes status from the agent's protocol, so the
// wrapper's status hooks would only report it twice.
func ResolveBinary(name string) string {
	wrapper := realpath(paths.WrapperBinDir())
	for _, dir := range filepath.SplitList(os.Getenv("PATH")) {
		if dir == "" || realpath(dir) == wrapper {
			continue
		}
		candidate := filepath.Join(dir, name)
		if info, err := os.Stat(candidate); err == nil && !info.IsDir() && info.Mode()&0o111 != 0 {
			return candidate
		}
	}
	return ""
}

var versionPattern = regexp.MustCompile(`\d+\.\d+\.\d+[\w.-]*`)

// BinaryVersion is the first version-shaped token a binary prints, or "" if it will not say.
func BinaryVersion(file string, args ...string) string {
	if len(args) == 0 {
		args = []string{"--version"}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, file, args...).Output()
	if err != nil {
		return ""
	}
	return versionPattern.FindString(string(out))
}

// RunStatus is what a status command printed and whether it exited 0; ran is false for one that could not run.
func RunStatus(file string, args ...string) (out string, ok bool, ran bool) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	b, err := exec.CommandContext(ctx, file, args...).CombinedOutput()
	if err == nil {
		return string(b), true, true
	}
	var exit *exec.ExitError
	if errors.As(err, &exit) && exit.ExitCode() >= 0 {
		return string(b), false, true
	}
	return "", false, false
}

func CompareVersions(a, b string) int {
	split := func(s string) []int {
		var out []int
		for _, part := range regexp.MustCompile(`[.-]`).Split(s, -1) {
			n, _ := strconv.Atoi(leadingDigits(part))
			out = append(out, n)
		}
		return out
	}
	pa, pb := split(a), split(b)
	for i := 0; i < len(pa) || i < len(pb); i++ {
		var x, y int
		if i < len(pa) {
			x = pa[i]
		}
		if i < len(pb) {
			y = pb[i]
		}
		if x != y {
			if x > y {
				return 1
			}
			return -1
		}
	}
	return 0
}

func leadingDigits(s string) string {
	end := 0
	for end < len(s) && s[end] >= '0' && s[end] <= '9' {
		end++
	}
	return s[:end]
}

func ShellWord(text string) string {
	if regexp.MustCompile(`^[\w./-]+$`).MatchString(text) {
		return text
	}
	return "'" + strings.ReplaceAll(text, "'", `'\''`) + "'"
}
