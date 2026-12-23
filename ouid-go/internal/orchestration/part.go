// Package orchestration is the Overview: what every chat, task and automation
// here and on each connected machine is doing, sent as a snapshot and then
// patches while someone watches.
package orchestration

import (
	"encoding/json"
	"math"
	"runtime"
	"strings"

	"github.com/ouijit/ouijit/ouid-go/internal/automations"
	"github.com/ouijit/ouijit/ouid-go/internal/board"
	"github.com/ouijit/ouijit/ouid-go/internal/chats"
	"github.com/ouijit/ouijit/ouid-go/internal/follows"
	"github.com/ouijit/ouijit/ouid-go/internal/github"
	"github.com/ouijit/ouijit/ouid-go/internal/sessions"
	"github.com/ouijit/ouijit/ouid-go/internal/store"
)

type Subagent struct {
	ID        string  `json:"id"`
	Title     string  `json:"title"`
	AgentType *string `json:"agentType"`
	StartedAt int64   `json:"startedAt"`
}

type Chat struct {
	ID          string     `json:"id"`
	Kind        string     `json:"kind"`
	Role        string     `json:"role"`
	Label       string     `json:"label"`
	ProjectPath *string    `json:"projectPath"`
	TaskNumber  *int       `json:"taskNumber"`
	Automation  *string    `json:"automation"`
	Agent       *string    `json:"agent"`
	Mode        *string    `json:"mode"`
	Sandboxed   bool       `json:"sandboxed"`
	Status      string     `json:"status"`
	Step        *string    `json:"step"`
	Subagents   []Subagent `json:"subagents"`
	Background  []string   `json:"background"`
	Context     *int       `json:"context"`
	ActiveAt    *int64     `json:"activeAt"`
}

type Task struct {
	Key          string  `json:"key"`
	ProjectPath  string  `json:"projectPath"`
	Number       int     `json:"number"`
	Name         string  `json:"name"`
	Status       string  `json:"status"`
	Branch       *string `json:"branch"`
	MergeTarget  *string `json:"mergeTarget"`
	ParentNumber *int    `json:"parentNumber"`
	PR           *int    `json:"pr"`
	Issue        *string `json:"issue"`
	ByAutomation *string `json:"byAutomation"`
}

type PR struct {
	Key         string  `json:"key"`
	ProjectPath string  `json:"projectPath"`
	Number      int     `json:"number"`
	Title       string  `json:"title"`
	State       string  `json:"state"`
	IsDraft     bool    `json:"isDraft"`
	Head        string  `json:"head"`
	Base        string  `json:"base"`
	Additions   int     `json:"additions"`
	Deletions   int     `json:"deletions"`
	Files       int     `json:"files"`
	Checks      string  `json:"checks"`
	Review      *string `json:"review"`
	URL         string  `json:"url"`
}

func prOf(project string, pr github.PullRequestSummary) PR {
	return PR{Key: project + "#pr" + itoa(pr.Number), ProjectPath: project, Number: pr.Number, Title: pr.Title,
		State: pr.State, IsDraft: pr.IsDraft, Head: pr.HeadRefName, Base: pr.BaseRefName, Additions: pr.Additions,
		Deletions: pr.Deletions, Files: pr.ChangedFiles, Checks: pr.ChecksState, Review: pr.ReviewDecision, URL: pr.URL}
}

func deref(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}

// Part is one machine's share of what is going on. Items are kept as JSON
// objects, so another machine's part passes through as that machine sent it.
type Part struct {
	Host        string           `json:"host"`
	Name        string           `json:"name"`
	State       string           `json:"state"`
	Version     int              `json:"version"`
	Chats       []map[string]any `json:"chats"`
	Tasks       []map[string]any `json:"tasks"`
	Automations []map[string]any `json:"automations"`
	PRs         []map[string]any `json:"prs"`
	Follows     []follows.Follow `json:"follows"`
	PRTrouble   *string          `json:"prTrouble"`
}

func emptyPart(host, name, state string) *Part {
	return &Part{Host: host, Name: name, State: state, Chats: []map[string]any{}, Tasks: []map[string]any{},
		Automations: []map[string]any{}, PRs: []map[string]any{}, Follows: []follows.Follow{}}
}

func objects[T any](items []T) []map[string]any {
	out := make([]map[string]any, 0, len(items))
	for _, item := range items {
		raw, _ := json.Marshal(item)
		var m map[string]any
		_ = json.Unmarshal(raw, &m)
		out = append(out, m)
	}
	return out
}

type info struct {
	ID             string  `json:"id"`
	Role           string  `json:"role"`
	Label          *string `json:"label"`
	ProjectPath    string  `json:"projectPath"`
	TaskID         *int    `json:"taskId"`
	Agent          *string `json:"agent"`
	Mode           *string `json:"mode"`
	Sandbox        any     `json:"sandbox"`
	Status         string  `json:"status"`
	AgentSessionID *string `json:"agentSessionId"`
	Background     []struct {
		Description string `json:"description"`
	} `json:"background"`
	Usage *struct {
		ContextTokens float64 `json:"contextTokens"`
		ContextWindow float64 `json:"contextWindow"`
	} `json:"usage"`
}

func statusOf(i info) string {
	switch {
	case i.Status == "awaiting":
		return "needs-you"
	case i.Status == "running" || len(i.Background) > 0:
		return "working"
	case i.Status == "error":
		return "failed"
	}
	return "idle"
}

func chatOf(raw map[string]any, a *activity) *Chat {
	b, _ := json.Marshal(raw)
	var i info
	_ = json.Unmarshal(b, &i)
	status := statusOf(i)
	if i.Role == "home" && (i.AgentSessionID == nil || *i.AgentSessionID == "") && status != "working" {
		return nil
	}
	var automation *string
	if i.Role == "automation" {
		id := automations.OfSession(i.ID)
		if id == "" {
			return nil
		}
		key := "automation:" + id
		automation = &key
	}
	c := &Chat{ID: i.ID, Kind: "chat", Role: i.Role, TaskNumber: i.TaskID, Automation: automation, Agent: i.Agent,
		Mode: i.Mode, Sandboxed: i.Sandbox != nil, Status: status, Subagents: []Subagent{}, Background: []string{},
		ActiveAt: a.lastActive(i.ID)}
	if i.Label != nil {
		c.Label = *i.Label
	}
	if i.Role != "home" {
		c.ProjectPath = &i.ProjectPath
	}
	if status == "working" {
		c.Step = a.step(i.ID)
		c.Subagents = a.running(i.ID)
	}
	for _, t := range i.Background {
		if t.Description != "" {
			c.Background = append(c.Background, t.Description)
		}
	}
	if i.Usage != nil && i.Usage.ContextWindow > 0 {
		pct := int(math.Round(100 * i.Usage.ContextTokens / i.Usage.ContextWindow))
		c.Context = &pct
	}
	return c
}

// terminals are those an agent reports from through its hooks; a plain shell never does.
func terminals() []Chat {
	out := []Chat{}
	for _, s := range sessions.List() {
		if s.Surface != "terminal" || s.IsRunner || chats.IsLive(s.PtyID) || s.AgentStatus == nil {
			continue
		}
		status := "idle"
		if *s.AgentStatus == "thinking" {
			status = "working"
		}
		project := s.ProjectPath
		out = append(out, Chat{ID: s.PtyID, Kind: "terminal", Role: "card", Label: s.Label, ProjectPath: &project,
			TaskNumber: s.TaskID, Sandboxed: s.Sandbox != nil, Status: status, Subagents: []Subagent{}, Background: []string{}})
	}
	return out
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

func optional(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

func tasks() []Task {
	out := []Task{}
	for _, project := range localProjects() {
		for _, t := range board.ProjectTasks(project) {
			if t.Status != "in_progress" && t.Status != "in_review" {
				continue
			}
			task := Task{Key: project + "#" + itoa(t.TaskNumber), ProjectPath: project, Number: t.TaskNumber, Name: t.Name,
				Status: t.Status, Branch: optional(t.Branch), MergeTarget: optional(t.MergeTarget), ParentNumber: t.ParentTaskNumber,
				PR: t.GithubPrNumber, Issue: optional(t.LinearIssueIdentifier)}
			if task.Issue == nil && t.GithubIssueNumber != nil {
				task.Issue = optional("#" + itoa(*t.GithubIssueNumber))
			}
			run := t.StartedByRun
			if run == "" {
				run = t.CreatedByRun
			}
			if a := automations.OfRun(run); a != "" {
				task.ByAutomation = optional("automation:" + a)
			}
			out = append(out, task)
		}
	}
	return out
}

func localName() string {
	if runtime.GOOS == "darwin" {
		return "This Mac"
	}
	return "This computer"
}

func buildLocal(a *activity) *Part {
	part := emptyPart("local", localName(), "live")
	var list []Chat
	for _, i := range chats.List() {
		if c := chatOf(i, a); c != nil {
			list = append(list, *c)
		}
	}
	part.Chats = objects(append(list, terminals()...))
	taskList := tasks()
	prs, shown := []PR{}, map[string]bool{}
	for i, t := range taskList {
		known, trunk := github.TaskPullRequestsOf(t.ProjectPath)
		own := github.PullRequestOf(github.TaskRef{PR: t.PR, Branch: deref(t.Branch)}, known)
		if own == nil {
			continue
		}
		taskList[i].PR = &own.Number
		for _, pr := range github.ChainOf(*own, known, trunk) {
			shape := prOf(t.ProjectPath, pr)
			if !shown[shape.Key] {
				shown[shape.Key] = true
				prs = append(prs, shape)
			}
		}
	}
	part.Tasks = objects(taskList)
	part.PRs = objects(prs)
	part.PRTrouble = optional(github.PullRequestTrouble())
	part.Automations = objects(automations.ForOverview())
	part.Follows = follows.All()
	return part
}
