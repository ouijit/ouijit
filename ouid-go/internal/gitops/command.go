// Package gitops answers the window's git questions about a project or a
// task's worktree, and makes the branch moves it asks for.
package gitops

import (
	"bytes"
	"crypto/sha1"
	"encoding/hex"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"sync"

	"github.com/ouijit/ouijit/ouid-go/internal/board"
	"github.com/ouijit/ouijit/ouid-go/internal/paths"
)

// A sandboxed agent writes the worktrees these calls run in, and each key
// names a program git would run.
var hardened = []string{
	"-c", "core.fsmonitor=false",
	"-c", "core.hooksPath=/dev/null",
	"-c", "protocol.ext.allow=never",
	"-c", "core.sshCommand=ssh",
}

// git runs in dir against the repository Ouijit recorded for it, and returns
// stdout even when git exits non-zero.
func git(dir string, args ...string) (string, error) {
	loc, err := locate(dir)
	if err != nil {
		return "", err
	}
	argv := append(append([]string{}, loc.args...), args...)
	cmd := exec.Command("git", argv...)
	cmd.Dir = dir
	if loc.env != nil {
		cmd.Env = append(os.Environ(), loc.env...)
	}
	var stdout, stderr bytes.Buffer
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	runErr := cmd.Run()
	if loc.settle != nil {
		loc.settle()
	}
	if runErr != nil {
		return stdout.String(), fmt.Errorf("Command failed: git %s\n%s", strings.Join(argv, " "), stderr.String())
	}
	return stdout.String(), nil
}

func gitTrim(dir string, args ...string) (string, error) {
	out, err := git(dir, args...)
	return strings.TrimSpace(out), err
}

type location struct {
	args   []string
	env    []string
	settle func()
}

// locate is where git finds the repository when run in dir. In a task's
// worktree that is a git dir Ouijit owns, standing in for the worktree's entry
// under .git/worktrees: the sandbox writes that entry, and git takes its refs
// from the entry's commondir even when GIT_COMMON_DIR says otherwise, so a
// rewritten commondir would show the reviewer another repository's branches.
// The stand-in carries only commondir, fixed here, and a copy of HEAD; the
// index stays the worktree's own.
func locate(dir string) (location, error) {
	abs, _ := filepath.Abs(dir)
	project, worktree, ok := board.TaskHoldingPath(abs)
	if !ok {
		return location{args: hardened}, nil
	}
	commonDir := mainGitDirOf(project)
	if commonDir == "" {
		return location{args: hardened}, nil
	}
	adminDir, err := worktreeAdminDir(commonDir, worktree)
	if err != nil {
		return location{}, err
	}
	sum := sha1.Sum([]byte(adminDir))
	standIn := filepath.Join(paths.UserData(), "git-worktrees", hex.EncodeToString(sum[:]))
	if err := os.MkdirAll(standIn, 0o755); err != nil {
		return location{}, err
	}
	if err := writeIfChanged(filepath.Join(standIn, "commondir"), commonDir+"\n"); err != nil {
		return location{}, err
	}
	head, err := copyHead(adminDir, standIn)
	if err != nil {
		return location{}, err
	}
	return location{
		args: append(append([]string{}, hardened...), "--git-dir="+standIn, "--work-tree="+worktree),
		env:  []string{"GIT_COMMON_DIR=" + commonDir, "GIT_INDEX_FILE=" + filepath.Join(adminDir, "index")},
		settle: func() {
			moved, err := os.ReadFile(filepath.Join(standIn, "HEAD"))
			if err == nil && string(moved) != head {
				replaceFile(filepath.Join(adminDir, "HEAD"), moved)
			}
		},
	}, nil
}

var linkedGitDirs sync.Map

func mainGitDirOf(project string) string {
	dotGit := filepath.Join(project, ".git")
	info, err := os.Stat(dotGit)
	if err != nil {
		return ""
	}
	if info.IsDir() {
		return dotGit
	}
	if cached, ok := linkedGitDirs.Load(project); ok {
		return cached.(string)
	}
	cmd := exec.Command("git", append(append([]string{}, hardened...), "rev-parse", "--path-format=absolute", "--git-common-dir")...)
	cmd.Dir = project
	out, err := cmd.Output()
	dir := strings.TrimSpace(string(out))
	if err != nil || dir == "" {
		return ""
	}
	linkedGitDirs.Store(project, dir)
	return dir
}

// worktreeAdminDir is the directory under <commonDir>/worktrees git made for
// this worktree, found by its gitdir back-pointer because the worktree's own
// .git file is the sandbox's to rewrite. The sandbox can rewrite its entry's
// gitdir too, so two entries claiming one worktree is refused.
func worktreeAdminDir(commonDir, worktree string) (string, error) {
	root := filepath.Join(commonDir, "worktrees")
	real, err := filepath.EvalSymlinks(worktree)
	if err != nil {
		return "", err
	}
	pointsHere := func(id string) bool {
		entry := filepath.Join(root, id)
		raw, err := os.ReadFile(filepath.Join(entry, "gitdir"))
		if err != nil {
			return false
		}
		target := strings.TrimSpace(string(raw))
		if !filepath.IsAbs(target) {
			target = filepath.Join(entry, target)
		}
		if filepath.Base(target) != ".git" {
			return false
		}
		parent, err := filepath.EvalSymlinks(filepath.Dir(target))
		return err == nil && parent == real
	}
	var matches []string
	if named := filepath.Base(real); pointsHere(named) {
		matches = []string{named}
	} else if entries, err := os.ReadDir(root); err == nil {
		for _, e := range entries {
			if pointsHere(e.Name()) {
				matches = append(matches, e.Name())
			}
		}
	}
	if len(matches) != 1 {
		return "", fmt.Errorf("%s is not one of the worktrees git has recorded in %s", worktree, root)
	}
	return filepath.Join(root, matches[0]), nil
}

var headContents = regexp.MustCompile(`^(ref: refs/heads/\S+|[0-9a-f]{40}|[0-9a-f]{64})\n?$`)

func copyHead(adminDir, standIn string) (string, error) {
	raw, err := os.ReadFile(filepath.Join(adminDir, "HEAD"))
	if err != nil {
		return "", err
	}
	head := string(raw)
	if !headContents.MatchString(head) {
		return "", fmt.Errorf("%s/HEAD is not a branch or a commit", adminDir)
	}
	return head, writeIfChanged(filepath.Join(standIn, "HEAD"), head)
}

func writeIfChanged(file, contents string) error {
	if current, err := os.ReadFile(file); err == nil && string(current) == contents {
		return nil
	}
	return os.WriteFile(file, []byte(contents), 0o644)
}

// replaceFile writes beside and renames over, so a symlink the sandbox left at
// file is replaced rather than followed.
func replaceFile(file string, contents []byte) {
	temp := fmt.Sprintf("%s.ouijit-%d", file, os.Getpid())
	f, err := os.OpenFile(temp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
	if err != nil {
		return
	}
	_, werr := f.Write(contents)
	if f.Close() != nil || werr != nil {
		os.Remove(temp)
		return
	}
	os.Rename(temp, file)
}
