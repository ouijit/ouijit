package github

import (
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
	"sync"
)

const (
	prListLimit    = 50
	issueListLimit = 50
	searchLimit    = 30
	maxDiffFiles   = 300
)

var prStates = map[string][]string{
	"open":   {"OPEN"},
	"closed": {"CLOSED", "MERGED"},
	"merged": {"MERGED"},
	"all":    {"OPEN", "CLOSED", "MERGED"},
}

var prStateNames = []string{"open", "closed", "merged", "all"}

var issueStates = map[string][]string{"open": {"OPEN"}, "closed": {"CLOSED"}, "all": {"OPEN", "CLOSED"}}

var issueStateNames = []string{"open", "closed", "all"}

func nextCursor(p *rawPageInfo) *string {
	if p != nil && p.HasNextPage {
		return p.EndCursor
	}
	return nil
}

func login(a *rawActor) string {
	if a == nil {
		return "ghost"
	}
	return a.Login
}

func avatar(a *rawActor) *string {
	if a == nil {
		return nil
	}
	return a.AvatarURL
}

func labels(l *rawLabels) []Label {
	out := []Label{}
	if l != nil {
		for _, n := range l.Nodes {
			if n != nil {
				out = append(out, *n)
			}
		}
	}
	return out
}

func mapState(s string) string {
	switch s {
	case "MERGED":
		return "merged"
	case "CLOSED":
		return "closed"
	}
	return "open"
}

func (r *rawSummary) rollupState() string {
	if r.Commits == nil || len(r.Commits.Nodes) == 0 || r.Commits.Nodes[0] == nil || r.Commits.Nodes[0].Commit.StatusCheckRollup == nil {
		return ""
	}
	return r.Commits.Nodes[0].Commit.StatusCheckRollup.State
}

// checksState folds the rollup into four; a repo with no CI has no rollup,
// which is none rather than a pending that never ends.
func checksState(r *rawSummary) string {
	switch r.rollupState() {
	case "SUCCESS":
		return "success"
	case "FAILURE", "ERROR":
		return "failure"
	case "PENDING", "EXPECTED":
		return "pending"
	}
	return "none"
}

func reviewDecision(raw *string) *string {
	if raw != nil && (*raw == "APPROVED" || *raw == "CHANGES_REQUESTED" || *raw == "REVIEW_REQUIRED") {
		return raw
	}
	return nil
}

func deref[T any](p *T) T {
	var zero T
	if p == nil {
		return zero
	}
	return *p
}

func mapSummary(r *rawSummary, viewer string, requested map[int]bool) PullRequestSummary {
	author := login(r.Author)
	comments := 0
	if r.Comments != nil {
		comments = r.Comments.TotalCount
	}
	return PullRequestSummary{
		Number: r.Number, Title: r.Title, State: mapState(r.State), IsDraft: r.IsDraft,
		Author: author, AuthorAvatarURL: avatar(r.Author),
		HeadRefName: r.HeadRefName, BaseRefName: r.BaseRefName, FromFork: deref(r.IsCrossRepository),
		CreatedAt: r.CreatedAt, UpdatedAt: r.UpdatedAt, URL: r.URL,
		Additions: r.Additions, Deletions: r.Deletions, ChangedFiles: r.ChangedFiles, CommentCount: comments,
		ReviewDecision: reviewDecision(r.ReviewDecision), ChecksState: checksState(r), Labels: labels(r.Labels),
		IsMine: author == viewer, ReviewRequested: requested[r.Number], InMergeQueue: deref(r.IsInMergeQueue),
	}
}

func mapIssueRow(r *rawIssue) IssueRow {
	state := "open"
	if r.State == "CLOSED" {
		state = "closed"
	}
	return IssueRow{Number: r.Number, Title: r.Title, State: state, StateReason: r.StateReason,
		Author: login(r.Author), AuthorAvatarURL: avatar(r.Author), CreatedAt: r.CreatedAt, UpdatedAt: r.UpdatedAt, URL: r.URL}
}

func mapSide(s string) string {
	if s == "LEFT" {
		return "LEFT"
	}
	return "RIGHT"
}

// A comment has no side of its own; every comment in a thread shares the thread's.
func mapThread(r *rawThread) ReviewThread {
	side := mapSide(r.DiffSide)
	t := ReviewThread{ID: r.ID, Path: r.Path, Line: r.Line, OriginalLine: r.OriginalLine, Side: side,
		IsResolved: r.IsResolved, IsOutdated: r.IsOutdated, Comments: []ReviewComment{}}
	if r.Comments != nil {
		for _, c := range r.Comments.Nodes {
			if c == nil {
				continue
			}
			t.Comments = append(t.Comments, ReviewComment{ID: c.ID, DatabaseID: c.DatabaseID, ViewerCanDelete: c.ViewerCanDelete,
				Author: login(c.Author), AuthorAvatarURL: avatar(c.Author), Body: c.Body, CreatedAt: c.CreatedAt, URL: c.URL,
				Line: c.Line, OriginalLine: c.OriginalLine, Side: side})
		}
	}
	return t
}

func mapTimeline(t *rawTimeline) []map[string]any {
	out := []map[string]any{}
	if t == nil {
		return out
	}
	for _, n := range t.Nodes {
		if n == nil {
			continue
		}
		if item := mapTimelineItem(n); item != nil {
			out = append(out, item)
		}
	}
	return out
}

func mapTimelineItem(r *rawTimelineNode) map[string]any {
	who := r.Author
	if who == nil {
		who = r.Actor
	}
	item := map[string]any{"id": r.ID, "createdAt": r.CreatedAt, "author": login(who)}
	if r.URL != nil {
		item["url"] = *r.URL
	}
	if a := avatar(who); a != nil {
		item["authorAvatarUrl"] = *a
	}
	event := func(name string) map[string]any {
		item["kind"], item["body"], item["eventType"] = "event", "", name
		return item
	}
	switch r.Typename {
	case "IssueComment":
		item["kind"], item["body"], item["databaseId"], item["viewerCanDelete"] = "comment", deref(r.Body), r.DatabaseID, deref(r.ViewerCanDelete)
		return item
	case "PullRequestReview":
		// A review with no body and no state is only the envelope around inline comments.
		if deref(r.Body) == "" && (r.State == nil || *r.State == "COMMENTED" || *r.State == "") {
			return nil
		}
		item["kind"], item["body"] = "review", deref(r.Body)
		if r.State != nil {
			item["reviewState"] = *r.State
		}
		return item
	case "MergedEvent":
		return event("merged")
	case "ClosedEvent":
		return event("closed")
	case "ReopenedEvent":
		return event("reopened")
	case "ReadyForReviewEvent":
		return event("ready for review")
	case "AddedToMergeQueueEvent":
		return event("added this to the merge queue")
	case "RemovedFromMergeQueueEvent":
		if r.Reason != nil && *r.Reason != "" {
			return event("removed this from the merge queue: " + *r.Reason)
		}
		return event("removed this from the merge queue")
	}
	return nil
}

func mapCheck(r *rawCheckContext) *CheckRun {
	switch r.Typename {
	case "CheckRun":
		name := "check"
		if r.Name != nil {
			name = *r.Name
		}
		return &CheckRun{Name: name, Conclusion: r.Conclusion, Status: r.Status, URL: r.DetailsURL}
	case "StatusContext":
		name := "status"
		if r.Context != nil {
			name = *r.Context
		}
		completed := "COMPLETED"
		return &CheckRun{Name: name, Conclusion: r.State, Status: &completed, URL: r.TargetURL}
	}
	return nil
}

type mergeSignals struct {
	mergeable, mergeStateStatus string
	isDraft                     bool
	reviewDecision              *string
	checksState                 string
	viewerCanMergeAsAdmin       bool
	isMergeQueueEnabled         bool
	isInMergeQueue              bool
	mergeQueueEntryState        *string
	autoMergeRequested          bool
}

// deriveMergeStatus turns GitHub's merge signals into blockers a person can act on.
func deriveMergeStatus(s mergeSignals) MergeStatus {
	blockers := []string{}
	decision := deref(s.reviewDecision)
	if s.isDraft {
		blockers = append(blockers, "Pull request is a draft")
	}
	if s.mergeable == "CONFLICTING" {
		blockers = append(blockers, "Conflicts must be resolved")
	}
	if decision == "CHANGES_REQUESTED" {
		blockers = append(blockers, "Changes were requested")
	}
	if decision == "REVIEW_REQUIRED" {
		blockers = append(blockers, "Review is required")
	}
	if s.checksState == "failure" {
		blockers = append(blockers, "Checks are failing")
	}
	if s.checksState == "pending" {
		blockers = append(blockers, "Checks are still running")
	}
	if s.mergeStateStatus == "BEHIND" {
		blockers = append(blockers, "Branch is behind the base and must be updated")
	}
	if s.mergeStateStatus == "BLOCKED" && len(blockers) == 0 {
		blockers = append(blockers, "Blocked by a branch protection rule")
	}
	var hardBlock *string
	if s.isDraft {
		h := "Mark the pull request ready for review first"
		hardBlock = &h
	} else if s.mergeable == "CONFLICTING" {
		h := "Resolve the conflicts first"
		hardBlock = &h
	}
	var queue *MergeQueueStatus
	if s.isMergeQueueEnabled {
		switch {
		case s.isInMergeQueue:
			queue = &MergeQueueStatus{Stage: "queued", EntryState: s.mergeQueueEntryState}
		case s.autoMergeRequested:
			queue = &MergeQueueStatus{Stage: "waiting"}
		default:
			queue = &MergeQueueStatus{Stage: "idle"}
		}
	}
	mergeable := "UNKNOWN"
	if s.mergeable == "MERGEABLE" || s.mergeable == "CONFLICTING" {
		mergeable = s.mergeable
	}
	// gh refuses to act on a queued pull request at all, --admin included.
	bypassable := len(blockers) > 0
	if queue != nil {
		bypassable = queue.Stage != "queued"
	}
	return MergeStatus{Mergeable: mergeable, StateStatus: s.mergeStateStatus, Blockers: blockers, HardBlock: hardBlock,
		CanBypass: s.viewerCanMergeAsAdmin && hardBlock == nil && bypassable, Queue: queue}
}

var mergeQueueByHost sync.Map

// hasMergeQueue asks the server's schema once per host: GraphQL validates a
// whole document first, so @include cannot hide a field the schema lacks.
func hasMergeQueue(id *Identity) (bool, error) {
	if v, ok := mergeQueueByHost.Load(id.Host); ok {
		return v.(bool), nil
	}
	var data struct {
		PullRequest *struct {
			Fields []struct{ Name string } `json:"fields"`
		} `json:"pullRequest"`
		TimelineItem *struct {
			EnumValues []struct{ Name string } `json:"enumValues"`
		} `json:"timelineItem"`
	}
	if err := ghGraphql(mergeQueueSchemaQuery, nil, id, &data); err != nil {
		return false, err
	}
	have := map[string]bool{}
	if data.PullRequest != nil {
		for _, f := range data.PullRequest.Fields {
			have[f.Name] = true
		}
	}
	if data.TimelineItem != nil {
		for _, v := range data.TimelineItem.EnumValues {
			have[v.Name] = true
		}
	}
	ok := true
	for _, n := range []string{"isMergeQueueEnabled", "isInMergeQueue", "mergeQueueEntry", "autoMergeRequest",
		"ADDED_TO_MERGE_QUEUE_EVENT", "REMOVED_FROM_MERGE_QUEUE_EVENT"} {
		ok = ok && have[n]
	}
	mergeQueueByHost.Store(id.Host, ok)
	return ok, nil
}

type countedPage[T any] struct {
	TotalCount int          `json:"totalCount"`
	Nodes      []*T         `json:"nodes"`
	PageInfo   *rawPageInfo `json:"pageInfo"`
}

// collectPages reads pages until limit. The connections are ordered by last
// update, so a row updated between two reads jumps the cursor: callers judge
// completeness by total, not by next.
func collectPages[T any](limit, pageSize int, after *string, number func(*T) int,
	page func(first int, after *string) (*countedPage[T], error)) ([]*T, int, *string, error) {
	var order []int
	nodes := map[int]*T{}
	next := after
	total := 0
	for {
		current, err := page(min(limit-len(nodes), pageSize), next)
		if err != nil {
			return nil, 0, nil, err
		}
		for _, n := range current.Nodes {
			if n == nil {
				continue
			}
			k := number(n)
			if _, seen := nodes[k]; !seen {
				order = append(order, k)
			}
			nodes[k] = n
		}
		total = current.TotalCount
		next = nextCursor(current.PageInfo)
		if next == nil || len(nodes) >= limit {
			break
		}
	}
	out := make([]*T, 0, len(order))
	for _, k := range order {
		out = append(out, nodes[k])
	}
	return out, total, next, nil
}

func repoMissing(id *Identity) error {
	return &Error{"not-found", fmt.Sprintf("Repository %s not found", id.slug())}
}

func fetchInbox(id *Identity, after *string, states []string, limit int) (*Inbox, error) {
	mergeQueue, err := hasMergeQueue(id)
	if err != nil {
		return nil, err
	}
	type head struct {
		Viewer          *rawActor `json:"viewer"`
		ReviewRequested *struct {
			Nodes []*struct {
				Number *int `json:"number"`
			} `json:"nodes"`
		} `json:"reviewRequested"`
	}
	var first *head
	trunk := ""
	pulls, total, next, err := collectPages(limit, prListLimit, after, func(r *rawSummary) int { return r.Number },
		func(n int, cursor *string) (*countedPage[rawSummary], error) {
			var data struct {
				head
				Repository *struct {
					PullRequests     countedPage[rawSummary] `json:"pullRequests"`
					DefaultBranchRef *struct{ Name string }  `json:"defaultBranchRef"`
				} `json:"repository"`
			}
			vars := map[string]any{"owner": id.Owner, "repo": id.Repo, "first": n,
				"reviewQuery": fmt.Sprintf("repo:%s is:pr is:open review-requested:@me", id.slug()), "firstPage": first == nil}
			if cursor != nil && *cursor != "" {
				vars["after"] = *cursor
			}
			if err := ghGraphql(pullRequestListQuery(mergeQueue, states), vars, id, &data); err != nil {
				return nil, err
			}
			if first == nil {
				h := data.head
				first = &h
			}
			if data.Repository == nil {
				return nil, repoMissing(id)
			}
			if trunk == "" && data.Repository.DefaultBranchRef != nil {
				trunk = data.Repository.DefaultBranchRef.Name
			}
			return &data.Repository.PullRequests, nil
		})
	if err != nil {
		return nil, err
	}
	viewer := ""
	var viewerAvatar *string
	if first.Viewer != nil {
		viewer, viewerAvatar = first.Viewer.Login, first.Viewer.AvatarURL
	}
	requested := map[int]bool{}
	if first.ReviewRequested != nil {
		for _, n := range first.ReviewRequested.Nodes {
			if n != nil && n.Number != nil {
				requested[*n.Number] = true
			}
		}
	}
	inbox := &Inbox{Viewer: viewer, ViewerAvatarURL: viewerAvatar, NeedsReview: []PullRequestSummary{},
		Mine: []PullRequestSummary{}, Others: []PullRequestSummary{}, Next: next, Total: total, Trunk: trunk}
	// A pull request of yours that also asks you to review it is yours.
	for _, p := range pulls {
		pr := mapSummary(p, viewer, requested)
		switch {
		case pr.IsMine:
			inbox.Mine = append(inbox.Mine, pr)
		case pr.ReviewRequested:
			inbox.NeedsReview = append(inbox.NeedsReview, pr)
		default:
			inbox.Others = append(inbox.Others, pr)
		}
	}
	return inbox, nil
}

func fetchIssuesByState(id *Identity, states []string, limit int) ([]IssueRow, int, error) {
	found, total, _, err := collectPages(limit, 100, nil, func(r *rawIssue) int { return r.Number },
		func(n int, after *string) (*countedPage[rawIssue], error) {
			var data struct {
				Repository *struct {
					Issues countedPage[rawIssue] `json:"issues"`
				} `json:"repository"`
			}
			vars := map[string]any{"owner": id.Owner, "repo": id.Repo, "first": n}
			if after != nil && *after != "" {
				vars["after"] = *after
			}
			if err := ghGraphql(issueListByStateQuery(states), vars, id, &data); err != nil {
				return nil, err
			}
			if data.Repository == nil {
				return nil, repoMissing(id)
			}
			return &data.Repository.Issues, nil
		})
	if err != nil {
		return nil, 0, err
	}
	rows := make([]IssueRow, 0, len(found))
	for _, r := range found {
		rows = append(rows, mapIssueRow(r))
	}
	return rows, total, nil
}

var typedNumberPattern = regexp.MustCompile(`^#?(\d+)$`)

func typedNumber(query string) (int, bool) {
	m := typedNumberPattern.FindStringSubmatch(strings.TrimSpace(query))
	if m == nil {
		return 0, false
	}
	n, ok := parseInt(m[1])
	return n, ok
}

func searchPullRequests(id *Identity, query string) ([]PullRequestSummary, error) {
	mergeQueue, err := hasMergeQueue(id)
	if err != nil {
		return nil, err
	}
	var found struct {
		Viewer rawActor `json:"viewer"`
		Search struct {
			Nodes []*rawSummary `json:"nodes"`
		} `json:"search"`
	}
	var exact *rawSummary
	var wg sync.WaitGroup
	var exactErr error
	if number, ok := typedNumber(query); ok {
		wg.Add(1)
		go func() {
			defer wg.Done()
			var data struct {
				Repository *struct {
					PullRequest *rawSummary `json:"pullRequest"`
				} `json:"repository"`
			}
			exactErr = ghGraphql(pullRequestByNumberQuery(mergeQueue), map[string]any{"owner": id.Owner, "repo": id.Repo, "number": number}, id, &data)
			if exactErr == nil && data.Repository != nil {
				exact = data.Repository.PullRequest
			}
			if isNotFound(exactErr) {
				exactErr = nil
			}
		}()
	}
	err = ghGraphql(pullRequestSearchQuery(mergeQueue), map[string]any{
		"search": fmt.Sprintf("repo:%s is:pr %s sort:updated-desc", id.slug(), strings.TrimSpace(query)), "first": searchLimit}, id, &found)
	wg.Wait()
	if err != nil {
		return nil, err
	}
	if exactErr != nil {
		return nil, exactErr
	}
	out := []PullRequestSummary{}
	if exact != nil {
		out = append(out, mapSummary(exact, found.Viewer.Login, nil))
	}
	for _, n := range found.Search.Nodes {
		if n == nil || n.Number == 0 || (exact != nil && n.Number == exact.Number) {
			continue
		}
		out = append(out, mapSummary(n, found.Viewer.Login, nil))
	}
	return out, nil
}

func searchIssues(id *Identity, query string) ([]IssueRow, error) {
	var found struct {
		Search struct {
			Nodes []*rawIssue `json:"nodes"`
		} `json:"search"`
	}
	var exact *rawIssue
	var exactErr error
	var wg sync.WaitGroup
	if number, ok := typedNumber(query); ok {
		wg.Add(1)
		go func() {
			defer wg.Done()
			var data struct {
				Repository *struct {
					Issue *rawIssue `json:"issue"`
				} `json:"repository"`
			}
			exactErr = ghGraphql(issueByNumberQuery, map[string]any{"owner": id.Owner, "repo": id.Repo, "number": number}, id, &data)
			if exactErr == nil && data.Repository != nil {
				exact = data.Repository.Issue
			}
			if isNotFound(exactErr) {
				exactErr = nil
			}
		}()
	}
	err := ghGraphql(issueSearchQuery, map[string]any{
		"search": fmt.Sprintf("repo:%s is:issue %s sort:updated-desc", id.slug(), strings.TrimSpace(query)), "first": searchLimit}, id, &found)
	wg.Wait()
	if err != nil {
		return nil, err
	}
	if exactErr != nil {
		return nil, exactErr
	}
	out := []IssueRow{}
	if exact != nil {
		out = append(out, mapIssueRow(exact))
	}
	for _, n := range found.Search.Nodes {
		if n == nil || n.Number == 0 || (exact != nil && n.Number == exact.Number) {
			continue
		}
		out = append(out, mapIssueRow(n))
	}
	return out, nil
}

func fetchPullRequestFreshness(id *Identity, number int) (*PullRequestFreshness, error) {
	mergeQueue, err := hasMergeQueue(id)
	if err != nil {
		return nil, err
	}
	var data struct {
		Repository *struct {
			PullRequest *struct {
				HeadRefOid      string                  `json:"headRefOid"`
				UpdatedAt       string                  `json:"updatedAt"`
				State           string                  `json:"state"`
				IsDraft         bool                    `json:"isDraft"`
				MergeQueueEntry *struct{ State string } `json:"mergeQueueEntry"`
			} `json:"pullRequest"`
		} `json:"repository"`
	}
	if err := ghGraphql(pullRequestFreshnessQuery(mergeQueue), map[string]any{"owner": id.Owner, "repo": id.Repo, "number": number}, id, &data); err != nil {
		return nil, err
	}
	if data.Repository == nil || data.Repository.PullRequest == nil {
		return nil, &Error{"not-found", fmt.Sprintf("Pull request #%d not found", number)}
	}
	pr := data.Repository.PullRequest
	out := &PullRequestFreshness{HeadSha: pr.HeadRefOid, UpdatedAt: pr.UpdatedAt, State: pr.State, IsDraft: pr.IsDraft}
	if pr.MergeQueueEntry != nil {
		out.QueueEntryState = &pr.MergeQueueEntry.State
	}
	return out, nil
}

func fetchPullRequest(id *Identity, number int) (*PullRequestDetail, error) {
	mergeQueue, err := hasMergeQueue(id)
	if err != nil {
		return nil, err
	}
	var data struct {
		Viewer     rawActor `json:"viewer"`
		Repository *struct {
			PullRequest *rawDetail `json:"pullRequest"`
		} `json:"repository"`
	}
	if err := ghGraphql(pullRequestDetailQuery(mergeQueue), map[string]any{"owner": id.Owner, "repo": id.Repo, "number": number}, id, &data); err != nil {
		return nil, err
	}
	if data.Repository == nil || data.Repository.PullRequest == nil {
		return nil, &Error{"not-found", fmt.Sprintf("Pull request #%d not found", number)}
	}
	pr := data.Repository.PullRequest
	summary := mapSummary(&pr.rawSummary, data.Viewer.Login, nil)
	var entryState *string
	if pr.MergeQueueEntry != nil {
		entryState = &pr.MergeQueueEntry.State
	}
	detail := &PullRequestDetail{
		PullRequestSummary: summary, Body: deref(pr.Body), BaseSha: pr.BaseRefOid, HeadSha: pr.HeadRefOid,
		ViewerCanUpdate: pr.ViewerCanUpdate, Viewer: data.Viewer.Login, ViewerAvatarURL: data.Viewer.AvatarURL,
		Merge: deriveMergeStatus(mergeSignals{mergeable: pr.Mergeable, mergeStateStatus: pr.MergeStateStatus, isDraft: pr.IsDraft,
			reviewDecision: summary.ReviewDecision, checksState: summary.ChecksState, viewerCanMergeAsAdmin: pr.ViewerCanMergeAsAdmin,
			isMergeQueueEnabled: deref(pr.IsMergeQueueEnabled), isInMergeQueue: deref(pr.IsInMergeQueue),
			mergeQueueEntryState: entryState, autoMergeRequested: pr.AutoMergeRequest != nil}),
		Threads: []ReviewThread{}, Timeline: mapTimeline(pr.Timeline), Checks: []CheckRun{},
	}
	if pr.ReviewThreads != nil {
		for _, t := range pr.ReviewThreads.Nodes {
			if t != nil {
				detail.Threads = append(detail.Threads, mapThread(t))
			}
		}
	}
	if pr.Commits != nil && len(pr.Commits.Nodes) > 0 && pr.Commits.Nodes[0] != nil {
		if rollup := pr.Commits.Nodes[0].Commit.StatusCheckRollup; rollup != nil && rollup.Contexts != nil {
			for _, c := range rollup.Contexts.Nodes {
				if c == nil {
					continue
				}
				if check := mapCheck(c); check != nil {
					detail.Checks = append(detail.Checks, *check)
				}
			}
		}
	}
	return detail, nil
}

func fetchPullRequestFiles(id *Identity, number int) ([]PullRequestFile, error) {
	var raw []struct {
		Filename         string `json:"filename"`
		PreviousFilename string `json:"previous_filename"`
		Status           string `json:"status"`
		Additions        int    `json:"additions"`
		Deletions        int    `json:"deletions"`
	}
	if err := ghRest(fmt.Sprintf("repos/%s/pulls/%d/files?per_page=100", id.slug(), number), id, restOptions{paginate: true}, &raw); err != nil {
		return nil, err
	}
	out := []PullRequestFile{}
	for i, f := range raw {
		if i >= maxDiffFiles {
			break
		}
		status := "M"
		switch f.Status {
		case "added":
			status = "A"
		case "removed":
			status = "D"
		case "renamed", "copied":
			status = "R"
		}
		out = append(out, PullRequestFile{Path: f.Filename, Status: status, OldPath: f.PreviousFilename, Additions: f.Additions, Deletions: f.Deletions})
	}
	return out, nil
}

type IssuePage struct {
	Group string `json:"group"`
	After string `json:"after"`
}

func fetchIssues(id *Identity, page *IssuePage) (*IssueList, error) {
	vars := map[string]any{"owner": id.Owner, "repo": id.Repo, "first": issueListLimit,
		"assigned":     fmt.Sprintf("repo:%s is:issue is:open assignee:@me sort:updated-desc", id.slug()),
		"withOpen":     page == nil || page.Group == "open",
		"withAssigned": page == nil || page.Group == "assigned"}
	if page != nil {
		vars[page.Group+"After"] = page.After
	}
	type conn struct {
		Nodes    []*rawIssue  `json:"nodes"`
		PageInfo *rawPageInfo `json:"pageInfo"`
	}
	var data struct {
		Repository *struct {
			Issues *conn `json:"issues"`
		} `json:"repository"`
		Assigned *conn `json:"assigned"`
	}
	if err := ghGraphql(issueListQuery, vars, id, &data); err != nil {
		return nil, err
	}
	if data.Repository == nil {
		return nil, repoMissing(id)
	}
	rows := func(c *conn) []IssueRow {
		out := []IssueRow{}
		if c != nil {
			for _, n := range c.Nodes {
				if n != nil {
					out = append(out, mapIssueRow(n))
				}
			}
		}
		return out
	}
	page2 := func(c *conn) *string {
		if c == nil {
			return nil
		}
		return nextCursor(c.PageInfo)
	}
	assigned := rows(data.Assigned)
	mine := map[int]bool{}
	for _, a := range assigned {
		mine[a.Number] = true
	}
	open := []IssueRow{}
	for _, o := range rows(data.Repository.Issues) {
		if !mine[o.Number] {
			open = append(open, o)
		}
	}
	return &IssueList{Assigned: assigned, Open: open, AssignedNext: page2(data.Assigned), OpenNext: page2(data.Repository.Issues)}, nil
}

func fetchIssue(id *Identity, number int) (*IssueDetail, error) {
	var data struct {
		Viewer     rawActor `json:"viewer"`
		Repository *struct {
			Issue *rawIssue `json:"issue"`
		} `json:"repository"`
	}
	if err := ghGraphql(issueDetailQuery, map[string]any{"owner": id.Owner, "repo": id.Repo, "number": number}, id, &data); err != nil {
		return nil, err
	}
	if data.Repository == nil || data.Repository.Issue == nil {
		return nil, &Error{"not-found", fmt.Sprintf("Issue #%d not found", number)}
	}
	issue := data.Repository.Issue
	detail := &IssueDetail{IssueRow: mapIssueRow(issue), Body: deref(issue.Body), Labels: labels(issue.Labels), Assignees: []string{},
		Timeline: mapTimeline(issue.Timeline), Viewer: data.Viewer.Login, ViewerAvatarURL: data.Viewer.AvatarURL}
	if issue.Comments != nil {
		detail.CommentCount = issue.Comments.TotalCount
	}
	if issue.Assignees != nil {
		for _, a := range issue.Assignees.Nodes {
			if a != nil {
				detail.Assignees = append(detail.Assignees, a.Login)
			}
		}
	}
	return detail, nil
}

// listPrs drops pull requests from forks, which can carry the same head branch name as a local one.
func listPrs(id *Identity, filters, fields []string, cwd string, v any) {
	args := append([]string{"pr", "list", "--repo", id.slug()}, filters...)
	args = append(args, "--json", strings.Join(append(fields, "isCrossRepository"), ","))
	raw, err := runGh(args, ghOptions{identity: id, cwd: cwd})
	if err != nil {
		return
	}
	var rows []map[string]json.RawMessage
	if json.Unmarshal([]byte(strings.TrimSpace(raw)), &rows) != nil {
		return
	}
	kept := []map[string]json.RawMessage{}
	for _, r := range rows {
		if string(r["isCrossRepository"]) != "true" {
			kept = append(kept, r)
		}
	}
	b, _ := json.Marshal(kept)
	_ = json.Unmarshal(b, v)
}

func findPullRequestForBranch(id *Identity, branch, cwd string) *int {
	var prs []struct {
		Number int    `json:"number"`
		State  string `json:"state"`
	}
	listPrs(id, []string{"--head", branch, "--state", "all", "--limit", "10"}, []string{"number", "state"}, cwd, &prs)
	for _, p := range prs {
		if p.State == "OPEN" {
			return &p.Number
		}
	}
	if len(prs) > 0 {
		return &prs[0].Number
	}
	return nil
}

type prBranch struct {
	Number      int    `json:"number"`
	HeadRefName string `json:"headRefName"`
}

func fetchOpenPullRequestBranches(id *Identity, cwd string) []prBranch {
	var prs []prBranch
	listPrs(id, []string{"--state", "open", "--limit", fmt.Sprint(prListLimit)}, []string{"number", "headRefName"}, cwd, &prs)
	return prs
}

func fetchUserRepos() ([]RepoSummary, error) {
	var raw []rawRepo
	if err := ghRest("user/repos?per_page=100&sort=pushed&affiliation=owner,collaborator,organization_member", nil, restOptions{}, &raw); err != nil {
		return nil, err
	}
	out := []RepoSummary{}
	for _, r := range raw {
		out = append(out, r.summary(defaultHost))
	}
	return out, nil
}

type rawRepo struct {
	FullName    string  `json:"full_name"`
	Description *string `json:"description"`
	Private     bool    `json:"private"`
}

func (r rawRepo) summary(host string) RepoSummary {
	owner, repo, _ := strings.Cut(r.FullName, "/")
	if i := strings.Index(repo, "/"); i >= 0 {
		repo = repo[:i]
	}
	return RepoSummary{Identity: Identity{Host: host, Owner: owner, Repo: repo}, Description: r.Description, IsPrivate: r.Private}
}

func fetchRepo(id *Identity) (*RepoSummary, error) {
	var raw rawRepo
	if err := ghRest("repos/"+id.slug(), id, restOptions{}, &raw); err != nil {
		return nil, err
	}
	s := raw.summary(id.Host)
	return &s, nil
}
