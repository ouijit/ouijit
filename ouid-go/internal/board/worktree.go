package board

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"

	"github.com/ouijit/ouijit/ouid-go/internal/paths"
	"github.com/ouijit/ouijit/ouid-go/internal/store"
)

// StartResult is src/worktree.ts's TaskWorktreeResult.
type StartResult struct {
	Success      bool     `json:"success"`
	Task         *Task    `json:"task,omitempty"`
	WorktreePath string   `json:"worktreePath,omitempty"`
	Error        string   `json:"error,omitempty"`
	Warnings     []string `json:"warnings,omitempty"`
}

type worktreeInfo struct {
	Path      string `json:"path"`
	Branch    string `json:"branch"`
	CreatedAt string `json:"createdAt"`
}

func worktreeBaseDir(project string) string {
	return filepath.Join(paths.Worktrees(), filepath.Base(project))
}

var (
	inFlightMu sync.Mutex
	inFlight   = map[string]*flight{}
	createMu   sync.Mutex
)

type flight struct {
	done   chan struct{}
	result StartResult
}

// coalesce runs one worktree materialisation per task at a time and hands its
// result to every caller that asked meanwhile: the path is stored before the
// ignored files are copied, so a second caller reading it would get a
// half-populated worktree.
func coalesce(project string, n int, fn func() StartResult) StartResult {
	key := fmt.Sprintf("%s::%d", project, n)
	inFlightMu.Lock()
	if f, ok := inFlight[key]; ok {
		inFlightMu.Unlock()
		<-f.done
		return f.result
	}
	f := &flight{done: make(chan struct{})}
	inFlight[key] = f
	inFlightMu.Unlock()
	f.result = fn()
	inFlightMu.Lock()
	delete(inFlight, key)
	inFlightMu.Unlock()
	close(f.done)
	return f.result
}

var (
	spaces      = regexp.MustCompile(`\s+`)
	invalid     = regexp.MustCompile(`[^a-z0-9-]`)
	hyphens     = regexp.MustCompile(`-+`)
	edgeHyphens = regexp.MustCompile(`^-|-$`)
)

func sanitizeBranchName(name string) string {
	s := spaces.ReplaceAllString(strings.TrimSpace(strings.ToLower(name)), "-")
	s = hyphens.ReplaceAllString(invalid.ReplaceAllString(s, ""), "-")
	return edgeHyphens.ReplaceAllString(s, "")
}

func generateBranchName(name string, n int) string {
	if s := sanitizeBranchName(name); s != "" {
		return fmt.Sprintf("%s-%d", s, n)
	}
	return fmt.Sprintf("task-%d", n)
}

type validation struct {
	Valid bool   `json:"valid"`
	Error string `json:"error,omitempty"`
}

func validateBranchName(project, branch string) validation {
	switch {
	case branch == "":
		return validation{Error: "Branch name is required"}
	case len(branch) > 100:
		return validation{Error: "Branch name must be 100 characters or less"}
	case branch == "HEAD":
		return validation{Error: "HEAD is a reserved name"}
	}
	if !gitOK(project, "check-ref-format", "--branch", branch) {
		return validation{Error: "Invalid branch name"}
	}
	if out, ok := gitTrim(project, "branch", "--list", branch); ok && out != "" {
		return validation{Error: "Branch already exists"}
	}
	return validation{Valid: true}
}

type worktreeSettings struct {
	Mode string
	Base string
}

func readWorktreeSettings(project string) worktreeSettings {
	s := worktreeSettings{Mode: "quick-start"}
	raw, ok := store.GlobalSetting("worktree:" + project)
	if !ok {
		return s
	}
	var parsed map[string]any
	if json.Unmarshal([]byte(raw), &parsed) != nil {
		return s
	}
	if m, _ := parsed["mode"].(string); m == "quick-start" || m == "clean-checkout" {
		s.Mode = m
	}
	s.Base, _ = parsed["base"].(string)
	return s
}

func copiesIgnored(project string) bool {
	return readWorktreeSettings(project).Mode != "clean-checkout"
}

func symbolicName(project, ref string) string {
	out, _ := gitTrim(project, "rev-parse", "--verify", "--quiet", "--symbolic-full-name", ref)
	return out
}

var branchRef = regexp.MustCompile(`^refs/(?:remotes/[^/]+|heads)/(.+)$`)

// branchNamedBy is the local branch a ref names: main for origin/main or main.
func branchNamedBy(project, ref string) string {
	if m := branchRef.FindStringSubmatch(symbolicName(project, ref)); m != nil {
		return m[1]
	}
	return ""
}

type base struct{ Ref, MergeTarget string }

// defaultBase is where a new task branches from when nothing more specific
// says, and the local branch it merges into: git cannot check out
// origin/main to merge into it, so that merges into main.
func defaultBase(project string) (*base, error) {
	ref := readWorktreeSettings(project).Base
	if ref == "" {
		return nil, nil
	}
	if strings.HasPrefix(symbolicName(project, ref), "refs/remotes/") {
		fetchBase(project, ref)
	}
	target := branchNamedBy(project, ref)
	if target == "" {
		return nil, fmt.Errorf("This project's default base, %s, isn't a branch in this repository", ref)
	}
	return &base{ref, target}, nil
}

func fetchBase(project, ref string) {
	remote, branch, ok := strings.Cut(strings.TrimPrefix(symbolicName(project, ref), "refs/remotes/"), "/")
	if !ok {
		return
	}
	done := make(chan error, 1)
	go func() {
		_, err := git(project, "fetch", "--quiet", remote, branch)
		done <- err
	}()
	select {
	case err := <-done:
		if err != nil {
			log.Warn("default base fetch failed, using the last fetch", "ref", ref, "error", err.Error())
		}
	case <-timeAfter(baseFetchTimeout):
		log.Warn("default base fetch timed out, using the last fetch", "ref", ref)
	}
}

func freeWorktreePath(baseDir string, n int) string {
	for {
		p := filepath.Join(baseDir, "T-"+strconv.Itoa(n))
		if !exists(p) {
			return p
		}
		n++
	}
}

func snapshotProtectedRefs(project, mergeTarget string) map[string]string {
	out, err := git(project, "for-each-ref", "--format=%(refname) %(objectname)", "refs/heads/"+mergeTarget, "refs/remotes/*/"+mergeTarget)
	refs := map[string]string{}
	if err != nil {
		return refs
	}
	for _, line := range strings.Split(out, "\n") {
		ref, sha, ok := strings.Cut(line, " ")
		own := ref == "refs/heads/"+mergeTarget || (strings.HasPrefix(ref, "refs/remotes/") && strings.HasSuffix(ref, "/"+mergeTarget))
		if ok && sha != "" && own {
			refs[ref] = sha
		}
	}
	return refs
}

// recordProtectedRefs keeps the merge target's refs from a task's first
// worktree, so a merge can tell whether the target moved behind its back.
func recordProtectedRefs(project string, n int, branch, mergeTarget string) {
	if mergeTarget == "" {
		return
	}
	if r := taskByBranch(project, branch); r != nil && r.ProtectedRefs != "" {
		return
	}
	refs, _ := json.Marshal(snapshotProtectedRefs(project, mergeTarget))
	update(project, n, "protected_refs", string(refs))
}

func ensureHead(project string) error {
	if gitOK(project, "rev-parse", "HEAD") {
		return nil
	}
	_, err := git(project, "commit", "--allow-empty", "-m", "Initial commit")
	return err
}

func currentBranch(project string) string {
	out, _ := gitTrim(project, "rev-parse", "--abbrev-ref", "HEAD")
	return out
}

func startTask(project string, n int, branch, baseBranch string) StartResult {
	return coalesce(project, n, func() StartResult {
		result, err := startTaskNow(project, n, branch, baseBranch)
		if err != nil {
			log.Error("startTask failed", "taskNumber", n, "error", err.Error())
			return StartResult{Error: err.Error()}
		}
		return result
	})
}

func startTaskNow(project string, n int, branch, baseBranch string) (StartResult, error) {
	task := GetTask(project, n)
	if task == nil {
		return StartResult{Error: "Task not found"}, nil
	}
	if task.WorktreePath != "" {
		if exists(task.WorktreePath) {
			return StartResult{Success: true, Task: task, WorktreePath: task.WorktreePath}, nil
		}
		log.Warn("persisted worktree missing on disk, re-materializing", "taskNumber", n, "worktreePath", task.WorktreePath)
	}
	baseDir := worktreeBaseDir(project)
	if branch == "" {
		branch = task.SuggestedBranch
	}
	if branch == "" {
		branch = generateBranchName(task.Name, n)
	}
	if err := os.MkdirAll(baseDir, 0o755); err != nil {
		return StartResult{}, err
	}
	head := currentBranch(project)
	if _, err := git(project, "worktree", "prune"); err != nil {
		return StartResult{}, err
	}
	branchExists := gitOK(project, "rev-parse", "--verify", branch)
	if err := ensureHead(project); err != nil {
		return StartResult{}, err
	}
	var b *base
	if !branchExists && baseBranch == "" {
		var err error
		if b, err = defaultBase(project); err != nil {
			return StartResult{}, err
		}
	}
	startPoint, mergeTarget := baseBranch, baseBranch
	if b != nil && startPoint == "" {
		startPoint = b.Ref
	}
	for _, candidate := range []string{task.MergeTarget, baseOf(b), head} {
		if mergeTarget == "" {
			mergeTarget = candidate
		}
	}

	createMu.Lock()
	worktree := freeWorktreePath(baseDir, n)
	args := []string{"worktree", "add", "-b", branch, worktree}
	switch {
	case branchExists:
		args = []string{"worktree", "add", worktree, branch}
	case startPoint != "":
		args = []string{"worktree", "add", "--no-track", "-b", branch, worktree, startPoint}
	}
	_, err := git(project, args...)
	createMu.Unlock()
	if err != nil {
		return StartResult{}, err
	}

	update(project, n, "branch", branch)
	update(project, n, "worktree_path", worktree)
	if mergeTarget != "" {
		update(project, n, "merge_target", mergeTarget)
	}
	recordProtectedRefs(project, n, branch, mergeTarget)
	if copiesIgnored(project) {
		copyIgnoredFiles(project, worktree)
	}
	log.Info("started task", "taskNumber", n, "worktreePath", worktree, "branch", branch)
	return StartResult{Success: true, Task: GetTask(project, n), WorktreePath: worktree}, nil
}

func baseOf(b *base) string {
	if b == nil {
		return ""
	}
	return b.MergeTarget
}

func createTaskWorktree(project, name, prompt, branch string) StartResult {
	result, err := createTaskWorktreeNow(project, name, prompt, branch)
	if err != nil {
		return StartResult{Error: err.Error()}
	}
	return result
}

func createTaskWorktreeNow(project, name, prompt, branch string) (StartResult, error) {
	head := currentBranch(project)
	n, err := nextTaskNumber(project)
	if err != nil {
		return StartResult{}, err
	}
	if err := ensureHead(project); err != nil {
		return StartResult{}, err
	}
	baseDir := worktreeBaseDir(project)
	if err := os.MkdirAll(baseDir, 0o755); err != nil {
		return StartResult{}, err
	}
	createMu.Lock()
	defer createMu.Unlock()
	worktree := freeWorktreePath(baseDir, n)
	n, _ = strconv.Atoi(strings.TrimPrefix(filepath.Base(worktree), "T-"))
	if branch == "" {
		branch = generateBranchName(name, n)
	}
	if _, err := git(project, "worktree", "prune"); err != nil {
		return StartResult{}, err
	}
	branchExists := gitOK(project, "rev-parse", "--verify", branch)
	var b *base
	if !branchExists {
		if b, err = defaultBase(project); err != nil {
			return StartResult{}, err
		}
	}
	mergeTarget := head
	args := []string{"worktree", "add", "-b", branch, worktree}
	switch {
	case branchExists:
		args = []string{"worktree", "add", worktree, branch}
	case b != nil:
		mergeTarget = b.MergeTarget
		args = []string{"worktree", "add", "--no-track", "-b", branch, worktree, b.Ref}
	}
	if _, err := git(project, args...); err != nil {
		return StartResult{}, err
	}
	task, err := createTask(project, n, orUntitled(name), newTask{Branch: branch, MergeTarget: mergeTarget, Prompt: prompt, WorktreePath: worktree})
	if err != nil {
		return StartResult{}, err
	}
	recordProtectedRefs(project, n, branch, mergeTarget)
	if copiesIgnored(project) {
		copyIgnoredFiles(project, worktree)
	}
	return StartResult{Success: true, Task: task, WorktreePath: worktree}, nil
}

type porcelainEntry struct{ Path, Branch string }

func allWorktrees(project string) ([]porcelainEntry, error) {
	out, err := git(project, "worktree", "list", "--porcelain")
	if err != nil {
		return nil, err
	}
	var entries []porcelainEntry
	for _, block := range strings.Split(out, "\n\n") {
		var e porcelainEntry
		for _, line := range strings.Split(block, "\n") {
			if p, ok := strings.CutPrefix(line, "worktree "); ok {
				e.Path = p
			}
			if b, ok := strings.CutPrefix(line, "branch refs/heads/"); ok {
				e.Branch = b
			}
		}
		if e.Path != "" && e.Branch != "" {
			entries = append(entries, e)
		}
	}
	return entries, nil
}

// listWorktrees are the project's worktrees under Ouijit's own directory.
func listWorktrees(project string) []worktreeInfo {
	entries, err := allWorktrees(project)
	out := []worktreeInfo{}
	if err != nil {
		return out
	}
	baseDir := worktreeBaseDir(project)
	for _, e := range entries {
		if strings.HasPrefix(e.Path, baseDir) {
			out = append(out, worktreeInfo{Path: e.Path, Branch: e.Branch})
		}
	}
	return out
}

type checkResult struct {
	Status       string `json:"status"`
	WorktreePath string `json:"worktreePath,omitempty"`
	BranchExists *bool  `json:"branchExists,omitempty"`
}

func checkTaskWorktree(project string, n int) checkResult {
	no := false
	task := GetTask(project, n)
	if task == nil || task.WorktreePath == "" {
		return checkResult{Status: "missing", BranchExists: &no}
	}
	if exists(task.WorktreePath) {
		return checkResult{Status: "present", WorktreePath: task.WorktreePath}
	}
	has := task.Branch != "" && gitOK(project, "rev-parse", "--verify", "refs/heads/"+task.Branch)
	return checkResult{Status: "missing", BranchExists: &has}
}

func recoverTaskWorktree(project string, n int) StartResult {
	return coalesce(project, n, func() StartResult {
		result, err := recoverNow(project, n)
		if err != nil {
			log.Error("recover failed", "taskNumber", n, "error", err.Error())
			return StartResult{Error: err.Error()}
		}
		return result
	})
}

func recoverNow(project string, n int) (StartResult, error) {
	task := GetTask(project, n)
	if task == nil {
		return StartResult{Error: "Task not found"}, nil
	}
	if task.Branch == "" {
		return StartResult{Error: "Task has no branch"}, nil
	}
	if _, err := git(project, "worktree", "prune"); err != nil {
		return StartResult{}, err
	}
	if !gitOK(project, "rev-parse", "--verify", "refs/heads/"+task.Branch) {
		return StartResult{Error: "Branch not found"}, nil
	}
	entries, err := allWorktrees(project)
	if err != nil {
		return StartResult{}, err
	}
	for _, e := range entries {
		if e.Branch == task.Branch {
			update(project, n, "worktree_path", e.Path)
			return StartResult{Success: true, Task: GetTask(project, n), WorktreePath: e.Path}, nil
		}
	}
	baseDir := worktreeBaseDir(project)
	if err := os.MkdirAll(baseDir, 0o755); err != nil {
		return StartResult{}, err
	}
	createMu.Lock()
	worktree := freeWorktreePath(baseDir, n)
	_, err = git(project, "worktree", "add", worktree, task.Branch)
	createMu.Unlock()
	if err != nil {
		return StartResult{}, err
	}
	update(project, n, "worktree_path", worktree)
	recordProtectedRefs(project, n, task.Branch, task.MergeTarget)
	if copiesIgnored(project) {
		copyIgnoredFiles(project, worktree)
	}
	return StartResult{Success: true, Task: GetTask(project, n), WorktreePath: worktree}, nil
}

// DefaultDiffBase is what a terminal's diff compares against until the reader
// picks: the project's default base when it names the branch the work merges
// into, else the merge target, else "" for the main branch to fill in.
func DefaultDiffBase(project, mergeTarget string) string {
	b := readWorktreeSettings(project).Base
	if b != "" && (mergeTarget == "" || branchNamedBy(project, b) == mergeTarget) {
		return b
	}
	return mergeTarget
}

func WorktreeOf(project, branch string) (string, bool) {
	for _, w := range listWorktrees(project) {
		if w.Branch == branch {
			return w.Path, true
		}
	}
	return "", false
}
