package cliapi

import (
	"fmt"

	"github.com/ouijit/ouijit/ouid-go/internal/api"
	"github.com/ouijit/ouijit/ouid-go/internal/auth"
	"github.com/ouijit/ouijit/ouid-go/internal/cliapi/sandbox"
	"github.com/ouijit/ouijit/ouid-go/internal/sessions"
)

func init() {
	api.WithAccess = withAccess
	api.SandboxAllows = sandboxAllows
}

func context(id string) (sessions.Session, bool) {
	if id == "" {
		return sessions.Session{}, false
	}
	return sessions.Get(id)
}

func projectOf(id string) string {
	s, _ := context(id)
	return s.ProjectPath
}

// A sandboxed terminal's access comes from its project's setting; at Whole
// board it is served as the host throughout, handlers included.
func withAccess(c auth.Context) api.Caller {
	if c.Scope == auth.Host {
		return api.Caller{Context: c, Access: sandbox.All}
	}
	settings := ""
	if spec := sandbox.FromMap(c.Sandbox); spec != nil {
		settings = spec.Settings
	} else if s, ok := context(c.PtyID); ok {
		if spec := sandbox.FromMap(s.Sandbox); spec != nil {
			settings = spec.Settings
		} else {
			settings = s.ProjectPath
		}
	}
	access := sandbox.Read
	if settings != "" {
		access = sandbox.CliAccess(settings)
	}
	if access == sandbox.All {
		c.Scope = auth.Host
	}
	return api.Caller{Context: c, Access: access, Sandboxed: true}
}

func isHomeChat(id string) bool {
	s, ok := context(id)
	return ok && s.Surface == "chat" && s.Role == "home"
}

func sandboxAllows(r *api.Request, rule *api.Rule) bool {
	caller := r.Caller
	if isHomeChat(caller.PtyID) {
		return homeChatAllows(r, rule)
	}
	if rule != nil && rule.Owns == "chat" {
		return followsInOwnProject(r)
	}
	if rule == nil || (rule.Level == "task" && caller.Access != sandbox.Task) {
		return false
	}
	if r.Query.Has("project") && r.Query.Get("project") != projectOf(caller.PtyID) {
		return false
	}
	switch rule.Owns {
	case "terminal":
		return ownsTerminal(caller, r.Params["ptyId"])
	case "project":
		theirs := projectOf(r.Params["ptyId"])
		return theirs != "" && theirs == projectOf(caller.PtyID)
	case "task":
		number, ok := r.Params["number"]
		if !ok {
			number = fmt.Sprint(r.Body["taskNumber"])
		}
		return ownsTask(caller, r.Query.Get("project"), number)
	}
	return true
}

// Chat at View sees every project: anything read, its own card's tabs and
// drafts, and following. What moves a task or steers an agent needs Whole board.
func homeChatAllows(r *api.Request, rule *api.Rule) bool {
	if r.Method == "GET" {
		return true
	}
	if rule == nil || rule.Level != "read" {
		return false
	}
	if rule.Owns == "terminal" {
		return r.Params["ptyId"] == r.Caller.PtyID
	}
	return rule.Owns != "project"
}

func followsInOwnProject(r *api.Request) bool {
	own, ok := context(r.Caller.PtyID)
	if !ok || own.Surface != "chat" || own.Role != "card" {
		return false
	}
	if id, ok := r.Params["id"]; ok {
		return projectOf(id) == own.ProjectPath
	}
	if _, ok := r.Params["number"]; ok {
		return r.Query.Get("project") == own.ProjectPath
	}
	return true
}

func ownsTerminal(caller api.Caller, ptyID string) bool {
	if ptyID == "" {
		return false
	}
	if ptyID == caller.PtyID {
		return true
	}
	if caller.Access != sandbox.Task {
		return false
	}
	own, ok1 := context(caller.PtyID)
	theirs, ok2 := context(ptyID)
	return ok1 && ok2 && own.TaskID != nil && theirs.TaskID != nil &&
		own.ProjectPath == theirs.ProjectPath && *own.TaskID == *theirs.TaskID &&
		sandbox.FromMap(theirs.Sandbox) != nil
}

func ownsTask(caller api.Caller, project, number string) bool {
	own, ok := context(caller.PtyID)
	return ok && own.TaskID != nil && own.ProjectPath == project && fmt.Sprint(*own.TaskID) == number
}

// callerSandbox is a sandboxed caller's own sandbox, which everything it starts runs in.
func callerSandbox(c api.Caller) *sandbox.Spec {
	if !c.Sandboxed {
		return nil
	}
	if spec := sandbox.FromMap(c.Sandbox); spec != nil {
		return spec
	}
	s, _ := context(c.PtyID)
	return sandbox.FromMap(s.Sandbox)
}

// callerTerminal is the terminal a runner belongs to, or the session itself.
func callerTerminal(id string) string {
	if s, ok := context(id); ok && s.IsRunner && s.ParentPtyID != "" {
		return s.ParentPtyID
	}
	return id
}

func callerContext(r *api.Request) (sessions.Session, error) {
	s, ok := context(r.Caller.PtyID)
	if !ok {
		return s, api.Errorf(404, "PTY %s not found or inactive", r.Caller.PtyID)
	}
	return s, nil
}

func root(s sessions.Session) string {
	if s.WorktreePath != "" {
		return s.WorktreePath
	}
	return s.ProjectPath
}

func hostOnly(r *api.Request) error {
	if r.Caller.Sandboxed {
		return api.Errorf(403, "Forbidden")
	}
	return nil
}
