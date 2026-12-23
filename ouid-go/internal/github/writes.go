package github

import (
	"encoding/json"
	"errors"
	"fmt"
	"os/exec"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/ouijit/ouijit/ouid-go/internal/board"
	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
	"github.com/ouijit/ouijit/ouid-go/internal/store"
)

type writeResult struct {
	Success bool   `json:"success"`
	Error   string `json:"error,omitempty"`
}

func outcome(err error) writeResult {
	if err != nil {
		return writeResult{Error: err.Error()}
	}
	return writeResult{Success: true}
}

func restPost(id *Identity, path string, body any) (map[string]any, error) {
	var out map[string]any
	err := ghRest("repos/"+id.slug()+"/"+path, id, restOptions{method: "POST", body: body}, &out)
	return out, err
}

type submitResult struct {
	Success bool   `json:"success"`
	Error   string `json:"error,omitempty"`
	URL     string `json:"url,omitempty"`
}

func reviewSubmitProblem(event, body string, inline int) string {
	empty := strings.TrimSpace(body) == ""
	if event == "COMMENT" && inline == 0 && empty {
		return "Nothing to submit — add a comment or a review body first."
	}
	if event == "REQUEST_CHANGES" && empty {
		return "GitHub needs a summary to request changes. Write one, or comment instead."
	}
	return ""
}

func deleteDraft(id string) {
	_, _ = store.DB().Exec(`DELETE FROM github_review_drafts WHERE id = ?`, id)
}

// SubmitReview sends replies first, since they cannot ride in a review's
// payload, then every other draft as one review. Each draft goes as its write
// lands, so a refusal part way keeps only the writing GitHub does not have.
func SubmitReview(project string, pr int, event, body string) (submitResult, error) {
	id, err := requireIdentity(project)
	if err != nil {
		return submitResult{}, err
	}
	drafts, err := draftRows(project, pr)
	if err != nil {
		return submitResult{}, err
	}
	var replies, threads []*draftRow
	var comments []map[string]any
	for _, d := range drafts {
		if d.commentID.Valid {
			replies = append(replies, d)
			continue
		}
		threads = append(threads, d)
		c := map[string]any{"path": d.Path, "line": d.Line, "side": d.Side, "body": d.Body}
		if d.startLine.Valid && int(d.startLine.Int64) != d.Line {
			c["start_line"], c["start_side"] = d.startLine.Int64, d.Side
		}
		comments = append(comments, c)
	}
	if problem := reviewSubmitProblem(event, body, len(drafts)); problem != "" {
		return submitResult{Error: problem}, nil
	}
	for _, r := range replies {
		if _, err := restPost(id, fmt.Sprintf("pulls/%d/comments/%d/replies", pr, r.commentID.Int64), map[string]string{"body": r.Body}); err != nil {
			return submitResult{Error: err.Error()}, nil
		}
		deleteDraft(r.ID)
	}
	payload := map[string]any{"event": event}
	if strings.TrimSpace(body) != "" {
		payload["body"] = body
	}
	if len(comments) > 0 {
		payload["comments"] = comments
	}
	review, err := restPost(id, fmt.Sprintf("pulls/%d/reviews", pr), payload)
	if err != nil {
		return submitResult{Error: err.Error()}, nil
	}
	for _, d := range threads {
		deleteDraft(d.ID)
	}
	url, _ := review["html_url"].(string)
	return submitResult{Success: true, URL: url}, nil
}

func Comment(project string, pr int, body string) writeResult {
	if strings.TrimSpace(body) == "" {
		return writeResult{Error: "Comment is empty"}
	}
	id, err := requireIdentity(project)
	if err == nil {
		_, err = restPost(id, fmt.Sprintf("issues/%d/comments", pr), map[string]string{"body": body})
	}
	return outcome(err)
}

func ReplyToThread(project string, pr, commentID int, body string) writeResult {
	if strings.TrimSpace(body) == "" {
		return writeResult{Error: "Reply is empty"}
	}
	id, err := requireIdentity(project)
	if err == nil {
		_, err = restPost(id, fmt.Sprintf("pulls/%d/comments/%d/replies", pr, commentID), map[string]string{"body": body})
	}
	return outcome(err)
}

// DeleteComment: a conversation comment belongs to the issue thread and a
// line comment to the pull request's; GitHub takes neither id at the other's path.
func DeleteComment(project, kind string, commentID int) writeResult {
	id, err := requireIdentity(project)
	if err == nil {
		path := "issues/comments"
		if kind == "review" {
			path = "pulls/comments"
		}
		_, err = ghRestRaw(fmt.Sprintf("repos/%s/%s/%d", id.slug(), path, commentID), id, restOptions{method: "DELETE"})
	}
	return outcome(err)
}

func ResolveThread(project, threadID string, resolved bool) writeResult {
	id, err := requireIdentity(project)
	if err == nil {
		mutation := unresolveThreadMutation
		if resolved {
			mutation = resolveThreadMutation
		}
		err = ghGraphql(mutation, map[string]any{"threadId": threadID}, id, nil)
	}
	return outcome(err)
}

type MergeOptions struct {
	Via          string `json:"via"`
	Method       string `json:"method"`
	DeleteBranch bool   `json:"deleteBranch"`
	Bypass       bool   `json:"bypass"`
}

// mergeArgs: with no method gh hands a pull request on a merge-queue branch to
// the queue, and it refuses --delete-branch there, --admin or not.
func mergeArgs(id *Identity, pr int, o MergeOptions) []string {
	args := []string{"pr", "merge", strconv.Itoa(pr), "--repo", id.slug()}
	if o.Via == "queue" {
		return args
	}
	args = append(args, "--"+o.Method)
	if o.DeleteBranch {
		args = append(args, "--delete-branch")
	}
	if o.Bypass {
		args = append(args, "--admin")
	}
	return args
}

func MergePr(project string, pr int, o MergeOptions) writeResult {
	id, err := requireIdentity(project)
	if err == nil {
		_, err = runGh(mergeArgs(id, pr, o), ghOptions{identity: id, cwd: project})
	}
	if err == nil && o.Via == "direct" {
		prunePrRefs(project, pr)
	}
	return outcome(err)
}

// ClosePr closes before it comments, not as `gh pr close --comment` does: a
// close refused for lack of permission would leave the comment posted, and a
// retry post it again.
func ClosePr(project string, pr int, comment string) writeResult {
	id, err := requireIdentity(project)
	if err == nil {
		_, err = runGh([]string{"pr", "close", strconv.Itoa(pr), "--repo", id.slug()}, ghOptions{identity: id})
	}
	if err != nil {
		return outcome(err)
	}
	prunePrRefs(project, pr)
	if strings.TrimSpace(comment) == "" {
		return writeResult{Success: true}
	}
	if _, err := restPost(id, fmt.Sprintf("issues/%d/comments", pr), map[string]string{"body": comment}); err != nil {
		return writeResult{Error: fmt.Sprintf("Closed #%d, but the comment did not post: %s", pr, err)}
	}
	return writeResult{Success: true}
}

// LeaveMergeQueue reads where the pull request stands fresh: disabling
// auto-merge does nothing once the queue has picked it up.
func LeaveMergeQueue(project string, pr int) writeResult {
	id, err := requireIdentity(project)
	if err != nil {
		return outcome(err)
	}
	var data struct {
		Repository *struct {
			PullRequest *struct {
				ID               string `json:"id"`
				IsInMergeQueue   bool   `json:"isInMergeQueue"`
				AutoMergeRequest *struct {
					EnabledAt *string `json:"enabledAt"`
				} `json:"autoMergeRequest"`
			} `json:"pullRequest"`
		} `json:"repository"`
	}
	if err := ghGraphql(mergeQueuePlaceQuery, map[string]any{"owner": id.Owner, "repo": id.Repo, "number": pr}, id, &data); err != nil {
		return outcome(err)
	}
	if data.Repository == nil || data.Repository.PullRequest == nil {
		return writeResult{Error: fmt.Sprintf("Pull request #%d not found", pr)}
	}
	p := data.Repository.PullRequest
	switch {
	case p.IsInMergeQueue:
		err = ghGraphql(dequeuePullRequestMutation, map[string]any{"id": p.ID}, id, nil)
	case p.AutoMergeRequest != nil:
		err = ghGraphql(disableAutoMergeMutation, map[string]any{"id": p.ID}, id, nil)
	}
	return outcome(err)
}

type createPrOptions struct {
	Title *string `json:"title"`
	Body  *string `json:"body"`
	Base  *string `json:"base"`
	Draft bool    `json:"draft"`
}

type createPrResult struct {
	Success  bool   `json:"success"`
	Error    string `json:"error,omitempty"`
	URL      string `json:"url,omitempty"`
	PrNumber *int   `json:"prNumber,omitempty"`
}

func pushBranch(project, branch string) error {
	cmd := exec.Command("git", "push", "--set-upstream", "origin", branch)
	cmd.Dir = project
	out, err := cmd.CombinedOutput()
	if err == nil {
		return nil
	}
	message := strings.TrimSpace(string(out))
	switch {
	case regexp.MustCompile(`(?i)non-fast-forward|rejected`).MatchString(message):
		return errors.New("Remote has commits this branch does not. Pull or force-push.")
	case regexp.MustCompile(`(?i)Permission denied|could not read Username|Authentication failed`).MatchString(message):
		return errors.New("Push was rejected: no write access to the remote.")
	}
	lines := strings.Split(message, "\n")
	if message = strings.TrimSpace(strings.Join(lines[:min(3, len(lines))], " ")); message == "" {
		message = "Push failed"
	}
	return errors.New(message)
}

// prBody appends what a linked issue needs to hear: GitHub a closing keyword,
// Linear the bare identifier, which it reads through its own GitHub
// integration. Either is left out where the body already carries it.
func prBody(body string, issue *int, linear string) string {
	add := func(line string) {
		if t := strings.TrimSpace(body); t != "" {
			body = t + "\n\n" + line
		} else {
			body = line
		}
	}
	if issue != nil && !regexp.MustCompile(fmt.Sprintf(`(?i)\b(closes|fixes|resolves)\s+#%d\b`, *issue)).MatchString(body) {
		add(fmt.Sprintf("Fixes #%d", *issue))
	}
	if linear != "" && !regexp.MustCompile(`(?i)\b`+regexp.QuoteMeta(linear)+`\b`).MatchString(body) {
		add(linear)
	}
	return body
}

// CreatePrForTask goes through `gh pr create` rather than the API, so the
// repository's template and closing keywords behave as GitHub's own UI has them.
func CreatePrForTask(project string, task int, o createPrOptions) createPrResult {
	t := board.GetTask(project, task)
	if t == nil {
		return createPrResult{Error: "Task not found"}
	}
	if t.Branch == "" {
		return createPrResult{Error: "Task has no branch to open a pull request from"}
	}
	id, err := requireIdentity(project)
	if err != nil {
		return createPrResult{Error: err.Error()}
	}
	if err := pushBranch(project, t.Branch); err != nil {
		return createPrResult{Error: err.Error()}
	}
	body := t.Prompt
	if o.Body != nil {
		body = *o.Body
	}
	title := t.Name
	if o.Title != nil && *o.Title != "" {
		title = *o.Title
	}
	args := []string{"pr", "create", "--repo", id.slug(), "--head", t.Branch, "--title", title,
		"--body", prBody(body, t.GithubIssueNumber, t.LinearIssueIdentifier)}
	base := t.MergeTarget
	if o.Base != nil {
		base = *o.Base
	}
	if base != "" {
		args = append(args, "--base", base)
	}
	if o.Draft {
		args = append(args, "--draft")
	}
	out, err := runGh(args, ghOptions{identity: id, cwd: project})
	if err != nil {
		return createPrResult{Error: err.Error()}
	}
	var url string
	for _, line := range strings.Split(strings.TrimSpace(out), "\n") {
		if line != "" {
			url = line
		}
	}
	result := createPrResult{Success: true, URL: url}
	if m := regexp.MustCompile(`/pull/(\d+)\s*$`).FindStringSubmatch(url); m != nil {
		n, _ := strconv.Atoi(m[1])
		result.PrNumber = &n
		_, _ = store.DB().Exec(`UPDATE tasks SET github_pr_number = ? WHERE project_path = ? AND task_number = ?`, n, project, task)
	}
	return result
}

type taskFromResult struct {
	Success     bool   `json:"success"`
	Error       string `json:"error,omitempty"`
	TaskNumber  int    `json:"taskNumber,omitempty"`
	MergeTarget string `json:"mergeTarget,omitempty"`
	HeadRef     string `json:"headRef,omitempty"`
}

func withLink(body, url string) string {
	if t := strings.TrimSpace(body); t != "" {
		return t + "\n\n" + url
	}
	return url
}

// TaskFromIssue reads the issue by number, so a closed one, or one past the
// list's limit, can still become a task.
func TaskFromIssue(project string, issue int) (taskFromResult, error) {
	detail, err := GetIssue(project, issue)
	if err != nil {
		if isNotFound(err) {
			return taskFromResult{Error: fmt.Sprintf("Issue #%d not found", issue)}, nil
		}
		return taskFromResult{Error: err.Error()}, nil
	}
	tasks, err := liveTasks(project)
	if err != nil {
		return taskFromResult{}, err
	}
	for _, t := range tasks {
		if t.issue != nil && *t.issue == issue {
			return taskFromResult{Error: fmt.Sprintf("Issue #%d is already linked to task #%d", issue, t.number)}, nil
		}
	}
	n, err := board.CreateTodo(project, detail.Title, withLink(detail.Body, detail.URL))
	if err != nil {
		return taskFromResult{}, err
	}
	if _, err := store.DB().Exec(`UPDATE tasks SET github_issue_number = ? WHERE project_path = ? AND task_number = ?`, issue, project, n); err != nil {
		return taskFromResult{}, err
	}
	return taskFromResult{Success: true, TaskNumber: n}, nil
}

// TaskFromPr makes the task's branch at the pull request's head before the
// task, so a failure leaves nothing half-made; the caller builds the worktree.
// The merge target is the pull request's base, not the branch HEAD is on.
func TaskFromPr(project string, pr int) (taskFromResult, error) {
	detail, err := GetPullRequest(project, pr)
	if err != nil {
		return taskFromResult{Error: err.Error()}, nil
	}
	tasks, err := liveTasks(project)
	if err != nil {
		return taskFromResult{}, err
	}
	for _, t := range tasks {
		if t.pr != nil && *t.pr == pr {
			return taskFromResult{Error: fmt.Sprintf("Task #%d is already linked to pull request #%d", t.number, pr)}, nil
		}
	}
	branch, err := createPrHeadBranch(project, pr, detail.BaseSha, detail.HeadSha, detail.HeadRefName)
	if err != nil {
		return taskFromResult{Error: err.Error()}, nil
	}
	n, err := board.CreateTodo(project, fmt.Sprintf("PR #%d: %s", detail.Number, detail.Title), withLink(detail.Body, detail.URL))
	if err != nil {
		return taskFromResult{}, err
	}
	if _, err := store.DB().Exec(`UPDATE tasks SET github_pr_number = ?, merge_target = ? WHERE project_path = ? AND task_number = ?`,
		pr, detail.BaseRefName, project, n); err != nil {
		return taskFromResult{}, err
	}
	return taskFromResult{Success: true, TaskNumber: n, MergeTarget: detail.BaseRefName, HeadRef: branch}, nil
}

// createPrHeadBranch never forces: a qualified name already pointing elsewhere
// means an earlier checkout of this pull request is still in use.
func createPrHeadBranch(project string, pr int, base, head, headRef string) (string, error) {
	if err := ensurePrRefs(project, pr, base, head); err != nil {
		return "", err
	}
	existing := resolveRef(project, "refs/heads/"+headRef)
	if existing == head {
		return headRef, nil
	}
	branch := headRef
	if existing != "" {
		branch = fmt.Sprintf("pr-%d/%s", pr, headRef)
	}
	if resolveRef(project, "refs/heads/"+branch) == head {
		return branch, nil
	}
	if _, err := git(project, "branch", branch, head); err != nil {
		first, _, _ := strings.Cut(err.Error(), "\n")
		return "", fmt.Errorf("Could not create a branch for #%d: %s", pr, first)
	}
	return branch, nil
}

func viewedKey(project string, pr int) string { return fmt.Sprintf("github:viewed:%s:%d", project, pr) }

// ViewedFiles are scoped to a head and clear as a whole when it moves: an
// edit in one file can change how another reads.
func ViewedFiles(project string, pr int, head string) []string {
	out := []string{}
	raw, ok := store.GlobalSetting(viewedKey(project, pr))
	if !ok {
		return out
	}
	var stored struct {
		HeadSha string `json:"headSha"`
		Paths   []any  `json:"paths"`
	}
	if json.Unmarshal([]byte(raw), &stored) != nil || stored.HeadSha != head {
		return out
	}
	for _, p := range stored.Paths {
		if s, ok := p.(string); ok {
			out = append(out, s)
		}
	}
	return out
}

func SetFileViewed(project string, pr int, head, path string, viewed bool) ([]string, error) {
	paths := ViewedFiles(project, pr, head)
	at := slices.Index(paths, path)
	switch {
	case viewed && at < 0:
		paths = append(paths, path)
	case !viewed && at >= 0:
		paths = slices.Delete(paths, at, at+1)
	}
	raw, _ := json.Marshal(map[string]any{"headSha": head, "paths": paths})
	return paths, store.SetGlobalSetting(viewedKey(project, pr), string(raw))
}

func init() {
	ipc.Handle("github:submit-review", func(a ipc.Args) (any, error) {
		return SubmitReview(a.String(0), int(a.Int(1)), a.String(2), a.String(3))
	})
	ipc.Handle("github:comment", func(a ipc.Args) (any, error) {
		return Comment(a.String(0), int(a.Int(1)), a.String(2)), nil
	})
	ipc.Handle("github:reply-to-thread", func(a ipc.Args) (any, error) {
		return ReplyToThread(a.String(0), int(a.Int(1)), int(a.Int(2)), a.String(3)), nil
	})
	ipc.Handle("github:delete-comment", func(a ipc.Args) (any, error) {
		return DeleteComment(a.String(0), a.String(1), int(a.Int(2))), nil
	})
	ipc.Handle("github:resolve-thread", func(a ipc.Args) (any, error) {
		return ResolveThread(a.String(0), a.String(1), a.Bool(2)), nil
	})
	ipc.Handle("github:create-pr", func(a ipc.Args) (any, error) {
		var o createPrOptions
		if !a.IsNull(2) {
			if err := a.Bind(2, &o); err != nil {
				return nil, err
			}
		}
		return CreatePrForTask(a.String(0), int(a.Int(1)), o), nil
	})
	ipc.Handle("github:merge-pr", func(a ipc.Args) (any, error) {
		var o MergeOptions
		if err := a.Bind(2, &o); err != nil {
			return nil, err
		}
		return MergePr(a.String(0), int(a.Int(1)), o), nil
	})
	ipc.Handle("github:close-pr", func(a ipc.Args) (any, error) {
		return ClosePr(a.String(0), int(a.Int(1)), a.String(2)), nil
	})
	ipc.Handle("github:leave-merge-queue", func(a ipc.Args) (any, error) {
		return LeaveMergeQueue(a.String(0), int(a.Int(1))), nil
	})
	ipc.Handle("github:task-from-issue", func(a ipc.Args) (any, error) {
		return TaskFromIssue(a.String(0), int(a.Int(1)))
	})
	ipc.Handle("github:task-from-pr", func(a ipc.Args) (any, error) {
		return TaskFromPr(a.String(0), int(a.Int(1)))
	})
	ipc.Handle("github:viewed-files", func(a ipc.Args) (any, error) {
		return ViewedFiles(a.String(0), int(a.Int(1)), a.String(2)), nil
	})
	ipc.Handle("github:set-file-viewed", func(a ipc.Args) (any, error) {
		return SetFileViewed(a.String(0), int(a.Int(1)), a.String(2), a.String(3), a.Bool(4))
	})
}
