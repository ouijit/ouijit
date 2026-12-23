package github

import (
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/board"
	"github.com/ouijit/ouijit/ouid-go/internal/core"
	"github.com/ouijit/ouijit/ouid-go/internal/store"
)

const (
	taskPrsEvery    = time.Minute
	stackRounds     = 6
	lookupsPerQuery = 20
)

// TaskRef is what a task gives to finding its pull request.
type TaskRef struct {
	PR     *int
	Branch string
}

// PullRequestOf is the pull request a task stands for: the one it is linked
// to, else the open one from its branch, else the last merged.
func PullRequestOf(task TaskRef, prs []PullRequestSummary) *PullRequestSummary {
	if prs == nil {
		return nil
	}
	if task.PR != nil {
		for i := range prs {
			if prs[i].Number == *task.PR {
				return &prs[i]
			}
		}
		return nil
	}
	if task.Branch == "" {
		return nil
	}
	var open, merged []*PullRequestSummary
	for i := range prs {
		if prs[i].HeadRefName != task.Branch {
			continue
		}
		switch prs[i].State {
		case "open":
			open = append(open, &prs[i])
		case "merged":
			merged = append(merged, &prs[i])
		}
	}
	sort.SliceStable(merged, func(a, b int) bool { return merged[a].UpdatedAt > merged[b].UpdatedAt })
	for _, group := range [][]*PullRequestSummary{open, merged} {
		for _, pr := range group {
			if !pr.FromFork {
				return pr
			}
		}
		if len(group) > 0 {
			return group[0]
		}
	}
	return nil
}

func stackable(pr PullRequestSummary) bool { return pr.State == "open" && !pr.FromFork }

// ChainOf is the stack start belongs to, nearest first: the open pull requests
// built on its head branch, and the one whose head is its base, followed both
// ways. Never through trunk, which every other pull request is built on.
func ChainOf(start PullRequestSummary, prs []PullRequestSummary, trunk string) []PullRequestSummary {
	chain := []PullRequestSummary{start}
	seen := map[int]bool{start.Number: true}
	for i := 0; i < len(chain); i++ {
		at := chain[i]
		for _, pr := range prs {
			if seen[pr.Number] || !stackable(pr) {
				continue
			}
			builtOn := pr.BaseRefName == at.HeadRefName && at.HeadRefName != trunk
			under := pr.HeadRefName == at.BaseRefName && at.BaseRefName != trunk
			if builtOn || under {
				seen[pr.Number] = true
				chain = append(chain, pr)
			}
		}
	}
	return chain
}

type lookups struct {
	numbers []int
	heads   []string
	bases   []string
}

func fetchPullRequestsByNumberOrBranch(id *Identity, l lookups) ([]PullRequestSummary, string, error) {
	mergeQueue, err := hasMergeQueue(id)
	if err != nil {
		return nil, "", err
	}
	vars := map[string]any{"owner": id.Owner, "repo": id.Repo}
	for i, n := range l.numbers {
		vars[fmt.Sprintf("n%d", i)] = n
	}
	for i, h := range l.heads {
		vars[fmt.Sprintf("h%d", i)] = h
	}
	for i, b := range l.bases {
		vars[fmt.Sprintf("b%d", i)] = b
	}
	var data struct {
		Viewer     rawActor                   `json:"viewer"`
		Repository map[string]json.RawMessage `json:"repository"`
	}
	query := pullRequestsByNumberOrBranchQuery(mergeQueue, len(l.numbers), len(l.heads), len(l.bases))
	if err := ghGraphql(query, vars, id, &data); err != nil {
		return nil, "", err
	}
	if data.Repository == nil {
		return nil, "", repoMissing(id)
	}
	trunk := ""
	found := map[int]*rawSummary{}
	for alias, raw := range data.Repository {
		if alias == "defaultBranchRef" {
			var ref *struct{ Name string }
			if json.Unmarshal(raw, &ref) == nil && ref != nil {
				trunk = ref.Name
			}
			continue
		}
		nodes := []json.RawMessage{raw}
		if !strings.HasPrefix(alias, "n") {
			var list *struct{ Nodes []json.RawMessage }
			_ = json.Unmarshal(raw, &list)
			nodes = nil
			if list != nil {
				nodes = list.Nodes
			}
		}
		for _, node := range nodes {
			var probe *struct{ Number *int }
			if json.Unmarshal(node, &probe) != nil || probe == nil || probe.Number == nil {
				continue
			}
			var summary rawSummary
			if json.Unmarshal(node, &summary) == nil {
				found[summary.Number] = &summary
			}
		}
	}
	prs := make([]PullRequestSummary, 0, len(found))
	for _, raw := range found {
		prs = append(prs, mapSummary(raw, login(&data.Viewer), map[int]bool{}))
	}
	return prs, trunk, nil
}

// taskPullRequests finds these tasks' pull requests and the stacks they sit
// in. Each task asks for the pull request from its branch, or by its linked
// number, and those built on its branch; then each round asks for whatever a
// known one is built on, down to the default branch.
func taskPullRequests(project string, tasks []TaskRef) ([]PullRequestSummary, string, error) {
	id, err := requireIdentity(project)
	if err != nil {
		return nil, "", err
	}
	var known []PullRequestSummary
	at := map[int]int{}
	askedNumbers, askedHeads, askedBases := map[int]bool{}, map[string]bool{}, map[string]bool{}
	trunk := ""
	for round := 0; round < stackRounds; round++ {
		var ask []lookups
		number := func(n int) {
			if _, have := at[n]; !have && !askedNumbers[n] {
				askedNumbers[n] = true
				ask = append(ask, lookups{numbers: []int{n}})
			}
		}
		head := func(h string) {
			if h != trunk && !askedHeads[h] {
				askedHeads[h] = true
				ask = append(ask, lookups{heads: []string{h}})
			}
		}
		base := func(b string) {
			if b != trunk && !askedBases[b] {
				askedBases[b] = true
				ask = append(ask, lookups{bases: []string{b}})
			}
		}
		for _, task := range tasks {
			own := PullRequestOf(task, known)
			if own == nil {
				if task.PR != nil {
					number(*task.PR)
				} else if task.Branch != "" {
					head(task.Branch)
				}
				if task.Branch != "" {
					base(task.Branch)
				}
				continue
			}
			for _, pr := range ChainOf(*own, known, trunk) {
				if !stackable(pr) {
					continue
				}
				base(pr.HeadRefName)
				if openWithHead(known, pr.BaseRefName) {
					continue
				}
				head(pr.BaseRefName)
				base(pr.BaseRefName)
			}
		}
		if len(ask) == 0 {
			break
		}
		var batches []lookups
		for i := 0; i < len(ask); i += lookupsPerQuery {
			var batch lookups
			for _, a := range ask[i:min(i+lookupsPerQuery, len(ask))] {
				batch.numbers = append(batch.numbers, a.numbers...)
				batch.heads = append(batch.heads, a.heads...)
				batch.bases = append(batch.bases, a.bases...)
			}
			batches = append(batches, batch)
		}
		type answer struct {
			prs   []PullRequestSummary
			trunk string
			err   error
		}
		answers := make([]answer, len(batches))
		var wg sync.WaitGroup
		for i, batch := range batches {
			wg.Add(1)
			go func() {
				defer wg.Done()
				prs, t, err := fetchPullRequestsByNumberOrBranch(id, batch)
				answers[i] = answer{prs, t, err}
			}()
		}
		wg.Wait()
		for _, a := range answers {
			if a.err != nil {
				return nil, "", a.err
			}
			if trunk == "" {
				trunk = a.trunk
			}
			for _, pr := range a.prs {
				if i, have := at[pr.Number]; have {
					known[i] = pr
				} else {
					at[pr.Number] = len(known)
					known = append(known, pr)
				}
			}
		}
	}
	if known == nil {
		known = []PullRequestSummary{}
	}
	return known, trunk, nil
}

func openWithHead(prs []PullRequestSummary, head string) bool {
	for _, pr := range prs {
		if pr.State == "open" && pr.HeadRefName == head {
			return true
		}
	}
	return false
}

var troubleCauses = map[string]string{
	"gh-missing":         "the GitHub CLI isn't installed",
	"gh-too-old":         "the GitHub CLI is too old",
	"gh-unauthenticated": "the GitHub CLI isn't signed in",
	"unauthorized":       "the GitHub CLI isn't signed in",
	"rate-limited":       "GitHub's rate limit is reached",
	"network":            "GitHub can't be reached",
	"forbidden":          "the GitHub token isn't allowed to read them",
}

func causeOf(err error) string {
	var ge *Error
	if errors.As(err, &ge) {
		if cause, ok := troubleCauses[ge.Kind]; ok {
			return cause
		}
	}
	first, _, _ := strings.Cut(err.Error(), "\n")
	return first
}

type taskRead struct {
	prs   []PullRequestSummary
	trunk string
}

// The last read is kept with nothing watching, so a panel reopened, or an app
// restarted around ouid, draws at once.
var taskReads = struct {
	sync.Mutex
	reads    map[string]taskRead
	troubles map[string]string
	heard    map[int]func()
	next     int
}{reads: map[string]taskRead{}, troubles: map[string]string{}, heard: map[int]func(){}}

var readTaskPrsNow = make(chan struct{}, 1)

// pushedBranches are the branches some remote has, without the remote's name:
// a branch never pushed cannot have a pull request.
func pushedBranches(project string) (map[string]bool, error) {
	out, err := git(project, "for-each-ref", "--format=%(refname:lstrip=3)", "refs/remotes")
	if err != nil {
		return nil, err
	}
	pushed := map[string]bool{}
	for _, line := range strings.Split(out, "\n") {
		if line = strings.TrimSpace(line); line != "" {
			pushed[line] = true
		}
	}
	return pushed, nil
}

func setTrouble(project, cause string) {
	taskReads.Lock()
	defer taskReads.Unlock()
	if cause == "" {
		delete(taskReads.troubles, project)
	} else {
		taskReads.troubles[project] = cause
	}
}

func refreshTaskPrs(project string, tasks []TaskRef) {
	if a := GetAvailability(project, false); !a.Available {
		taskReads.Lock()
		delete(taskReads.reads, project)
		taskReads.Unlock()
		setTrouble(project, troubleCauses[a.Reason])
		return
	}
	read, err := readTaskPrs(project, tasks)
	if err != nil {
		slog.Info("pull requests not read", "projectPath", project, "error", err)
		setTrouble(project, causeOf(err))
		return
	}
	taskReads.Lock()
	taskReads.reads[project] = read
	taskReads.Unlock()
	setTrouble(project, "")
}

func readTaskPrs(project string, tasks []TaskRef) (taskRead, error) {
	pushed, err := pushedBranches(project)
	if err != nil {
		return taskRead{}, err
	}
	var asking []TaskRef
	for _, t := range tasks {
		if t.PR != nil || (t.Branch != "" && pushed[t.Branch]) {
			asking = append(asking, t)
		}
	}
	if len(asking) == 0 {
		taskReads.Lock()
		defer taskReads.Unlock()
		return taskRead{prs: []PullRequestSummary{}, trunk: taskReads.reads[project].trunk}, nil
	}
	prs, trunk, err := taskPullRequests(project, asking)
	return taskRead{prs, trunk}, err
}

func localProjects() []string {
	rows, err := store.DB().Query(`SELECT path FROM projects`)
	if err != nil {
		return nil
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var p string
		if rows.Scan(&p) == nil && !strings.HasPrefix(p, "ssh://") {
			out = append(out, p)
		}
	}
	return out
}

func refreshAllTaskPrs() {
	inFlight := map[string][]TaskRef{}
	for _, project := range localProjects() {
		var refs []TaskRef
		for _, t := range board.ProjectTasks(project) {
			if (t.Status == "in_progress" || t.Status == "in_review") && (t.GithubPrNumber != nil || t.Branch != "") {
				refs = append(refs, TaskRef{PR: t.GithubPrNumber, Branch: t.Branch})
			}
		}
		if len(refs) > 0 {
			inFlight[project] = refs
		}
	}
	taskReads.Lock()
	for known := range taskReads.reads {
		if _, ok := inFlight[known]; !ok {
			delete(taskReads.reads, known)
		}
	}
	for known := range taskReads.troubles {
		if _, ok := inFlight[known]; !ok {
			delete(taskReads.troubles, known)
		}
	}
	taskReads.Unlock()
	var wg sync.WaitGroup
	for project, refs := range inFlight {
		wg.Add(1)
		go func() {
			defer wg.Done()
			refreshTaskPrs(project, refs)
		}()
	}
	wg.Wait()
	taskReads.Lock()
	heard := make([]func(), 0, len(taskReads.heard))
	for _, h := range taskReads.heard {
		heard = append(heard, h)
	}
	taskReads.Unlock()
	for _, h := range heard {
		h()
	}
}

func readTaskPullRequests() {
	for {
		refreshAllTaskPrs()
		select {
		case <-time.After(taskPrsEvery):
		case <-readTaskPrsNow:
		}
	}
}

// WatchTaskPullRequests calls heard after each read of the pull requests of
// every local project's tasks in progress or in review, which runs once a
// minute from startup. A read that failed is tried again at once, rather than
// leaving its cause up for the rest of the minute.
func WatchTaskPullRequests(heard func()) (stop func()) {
	taskReads.Lock()
	id := taskReads.next
	taskReads.next++
	taskReads.heard[id] = heard
	retry := len(taskReads.troubles) > 0
	taskReads.Unlock()
	if retry {
		select {
		case readTaskPrsNow <- struct{}{}:
		default:
		}
	}
	return func() {
		taskReads.Lock()
		delete(taskReads.heard, id)
		taskReads.Unlock()
	}
}

// TaskPullRequestsOf is a project's task pull requests and default branch as
// last read; nil before any read.
func TaskPullRequestsOf(project string) ([]PullRequestSummary, string) {
	taskReads.Lock()
	defer taskReads.Unlock()
	read, ok := taskReads.reads[project]
	if !ok {
		return nil, ""
	}
	return read.prs, read.trunk
}

// PullRequestTrouble says why pull requests could not be read on the last
// read, or "" when every project's were.
func PullRequestTrouble() string {
	taskReads.Lock()
	defer taskReads.Unlock()
	for _, cause := range taskReads.troubles {
		return "Pull requests can't be read: " + cause
	}
	return ""
}

func init() {
	core.AfterTerminals(func() { go readTaskPullRequests() })
}
