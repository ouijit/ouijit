package github

import (
	"database/sql"
	"fmt"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/api"
	"github.com/ouijit/ouijit/ouid-go/internal/health"
	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
	"github.com/ouijit/ouijit/ouid-go/internal/store"
)

type linkResult struct {
	Success bool   `json:"success"`
	Error   string `json:"error,omitempty"`
}

type taskLink struct {
	number    int
	status    string
	branch    string
	pr, issue *int
}

func liveTasks(project string) ([]taskLink, error) {
	rows, err := store.DB().Query(`SELECT task_number, status, branch, github_pr_number, github_issue_number
		FROM tasks WHERE project_path = ? AND trashed_at IS NULL ORDER BY sort_order, id`, project)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []taskLink
	for rows.Next() {
		var t taskLink
		var branch sql.NullString
		var pr, issue sql.NullInt64
		if err := rows.Scan(&t.number, &t.status, &branch, &pr, &issue); err != nil {
			return nil, err
		}
		t.branch = branch.String
		if pr.Valid {
			n := int(pr.Int64)
			t.pr = &n
		}
		if issue.Valid {
			n := int(issue.Int64)
			t.issue = &n
		}
		out = append(out, t)
	}
	return out, rows.Err()
}

func liveTask(project string, number int) (*taskLink, error) {
	tasks, err := liveTasks(project)
	if err != nil {
		return nil, err
	}
	for _, t := range tasks {
		if t.number == number {
			return &t, nil
		}
	}
	return nil, nil
}

func GetInbox(project string, after *string, states []string, limit int) (*Inbox, error) {
	id, err := requireIdentity(project)
	if err != nil {
		return nil, err
	}
	inbox, err := fetchInbox(id, after, states, limit)
	if err != nil {
		return nil, err
	}
	if inbox.DraftCounts, err = draftCounts(project); err != nil {
		return nil, err
	}
	tasks, err := liveTasks(project)
	if err != nil {
		return nil, err
	}
	inbox.LinkedTasks = map[int]int{}
	for _, t := range tasks {
		if t.pr != nil {
			inbox.LinkedTasks[*t.pr] = t.number
		}
	}
	return inbox, nil
}

func GetPullRequest(project string, number int) (*PullRequestDetail, error) {
	id, err := requireIdentity(project)
	if err != nil {
		return nil, err
	}
	return fetchPullRequest(id, number)
}

func GetIssue(project string, number int) (*IssueDetail, error) {
	id, err := requireIdentity(project)
	if err != nil {
		return nil, err
	}
	return fetchIssue(id, number)
}

type filesResult struct {
	Files   []PullRequestFile `json:"files"`
	FromGit bool              `json:"fromGit"`
	Error   string            `json:"error,omitempty"`
}

// GetPullRequestFiles prefers GitHub's list, whose rename detection is
// authoritative, and falls back to git rather than showing nothing.
func GetPullRequestFiles(project string, number int, base, head string) (*filesResult, error) {
	id, err := requireIdentity(project)
	if err != nil {
		return nil, err
	}
	if files, err := fetchPullRequestFiles(id, number); err == nil {
		return &filesResult{Files: files}, nil
	}
	if err := ensurePrRefs(project, number, base, head); err != nil {
		return &filesResult{Files: []PullRequestFile{}, FromGit: true, Error: err.Error()}, nil
	}
	changed, err := rangeDiffFiles(project, base, head)
	if err != nil {
		return &filesResult{Files: []PullRequestFile{}, FromGit: true, Error: "Could not read the pull request diff"}, nil
	}
	out := []PullRequestFile{}
	for _, f := range changed {
		status := f.Status
		if status == "?" {
			status = "A"
		}
		out = append(out, PullRequestFile{Path: f.Path, Status: status, OldPath: f.OldPath, Additions: f.Additions, Deletions: f.Deletions})
	}
	return &filesResult{Files: out, FromGit: true}, nil
}

func LinkTaskToPr(project string, task, pr int) (linkResult, error) {
	t, err := liveTask(project, task)
	if err != nil {
		return linkResult{Error: err.Error()}, nil
	}
	if t == nil {
		return linkResult{Error: "Task not found"}, nil
	}
	if _, err := store.DB().Exec(`UPDATE tasks SET github_pr_number = ? WHERE project_path = ? AND task_number = ?`, pr, project, task); err != nil {
		return linkResult{Error: err.Error()}, nil
	}
	if t.pr != nil && *t.pr != pr {
		prunePrRefs(project, *t.pr)
	}
	return linkResult{Success: true}, nil
}

func setTaskIssue(project string, task int, issue *int) linkResult {
	t, err := liveTask(project, task)
	if err != nil {
		return linkResult{Error: err.Error()}
	}
	if t == nil {
		return linkResult{Error: "Task not found"}
	}
	if _, err := store.DB().Exec(`UPDATE tasks SET github_issue_number = ? WHERE project_path = ? AND task_number = ?`, issue, project, task); err != nil {
		return linkResult{Error: err.Error()}
	}
	return linkResult{Success: true}
}

func LinkTaskToIssue(project string, task int, issue *int) (linkResult, error) {
	if issue == nil {
		return setTaskIssue(project, task, nil), nil
	}
	if _, err := GetIssue(project, *issue); err != nil {
		if isNotFound(err) {
			return linkResult{Error: fmt.Sprintf("Issue #%d not found", *issue)}, nil
		}
		return linkResult{Error: err.Error()}, nil
	}
	tasks, err := liveTasks(project)
	if err != nil {
		return linkResult{}, err
	}
	for _, t := range tasks {
		if t.issue != nil && *t.issue == *issue && t.number != task {
			return linkResult{Error: fmt.Sprintf("Issue #%d is already linked to task #%d", *issue, t.number)}, nil
		}
	}
	return setTaskIssue(project, task, issue), nil
}

// claimPr links only a task with none, and only a pull request no live task
// holds, in one statement: a slow network read cannot overwrite a link made meanwhile.
func claimPr(project string, task, pr int) bool {
	res, err := store.DB().Exec(`UPDATE tasks SET github_pr_number = ?
           WHERE project_path = ? AND task_number = ? AND github_pr_number IS NULL
             AND NOT EXISTS (SELECT 1 FROM tasks WHERE project_path = ? AND github_pr_number = ? AND trashed_at IS NULL)`,
		pr, project, task, project, pr)
	if err != nil {
		return false
	}
	n, _ := res.RowsAffected()
	return n > 0
}

func DetectPullRequestForTask(project string, task int) map[string]*int {
	none := map[string]*int{"prNumber": nil}
	t, err := liveTask(project, task)
	if err != nil || t == nil || t.branch == "" || t.pr != nil {
		return none
	}
	id := identityIfAvailable(project)
	if id == nil {
		return none
	}
	pr := findPullRequestForBranch(id, t.branch, project)
	if pr == nil || !claimPr(project, task, *pr) {
		return none
	}
	return map[string]*int{"prNumber": pr}
}

// A sweep waits on gh, so repeats are refused for a while rather than queued
// ahead of what the user asked for; the floor stays under any poller's interval.
const sweepMinInterval = 20 * time.Second

var (
	sweepMu  sync.Mutex
	sweeping = map[string]chan struct{}{}
	sweptAt  = map[string]time.Time{}
	swept    = map[string]int{}
)

func DetectPullRequestsForProject(project string) map[string]int {
	sweepMu.Lock()
	if done, ok := sweeping[project]; ok {
		sweepMu.Unlock()
		<-done
		sweepMu.Lock()
		defer sweepMu.Unlock()
		return map[string]int{"linked": swept[project]}
	}
	if last, ok := sweptAt[project]; ok && time.Since(last) < sweepMinInterval {
		sweepMu.Unlock()
		return map[string]int{"linked": 0}
	}
	done := make(chan struct{})
	sweeping[project], sweptAt[project] = done, time.Now()
	sweepMu.Unlock()

	linked := sweepPullRequests(project)
	sweepMu.Lock()
	swept[project] = linked
	delete(sweeping, project)
	sweepMu.Unlock()
	close(done)
	return map[string]int{"linked": linked}
}

func sweepPullRequests(project string) int {
	tasks, err := liveTasks(project)
	if err != nil {
		return 0
	}
	unlinked := map[string]taskLink{}
	for _, t := range tasks {
		if t.pr != nil || t.branch == "" {
			continue
		}
		if claimant, ok := unlinked[t.branch]; !ok || (claimant.status == "done" && t.status != "done") {
			unlinked[t.branch] = t
		}
	}
	if len(unlinked) == 0 {
		return 0
	}
	id := identityIfAvailable(project)
	if id == nil {
		return 0
	}
	linked := 0
	for _, pr := range fetchOpenPullRequestBranches(id, project) {
		if t, ok := unlinked[pr.HeadRefName]; ok && claimPr(project, t.number, pr.Number) {
			linked++
		}
	}
	return linked
}

var (
	userReposMu sync.Mutex
	userRepos   map[string]any
)

// ListUserRepos is kept for the life of the process, except an answer naming
// a fixable problem, so reopening the dialog sees `gh auth login` land.
func ListUserRepos() map[string]any {
	userReposMu.Lock()
	defer userReposMu.Unlock()
	if userRepos != nil {
		return userRepos
	}
	result := loadUserRepos()
	if _, problem := result["message"]; !problem {
		userRepos = result
	}
	return result
}

func loadUserRepos() map[string]any {
	empty := []RepoSummary{}
	if installed, _, _ := health.ProbeGh(); !health.Current().Gh && !installed {
		return map[string]any{"repos": empty, "message": "Install the GitHub CLI from cli.github.com to browse your repositories."}
	}
	if !ghAuthenticated(true) {
		return map[string]any{"repos": empty, "message": "Run `gh auth login` in a terminal to browse your repositories."}
	}
	repos, err := fetchUserRepos()
	if err != nil {
		return map[string]any{"repos": empty, "message": err.Error()}
	}
	return map[string]any{"repos": repos}
}

// ResolveRepo answers unknown for anything short of a definite 404: it gates a
// clone button, and a rate limit must not stand between the user and a real repo.
func ResolveRepo(id Identity) map[string]any {
	if !health.Current().Gh || !ghAuthenticated(false) {
		return map[string]any{"status": "unknown"}
	}
	repo, err := fetchRepo(&id)
	if err != nil {
		if isNotFound(err) {
			return map[string]any{"status": "not-found"}
		}
		return map[string]any{"status": "unknown"}
	}
	return map[string]any{"status": "found", "repo": repo}
}

func requireGithub(r *api.Request) (string, error) {
	project, err := r.Project()
	if err != nil {
		return "", err
	}
	if a := GetAvailability(project, false); !a.Available {
		msg := a.Message
		if msg == "" {
			msg = "GitHub is not enabled for this project"
		}
		return "", api.Errorf(400, "%s", msg)
	}
	return project, nil
}

const maxListLimit = 1000

func listLimit(r *api.Request, fallback int) (int, error) {
	raw, ok := r.Query["limit"]
	if !ok || len(raw) == 0 {
		return fallback, nil
	}
	limit, err := strconv.ParseFloat(strings.TrimSpace(raw[0]), 64)
	if strings.TrimSpace(raw[0]) == "" {
		limit, err = 0, nil
	}
	if err != nil || limit != float64(int(limit)) || limit < 1 || limit > maxListLimit {
		return 0, api.Errorf(400, "--limit must be between 1 and %d", maxListLimit)
	}
	return int(limit), nil
}

func listState(r *api.Request, states map[string][]string, names []string) ([]string, error) {
	state := "open"
	if raw, ok := r.Query["state"]; ok && len(raw) > 0 {
		state = raw[0]
	}
	s, ok := states[state]
	if !ok {
		return nil, api.Errorf(400, "--state must be one of %s", strings.Join(names, ", "))
	}
	return s, nil
}

func init() {
	ipc.Handle("github:availability", func(a ipc.Args) (any, error) {
		return GetAvailability(a.String(0), a.Bool(1)), nil
	})
	ipc.Handle("github:inbox", func(a ipc.Args) (any, error) {
		var after *string
		if !a.IsNull(1) {
			s := a.String(1)
			after = &s
		}
		return GetInbox(a.String(0), after, prStates["open"], prListLimit)
	})
	ipc.Handle("github:search-pull-requests", func(a ipc.Args) (any, error) {
		id, err := requireIdentity(a.String(0))
		if err != nil {
			return nil, err
		}
		return searchPullRequests(id, a.String(1))
	})
	ipc.Handle("github:pull-request", func(a ipc.Args) (any, error) {
		return GetPullRequest(a.String(0), int(a.Int(1)))
	})
	ipc.Handle("github:pull-request-freshness", func(a ipc.Args) (any, error) {
		id, err := requireIdentity(a.String(0))
		if err != nil {
			return nil, err
		}
		return fetchPullRequestFreshness(id, int(a.Int(1)))
	})
	ipc.Handle("github:pull-request-files", func(a ipc.Args) (any, error) {
		return GetPullRequestFiles(a.String(0), int(a.Int(1)), a.String(2), a.String(3))
	})
	ipc.Handle("github:pull-request-file-diff", func(a ipc.Args) (any, error) {
		var context *int
		if !a.IsNull(5) {
			n := int(a.Int(5))
			context = &n
		}
		return PrFileDiff(a.String(0), int(a.Int(1)), a.String(2), a.String(3), a.String(4), context, a.String(6))
	})
	ipc.Handle("github:pull-request-file-versions", func(a ipc.Args) (any, error) {
		project, pr, base, head, file, oldPath := a.String(0), int(a.Int(1)), a.String(2), a.String(3), a.String(4), a.String(5)
		versions := map[string]*BlobContent{"before": nil, "after": nil}
		if ensurePrRefs(project, pr, base, head) != nil {
			return versions, nil
		}
		if oldPath == "" {
			oldPath = file
		}
		versions["before"], versions["after"] = readBlob(project, base, oldPath), readBlob(project, head, file)
		return versions, nil
	})
	ipc.Handle("github:user-repos", func(ipc.Args) (any, error) { return ListUserRepos(), nil })
	ipc.Handle("github:resolve-repo", func(a ipc.Args) (any, error) {
		var id Identity
		if err := a.Bind(0, &id); err != nil {
			return nil, err
		}
		return ResolveRepo(id), nil
	})
	ipc.Handle("github:issues", func(a ipc.Args) (any, error) {
		id, err := requireIdentity(a.String(0))
		if err != nil {
			return nil, err
		}
		var page *IssuePage
		if !a.IsNull(1) {
			page = &IssuePage{}
			if err := a.Bind(1, page); err != nil {
				return nil, err
			}
		}
		return fetchIssues(id, page)
	})
	ipc.Handle("github:search-issues", func(a ipc.Args) (any, error) {
		id, err := requireIdentity(a.String(0))
		if err != nil {
			return nil, err
		}
		return searchIssues(id, a.String(1))
	})
	ipc.Handle("github:issue", func(a ipc.Args) (any, error) {
		return GetIssue(a.String(0), int(a.Int(1)))
	})
	ipc.Handle("github:link-task-issue", func(a ipc.Args) (any, error) {
		var issue *int
		if !a.IsNull(2) {
			n := int(a.Int(2))
			issue = &n
		}
		return LinkTaskToIssue(a.String(0), int(a.Int(1)), issue)
	})
	ipc.Handle("github:detect-task-pr", func(a ipc.Args) (any, error) {
		return DetectPullRequestForTask(a.String(0), int(a.Int(1))), nil
	})
	ipc.Handle("github:detect-project-prs", func(a ipc.Args) (any, error) {
		return DetectPullRequestsForProject(a.String(0)), nil
	})

	api.Handle("GET", "pulls", func(r *api.Request) (any, error) {
		project, err := requireGithub(r)
		if err != nil {
			return nil, err
		}
		states, err := listState(r, prStates, prStateNames)
		if err != nil {
			return nil, err
		}
		limit, err := listLimit(r, prListLimit)
		if err != nil {
			return nil, err
		}
		inbox, err := GetInbox(project, nil, states, limit)
		if err != nil {
			return nil, err
		}
		shown := len(inbox.NeedsReview) + len(inbox.Mine) + len(inbox.Others)
		return struct {
			*Inbox
			Truncated bool `json:"truncated"`
		}{inbox, shown < inbox.Total}, nil
	}, api.Sandboxed(api.Read))

	api.Handle("GET", "pulls/:pr", func(r *api.Request) (any, error) {
		project, err := r.Project()
		if err != nil {
			return nil, err
		}
		pr, err := prNumber(r)
		if err != nil {
			return nil, err
		}
		return GetPullRequest(project, pr)
	}, api.Sandboxed(api.Read))

	api.Handle("POST", "pulls/:pr/link", func(r *api.Request) (any, error) {
		project, err := r.Project()
		if err != nil {
			return nil, err
		}
		pr, err := prNumber(r)
		if err != nil {
			return nil, err
		}
		task, ok := bodyInt(r, "taskNumber")
		if !ok {
			return nil, api.Errorf(400, "Missing taskNumber in body")
		}
		result, _ := LinkTaskToPr(project, task, pr)
		if !result.Success {
			return nil, failedLink(result)
		}
		return map[string]any{"success": true, "taskNumber": task, "prNumber": pr}, nil
	}, api.Mutating(), api.Sandboxed(api.OwnTask))

	api.Handle("GET", "issues", func(r *api.Request) (any, error) {
		project, err := requireGithub(r)
		if err != nil {
			return nil, err
		}
		states, err := listState(r, issueStates, issueStateNames)
		if err != nil {
			return nil, err
		}
		limit, err := listLimit(r, 30)
		if err != nil {
			return nil, err
		}
		id, err := requireIdentity(project)
		if err != nil {
			return nil, err
		}
		issues, total, err := fetchIssuesByState(id, states, limit)
		if err != nil {
			return nil, err
		}
		return map[string]any{"total": total, "truncated": len(issues) < total, "issues": issues}, nil
	}, api.Sandboxed(api.Read))

	api.Handle("GET", "issues/:issue", func(r *api.Request) (any, error) {
		project, err := requireGithub(r)
		if err != nil {
			return nil, err
		}
		n, err := requireInt(r, "issue", "Issue number")
		if err != nil {
			return nil, err
		}
		return GetIssue(project, n)
	}, api.Sandboxed(api.Read))

	api.Handle("POST", "issues/:issue/link", func(r *api.Request) (any, error) {
		project, err := r.Project()
		if err != nil {
			return nil, err
		}
		issue, err := requireInt(r, "issue", "Issue number")
		if err != nil {
			return nil, err
		}
		task, ok := bodyInt(r, "taskNumber")
		if !ok {
			return nil, api.Errorf(400, "Missing taskNumber in body")
		}
		result, err := LinkTaskToIssue(project, task, &issue)
		if err != nil {
			return nil, err
		}
		if !result.Success {
			return nil, failedLink(result)
		}
		return map[string]any{"success": true, "taskNumber": task, "issue": issue}, nil
	}, api.Mutating(), api.Sandboxed(api.OwnTask))
}

func failedLink(r linkResult) error {
	if r.Error == "" {
		return api.Errorf(400, "Failed to link")
	}
	return api.Errorf(400, "%s", r.Error)
}
