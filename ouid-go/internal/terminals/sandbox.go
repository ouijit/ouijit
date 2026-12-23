package terminals

import (
	"crypto/sha1"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"unicode"

	"github.com/ouijit/ouijit/ouid-go/internal/api"
	"github.com/ouijit/ouijit/ouid-go/internal/paths"
	"github.com/ouijit/ouijit/ouid-go/internal/store"
)

func isBackend(provider string) bool { return provider == "nono" || provider == "custom" }

// ResolveSandbox is where a session runs, from what a spawn asked for: a spec
// already resolved, a backend for the session's own project, or absent for
// the project's default. Nil is the host.
func ResolveSandbox(projectPath string, placement json.RawMessage) *Sandbox {
	var spec Sandbox
	if json.Unmarshal(placement, &spec) == nil && isBackend(spec.Provider) && spec.Settings != "" {
		return &spec
	}
	var provider string
	if json.Unmarshal(placement, &provider) != nil || provider == "" {
		provider, _ = store.GlobalSetting("defaultSandbox:" + projectPath)
	}
	if isBackend(provider) {
		return &Sandbox{Provider: provider, Settings: projectPath}
	}
	return nil
}

// A sandboxLaunchError is a backend refusing to start a session.
type sandboxLaunchError struct {
	provider string
	message  string
}

func (e *sandboxLaunchError) Error() string { return e.message }

type sandboxTarget struct {
	projectPath  string
	cwd          string
	taskID       *int
	worktreePath string
}

// sandboxLaunch runs a host launch through the sandbox's backend. The
// launch's env must already be complete: a backend adds hints, never the
// OUIJIT_* contract.
func sandboxLaunch(l launch, env map[string]string, sandbox *Sandbox, target sandboxTarget) (launch, string, error) {
	if sandbox == nil {
		return l, target.cwd, nil
	}
	if sandbox.Provider != "custom" {
		return l, "", &sandboxLaunchError{sandbox.Provider, fmt.Sprintf("The %s sandbox is not available", sandbox.Provider)}
	}
	cacheDir := sandboxCacheDir(target.projectPath)
	_ = os.MkdirAll(cacheDir, 0o755)
	worktree := target.worktreePath
	if worktree == "" {
		worktree = target.cwd
	}
	env["OUIJIT_SANDBOX_WORKTREE"] = worktree
	if git := sandboxGitGrants(target); git != nil {
		env["OUIJIT_SANDBOX_GIT_DIR"] = git.gitDir
		env["OUIJIT_SANDBOX_GIT_WRITABLE_DIRS"] = strings.Join(git.writableDirs, ":")
		env["OUIJIT_SANDBOX_GIT_WRITABLE_FILES"] = strings.Join(git.writableFiles, ":")
	}
	env["OUIJIT_SANDBOX_HOOK_PORT"] = fmt.Sprint(api.Port())
	env["OUIJIT_SANDBOX_CACHE_DIR"] = cacheDir
	env["OUIJIT_SANDBOX_WRAPPER_DIR"] = paths.OuijitDir()
	env["OUIJIT_SANDBOX_CLI_DIR"] = paths.WrapperBinDir()

	command := customCommand(sandbox.Settings)
	tokens, err := launcherTokens(command, []string{target.cwd, worktree})
	if err != nil {
		return l, "", &sandboxLaunchError{"custom", err.Error()}
	}
	wrapped := launch{file: tokens[0], args: append(append(tokens[1:], "--", l.file), l.args...), env: l.env}
	return wrapped, target.cwd, nil
}

func sandboxCacheDir(projectPath string) string {
	sum := sha1.Sum([]byte(projectPath))
	return filepath.Join(paths.UserData(), "sandbox-cache", hex.EncodeToString(sum[:])[:10])
}

type gitGrants struct {
	gitDir        string
	writableDirs  []string
	writableFiles []string
}

// sandboxGitGrants: a task's sandbox writes git objects, its own worktree's
// entry and its own branch. The git dir comes from the project's path, never a
// worktree's, whose .git file the sandbox can rewrite to name any repository.
func sandboxGitGrants(target sandboxTarget) *gitGrants {
	gitDir := mainGitDir(target.projectPath)
	if gitDir == "" {
		return nil
	}
	grants := &gitGrants{gitDir: gitDir, writableDirs: []string{filepath.Join(gitDir, "objects")}}
	if target.taskID == nil {
		return grants
	}
	var worktree, branch string
	err := store.DB().QueryRow(`SELECT COALESCE(worktree_path, ''), COALESCE(branch, '') FROM tasks
		WHERE project_path = ? AND task_number = ?`, target.projectPath, *target.taskID).Scan(&worktree, &branch)
	if err != nil || worktree == "" || branch == "" {
		return grants
	}
	admin, err := worktreeAdminDir(gitDir, worktree)
	if err != nil {
		return grants
	}
	grants.writableDirs = append(grants.writableDirs, admin)
	ref := filepath.Join(gitDir, "refs", "heads", branch)
	grants.writableFiles = append(grants.writableFiles, ref, ref+".lock",
		filepath.Join(gitDir, "logs", "refs", "heads", branch), filepath.Join(gitDir, "packed-refs.lock"))
	return grants
}

func mainGitDir(projectPath string) string {
	dotGit := filepath.Join(projectPath, ".git")
	info, err := os.Stat(dotGit)
	if err != nil {
		return ""
	}
	if info.IsDir() {
		return dotGit
	}
	cmd := exec.Command("git", "rev-parse", "--path-format=absolute", "--git-common-dir")
	cmd.Dir = projectPath
	out, err := cmd.Output()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

func worktreeAdminDir(commonDir, worktreePath string) (string, error) {
	root := filepath.Join(commonDir, "worktrees")
	real, err := filepath.EvalSymlinks(worktreePath)
	if err != nil {
		return "", err
	}
	pointsHere := func(id string) bool {
		entry := filepath.Join(root, id)
		b, err := os.ReadFile(filepath.Join(entry, "gitdir"))
		if err != nil {
			return false
		}
		target := strings.TrimSpace(string(b))
		if !filepath.IsAbs(target) {
			target = filepath.Join(entry, target)
		}
		dir, err := filepath.EvalSymlinks(filepath.Dir(target))
		return filepath.Base(target) == ".git" && err == nil && dir == real
	}
	if named := filepath.Base(real); pointsHere(named) {
		return filepath.Join(root, named), nil
	}
	entries, _ := os.ReadDir(root)
	var matches []string
	for _, e := range entries {
		if pointsHere(e.Name()) {
			matches = append(matches, e.Name())
		}
	}
	if len(matches) != 1 {
		return "", fmt.Errorf("%s is not one of the worktrees git has recorded in %s", worktreePath, root)
	}
	return filepath.Join(root, matches[0]), nil
}

const noLauncher = "No sandbox command configured. Set one in Project Settings ▸ Sandbox ▸ Custom, or run `ouijit settings sandbox set --launcher <command>`."

// customCommand is a project's launcher; anything but a non-empty string reads
// as unset, so the spawn refuses rather than falling back to the host.
func customCommand(projectPath string) string {
	raw, ok := store.GlobalSetting("customSandbox:" + projectPath)
	if !ok {
		return ""
	}
	var config struct {
		Command any `json:"command"`
	}
	if json.Unmarshal([]byte(raw), &config) != nil {
		return ""
	}
	command, _ := config.Command.(string)
	return strings.TrimSpace(command)
}

func setCustomCommand(projectPath, command string) map[string]any {
	command = strings.TrimSpace(command)
	stored := map[string]any{}
	if command != "" {
		if _, err := launcherTokens(command, nil); err != nil {
			return map[string]any{"success": false, "error": err.Error()}
		}
		stored["command"] = command
	}
	b, _ := json.Marshal(stored)
	if err := store.SetGlobalSetting("customSandbox:"+projectPath, string(b)); err != nil {
		return map[string]any{"success": false, "error": err.Error()}
	}
	return map[string]any{"success": true}
}

// launcherTokens splits and vets a launcher. It runs on the host before any
// boundary exists, so it must not be a path the sandboxed agent could have
// written: one relative to the spawn's cwd, or one under forbidden.
func launcherTokens(command string, forbidden []string) ([]string, error) {
	tokens, err := tokenize(command)
	if err != nil {
		return nil, err
	}
	if len(tokens) > 0 && strings.HasPrefix(tokens[0], "~/") {
		tokens[0] = filepath.Join(paths.Home(), tokens[0][2:])
	}
	if len(tokens) == 0 || tokens[0] == "" {
		return nil, errors.New(noLauncher)
	}
	file := tokens[0]
	if strings.Contains(file, "/") && !filepath.IsAbs(file) {
		return nil, fmt.Errorf("Sandbox command %q is a relative path; it would resolve inside the task worktree, which the sandboxed agent can edit. Use an absolute path or a name on PATH.", file)
	}
	for _, root := range forbidden {
		if filepath.IsAbs(file) && inside(file, root) {
			return nil, fmt.Errorf("Sandbox command %q lives inside %s, which the sandboxed agent can edit. Install the launcher outside the worktree.", file, root)
		}
	}
	return tokens, nil
}

func inside(file, root string) bool {
	rel, err := filepath.Rel(filepath.Clean(root), filepath.Clean(file))
	return err == nil && (rel == "." || (rel != ".." && !strings.HasPrefix(rel, "../")))
}

// tokenize reads words as a POSIX shell would and nothing more: no variable,
// glob or ~ expansion, since the launcher runs as written.
func tokenize(command string) ([]string, error) {
	var tokens []string
	var current strings.Builder
	inWord := false
	var quote rune
	runes := []rune(command)
	for i := 0; i < len(runes); i++ {
		ch := runes[i]
		switch {
		case quote == '\'':
			if ch == '\'' {
				quote = 0
			} else {
				current.WriteRune(ch)
			}
		case quote == '"':
			if ch == '"' {
				quote = 0
			} else if ch == '\\' && i+1 < len(runes) && strings.ContainsRune("\"\\$`\n", runes[i+1]) {
				i++
				current.WriteRune(runes[i])
			} else {
				current.WriteRune(ch)
			}
		case ch == '\'' || ch == '"':
			quote = ch
			inWord = true
		case ch == '\\':
			if i+1 >= len(runes) {
				return nil, errors.New("Sandbox command ends with a dangling backslash")
			}
			i++
			current.WriteRune(runes[i])
			inWord = true
		case unicode.IsSpace(ch):
			if inWord {
				tokens = append(tokens, current.String())
				current.Reset()
				inWord = false
			}
		default:
			current.WriteRune(ch)
			inWord = true
		}
	}
	if quote != 0 {
		kind := "double"
		if quote == '\'' {
			kind = "single"
		}
		return nil, fmt.Errorf("Sandbox command has an unterminated %s quote", kind)
	}
	if inWord {
		tokens = append(tokens, current.String())
	}
	return tokens, nil
}
