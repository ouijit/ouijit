package cliapi

import (
	"strconv"

	"github.com/ouijit/ouijit/ouid-go/internal/api"
	"github.com/ouijit/ouijit/ouid-go/internal/cliapi/sandbox"
	"github.com/ouijit/ouijit/ouid-go/internal/sessions"
	"github.com/ouijit/ouijit/ouid-go/internal/window"
)

func init() {
	api.Handle("GET", "terminals", listTerminals)
	api.Handle("GET", "terminals/:ptyId", getTerminal, api.Sandboxed(api.InOwnProject))
	api.Handle("POST", "terminals", openTerminal, api.Mutating())
	api.Handle("DELETE", "terminals/:ptyId", closeTerminal, api.Mutating())
	api.Handle("GET", "terminals/:ptyId/screen", readScreen, api.Sandboxed(api.OwnTerminal))
	api.Handle("POST", "terminals/:ptyId/paste", paste, api.Mutating())
	api.Handle("GET", "tasks/:number/sessions", taskSessionsRoute)
	api.Handle("GET", "projects/current", func(r *api.Request) (any, error) {
		s, err := callerContext(r)
		if err != nil {
			return nil, err
		}
		return map[string]any{"projectPath": s.ProjectPath}, nil
	}, api.Sandboxed(api.Read))
}

func outwardSandbox(provider string) string {
	if provider == "" || provider == "none" {
		return "host"
	}
	return provider
}

func describeSession(s sessions.Session) map[string]any {
	provider := ""
	if spec := sandbox.FromMap(s.Sandbox); spec != nil {
		provider = spec.Provider
	}
	var worktree any
	if s.WorktreePath != "" {
		worktree = s.WorktreePath
	}
	var task any
	if s.TaskID != nil {
		task = *s.TaskID
	}
	var status any
	if s.AgentStatus != nil {
		status = *s.AgentStatus
	}
	out := map[string]any{
		"sessionId":    s.PtyID,
		"kind":         s.Surface,
		"label":        s.Label,
		"projectPath":  s.ProjectPath,
		"taskNumber":   task,
		"worktreePath": worktree,
		"sandbox":      outwardSandbox(provider),
		"agentStatus":  status,
	}
	if s.Background > 0 {
		out["background"] = s.Background
	}
	return out
}

func visibleSessions(keep func(sessions.Session) bool) []map[string]any {
	out := []map[string]any{}
	for _, s := range sessions.List() {
		if !s.IsRunner && keep(s) {
			out = append(out, describeSession(s))
		}
	}
	return out
}

// TaskSessions are the sessions open on a task, as `task get` lists them.
func TaskSessions(project string, taskNumber int) []map[string]any {
	return visibleSessions(func(s sessions.Session) bool {
		return s.ProjectPath == project && s.TaskID != nil && *s.TaskID == taskNumber
	})
}

func listTerminals(*api.Request) (any, error) {
	return visibleSessions(func(sessions.Session) bool { return true }), nil
}

func getTerminal(r *api.Request) (any, error) {
	id := r.Params["ptyId"]
	s, ok := sessions.Get(id)
	if !ok || s.IsRunner {
		return nil, api.Errorf(404, "PTY %s not found or inactive", id)
	}
	return describeSession(s), nil
}

func taskSessionsRoute(r *api.Request) (any, error) {
	project, err := r.Project()
	if err != nil {
		return nil, err
	}
	n, err := r.Int("number", "Task number")
	if err != nil {
		return nil, err
	}
	return TaskSessions(project, n), nil
}

func terminalOp(op map[string]any) (window.Response, error) {
	action, _ := op["action"].(string)
	if id, _ := op["ptyId"].(string); id != "" && !sessions.IsLive(id) {
		return nil, api.Errorf(404, "PTY %s not found or inactive", id)
	}
	result := window.Terminal(op)
	if !result.OK() {
		status := 404
		if action == "paste" {
			status = 400
		}
		msg := result.Error()
		if msg == "" {
			msg = "Terminal operation failed"
		}
		return nil, api.Errorf(status, "%s", msg)
	}
	return result, nil
}

// openedSandbox is where a session the caller opens runs: as asked, unless the caller is sandboxed.
func openedSandbox(r *api.Request, project string) (any, bool, error) {
	if r.Caller.Sandboxed && r.Caller.Forwarded {
		return nil, false, api.Errorf(403, "Forbidden")
	}
	caller := callerSandbox(r.Caller)
	asked, err := parseSandbox(r.Body["sandbox"], "sandbox")
	if err != nil {
		return nil, false, err
	}
	if caller == nil && asked == "" {
		return nil, false, nil
	}
	if spec := sandbox.Resolve(project, asked, caller, ""); spec != nil {
		return spec.Map(), true, nil
	}
	return "none", true, nil
}

func openTerminal(r *api.Request) (any, error) {
	project, err := r.Project()
	if err != nil {
		return nil, err
	}
	op := map[string]any{"action": "open", "projectPath": project, "resume": r.Body["resume"] == true}
	if task, ok := r.Body["task"]; ok && task != nil {
		n, err := strconv.Atoi(stringOf(task))
		if err != nil {
			return nil, api.Errorf(400, "Task number must be an integer")
		}
		op["taskNumber"] = n
	}
	place, ok, err := openedSandbox(r, project)
	if err != nil {
		return nil, err
	}
	if ok {
		op["sandbox"] = place
	}
	result, err := terminalOp(op)
	if err != nil {
		return nil, err
	}
	id, _ := result["ptyId"].(string)
	s, found := sessions.Get(id)
	if !found {
		return nil, api.Errorf(404, "The terminal did not open")
	}
	return describeSession(s), nil
}

func closeTerminal(r *api.Request) (any, error) {
	id := r.Params["ptyId"]
	if _, err := terminalOp(map[string]any{"action": "close", "ptyId": id}); err != nil {
		return nil, err
	}
	return map[string]any{"sessionId": id, "closed": true}, nil
}

func readLines(r *api.Request) (any, error) {
	if !r.Query.Has("lines") {
		return nil, nil
	}
	n, err := strconv.Atoi(r.Query.Get("lines"))
	if err != nil {
		return nil, api.Errorf(400, "lines must be an integer")
	}
	return max(1, n), nil
}

// refuseTerminalOutsideOwnSandbox: a sandboxed caller reads and types into
// only the terminals in its own sandbox, since one outside may be the user's own shell.
func refuseTerminalOutsideOwnSandbox(r *api.Request, id string) error {
	if !r.Caller.Sandboxed || id == r.Caller.PtyID {
		return nil
	}
	if own := callerSandbox(r.Caller); own != nil {
		s, _ := sessions.Get(id)
		if sandbox.Same(sandbox.FromMap(s.Sandbox), own) {
			return nil
		}
	}
	return api.Errorf(403, "Terminal %s runs outside your sandbox", id)
}

func readScreen(r *api.Request) (any, error) {
	id := r.Params["ptyId"]
	if err := refuseTerminalOutsideOwnSandbox(r, id); err != nil {
		return nil, err
	}
	lines, err := readLines(r)
	if err != nil {
		return nil, err
	}
	op := map[string]any{"action": "read", "ptyId": id}
	if lines != nil {
		op["lines"] = lines
	}
	result, err := terminalOp(op)
	if err != nil {
		return nil, err
	}
	text, _ := result["text"].(string)
	alt, _ := result["alternateScreen"].(bool)
	return map[string]any{"sessionId": id, "text": text, "alternateScreen": alt}, nil
}

func paste(r *api.Request) (any, error) {
	id := r.Params["ptyId"]
	text, _ := r.Body["text"].(string)
	if text == "" {
		return nil, api.Errorf(400, "Missing text")
	}
	if err := refuseTerminalOutsideOwnSandbox(r, id); err != nil {
		return nil, err
	}
	if _, err := terminalOp(map[string]any{"action": "paste", "ptyId": id, "text": text}); err != nil {
		return nil, err
	}
	return map[string]any{"sessionId": id, "pasted": true}, nil
}

func stringOf(v any) string {
	switch t := v.(type) {
	case string:
		return t
	case float64:
		return strconv.FormatFloat(t, 'f', -1, 64)
	}
	return ""
}

// parseSandbox reads a placement the API names: "host" is stored as "none".
func parseSandbox(v any, field string) (string, error) {
	if v == nil {
		return "", nil
	}
	s, _ := v.(string)
	if s == "host" {
		return "none", nil
	}
	if sandbox.IsProvider(s) {
		return s, nil
	}
	return "", api.Errorf(400, "Invalid %s: %v. Must be one of: host, nono, custom", field, v)
}
