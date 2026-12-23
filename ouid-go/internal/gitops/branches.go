package gitops

import (
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"

	"golang.org/x/text/collate"
	"golang.org/x/text/language"
)

type branchInfo struct {
	Name   string `json:"name"`
	IsMain bool   `json:"isMain"`
}

func listBranches(project string) []branchInfo {
	branches := []branchInfo{}
	main := MainBranch(project)
	out, err := gitTrim(project, "for-each-ref", "--sort=-committerdate", "--format=%(refname:short)", "refs/heads/")
	if err != nil {
		return branches
	}
	for _, name := range strings.Split(out, "\n") {
		if name = strings.TrimSpace(name); name != "" {
			branches = append(branches, branchInfo{Name: name, IsMain: name == main})
		}
	}
	return branches
}

type diffBaseRef struct {
	Ref    string  `json:"ref"`
	Branch string  `json:"branch"`
	Remote *string `json:"remote"`
}

type diffBases struct {
	Refs          []diffBaseRef `json:"refs"`
	Upstream      *string       `json:"upstream"`
	DefaultRemote *string       `json:"defaultRemote"`
	LastFetch     *float64      `json:"lastFetch"`
}

func listDiffBases(project string) diffBases {
	var local, remote []diffBaseRef
	var upstream *string
	var lastFetch *float64
	var wg sync.WaitGroup
	wg.Add(4)
	go func() { defer wg.Done(); local = refNames(project, "refs/heads/", false) }()
	go func() { defer wg.Done(); remote = refNames(project, "refs/remotes/", true) }()
	go func() {
		defer wg.Done()
		if out, err := gitTrim(project, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"); err == nil && out != "" {
			upstream = &out
		}
	}()
	go func() { defer wg.Done(); lastFetch = lastFetchTime(project) }()
	wg.Wait()

	refs := append([]diffBaseRef{}, local...)
	remotes := map[string]bool{}
	var firstRemote *string
	for _, r := range remote {
		if firstRemote == nil {
			firstRemote = r.Remote
		}
		remotes[*r.Remote] = true
		if !strings.HasSuffix(r.Ref, "/HEAD") {
			refs = append(refs, r)
		}
	}
	order := collate.New(language.Und)
	sort.SliceStable(refs, func(i, j int) bool {
		if c := order.CompareString(refs[i].Branch, refs[j].Branch); c != 0 {
			return c < 0
		}
		return order.CompareString(refs[i].Ref, refs[j].Ref) < 0
	})

	bases := diffBases{Refs: refs, Upstream: upstream, LastFetch: lastFetch}
	switch {
	case upstream != nil:
		name, _, _ := strings.Cut(*upstream, "/")
		bases.DefaultRemote = &name
	case remotes["origin"]:
		origin := "origin"
		bases.DefaultRemote = &origin
	default:
		bases.DefaultRemote = firstRemote
	}
	return bases
}

func refNames(project, prefix string, remote bool) []diffBaseRef {
	out, err := gitTrim(project, "for-each-ref", "--format=%(refname:lstrip=2)", prefix)
	refs := []diffBaseRef{}
	if err != nil {
		return refs
	}
	for _, ref := range strings.Split(out, "\n") {
		if ref == "" {
			continue
		}
		r := diffBaseRef{Ref: ref, Branch: ref}
		if remote {
			name, branch, _ := strings.Cut(ref, "/")
			r.Branch, r.Remote = branch, &name
		}
		refs = append(refs, r)
	}
	return refs
}

// lastFetchTime is FETCH_HEAD's mtime: git rewrites it on every fetch and
// keeps no other record. Read through --git-path, since a worktree's
// FETCH_HEAD lives in the common directory.
func lastFetchTime(project string) *float64 {
	fetchHead, err := gitTrim(project, "rev-parse", "--git-path", "FETCH_HEAD")
	if err != nil {
		return nil
	}
	if !filepath.IsAbs(fetchHead) {
		fetchHead = filepath.Join(project, fetchHead)
	}
	info, err := os.Stat(fetchHead)
	if err != nil {
		return nil
	}
	ms := float64(info.ModTime().UnixNano()) / 1e6
	return &ms
}

type outcome struct {
	Success       bool     `json:"success"`
	Error         string   `json:"error,omitempty"`
	MergedBranch  string   `json:"mergedBranch,omitempty"`
	ConflictFiles []string `json:"conflictFiles,omitempty"`
}

func failed(msg string) outcome { return outcome{Error: msg} }

// mergeFailed reads what conflicted before the merge is undone: git prints its
// CONFLICT lines to stdout, which the error carries none of.
func mergeFailed(project string) outcome {
	out, _ := Git(project, "diff", "--name-only", "--diff-filter=U")
	if files := strings.Fields(out); len(files) > 0 {
		return outcome{Error: "Merge conflicts. Resolve manually.", ConflictFiles: files}
	}
	return failed("Merge failed")
}

// fetchDiffBase updates one remote-tracking ref. The refspec is spelled out
// because `git fetch origin main` only opportunistically moves the tracking
// ref this is meant to move.
func fetchDiffBase(project, ref string) outcome {
	remote, branch, ok := strings.Cut(ref, "/")
	if !ok || remote == "" {
		return failed(ref + " is not a remote-tracking branch")
	}
	_, err := Git(project, "fetch", "--no-tags", "--force", remote, "+refs/heads/"+branch+":refs/remotes/"+remote+"/"+branch)
	if err != nil {
		return failed(err.Error())
	}
	return outcome{Success: true}
}

const overwrittenChanges = "Uncommitted changes would be overwritten. Commit or stash first."

func checkoutBranch(project, branch string) outcome {
	_, err := Git(project, "checkout", branch)
	switch {
	case err == nil:
		return outcome{Success: true}
	case strings.Contains(err.Error(), "Your local changes"):
		return failed(overwrittenChanges)
	case strings.Contains(err.Error(), "did not match any"):
		return failed("Branch '" + branch + "' not found")
	}
	return failed("Checkout failed")
}

func createBranch(project, branch string) outcome {
	_, err := Git(project, "checkout", "-b", branch)
	switch {
	case err == nil:
		return outcome{Success: true}
	case strings.Contains(err.Error(), "already exists"):
		return failed("Branch '" + branch + "' already exists")
	case strings.Contains(err.Error(), "Your local changes"):
		return failed(overwrittenChanges)
	case strings.Contains(err.Error(), "is not a valid branch name"):
		return failed("Invalid branch name")
	}
	return failed("Failed to create branch")
}

func mergeIntoMain(project string) outcome {
	current, err := gitTrim(project, "rev-parse", "--abbrev-ref", "HEAD")
	if err != nil {
		return failed("Not a git repository")
	}
	main := MainBranch(project)
	if current == main {
		return failed("Already on main branch")
	}
	status, err := Git(project, "status", "--porcelain")
	if err != nil {
		return failed("Failed to check git status")
	}
	if status != "" {
		return failed("Uncommitted changes. Commit or stash first.")
	}
	if _, err := Git(project, "checkout", main); err != nil {
		if strings.Contains(err.Error(), "Your local changes") {
			return failed("Uncommitted changes would be overwritten")
		}
		return failed("Failed to checkout " + main)
	}
	if _, err := Git(project, "merge", current); err != nil {
		result := mergeFailed(project)
		Git(project, "merge", "--abort")
		Git(project, "checkout", current)
		return result
	}
	return outcome{Success: true, MergedBranch: current}
}
