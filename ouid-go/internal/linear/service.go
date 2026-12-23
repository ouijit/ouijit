package linear

import (
	"crypto/rand"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"sync"

	"github.com/ouijit/ouijit/ouid-go/internal/api"
	"github.com/ouijit/ouijit/ouid-go/internal/auth"
	"github.com/ouijit/ouijit/ouid-go/internal/board"
	"github.com/ouijit/ouijit/ouid-go/internal/github"
	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
	"github.com/ouijit/ouijit/ouid-go/internal/store"
)

const (
	groupLimit  = 50
	searchLimit = 30
)

func enabled(project string) bool {
	raw, ok := store.GlobalSetting("experimental:" + project)
	if !ok || raw == "" {
		return false
	}
	var flags map[string]any
	if json.Unmarshal([]byte(raw), &flags) != nil {
		return false
	}
	on, _ := flags["linear"].(bool)
	return on
}

// Connection is whether a key works and who it belongs to; never the key.
type Connection struct {
	Connected bool    `json:"connected"`
	Reason    string  `json:"reason,omitempty"`
	Message   string  `json:"message,omitempty"`
	Viewer    *Viewer `json:"viewer,omitempty"`
	Storage   string  `json:"storage,omitempty"`
	Source    string  `json:"source,omitempty"`
	Masked    string  `json:"masked,omitempty"`
}

func GetConnection(project string, recheck bool) Connection {
	c := readCredential(project)
	if c == nil {
		return Connection{Reason: "no-credential"}
	}
	viewer, err := resolveViewer(project, recheck)
	standing := Connection{Storage: c.storage, Source: c.source}
	if c.storage != "relayed" {
		standing.Masked = maskCredential(c.apiKey)
	}
	if err != nil {
		standing.Reason, standing.Message = err.Kind, err.Message
		if err.Kind == "unauthorized" {
			standing.Message += " " + whereToFix(c)
		}
		return standing
	}
	if viewer == nil {
		return Connection{Reason: "no-credential"}
	}
	standing.Connected, standing.Viewer = true, viewer
	return standing
}

func whereToFix(c *credential) string {
	if c.storage == "environment" {
		return "Check LINEAR_API_KEY."
	}
	if c.source == "project" {
		return "Check it in Project Settings."
	}
	return "Check it in App Settings."
}

func requireKey(project string) (string, error) {
	if !enabled(project) {
		return "", &Error{Kind: "no-credential", Message: "Linear isn't enabled for this project."}
	}
	c := readCredential(project)
	if c == nil {
		return "", &Error{Kind: "no-credential", Message: "No API key. Add one in App Settings."}
	}
	return c.apiKey, nil
}

type Team struct {
	ID            string `json:"id"`
	Key           string `json:"key"`
	Name          string `json:"name"`
	TriageEnabled bool   `json:"triageEnabled"`
}

type RepoLabel struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type Scope struct {
	Kind    string `json:"kind"`
	LabelID string `json:"labelId,omitempty"`
	TeamID  string `json:"teamId,omitempty"`
	Name    string `json:"name"`
}

type projectScope struct {
	WorkspaceID string `json:"workspaceId"`
	Scope       *Scope `json:"scope"`
}

func readScope(project string) *projectScope {
	raw, _ := store.GlobalSetting("linear:" + project)
	if raw == "" {
		return nil
	}
	var s projectScope
	if json.Unmarshal([]byte(raw), &s) != nil || s.WorkspaceID == "" || s.Scope == nil {
		return nil
	}
	return &s
}

func writeScope(project string, s *projectScope) error {
	value := ""
	if s != nil {
		b, _ := json.Marshal(s)
		value = string(b)
	}
	return store.SetGlobalSetting("linear:"+project, value)
}

// scopeFilter is and-ed into every group's filter. labels is a collection
// filter, so membership is some; a bare id there reads the same and is not.
func scopeFilter(s *Scope) map[string]any {
	if s.Kind == "repo-label" {
		return map[string]any{"labels": map[string]any{"some": map[string]any{"id": map[string]any{"eq": s.LabelID}}}}
	}
	return map[string]any{"team": map[string]any{"id": map[string]any{"eq": s.TeamID}}}
}

type scopeOptions struct {
	teams  []Team
	labels []RepoLabel
}

// The key's teams and repo labels change when someone adds one, not between
// two reads; kept until the credential changes or a recheck.
var (
	optionsMu sync.Mutex
	options   = map[string]*scopeOptions{}
)

func invalidateOptions(project string) {
	optionsMu.Lock()
	defer optionsMu.Unlock()
	if project != "" {
		delete(options, project)
	} else {
		options = map[string]*scopeOptions{}
	}
}

func getScopeOptions(project string) (*scopeOptions, error) {
	optionsMu.Lock()
	if o, ok := options[project]; ok {
		optionsMu.Unlock()
		return o, nil
	}
	optionsMu.Unlock()
	c := readCredential(project)
	if c == nil {
		return nil, &Error{Kind: "no-credential", Message: "No API key."}
	}
	var data struct {
		Teams       nodes[Team]      `json:"teams"`
		IssueLabels nodes[RepoLabel] `json:"issueLabels"`
	}
	if err := request(c.apiKey, scopeOptionsQuery, nil, true, &data); err != nil {
		return nil, err
	}
	o := &scopeOptions{teams: data.Teams.list(), labels: data.IssueLabels.list()}
	optionsMu.Lock()
	options[project] = o
	optionsMu.Unlock()
	return o, nil
}

type nodes[T any] struct {
	Nodes    []*T `json:"nodes"`
	PageInfo *struct {
		HasNextPage bool    `json:"hasNextPage"`
		EndCursor   *string `json:"endCursor"`
	} `json:"pageInfo"`
}

func (n *nodes[T]) list() []T {
	out := []T{}
	if n == nil {
		return out
	}
	for _, x := range n.Nodes {
		if x != nil {
			out = append(out, *x)
		}
	}
	return out
}

func (n *nodes[T]) next() *string {
	if n != nil && n.PageInfo != nil && n.PageInfo.HasNextPage {
		return n.PageInfo.EndCursor
	}
	return nil
}

func describe(err error) (string, string) {
	var le *Error
	if errors.As(err, &le) {
		return le.Message, le.Kind
	}
	log.Warn("unexpected Linear failure")
	return "Something went wrong. Try again.", ""
}

// GetAvailability is what the panel needs to draw the Linear half. A scope
// stored under another workspace is dropped: its ids mean nothing to this key.
func GetAvailability(project string, recheck bool) map[string]any {
	empty := func(c Connection) map[string]any {
		out := connectionMap(c)
		out["repoLabels"], out["teams"] = []RepoLabel{}, []Team{}
		return out
	}
	if !enabled(project) {
		return empty(Connection{Reason: "flag-off"})
	}
	if recheck {
		invalidateOptions(project)
	}
	c := GetConnection(project, recheck)
	if !c.Connected || c.Viewer == nil {
		return empty(c)
	}
	opts, err := getScopeOptions(project)
	if err != nil {
		message, reason := describe(err)
		c.Connected, c.Message = false, message
		if reason != "" {
			c.Reason = reason
		}
		return empty(c)
	}
	stored := readScope(project)
	if stored != nil && stored.WorkspaceID != c.Viewer.WorkspaceID {
		_ = writeScope(project, nil)
	}
	out := connectionMap(c)
	if stored != nil && stored.WorkspaceID == c.Viewer.WorkspaceID {
		out["scope"] = stored.Scope
	}
	if slug := strings.ToLower(github.RepoSlug(project)); slug != "" {
		for _, l := range opts.labels {
			if strings.ToLower(l.Name) == slug {
				out["suggestedLabel"] = l
				break
			}
		}
	}
	out["repoLabels"], out["teams"] = opts.labels, opts.teams
	return out
}

func connectionMap(c Connection) map[string]any {
	b, _ := json.Marshal(c)
	var out map[string]any
	_ = json.Unmarshal(b, &out)
	return out
}

func setScope(project string, s *Scope) map[string]any {
	viewer, err := resolveViewer(project, false)
	if viewer == nil || err != nil {
		return map[string]any{"success": false, "error": "This API key isn't working."}
	}
	var ps *projectScope
	if s != nil {
		ps = &projectScope{WorkspaceID: viewer.WorkspaceID, Scope: s}
	}
	if err := writeScope(project, ps); err != nil {
		return map[string]any{"success": false, "error": err.Error()}
	}
	return map[string]any{"success": true}
}

func scoped(project string) (string, *Scope, error) {
	key, err := requireKey(project)
	if err != nil {
		return "", nil, err
	}
	viewer, verr := resolveViewer(project, false)
	if verr != nil {
		return "", nil, verr
	}
	if viewer == nil {
		return "", nil, &Error{Kind: "no-credential", Message: "No API key."}
	}
	stored := readScope(project)
	if stored == nil || stored.WorkspaceID != viewer.WorkspaceID {
		return "", nil, nil
	}
	return key, stored.Scope, nil
}

type user struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	DisplayName string `json:"displayName"`
	AvatarURL   string `json:"avatarUrl,omitempty"`
}

type rawUser struct {
	ID, Name, DisplayName string
	AvatarURL             *string `json:"avatarUrl"`
}

func (u *rawUser) user() *user {
	if u == nil {
		return nil
	}
	out := &user{ID: u.ID, Name: u.Name, DisplayName: u.DisplayName}
	if u.AvatarURL != nil {
		out.AvatarURL = *u.AvatarURL
	}
	return out
}

type workflowState struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Type  string `json:"type"`
	Color string `json:"color"`
}

type rawState struct {
	workflowState
	Position *float64 `json:"position"`
}

type teamRef struct {
	ID   string `json:"id"`
	Key  string `json:"key"`
	Name string `json:"name"`
}

type cycle struct {
	ID     string `json:"id"`
	Number int    `json:"number"`
	Name   string `json:"name,omitempty"`
}

type rawIssue struct {
	ID            string   `json:"id"`
	Identifier    string   `json:"identifier"`
	Title         string   `json:"title"`
	URL           string   `json:"url"`
	CreatedAt     string   `json:"createdAt"`
	UpdatedAt     string   `json:"updatedAt"`
	Priority      float64  `json:"priority"`
	PriorityLabel string   `json:"priorityLabel"`
	Estimate      *float64 `json:"estimate"`
	BranchName    string   `json:"branchName"`
	State         rawState `json:"state"`
	Team          teamRef  `json:"team"`
	Assignee      *rawUser `json:"assignee"`
	Creator       *rawUser `json:"creator"`
	Cycle         *struct {
		ID     string  `json:"id"`
		Number int     `json:"number"`
		Name   *string `json:"name"`
	} `json:"cycle"`
}

type IssueSummary struct {
	ID            string        `json:"id"`
	Identifier    string        `json:"identifier"`
	Title         string        `json:"title"`
	URL           string        `json:"url"`
	CreatedAt     string        `json:"createdAt"`
	UpdatedAt     string        `json:"updatedAt"`
	Priority      float64       `json:"priority"`
	PriorityLabel string        `json:"priorityLabel"`
	State         workflowState `json:"state"`
	Team          teamRef       `json:"team"`
	BranchName    string        `json:"branchName"`
	Assignee      *user         `json:"assignee,omitempty"`
	Creator       *user         `json:"creator,omitempty"`
	Estimate      *float64      `json:"estimate,omitempty"`
	Cycle         *cycle        `json:"cycle,omitempty"`
}

func (r *rawIssue) summary() IssueSummary {
	s := IssueSummary{ID: r.ID, Identifier: r.Identifier, Title: r.Title, URL: r.URL, CreatedAt: r.CreatedAt,
		UpdatedAt: r.UpdatedAt, Priority: r.Priority, PriorityLabel: r.PriorityLabel, State: r.State.workflowState,
		Team: r.Team, BranchName: r.BranchName, Assignee: r.Assignee.user(), Creator: r.Creator.user(), Estimate: r.Estimate}
	if r.Cycle != nil {
		s.Cycle = &cycle{ID: r.Cycle.ID, Number: r.Cycle.Number}
		if r.Cycle.Name != nil {
			s.Cycle.Name = *r.Cycle.Name
		}
	}
	return s
}

func summaries(n *nodes[rawIssue]) []IssueSummary {
	out := []IssueSummary{}
	for _, r := range n.list() {
		out = append(out, r.summary())
	}
	return out
}

func fetchGroupPage(key string, s *Scope, group string, after string) (map[string]any, error) {
	vars := map[string]any{"scope": scopeFilter(s), "first": groupLimit}
	if after != "" {
		vars["after"] = after
	}
	var data struct {
		Issues *nodes[rawIssue] `json:"issues"`
	}
	if err := request(key, issueGroupQuery(group), vars, true, &data); err != nil {
		return nil, err
	}
	return map[string]any{"issues": summaries(data.Issues), "next": data.Issues.next()}, nil
}

// fetchGroups reads the four groups at once; an issue belongs to the first
// group that has it, which no filter can say about lists not yet fetched.
func fetchGroups(key string, s *Scope, teams []Team) (map[string]any, error) {
	var data struct {
		Triage   *nodes[rawIssue] `json:"triage"`
		Started  *nodes[rawIssue] `json:"started"`
		Assigned *nodes[rawIssue] `json:"assigned"`
		Cycle    *nodes[rawIssue] `json:"cycle"`
	}
	if err := request(key, issueGroupsQuery, map[string]any{"scope": scopeFilter(s), "first": groupLimit}, true, &data); err != nil {
		return nil, err
	}
	cycleRows, cycleNext, fallback := summaries(data.Cycle), data.Cycle.next(), false
	if len(cycleRows) == 0 {
		page, err := fetchGroupPage(key, s, "incomplete", "")
		if err != nil {
			return nil, err
		}
		cycleRows, cycleNext, fallback = page["issues"].([]IssueSummary), page["next"].(*string), true
	}
	claimed := map[string]bool{}
	take := func(rows []IssueSummary) []IssueSummary {
		kept := []IssueSummary{}
		for _, r := range rows {
			if !claimed[r.ID] {
				claimed[r.ID] = true
				kept = append(kept, r)
			}
		}
		return kept
	}
	triage := false
	for _, t := range teams {
		if (s.Kind != "team" || t.ID == s.TeamID) && t.TriageEnabled {
			triage = true
		}
	}
	return map[string]any{
		"triage": take(summaries(data.Triage)), "started": take(summaries(data.Started)),
		"assigned": take(summaries(data.Assigned)), "cycle": take(cycleRows),
		"next": map[string]*string{"triage": data.Triage.next(), "started": data.Started.next(),
			"assigned": data.Assigned.next(), "cycle": cycleNext},
		"cycleIsFallback": fallback, "triageEnabled": triage,
	}, nil
}

type issueRef struct {
	ID          string `json:"id"`
	Identifier  string `json:"identifier"`
	Title       string `json:"title"`
	Description string `json:"description"`
	URL         string `json:"url"`
	BranchName  string `json:"branchName"`
}

func fetchIssueRef(key, id string) (*issueRef, error) {
	var data struct {
		Issue *struct {
			issueRef
			Description *string `json:"description"`
		} `json:"issue"`
	}
	if err := request(key, issueRefQuery, map[string]any{"id": id}, true, &data); err != nil {
		return nil, err
	}
	if data.Issue == nil {
		return nil, &Error{Kind: "not-found", Message: id + " doesn't exist in Linear."}
	}
	ref := data.Issue.issueRef
	if data.Issue.Description != nil {
		ref.Description = *data.Issue.Description
	}
	return &ref, nil
}

func fetchIssue(key, id string) (map[string]any, error) {
	var data struct {
		Viewer rawUser `json:"viewer"`
		Issue  *struct {
			rawIssue
			Description *string `json:"description"`
			Labels      *nodes[struct {
				ID    string `json:"id"`
				Name  string `json:"name"`
				Color string `json:"color"`
			}] `json:"labels"`
			Comments *nodes[struct {
				ID        string   `json:"id"`
				Body      string   `json:"body"`
				CreatedAt string   `json:"createdAt"`
				URL       string   `json:"url"`
				User      *rawUser `json:"user"`
			}] `json:"comments"`
			Team struct {
				teamRef
				States *nodes[rawState] `json:"states"`
			} `json:"team"`
		} `json:"issue"`
	}
	if err := request(key, issueDetailQuery, map[string]any{"id": id}, true, &data); err != nil {
		return nil, err
	}
	if data.Issue == nil {
		return nil, &Error{Kind: "not-found", Message: id + " doesn't exist in Linear."}
	}
	issue := data.Issue
	issue.rawIssue.Team = issue.Team.teamRef
	out := connectionMapOf(issue.rawIssue.summary())
	out["description"] = ""
	if issue.Description != nil {
		out["description"] = *issue.Description
	}
	out["labels"] = issue.Labels.list()
	comments := []map[string]any{}
	for _, c := range issue.Comments.list() {
		item := map[string]any{"id": c.ID, "kind": "comment", "author": "Unknown", "body": c.Body, "createdAt": c.CreatedAt, "url": c.URL}
		if c.User != nil {
			item["author"] = c.User.DisplayName
			if c.User.AvatarURL != nil && *c.User.AvatarURL != "" {
				item["authorAvatarUrl"] = *c.User.AvatarURL
			}
		}
		comments = append(comments, item)
	}
	out["comments"] = comments
	states := issue.Team.States.list()
	sort.SliceStable(states, func(i, j int) bool { return deref(states[i].Position) < deref(states[j].Position) })
	ws := []workflowState{}
	for _, s := range states {
		ws = append(ws, s.workflowState)
	}
	out["workflowStates"] = ws
	out["viewer"] = data.Viewer.user()
	return out, nil
}

func deref(f *float64) float64 {
	if f == nil {
		return 0
	}
	return *f
}

func connectionMapOf(v any) map[string]any {
	b, _ := json.Marshal(v)
	var out map[string]any
	_ = json.Unmarshal(b, &out)
	return out
}

func failure(err error) map[string]any {
	message, _ := describe(err)
	return map[string]any{"success": false, "error": message}
}

func comment(project, issueID, body string) map[string]any {
	key, err := requireKey(project)
	if err != nil {
		return failure(err)
	}
	var data struct {
		CommentCreate struct{ Success bool } `json:"commentCreate"`
	}
	if err := request(key, createCommentMutation, map[string]any{"issueId": issueID, "body": body}, false, &data); err != nil {
		return failure(err)
	}
	if !data.CommentCreate.Success {
		return failure(&Error{Kind: "unknown", Message: "Linear rejected the comment."})
	}
	return map[string]any{"success": true}
}

func moveIssue(project, issueID, stateID string) map[string]any {
	key, err := requireKey(project)
	if err != nil {
		return failure(err)
	}
	var data struct {
		IssueUpdate struct{ Success bool } `json:"issueUpdate"`
	}
	if err := request(key, setStateMutation, map[string]any{"id": issueID, "stateId": stateID}, true, &data); err != nil {
		return failure(err)
	}
	if !data.IssueUpdate.Success {
		return failure(&Error{Kind: "unknown", Message: "Linear rejected the status change."})
	}
	return map[string]any{"success": true}
}

type Draft struct {
	ID          string `json:"id"`
	ProjectPath string `json:"projectPath"`
	IssueID     string `json:"issueId"`
	Body        string `json:"body"`
	Origin      string `json:"origin"`
	CreatedAt   string `json:"createdAt"`
}

const draftColumns = `id, project_path, issue_id, body, origin, created_at`

func scanDrafts(rows *sql.Rows, err error) ([]Draft, error) {
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Draft{}
	for rows.Next() {
		var d Draft
		if err := rows.Scan(&d.ID, &d.ProjectPath, &d.IssueID, &d.Body, &d.Origin, &d.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

func listDrafts(project, issueID string) ([]Draft, error) {
	return scanDrafts(store.DB().Query(`SELECT `+draftColumns+` FROM linear_comment_drafts
		WHERE project_path = ? AND issue_id = ? ORDER BY created_at`, project, issueID))
}

// findDraft is scoped to the project: a draft id is guessable, and a sandboxed
// caller's token is good for one project.
func findDraft(project, id string) (*Draft, error) {
	drafts, err := scanDrafts(store.DB().Query(`SELECT `+draftColumns+` FROM linear_comment_drafts
		WHERE project_path = ? AND id = ?`, project, id))
	if err != nil || len(drafts) == 0 {
		return nil, err
	}
	return &drafts[0], nil
}

func saveDraft(project, issueID, body, origin string) (*Draft, error) {
	id := uuid()
	if _, err := store.DB().Exec(`INSERT INTO linear_comment_drafts (id, project_path, issue_id, body, origin)
         VALUES (?, ?, ?, ?, ?)`, id, project, issueID, body, origin); err != nil {
		return nil, err
	}
	return findDraft(project, id)
}

func discardDraft(project, id string) (map[string]any, error) {
	d, err := findDraft(project, id)
	if err != nil {
		return nil, err
	}
	if d == nil {
		return map[string]any{"success": false}, nil
	}
	if _, err := store.DB().Exec(`DELETE FROM linear_comment_drafts WHERE id = ?`, id); err != nil {
		return nil, err
	}
	return map[string]any{"success": true, "issueId": d.IssueID}, nil
}

func sendDraft(project, id string) (map[string]any, error) {
	d, err := findDraft(project, id)
	if err != nil {
		return nil, err
	}
	if d == nil {
		return map[string]any{"success": false, "error": "This comment no longer exists."}, nil
	}
	result := comment(project, d.IssueID, d.Body)
	if result["success"] != true {
		return result, nil
	}
	_, err = store.DB().Exec(`DELETE FROM linear_comment_drafts WHERE id = ?`, id)
	return map[string]any{"success": true}, err
}

var uuidPattern = regexp.MustCompile(`(?i)^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

// resolveIssueID: drafts are keyed by id, since an issue that changes team
// changes identifier; the CLI holds the identifier.
func resolveIssueID(project, idOrIdentifier string) (string, error) {
	key, err := requireKey(project)
	if err != nil {
		return "", err
	}
	if uuidPattern.MatchString(idOrIdentifier) {
		return strings.ToLower(idOrIdentifier), nil
	}
	ref, err := fetchIssueRef(key, idOrIdentifier)
	if err != nil {
		return "", err
	}
	return ref.ID, nil
}

func claimedBy(project, issueID string, except int) int {
	var n int
	err := store.DB().QueryRow(`SELECT task_number FROM tasks WHERE project_path = ? AND linear_issue_id = ?
		AND task_number != ? AND trashed_at IS NULL ORDER BY sort_order, id LIMIT 1`, project, issueID, except).Scan(&n)
	if err != nil {
		return 0
	}
	return n
}

func setTaskIssue(project string, task int, ref *issueRef) map[string]any {
	if board.GetTask(project, task) == nil {
		return map[string]any{"success": false, "error": "Task not found"}
	}
	var id, identifier, branch any
	if ref != nil {
		id, identifier = ref.ID, ref.Identifier
		if ref.BranchName != "" {
			branch = ref.BranchName
		}
	}
	if _, err := store.DB().Exec(`UPDATE tasks SET linear_issue_id = ?, linear_issue_identifier = ?, suggested_branch = ?
		WHERE project_path = ? AND task_number = ?`, id, identifier, branch, project, task); err != nil {
		return map[string]any{"success": false, "error": err.Error()}
	}
	return map[string]any{"success": true}
}

func linkTaskToIssue(project string, task int, identifier string) map[string]any {
	if identifier == "" {
		return setTaskIssue(project, task, nil)
	}
	key, err := requireKey(project)
	if err != nil {
		return failure(err)
	}
	ref, err := fetchIssueRef(key, identifier)
	if err != nil {
		return failure(err)
	}
	if n := claimedBy(project, ref.ID, task); n != 0 {
		return map[string]any{"success": false, "error": fmt.Sprintf("%s is already linked to task #%d", ref.Identifier, n)}
	}
	return setTaskIssue(project, task, ref)
}

// createTaskFromIssue is a todo carrying the issue's description, linked back
// so its branch and pull request point Linear at the work.
func createTaskFromIssue(project, identifier string) map[string]any {
	key, err := requireKey(project)
	if err != nil {
		return failure(err)
	}
	ref, err := fetchIssueRef(key, identifier)
	if err != nil {
		return failure(err)
	}
	if n := claimedBy(project, ref.ID, 0); n != 0 {
		return map[string]any{"success": false, "error": fmt.Sprintf("%s is already linked to task #%d", ref.Identifier, n)}
	}
	description := ref.URL
	if d := strings.TrimSpace(ref.Description); d != "" {
		description = d + "\n\n" + ref.URL
	}
	n, err := board.CreateTodo(project, ref.Title, description)
	if err != nil {
		return map[string]any{"success": false, "error": err.Error()}
	}
	setTaskIssue(project, n, ref)
	return map[string]any{"success": true, "taskNumber": n}
}

func uuid() string {
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:])
}

func guardSandboxDraft(r *api.Request, d *Draft) error {
	if r.Caller.Scope == auth.Sandbox && d != nil && d.Origin != "sandbox" {
		return api.Errorf(403, "A sandboxed terminal cannot change the user's own drafts")
	}
	return nil
}

func issueParam(r *api.Request) (string, error) {
	id := r.Params["id"]
	if id == "" {
		return "", api.Errorf(400, "Missing issue identifier")
	}
	return id, nil
}

func projectAndIssue(r *api.Request) (string, string, error) {
	project, err := r.Project()
	if err != nil {
		return "", "", err
	}
	id, err := issueParam(r)
	return project, id, err
}

func init() {
	ipc.Handle("linear:connection", func(a ipc.Args) (any, error) { return GetConnection(a.String(0), a.Bool(1)), nil })
	ipc.Handle("linear:set-credential", func(a ipc.Args) (any, error) {
		project := a.String(1)
		result := writeCredential(a.String(0), project)
		invalidateCredentials(project)
		invalidateOptions(project)
		return result, nil
	})
	ipc.Handle("linear:availability", func(a ipc.Args) (any, error) { return GetAvailability(a.String(0), a.Bool(1)), nil })
	ipc.Handle("linear:set-scope", func(a ipc.Args) (any, error) {
		var s *Scope
		if !a.IsNull(1) {
			s = &Scope{}
			if err := a.Bind(1, s); err != nil {
				return nil, err
			}
		}
		return setScope(a.String(0), s), nil
	})
	ipc.Handle("linear:issues", func(a ipc.Args) (any, error) {
		project := a.String(0)
		key, s, err := scoped(project)
		if err != nil || s == nil {
			return nil, err
		}
		opts, err := getScopeOptions(project)
		if err != nil {
			return nil, err
		}
		return fetchGroups(key, s, opts.teams)
	})
	ipc.Handle("linear:issue-page", func(a ipc.Args) (any, error) {
		key, s, err := scoped(a.String(0))
		if err != nil {
			return nil, err
		}
		if s == nil {
			return map[string]any{"issues": []IssueSummary{}, "next": nil}, nil
		}
		return fetchGroupPage(key, s, a.String(1), a.String(2))
	})
	ipc.Handle("linear:search", func(a ipc.Args) (any, error) {
		key, s, err := scoped(a.String(0))
		if err != nil {
			return nil, err
		}
		if s == nil {
			return []IssueSummary{}, nil
		}
		var data struct {
			SearchIssues *nodes[rawIssue] `json:"searchIssues"`
		}
		if err := request(key, issueSearchQuery, map[string]any{"term": a.String(1), "scope": scopeFilter(s), "first": searchLimit}, true, &data); err != nil {
			return nil, err
		}
		return summaries(data.SearchIssues), nil
	})
	ipc.Handle("linear:issue", func(a ipc.Args) (any, error) { return getIssue(a.String(0), a.String(1)) })
	ipc.Handle("linear:comment", func(a ipc.Args) (any, error) { return comment(a.String(0), a.String(1), a.String(2)), nil })
	ipc.Handle("linear:move-issue", func(a ipc.Args) (any, error) { return moveIssue(a.String(0), a.String(1), a.String(2)), nil })
	ipc.Handle("linear:drafts", func(a ipc.Args) (any, error) { return listDrafts(a.String(0), a.String(1)) })
	ipc.Handle("linear:discard-draft", func(a ipc.Args) (any, error) { return discardDraft(a.String(0), a.String(1)) })
	ipc.Handle("linear:send-draft", func(a ipc.Args) (any, error) { return sendDraft(a.String(0), a.String(1)) })
	ipc.Handle("linear:link-task", func(a ipc.Args) (any, error) {
		return linkTaskToIssue(a.String(0), int(a.Int(1)), a.String(2)), nil
	})
	ipc.Handle("linear:task-from-issue", func(a ipc.Args) (any, error) { return createTaskFromIssue(a.String(0), a.String(1)), nil })

	api.After(func(r *api.Request, route *api.Route, result any) {
		if !route.Mutating || len(r.Segments) < 4 || r.Segments[0] != "linear" || r.Segments[3] != "drafts" {
			return
		}
		issueID := ""
		switch v := result.(type) {
		case *Draft:
			issueID = v.IssueID
		case map[string]any:
			issueID, _ = v["issueId"].(string)
		}
		if issueID != "" {
			ipc.Push("linear:drafts-changed", map[string]any{"projectPath": r.Query.Get("project"), "issueId": issueID})
		}
	})

	api.Handle("GET", "linear/issues", func(r *api.Request) (any, error) {
		project, err := r.Project()
		if err != nil {
			return nil, err
		}
		key, s, err := scoped(project)
		if err != nil || s == nil {
			return nil, err
		}
		opts, err := getScopeOptions(project)
		if err != nil {
			return nil, err
		}
		return fetchGroups(key, s, opts.teams)
	}, api.Sandboxed(api.Read))

	api.Handle("GET", "linear/issues/:id", func(r *api.Request) (any, error) {
		project, id, err := projectAndIssue(r)
		if err != nil {
			return nil, err
		}
		return getIssue(project, id)
	}, api.Sandboxed(api.Read))

	api.Handle("POST", "linear/issues/:id/link", func(r *api.Request) (any, error) {
		project, id, err := projectAndIssue(r)
		if err != nil {
			return nil, err
		}
		task, ok := r.Body["taskNumber"].(float64)
		if !ok {
			return nil, api.Errorf(400, "Missing taskNumber in body")
		}
		result := linkTaskToIssue(project, int(task), id)
		if result["success"] != true {
			msg, _ := result["error"].(string)
			if msg == "" {
				msg = "Failed to link"
			}
			return nil, api.Errorf(400, "%s", msg)
		}
		return map[string]any{"success": true, "taskNumber": int(task), "issue": id}, nil
	}, api.Mutating(), api.Sandboxed(api.OwnTask))

	api.Handle("GET", "linear/issues/:id/drafts", func(r *api.Request) (any, error) {
		project, id, err := projectAndIssue(r)
		if err != nil {
			return nil, err
		}
		issueID, err := resolveIssueID(project, id)
		if err != nil {
			return nil, err
		}
		return listDrafts(project, issueID)
	}, api.Sandboxed(api.Read))

	api.Handle("POST", "linear/issues/:id/drafts", func(r *api.Request) (any, error) {
		project, id, err := projectAndIssue(r)
		if err != nil {
			return nil, err
		}
		body, _ := r.Str("body")
		if strings.TrimSpace(body) == "" {
			return nil, api.Errorf(400, "Missing body")
		}
		issueID, err := resolveIssueID(project, id)
		if err != nil {
			return nil, err
		}
		origin := "cli"
		if r.Caller.Scope == auth.Sandbox {
			origin = "sandbox"
		} else if o, ok := r.Str("origin"); ok {
			origin = o
		}
		return saveDraft(project, issueID, body, origin)
	}, api.Mutating(), api.Sandboxed(api.Read))

	api.Handle("DELETE", "linear/issues/:id/drafts/:draftId", func(r *api.Request) (any, error) {
		draftID := r.Params["draftId"]
		project, err := r.Project()
		if err != nil {
			return nil, err
		}
		d, err := findDraft(project, draftID)
		if err != nil {
			return nil, err
		}
		if err := guardSandboxDraft(r, d); err != nil {
			return nil, err
		}
		return discardDraft(project, draftID)
	}, api.Mutating(), api.Sandboxed(api.Read))
}

func getIssue(project, id string) (map[string]any, error) {
	key, err := requireKey(project)
	if err != nil {
		return nil, err
	}
	return fetchIssue(key, id)
}
