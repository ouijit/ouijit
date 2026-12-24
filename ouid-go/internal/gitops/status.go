package gitops

import (
	"bytes"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/gitdiff"
)

type gitStatus struct {
	Branch  string `json:"branch"`
	IsDirty bool   `json:"isDirty"`
}

func getGitStatus(project string) *gitStatus {
	branch, err := gitTrim(project, "rev-parse", "--abbrev-ref", "HEAD")
	if err != nil {
		return nil
	}
	status, err := Git(project, "status", "--porcelain")
	return &gitStatus{Branch: branch, IsDirty: err == nil && status != ""}
}

var mainBranches sync.Map

// MainBranch is main or master, cached because the status poll asks on every
// refresh and a main branch does not change during a session.
func MainBranch(project string) string {
	if cached, ok := mainBranches.Load(project); ok {
		return cached.(string)
	}
	out, err := Git(project, "branch", "--list", "main", "master")
	if err != nil {
		return "main"
	}
	main := "main"
	var names []string
	for _, line := range strings.Split(out, "\n") {
		if name := strings.TrimSpace(strings.TrimLeft(line, "* ")); name != "" {
			names = append(names, name)
		}
	}
	if !contains(names, "main") && contains(names, "master") {
		main = "master"
	}
	mainBranches.Store(project, main)
	return main
}

func contains(list []string, s string) bool {
	for _, v := range list {
		if v == s {
			return true
		}
	}
	return false
}

type fileStatus struct {
	Branch             string                `json:"branch"`
	MainBranch         string                `json:"mainBranch"`
	Base               string                `json:"base"`
	DefaultBase        string                `json:"defaultBase"`
	CommitsAheadOfMain int                   `json:"commitsAheadOfMain"`
	ChangedFiles       []gitdiff.ChangedFile `json:"changedFiles"`
	UntrackedFiles     []gitdiff.ChangedFile `json:"untrackedFiles"`
}

const statusRunsAtOnce = 4

var (
	statusSlots   = make(chan struct{}, statusRunsAtOnce)
	waitingMu     sync.Mutex
	waitingStatus = map[string]*statusRun{}
)

type statusRun struct {
	done   chan struct{}
	result *fileStatus
}

// gitFileStatus is everything that differs between diffBase and the working
// tree. A request joins a run still waiting for a slot, never one that has
// started: a run already reading the worktree may miss the edit the request
// was made for.
func gitFileStatus(dir, diffBase, defaultBase string) *fileStatus {
	abs, _ := filepath.Abs(dir)
	key := abs + "\x00" + diffBase + "\x00" + defaultBase
	waitingMu.Lock()
	if run, ok := waitingStatus[key]; ok {
		waitingMu.Unlock()
		<-run.done
		return run.result
	}
	run := &statusRun{done: make(chan struct{})}
	waitingStatus[key] = run
	waitingMu.Unlock()

	statusSlots <- struct{}{}
	waitingMu.Lock()
	delete(waitingStatus, key)
	waitingMu.Unlock()
	run.result = readFileStatus(dir, diffBase, defaultBase)
	<-statusSlots
	close(run.done)
	return run.result
}

// readFileStatus compares with --merge-base: the base moves on while a branch
// is worked on, and commits others landed there would otherwise show up
// inverted as changes of yours.
func readFileStatus(dir, diffBase, defaultBase string) *fileStatus {
	main := MainBranch(dir)
	fallback := defaultBase
	if fallback == "" {
		fallback = main
	}
	base := diffBase
	if base == "" {
		base = fallback
	}

	var wg sync.WaitGroup
	var branch, untracked, ahead string
	var branchErr, untrackedErr, aheadErr error
	var changed []gitdiff.ChangedFile
	wg.Add(4)
	go func() { defer wg.Done(); branch, branchErr = gitTrim(dir, "rev-parse", "--abbrev-ref", "HEAD") }()
	go func() {
		defer wg.Done()
		if out, err := gitTrim(dir, "diff", "--raw", "--numstat", "-z", "--merge-base", base); err == nil {
			changed = gitdiff.ParseRawNumstat(out)
		}
	}()
	go func() {
		defer wg.Done()
		untracked, untrackedErr = gitTrim(dir, "ls-files", "-z", "--others", "--exclude-standard")
	}()
	go func() { defer wg.Done(); ahead, aheadErr = gitTrim(dir, "rev-list", "--count", base+"..HEAD") }()
	wg.Wait()
	if branchErr != nil {
		return nil
	}
	if changed == nil {
		changed = []gitdiff.ChangedFile{}
	}
	var untrackedPaths []string
	if untrackedErr == nil {
		for _, p := range strings.Split(untracked, "\x00") {
			if p != "" {
				untrackedPaths = append(untrackedPaths, p)
			}
		}
	}
	commitsAhead := 0
	if aheadErr == nil {
		commitsAhead, _ = strconv.Atoi(ahead)
	}
	return &fileStatus{
		Branch:             branch,
		MainBranch:         main,
		Base:               base,
		DefaultBase:        fallback,
		CommitsAheadOfMain: commitsAhead,
		ChangedFiles:       changed,
		UntrackedFiles:     countUntracked(dir, untrackedPaths),
	}
}

const untrackedCountLimit = 2 * 1024 * 1024

// countUntracked lists untracked paths with the lines each would add, counted
// here rather than by a git process per file on a poll that runs every few
// seconds. Binary files and files past the limit report no lines.
func countUntracked(dir string, paths []string) []gitdiff.ChangedFile {
	files := make([]gitdiff.ChangedFile, len(paths))
	var wg sync.WaitGroup
	sem := make(chan struct{}, 16)
	for i, p := range paths {
		files[i] = gitdiff.ChangedFile{Path: p, Status: "?"}
		wg.Add(1)
		go func(f *gitdiff.ChangedFile) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			f.Additions = countLines(filepath.Join(dir, f.Path))
		}(&files[i])
	}
	wg.Wait()
	return files
}

func countLines(file string) int {
	info, err := os.Stat(file)
	if err != nil || !info.Mode().IsRegular() || info.Size() > untrackedCountLimit {
		return 0
	}
	contents, err := os.ReadFile(file)
	if err != nil || bytes.IndexByte(contents[:min(len(contents), 8000)], 0) >= 0 {
		return 0
	}
	lines := bytes.Count(contents, []byte{'\n'})
	if len(contents) > 0 && contents[len(contents)-1] != '\n' {
		lines++
	}
	return lines
}

type uncommittedChanges struct {
	FilesChanged int `json:"filesChanged"`
	Insertions   int `json:"insertions"`
	Deletions    int `json:"deletions"`
}

type extendedStatus struct {
	Branch      string              `json:"branch"`
	Ahead       int                 `json:"ahead"`
	Behind      int                 `json:"behind"`
	Uncommitted *uncommittedChanges `json:"uncommitted"`
}

type recentBranch struct {
	Name          string `json:"name"`
	CommitsAhead  int    `json:"commitsAhead"`
	LastCommitAge string `json:"lastCommitAge"`
}

type dropdownInfo struct {
	Current        extendedStatus `json:"current"`
	RecentBranches []recentBranch `json:"recentBranches"`
	MainBranch     string         `json:"mainBranch"`
}

func gitDropdownInfo(project string) *dropdownInfo {
	branch, err := gitTrim(project, "rev-parse", "--abbrev-ref", "HEAD")
	if err != nil {
		return nil
	}
	main := MainBranch(project)
	current := extendedStatus{Branch: branch, Uncommitted: uncommitted(project)}
	if counts, err := gitTrim(project, "rev-list", "--left-right", "--count", "HEAD...@{upstream}"); err == nil {
		ahead, behind, _ := strings.Cut(counts, "\t")
		current.Ahead, _ = strconv.Atoi(ahead)
		current.Behind, _ = strconv.Atoi(behind)
	}
	return &dropdownInfo{Current: current, RecentBranches: recentBranches(project, branch, main, 5), MainBranch: main}
}

var (
	filesChanged = regexp.MustCompile(`(\d+) files? changed`)
	insertions   = regexp.MustCompile(`(\d+) insertions?\(\+\)`)
	deletions    = regexp.MustCompile(`(\d+) deletions?\(-\)`)
)

func uncommitted(project string) *uncommittedChanges {
	out, err := gitTrim(project, "diff", "--shortstat", "HEAD")
	if err != nil || out == "" {
		return nil
	}
	n := func(re *regexp.Regexp) int {
		if m := re.FindStringSubmatch(out); m != nil {
			v, _ := strconv.Atoi(m[1])
			return v
		}
		return 0
	}
	c := uncommittedChanges{n(filesChanged), n(insertions), n(deletions)}
	if c == (uncommittedChanges{}) {
		return nil
	}
	return &c
}

func recentBranches(project, current, main string, limit int) []recentBranch {
	branches := []recentBranch{}
	count := "--count=" + strconv.Itoa(limit+2)
	out, err := gitTrim(project, "for-each-ref", "--sort=-committerdate",
		"--format=%(refname:short)|%(committerdate:unix)|%(ahead-behind:"+main+")", "refs/heads/", count)
	withCounts := err == nil
	if !withCounts {
		if out, err = gitTrim(project, "for-each-ref", "--sort=-committerdate",
			"--format=%(refname:short)|%(committerdate:unix)", "refs/heads/", count); err != nil {
			return branches
		}
	}
	if out == "" {
		return branches
	}
	now := time.Now().Unix()
	for _, line := range strings.Split(out, "\n") {
		parts := strings.Split(line, "|")
		name := parts[0]
		if name == "" || name == current || name == main {
			continue
		}
		if len(branches) >= limit {
			break
		}
		var at int64
		if len(parts) > 1 {
			at, _ = strconv.ParseInt(parts[1], 10, 64)
		}
		ahead := 0
		switch {
		case withCounts && len(parts) > 2:
			a, _, _ := strings.Cut(parts[2], "\t")
			a, _, _ = strings.Cut(a, " ")
			ahead, _ = strconv.Atoi(a)
		case !withCounts:
			if c, err := gitTrim(project, "rev-list", "--count", main+".."+name); err == nil {
				ahead, _ = strconv.Atoi(c)
			}
		}
		branches = append(branches, recentBranch{Name: name, CommitsAhead: ahead, LastCommitAge: formatAge(now - at)})
	}
	return branches
}

func formatAge(seconds int64) string {
	minutes := seconds / 60
	hours := minutes / 60
	days := hours / 24
	switch {
	case days/30 > 0:
		return strconv.FormatInt(days/30, 10) + "mo"
	case days/7 > 0:
		return strconv.FormatInt(days/7, 10) + "w"
	case days > 0:
		return strconv.FormatInt(days, 10) + "d"
	case hours > 0:
		return strconv.FormatInt(hours, 10) + "h"
	case minutes > 0:
		return strconv.FormatInt(minutes, 10) + "m"
	}
	return "now"
}

// FilesInDiff is every file the diff against base contains, untracked last.
func FilesInDiff(dir, base string) []gitdiff.ChangedFile {
	status := gitFileStatus(dir, base, "")
	if status == nil {
		return []gitdiff.ChangedFile{}
	}
	return append(append([]gitdiff.ChangedFile{}, status.ChangedFiles...), status.UntrackedFiles...)
}
