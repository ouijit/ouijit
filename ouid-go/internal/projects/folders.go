package projects

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"

	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
	"github.com/ouijit/ouijit/ouid-go/internal/paths"
	"github.com/ouijit/ouijit/ouid-go/internal/store"
)

type folderEntry struct {
	Name   string `json:"name"`
	Path   string `json:"path"`
	Branch string `json:"branch,omitempty"`
}

type recentFolder struct {
	Path   string `json:"path"`
	Branch string `json:"branch,omitempty"`
}

var tildePath = regexp.MustCompile(`^/?~(/.*)?$`)

// resolveFolder reads a folder as the folder browser names it: `~` is the
// home here, and a remote caller's `ssh://host/~` arrives as `/~`.
func resolveFolder(input string) string {
	home := paths.Home()
	plain := strings.TrimSpace(input)
	if m := tildePath.FindStringSubmatch(plain); plain == "" || m != nil {
		rest := ""
		if m != nil {
			rest = m[1]
		}
		return filepath.Join(home, rest)
	}
	if filepath.IsAbs(plain) {
		return filepath.Clean(plain)
	}
	return filepath.Join(home, plain)
}

var headRef = regexp.MustCompile(`^ref: refs/heads/(.+)$`)
var gitdirLine = regexp.MustCompile(`(?m)^gitdir:\s*(.+)$`)

// branchOf is the branch checked out in a git folder, or its commit when detached.
func branchOf(dir string) string {
	gitDir := filepath.Join(dir, ".git")
	info, err := os.Stat(gitDir)
	if err != nil {
		return ""
	}
	if !info.IsDir() {
		pointer, err := os.ReadFile(gitDir)
		m := gitdirLine.FindStringSubmatch(string(pointer))
		if err != nil || m == nil {
			return ""
		}
		gitDir = strings.TrimSpace(m[1])
		if !filepath.IsAbs(gitDir) {
			gitDir = filepath.Join(dir, gitDir)
		}
	}
	raw, err := os.ReadFile(filepath.Join(gitDir, "HEAD"))
	if err != nil {
		return ""
	}
	head := strings.TrimSpace(string(raw))
	if m := headRef.FindStringSubmatch(head); m != nil {
		return m[1]
	}
	if len(head) > 7 {
		return head[:7]
	}
	return head
}

func protectedRootOf(target string) string {
	resolved := filepath.Clean(target)
	for _, root := range protectedRoots() {
		if resolved == root || strings.HasPrefix(resolved, root+string(filepath.Separator)) {
			return root
		}
	}
	return ""
}

func recentFolders() []string {
	raw, _ := store.GlobalSetting("folders:recent")
	var stored []any
	_ = json.Unmarshal([]byte(raw), &stored)
	out := []string{}
	for _, v := range stored {
		if s, ok := v.(string); ok {
			out = append(out, s)
		}
	}
	return out
}

func isFolder(p string) bool {
	info, err := os.Stat(p)
	return err == nil && info.IsDir()
}

func listFolder(input string) (any, error) {
	dir := resolveFolder(input)
	browsing := protectedRootOf(dir)
	reachable := func(folder string) bool {
		root := protectedRootOf(folder)
		return root == "" || root == browsing
	}
	items, err := os.ReadDir(dir)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil, errors.New("ENOENT: no such file or directory, scandir '" + dir + "'")
		}
		return nil, err
	}
	entries := []folderEntry{}
	for _, item := range items {
		p := filepath.Join(dir, item.Name())
		if strings.HasPrefix(item.Name(), ".") || !isFolder(p) {
			continue
		}
		entries = append(entries, folderEntry{Name: item.Name(), Path: p})
	}
	sort.SliceStable(entries, func(i, j int) bool {
		return strings.ToLower(entries[i].Name) < strings.ToLower(entries[j].Name)
	})
	for i := range entries {
		if reachable(entries[i].Path) {
			entries[i].Branch = branchOf(entries[i].Path)
		}
	}
	candidates := recentFolders()
	if list, err := List(); err == nil {
		for _, p := range list {
			candidates = append(candidates, p.Path)
		}
	}
	seen := map[string]bool{}
	recent := []recentFolder{}
	for _, folder := range candidates {
		if seen[folder] || len(recent) == 5 {
			continue
		}
		seen[folder] = true
		if !reachable(folder) {
			recent = append(recent, recentFolder{Path: folder})
		} else if branch := branchOf(folder); branch != "" {
			recent = append(recent, recentFolder{Path: folder, Branch: branch})
		}
	}
	return map[string]any{"path": dir, "home": paths.Home(), "entries": entries, "recent": recent}, nil
}

const (
	onboardingTaskName   = "Your first task"
	onboardingTaskPrompt = "Welcome to Ouijit. This is a practice task to show how the app works end to end.\n\nCreate a file named `hello.txt` in the project root containing the text `hello world`, then move this task to In Review.\n\nThe `ouijit` CLI is available to you; use `ouijit --help` if you need it."
)

func rawArgs(values ...any) ipc.Args {
	out := ipc.Args{}
	for _, v := range values {
		b, _ := json.Marshal(v)
		out = append(out, b)
	}
	return out
}

func asMap(v any) map[string]any {
	b, _ := json.Marshal(v)
	var m map[string]any
	_ = json.Unmarshal(b, &m)
	return m
}

// seedOnboardingTask makes the practice task in the first project, through
// the board's own channels, unless a seeded one is still there.
func seedOnboardingTask(project string) {
	state := storedJSON("onboarding:state")
	if seeded, ok := state["seededTaskNumber"].(float64); ok {
		if existing, err := ipc.Invoke("task:get-by-number", rawArgs(project, seeded)); err == nil && existing != nil && asMap(existing) != nil {
			return
		}
	}
	created, err := ipc.Invoke("task:create", rawArgs(project, onboardingTaskName, onboardingTaskPrompt))
	result := asMap(created)
	task, _ := result["task"].(map[string]any)
	if err != nil || result["success"] != true || task == nil {
		return
	}
	next := map[string]any{"version": 1, "firstProjectPath": "", "source": "added", "seededTaskNumber": nil, "dismissed": false}
	for k, v := range state {
		next[k] = v
	}
	next["version"] = 1
	next["seededTaskNumber"] = task["taskNumber"]
	_ = setJSON("onboarding:state", next)
}

func init() {
	ipc.Handle("fs:list-folder", func(a ipc.Args) (any, error) { return listFolder(a.String(0)) })
	ipc.Handle("onboarding:seed-task", func(a ipc.Args) (any, error) {
		seedOnboardingTask(a.String(0))
		return map[string]any{"success": true}, nil
	})
}
