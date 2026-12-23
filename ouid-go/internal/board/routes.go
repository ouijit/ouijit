package board

import (
	"slices"
	"strconv"
	"strings"

	"github.com/ouijit/ouijit/ouid-go/internal/api"
	"github.com/ouijit/ouijit/ouid-go/internal/auth"
	"github.com/ouijit/ouijit/ouid-go/internal/sessions"
)

// What other slices tell the board about a caller; each sets its own.
var (
	// IsHomeChat is whether a session is Chat itself, whose starts open as chats.
	IsHomeChat = func(id string) bool { return false }
	// RunOf is the automation run a session belongs to, if any.
	RunOf = func(id string) string { return "" }
	// ChatsOnTask are the chats on a task that moving it to done closes with its card.
	ChatsOnTask = func(project string, n int) []string { return nil }
	// QuietMove keeps Chat from being told of a move it made itself, until the returned func.
	QuietMove = func(project string, n int) func() { return func() {} }
)

var startedListeners []func(caller api.Caller, project string, n int)

// OnStartedBy hears a task a caller started over the API: what follows it, and the chat that started it.
func OnStartedBy(f func(caller api.Caller, project string, n int)) {
	startedListeners = append(startedListeners, f)
}

func taskNumber(r *api.Request) (int, error) { return r.Int("number", "Task number") }

func projectAndNumber(r *api.Request) (string, int, error) {
	project, err := r.Project()
	if err != nil {
		return "", 0, err
	}
	n, err := taskNumber(r)
	return project, n, err
}

type sessionView struct {
	SessionID    string  `json:"sessionId"`
	Kind         string  `json:"kind"`
	Label        string  `json:"label"`
	ProjectPath  string  `json:"projectPath"`
	TaskNumber   *int    `json:"taskNumber"`
	WorktreePath *string `json:"worktreePath"`
	Sandbox      string  `json:"sandbox"`
	AgentStatus  *string `json:"agentStatus"`
	Background   int     `json:"background,omitempty"`
}

func describeSession(s sessions.Session) sessionView {
	v := sessionView{SessionID: s.PtyID, Kind: s.Surface, Label: s.Label, ProjectPath: s.ProjectPath,
		TaskNumber: s.TaskID, Sandbox: "host", AgentStatus: s.AgentStatus, Background: s.Background}
	if s.WorktreePath != "" {
		v.WorktreePath = &s.WorktreePath
	}
	if p, _ := s.Sandbox["provider"].(string); isActiveSandbox(p) {
		v.Sandbox = p
	}
	return v
}

func taskSessions(project string, n int) []sessionView {
	out := []sessionView{}
	for _, s := range sessions.List() {
		if !s.IsRunner && s.ProjectPath == project && s.TaskID != nil && *s.TaskID == n {
			out = append(out, describeSession(s))
		}
	}
	return out
}

type taskWithSessions struct {
	*Task
	Sessions []sessionView `json:"sessions"`
}

func withSessions(project string, n int) any {
	t := TaskWithWorkspace(project, n)
	if t == nil {
		return nil
	}
	return taskWithSessions{t, taskSessions(project, n)}
}

// hookControl is what a move asks of the hook it fires: src/api/router.ts's parseHookControl.
type hookControl struct {
	fields  map[string]any
	sandbox string
}

func parseSandbox(v any, field string) (string, error) {
	if v == nil {
		return "", nil
	}
	if v == "host" {
		return "none", nil
	}
	if isSandboxProvider(v) {
		return v.(string), nil
	}
	return "", api.Errorf(400, "Invalid %s: %v. Must be one of: host, nono, custom", field, v)
}

var chatAgents = []string{"claude", "codex", "pi", "opencode", "acp"}

func parseHookControl(body map[string]any) (hookControl, error) {
	c := hookControl{fields: map[string]any{}}
	var err error
	if c.sandbox, err = parseSandbox(body["hookSandbox"], "hookSandbox"); err != nil {
		return c, err
	}
	agent, hasAgent := body["agent"]
	if hasAgent {
		if s, ok := agent.(string); !ok || !slices.Contains(chatAgents, s) {
			return c, api.Errorf(400, "Invalid agent: %v. Must be one of: %s", agent, strings.Join(chatAgents, ", "))
		}
		c.fields["agent"] = agent
	}
	model, hasModel := body["model"]
	if hasModel {
		s, ok := model.(string)
		if !ok || strings.TrimSpace(s) == "" {
			return c, api.Errorf(400, "model must be a model id or name")
		}
		c.fields["model"] = strings.TrimSpace(s)
	}
	surface, hasSurface := body["surface"]
	if !hasSurface && (hasAgent || hasModel) {
		surface, hasSurface = "chat", true
	}
	if hasSurface {
		if surface != "terminal" && surface != "chat" {
			return c, api.Errorf(400, "Invalid surface: %v. Must be terminal or chat", surface)
		}
		c.fields["surface"] = surface
	}
	if hasAgent && surface != "chat" {
		return c, api.Errorf(400, "An agent opens the task as a chat")
	}
	if hasModel && surface != "chat" {
		return c, api.Errorf(400, "A model opens the task as a chat")
	}
	mode, hasMode := body["hookMode"]
	if !hasMode {
		return c, nil
	}
	if mode != "run" && mode != "skip" && mode != "command" {
		return c, api.Errorf(400, "Invalid hookMode: %v. Must be run, skip, or command", mode)
	}
	c.fields["hookMode"] = mode
	if mode == "command" {
		command, ok := body["hookCommand"].(string)
		if !ok || strings.TrimSpace(command) == "" {
			return c, api.Errorf(400, `hookMode "command" requires a non-empty hookCommand`)
		}
		c.fields["hookCommand"] = command
	}
	return c, nil
}

// callerSandbox is a sandboxed caller's own sandbox, which everything it starts runs in.
func callerSandbox(c api.Caller) map[string]any {
	if !c.Sandboxed {
		return nil
	}
	if c.Sandbox != nil {
		return c.Sandbox
	}
	if s, ok := sessions.Get(c.PtyID); ok {
		return s.Sandbox
	}
	return nil
}

// resolveSandbox is where a hook a move fires runs: nil is the host.
func resolveSandbox(project, placement string, caller map[string]any, hookType string) any {
	if hookType != "" && !slices.Contains(sandboxableHookTypes, hookType) {
		return nil
	}
	if caller != nil {
		return caller
	}
	if placement == "" {
		placement = projectDefaultSandbox(project)
	}
	if isActiveSandbox(placement) && isSandboxProvider(placement) {
		return map[string]any{"provider": placement, "settings": project}
	}
	return nil
}

// cliMove is what a push for a CLI move carries about its hook and who asked.
func cliMove(r *api.Request, project, hookType string) map[string]any {
	control, _ := parseHookControl(r.Body)
	move := map[string]any{}
	for k, v := range control.fields {
		move[k] = v
	}
	if r.Caller.PtyID != "" {
		move["fromPtyId"] = r.Caller.PtyID
	}
	if r.Caller.Sandboxed {
		move["fromSandbox"] = true
	}
	caller := callerSandbox(r.Caller)
	if caller != nil || control.sandbox != "" {
		if decided := resolveSandbox(project, control.sandbox, caller, hookType); decided != nil {
			move["sandbox"] = decided
		} else {
			move["sandbox"] = "none"
		}
	}
	return move
}

func isTaskStart(r *api.Request) bool {
	s := r.Segments
	return r.Method == "POST" && s[0] == "tasks" && ((len(s) == 2 && s[1] == "start") || (len(s) == 3 && s[2] == "start"))
}

func init() {
	api.Handle("GET", "tasks", func(r *api.Request) (any, error) {
		project, err := r.Project()
		if err != nil {
			return nil, err
		}
		return TasksWithWorkspaces(project), nil
	})

	api.Handle("GET", "tasks/current", func(r *api.Request) (any, error) {
		s, ok := sessions.Get(r.Caller.PtyID)
		if !ok || s.TaskID == nil {
			return nil, api.Errorf(404, "This session is not on a task")
		}
		t := withSessions(s.ProjectPath, *s.TaskID)
		if t == nil {
			return nil, api.Errorf(404, "Task %d not found", *s.TaskID)
		}
		return t, nil
	}, api.Sandboxed(api.Read))

	api.Handle("GET", "tasks/:number", func(r *api.Request) (any, error) {
		project, n, err := projectAndNumber(r)
		if err != nil {
			return nil, err
		}
		return withSessions(project, n), nil
	}, api.Sandboxed(&api.Rule{Level: "read", Owns: "task"}))

	api.Handle("GET", "tasks/:number/sessions", func(r *api.Request) (any, error) {
		project, n, err := projectAndNumber(r)
		if err != nil {
			return nil, err
		}
		return taskSessions(project, n), nil
	}, api.Sandboxed(&api.Rule{Level: "read", Owns: "task"}))

	api.Handle("POST", "tasks", func(r *api.Request) (any, error) {
		project, err := r.Project()
		if err != nil {
			return nil, err
		}
		name, _ := r.Str("name")
		prompt, _ := r.Str("prompt")
		return createTodo(project, name, prompt), nil
	}, api.Mutating(), api.Sandboxed(&api.Rule{Level: "task"}))

	api.Handle("POST", "tasks/start", func(r *api.Request) (any, error) {
		project, err := r.Project()
		if err != nil {
			return nil, err
		}
		if _, err := parseHookControl(r.Body); err != nil {
			return nil, err
		}
		name, _ := r.Str("name")
		prompt, _ := r.Str("prompt")
		branch, _ := r.Str("branchName")
		return createTaskWorktree(project, name, prompt, branch), nil
	}, api.Mutating())

	api.Handle("POST", "tasks/:number/start", func(r *api.Request) (any, error) {
		project, n, err := projectAndNumber(r)
		if err != nil {
			return nil, err
		}
		if _, err := parseHookControl(r.Body); err != nil {
			return nil, err
		}
		branch, _ := r.Str("branchName")
		return beginTask(project, n, branch), nil
	}, api.Mutating())

	api.Handle("PATCH", "tasks/:number/status", setStatusRoute, api.Mutating(), api.Sandboxed(api.OwnTask))

	api.Handle("PATCH", "tasks/:number/name", fieldRoute("name", func(project string, n int, v string) Result {
		return setField(project, n, "name", v)
	}), api.Mutating(), api.Sandboxed(api.OwnTask))

	api.Handle("PATCH", "tasks/:number/description", fieldRoute("description", setDescription),
		api.Mutating(), api.Sandboxed(api.OwnTask))

	api.Handle("PATCH", "tasks/:number/merge-target", fieldRoute("mergeTarget", func(project string, n int, v string) Result {
		return setField(project, n, "merge_target", v)
	}), api.Mutating())

	api.Handle("DELETE", "tasks/:number", deleteRoute, api.Mutating())

	api.Handle("POST", "tasks/:number/restore", func(r *api.Request) (any, error) {
		project, n, err := projectAndNumber(r)
		if err != nil {
			return nil, err
		}
		defer quiet(r, project, n)()
		restored := restoreTask(project, n)
		if !restored.Success {
			msg := restored.Error
			if msg == "" {
				msg = "Task " + strconv.Itoa(n) + " is not in the trash"
			}
			return nil, api.Errorf(404, "%s", msg)
		}
		return struct {
			restoreResult
			Task *Task `json:"task"`
		}{restored, TaskWithWorkspace(project, n)}, nil
	}, api.Mutating())

	api.Handle("GET", "trash", func(r *api.Request) (any, error) {
		return listTrash(r.Query.Get("project")), nil
	})

	api.Handle("GET", "hooks", func(r *api.Request) (any, error) {
		project, err := r.Project()
		if err != nil {
			return nil, err
		}
		hooks := Hooks(project)
		for t, h := range hooks {
			if h.Sandbox == "none" {
				h.Sandbox = "host"
				hooks[t] = h
			}
		}
		return hooks, nil
	})

	api.Handle("PUT", "hooks/:type", func(r *api.Request) (any, error) {
		if r.Caller.Sandboxed {
			return nil, api.Errorf(403, "Forbidden")
		}
		project, err := r.Project()
		if err != nil {
			return nil, err
		}
		hookType := r.Params["type"]
		sandbox, err := parseSandbox(r.Body["sandbox"], "sandbox")
		if err != nil {
			return nil, err
		}
		if isActiveSandbox(sandbox) && !slices.Contains(sandboxableHookTypes, hookType) {
			return nil, api.Errorf(400, "The %s hook cannot run in a sandbox", hookType)
		}
		body := map[string]any{}
		for k, v := range r.Body {
			body[k] = v
		}
		body["type"] = hookType
		return saveHook(project, body), nil
	}, api.Mutating())

	api.Handle("DELETE", "hooks/:type", func(r *api.Request) (any, error) {
		if r.Caller.Sandboxed {
			return nil, api.Errorf(403, "Forbidden")
		}
		project, err := r.Project()
		if err != nil {
			return nil, err
		}
		return deleteHook(project, r.Params["type"]), nil
	}, api.Mutating())

	api.Before(afterTaskMove)
}

func quiet(r *api.Request, project string, n int) func() {
	if !IsHomeChat(r.Caller.PtyID) {
		return func() {}
	}
	return QuietMove(project, n)
}

func fieldRoute(key string, set func(project string, n int, v string) Result) api.Handler {
	return func(r *api.Request) (any, error) {
		project, n, err := projectAndNumber(r)
		if err != nil {
			return nil, err
		}
		v, ok := r.Str(key)
		if !ok {
			return nil, api.Errorf(400, "Missing %s in body", key)
		}
		return set(project, n, v), nil
	}
}

func setStatusRoute(r *api.Request) (any, error) {
	project, n, err := projectAndNumber(r)
	if err != nil {
		return nil, err
	}
	status, ok := r.Str("status")
	if !ok {
		return nil, api.Errorf(400, "Missing status in body")
	}
	_, hookSandbox := r.Body["hookSandbox"]
	if r.Caller.Scope == auth.Sandbox && (r.Body["hookMode"] == "command" || hookSandbox) {
		return nil, api.Errorf(403, "A sandboxed terminal runs the hook as configured, or none")
	}
	if status == "in_progress" || status == "in_review" || status == "done" {
		if _, err := parseHookControl(r.Body); err != nil {
			return nil, err
		}
	}
	var closing []string
	if t := GetTask(project, n); status == "done" && (t == nil || t.Status != "done") {
		closing = ChatsOnTask(project, n)
	}
	defer quiet(r, project, n)()
	result := SetStatus(project, n, status)
	if len(closing) > 0 && result.Success {
		return endedResult{result, closing}, nil
	}
	return result, nil
}

func deleteRoute(r *api.Request) (any, error) {
	project, n, err := projectAndNumber(r)
	if err != nil {
		return nil, err
	}
	permanent := r.Query.Get("permanent") == "1"
	if permanent && r.Caller.Sandboxed {
		return nil, api.Errorf(403, "Deleting a task for good is not allowed from a sandbox")
	}
	defer quiet(r, project, n)()
	trashed := trashTask(project, n)
	if !permanent || !trashed.Success {
		return trashed, nil
	}
	purged := purgeTask(project, n, true)
	out := map[string]any{"success": purged.Success, "taskNumber": n, "deleted": purged.Success}
	if purged.Error != "" {
		out["error"] = purged.Error
	}
	if purged.BranchKept != "" {
		out["branchKept"] = purged.BranchKept
	}
	if trashed.Branch != "" {
		out["branch"] = trashed.Branch
		out["branchDeleted"] = purged.BranchKept == ""
	}
	if trashed.WorktreeTrashed != "" {
		out["worktreeTrashed"] = trashed.WorktreeTrashed
	}
	return out, nil
}

func succeeded(result any) bool {
	switch v := result.(type) {
	case StartResult:
		return v.Success
	case Result:
		return v.Success
	case endedResult:
		return v.Success
	}
	return false
}

type endedResult struct {
	Result
	EndedChats []string `json:"endedChats"`
}

// afterTaskMove tells the window about a move the API made, which it owns the
// rest of: a started task's terminal and start hook, a transition's hook, a
// done task's cleanup. The status before the move is read first, since a
// re-run of set-status to the same column fires nothing.
func afterTaskMove(r *api.Request, route *api.Route) func(any) {
	switch {
	case isTaskStart(r):
		return func(result any) { afterStart(r, result) }
	case r.Method == "PATCH" && len(r.Segments) == 3 && r.Segments[0] == "tasks" && r.Segments[2] == "status":
		status, _ := r.Str("status")
		n, err := strconv.Atoi(r.Segments[1])
		if err != nil || (status != "in_progress" && status != "in_review" && status != "done") {
			return nil
		}
		project := r.Query.Get("project")
		prev := ""
		if t := GetTask(project, n); t != nil {
			prev = t.Status
		}
		return func(result any) { afterStatus(r, project, n, prev, status, result) }
	case r.Method == "POST" && len(r.Segments) == 1 && r.Segments[0] == "tasks":
		return func(result any) { recordRun(r, result, "created") }
	}
	return nil
}

func recordRun(r *api.Request, result any, how string) {
	started, ok := result.(StartResult)
	if !ok || !started.Success || started.Task == nil {
		return
	}
	if run := RunOf(r.Caller.PtyID); run != "" {
		SetTaskRun(r.Query.Get("project"), started.Task.TaskNumber, how, run)
	}
}

func afterStart(r *api.Request, result any) {
	started, ok := result.(StartResult)
	if !ok || !started.Success || started.Task == nil {
		return
	}
	if len(r.Segments) == 2 {
		recordRun(r, result, "created")
	}
	recordRun(r, result, "started")
	project := r.Query.Get("project")
	for _, l := range startedListeners {
		l(r.Caller, project, started.Task.TaskNumber)
	}
	if started.WorktreePath == "" || started.Task.Branch == "" {
		return
	}
	push := map[string]any{
		"project":      project,
		"taskNumber":   started.Task.TaskNumber,
		"worktreePath": started.WorktreePath,
		"branch":       started.Task.Branch,
		"createdAt":    started.Task.CreatedAt,
	}
	if IsHomeChat(r.Caller.PtyID) {
		push["surface"] = "chat"
	}
	for k, v := range cliMove(r, project, "start") {
		push[k] = v
	}
	pushTaskEvent("cli:task-started", push)
}

func afterStatus(r *api.Request, project string, n int, prev, status string, result any) {
	if !succeeded(result) {
		return
	}
	task := TaskWithWorkspace(project, n)
	if task == nil {
		return
	}
	if status == "done" {
		if prev == "done" {
			return
		}
		push := map[string]any{"project": project, "taskNumber": n, "task": task}
		for k, v := range cliMove(r, project, "done") {
			push[k] = v
		}
		pushTaskEvent("cli:task-completed", push)
		return
	}
	if prev == "" || prev == status {
		return
	}
	hookType := "continue"
	if status == "in_review" {
		hookType = "review"
	} else if prev == "todo" {
		hookType = "start"
	}
	push := map[string]any{"project": project, "taskNumber": n, "origStatus": prev, "newStatus": status, "task": task}
	for k, v := range cliMove(r, project, hookType) {
		push[k] = v
	}
	pushTaskEvent("cli:task-transitioned", push)
}
