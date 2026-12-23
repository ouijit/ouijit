package chats

import (
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/api"
	"github.com/ouijit/ouijit/ouid-go/internal/chats/agent"
	"github.com/ouijit/ouijit/ouid-go/internal/sessions"
	"github.com/ouijit/ouijit/ouid-go/internal/store"
	"github.com/ouijit/ouijit/ouid-go/internal/window"
)

func init() {
	api.Handle("GET", "chats", func(*api.Request) (any, error) { return List(), nil })
	api.Handle("POST", "chats", openChat, api.Mutating())
	api.Handle("GET", "chats/:ptyId", readChat, api.Sandboxed(api.OwnTerminal))
	api.Handle("POST", "chats/:id/messages", sendMessage, api.Mutating())
	api.Handle("POST", "chats/:id/requests/:requestId", answerRequest, api.Mutating())
	api.Handle("POST", "chats/:id/interrupt", interruptChat, api.Mutating())
}

func asHTTP(err error) error {
	if errors.Is(err, ErrNotFound) {
		return api.Errorf(404, "%s", err.Error())
	}
	return err
}

func readChat(r *api.Request) (any, error) {
	id := r.Params["ptyId"]
	if after := r.Query.Get("after"); after != "" || r.Query.Has("after") {
		seq, err := strconv.ParseInt(strings.TrimSpace(after), 10, 64)
		if err != nil {
			return nil, api.Errorf(400, "after must be an integer")
		}
		wait, _ := strconv.ParseFloat(r.Query.Get("wait"), 64)
		if wait > 30 {
			wait = 30
		}
		events := waitFor(id, seq, time.Duration(wait*float64(time.Second)))
		if events == nil {
			return nil, api.Errorf(410, "Those events are gone; read the chat again")
		}
		return map[string]any{"id": id, "events": events}, nil
	}
	snap := GetSnapshot(id)
	if snap == nil {
		return nil, api.Errorf(404, "Chat %s not found", id)
	}
	pending := []any{}
	for _, n := range snap.Nodes {
		if n.Kind() == "request" && n.Str("status") == "pending" {
			p := map[string]any{"id": n.ID(), "title": n["title"], "options": n["options"], "questions": n["questions"]}
			if d, ok := n["detail"]; ok {
				p["detail"] = d
			}
			pending = append(pending, p)
		}
	}
	return map[string]any{"info": snap.Info, "nodes": snap.Nodes, "seq": snap.Seq, "text": transcriptText(snap.Nodes),
		"unread": Unread(id), "pending": pending}, nil
}

// callerSandbox is a sandboxed caller's own sandbox, which everything it starts runs in.
func callerSandbox(r *api.Request) map[string]any {
	if !r.Caller.Sandboxed {
		return nil
	}
	if r.Caller.Sandbox != nil {
		return r.Caller.Sandbox
	}
	if s, ok := sessions.Get(r.Caller.PtyID); ok && s.Sandbox != nil {
		return s.Sandbox
	}
	return nil
}

func sameSandbox(a any, b map[string]any) bool {
	am, _ := a.(map[string]any)
	if am == nil || b == nil {
		return am == nil && b == nil
	}
	return am["provider"] == b["provider"] && am["settings"] == b["settings"]
}

// refuseOutsideOwnSandbox: a sandboxed caller steers only the sessions in its own sandbox.
func refuseOutsideOwnSandbox(r *api.Request, id string) error {
	caller := callerSandbox(r)
	if caller == nil && !(r.Caller.Sandboxed && r.Caller.Forwarded) {
		return nil
	}
	snap := GetSnapshot(id)
	if snap == nil {
		return nil
	}
	if caller != nil && sameSandbox(snap.Info["sandbox"], caller) {
		return nil
	}
	instead := ""
	if t := infoTaskID(snap.Info); t != nil {
		instead = fmt.Sprintf(" To work on its task, open a chat of your own: ouijit chat open --task %d --project %s", *t, snap.Info.Str("projectPath"))
	}
	return api.Errorf(403, "Chat %s runs outside your sandbox, so you cannot message, answer or interrupt it.%s", id, instead)
}

func carryOnHint(info agent.Info) string {
	if t := infoTaskID(info); t != nil && taskStatus(info.Str("projectPath"), *t) == "done" {
		return "Its task is done."
	}
	return "Message it again and it picks up where it left off."
}

func taskStatus(projectPath string, taskNumber int64) string {
	var status string
	_ = store.DB().QueryRow(`SELECT status FROM tasks WHERE project_path = ? AND task_number = ? AND trashed_at IS NULL`, projectPath, taskNumber).Scan(&status)
	return status
}

func ended(info agent.Info) bool { return info.Status() == "exited" || info.Status() == "error" }

// refuseEnded: a chat on a card whose agent is gone has nothing running to answer or stop.
func refuseEnded(id string) error {
	snap := GetSnapshot(id)
	if snap == nil || snap.Info.Str("role") != "card" {
		return nil
	}
	if IsLive(id) && !ended(snap.Info) {
		return nil
	}
	return api.Errorf(409, "This chat has ended, and what it asked or was running with it. %s", carryOnHint(snap.Info))
}

const reviveWait = 15 * time.Second

// revive: a chat whose agent has stopped picks up where it left off, as the
// same chat on the same conversation, before it is sent anything.
func revive(id string) error {
	snap := GetSnapshot(id)
	if snap == nil || snap.Info.Str("role") != "card" {
		return nil
	}
	info := snap.Info
	live := IsLive(id)
	if live && !ended(info) {
		return nil
	}
	o := StartOptions{ID: id, Agent: info.Str("agent"), ProjectPath: info.Str("projectPath"), Cwd: info.Str("cwd"), TaskID: infoTaskID(info), Eager: true}
	if live {
		Stop(id)
		_, err := Start(o)
		return err
	}
	op := map[string]any{"action": "open", "projectPath": info.Str("projectPath"), "chat": map[string]any{"id": id, "agent": info.Str("agent")}}
	if t := o.TaskID; t != nil {
		if taskStatus(o.ProjectPath, *t) != "in_progress" && taskStatus(o.ProjectPath, *t) != "in_review" && taskStatus(o.ProjectPath, *t) != "todo" {
			return api.Errorf(409, "This chat ended with its task.")
		}
		op["taskNumber"] = *t
	}
	if res := window.Terminal(op); !res.OK() {
		return api.Errorf(404, "%s", orDefault(res.Error(), "Terminal operation failed"))
	}
	for started := time.Now(); !IsLive(id); time.Sleep(50 * time.Millisecond) {
		if time.Since(started) > reviveWait {
			return api.Errorf(409, "This chat did not start again.")
		}
	}
	return nil
}

func orDefault(s, d string) string {
	if s == "" {
		return d
	}
	return s
}

func sendMessage(r *api.Request) (any, error) {
	id := r.Params["id"]
	text, _ := r.Str("text")
	if strings.TrimSpace(text) == "" {
		return nil, api.Errorf(400, "Missing text in body")
	}
	delivery := "auto"
	if d, _ := r.Str("delivery"); d == "interrupt" {
		delivery = "interrupt"
	}
	if err := refuseOutsideOwnSandbox(r, id); err != nil {
		return nil, err
	}
	from := ""
	if sender := r.Caller.PtyID; sender != "" && sender != id {
		from = sender
	}
	if err := revive(id); err != nil {
		return nil, err
	}
	messageID, err := Prompt(id, PromptInput{Text: text, From: from, Quiet: from != "" && IsLive(from)}, delivery)
	if err != nil {
		return nil, asHTTP(err)
	}
	return map[string]any{"id": messageID}, nil
}

func parseAnswer(body map[string]any) (agent.Answer, error) {
	if option, ok := body["option"].(string); ok {
		a := agent.Answer{Kind: "option", OptionID: option}
		a.Message, _ = body["message"].(string)
		return a, nil
	}
	if answers, ok := body["answers"].(map[string]any); ok {
		out := map[string][]string{}
		for k, v := range answers {
			list, isList := v.([]any)
			if !isList {
				list = []any{v}
			}
			for _, item := range list {
				out[k] = append(out[k], fmt.Sprint(item))
			}
		}
		return agent.Answer{Kind: "answers", Answers: out}, nil
	}
	if body["cancel"] == true {
		return agent.Cancel, nil
	}
	return agent.Answer{}, api.Errorf(400, "Body needs option, answers or cancel")
}

func answerRequest(r *api.Request) (any, error) {
	id := r.Params["id"]
	if r.Caller.PtyID == id {
		return nil, api.Errorf(403, "A chat cannot answer its own requests")
	}
	if err := refuseOutsideOwnSandbox(r, id); err != nil {
		return nil, err
	}
	if err := refuseEnded(id); err != nil {
		return nil, err
	}
	answer, err := parseAnswer(r.Body)
	if err != nil {
		return nil, err
	}
	ok, err := Answer(id, r.Params["requestId"], answer, RoleOf(r.Caller.PtyID) == "home")
	if err != nil {
		return nil, asHTTP(err)
	}
	if !ok {
		return nil, api.Errorf(409, "That request is no longer waiting; it was answered or cancelled")
	}
	notifyAnswered(r.Caller.PtyID, id, r.Params["requestId"], answer)
	return map[string]any{"success": true}, nil
}

func interruptChat(r *api.Request) (any, error) {
	id := r.Params["id"]
	if err := refuseOutsideOwnSandbox(r, id); err != nil {
		return nil, err
	}
	if err := refuseEnded(id); err != nil {
		return nil, err
	}
	if err := Interrupt(id); err != nil {
		return nil, asHTTP(err)
	}
	return map[string]any{"success": true}, nil
}

func parseSandboxWord(v any) (string, error) {
	if v == nil {
		return "", nil
	}
	s, _ := v.(string)
	switch s {
	case "host":
		return "none", nil
	case "none", "nono", "custom":
		return s, nil
	}
	return "", api.Errorf(400, "Invalid sandbox: %v. Must be one of host, nono, custom", v)
}

func describeSession(s sessions.Session) map[string]any {
	sandbox := "host"
	if p, ok := s.Sandbox["provider"].(string); ok && p != "none" {
		sandbox = p
	}
	var taskNumber any
	if s.TaskID != nil {
		taskNumber = *s.TaskID
	}
	var worktree any
	if s.WorktreePath != "" {
		worktree = s.WorktreePath
	}
	out := map[string]any{"sessionId": s.PtyID, "kind": s.Surface, "label": s.Label, "projectPath": s.ProjectPath,
		"taskNumber": taskNumber, "worktreePath": worktree, "sandbox": sandbox, "agentStatus": s.AgentStatus}
	if s.Background > 0 {
		out["background"] = s.Background
	}
	return out
}

func describeSessionID(id string) any {
	if s, ok := sessions.Get(id); ok {
		return describeSession(s)
	}
	return map[string]any{"sessionId": id}
}

// openChat is the task menu's New chat for a task under way, or the project's for none.
func openChat(r *api.Request) (any, error) {
	projectPath, err := r.Project()
	if err != nil {
		return nil, err
	}
	agentID, hasAgent := r.Body["agent"]
	if hasAgent && !agent.IsID(agentID) {
		return nil, api.Errorf(400, "Invalid agent: %v. Must be one of %s", agentID, strings.Join(agent.IDs, ", "))
	}
	model := ""
	if m, ok := r.Body["model"]; ok {
		s, _ := m.(string)
		if strings.TrimSpace(s) == "" {
			return nil, api.Errorf(400, "model must be a model id or name")
		}
		model = strings.TrimSpace(s)
	}
	prompt, _ := r.Str("prompt")
	if strings.TrimSpace(prompt) == "" {
		prompt = ""
	}
	var taskNumber *int64
	if t, ok := r.Body["task"]; ok {
		n, err := strconv.ParseInt(strings.TrimSpace(fmt.Sprint(t)), 10, 64)
		if err != nil {
			return nil, api.Errorf(400, "Task number must be an integer")
		}
		taskNumber = &n
		var branch, worktree *string
		var name string
		var found bool
		row := store.DB().QueryRow(`SELECT name, branch, worktree_path FROM tasks WHERE project_path = ? AND task_number = ? AND trashed_at IS NULL`, projectPath, n)
		found = row.Scan(&name, &branch, &worktree) == nil
		if !found {
			return nil, api.Errorf(404, "Task %d not found", n)
		}
		if branch == nil || *branch == "" || worktree == nil || *worktree == "" {
			return nil, api.Errorf(409, "Task %d is not started; start it with ouijit task start", n)
		}
		if from, ok := r.Body["from"]; ok {
			if prompt, err = continuationPrompt(fmt.Sprint(from), projectPath, n, name, prompt); err != nil {
				return nil, err
			}
		}
	} else if _, ok := r.Body["from"]; ok {
		return nil, api.Errorf(400, "--from carries on a chat of a task, so it needs --task")
	}
	if _, from := r.Body["from"]; taskNumber != nil && !from {
		if reused := emptyChatToReuse(r, projectPath, *taskNumber); reused != "" {
			if model != "" {
				host.mu.Lock()
				s := host.sessions[reused]
				host.mu.Unlock()
				if s != nil {
					if err := host.setModel(s, model); err != nil {
						return nil, err
					}
				}
			}
			if prompt != "" {
				sender := r.Caller.PtyID
				if _, err := Prompt(reused, PromptInput{Text: prompt, From: sender, Quiet: sender != "" && IsLive(sender)}, "auto"); err != nil {
					return nil, asHTTP(err)
				}
			}
			return describeSessionID(reused), nil
		}
	}
	opening := "pty-" + uuid()
	if r.Caller.PtyID != "" && IsLive(r.Caller.PtyID) {
		OpenedBy(opening, r.Caller.PtyID)
	}
	chat := map[string]any{"id": opening}
	if hasAgent {
		chat["agent"] = agentID
	}
	if prompt != "" {
		chat["prompt"] = prompt
	}
	if model != "" {
		chat["model"] = model
	}
	op := map[string]any{"action": "open", "projectPath": projectPath, "chat": chat}
	if taskNumber != nil {
		op["taskNumber"] = *taskNumber
	}
	if r.Caller.Sandboxed && r.Caller.Forwarded {
		return nil, api.Errorf(403, "Forbidden")
	}
	asked, err := parseSandboxWord(r.Body["sandbox"])
	if err != nil {
		return nil, err
	}
	if caller := callerSandbox(r); caller != nil {
		op["sandbox"] = caller
	} else if asked != "" {
		if spec := resolveSandbox(projectPath, asked); spec != nil {
			op["sandbox"] = spec
		} else {
			op["sandbox"] = "none"
		}
	}
	res := window.Terminal(op)
	if !res.OK() {
		return nil, api.Errorf(404, "%s", orDefault(res.Error(), "Terminal operation failed"))
	}
	ptyID, _ := res["ptyId"].(string)
	if ptyID == "" {
		return nil, api.Errorf(404, "The chat did not open")
	}
	return describeSessionID(ptyID), nil
}

func emptyChatToReuse(r *api.Request, projectPath string, taskNumber int64) string {
	empty := emptyTaskChat(projectPath, taskNumber)
	if empty == nil || ended(empty) || (r.Caller.Sandboxed && r.Caller.Forwarded) {
		return ""
	}
	if a, ok := r.Body["agent"]; ok && a != empty.Str("agent") {
		return ""
	}
	if _, ok := r.Body["sandbox"]; ok {
		return ""
	}
	if caller := callerSandbox(r); caller != nil && !sameSandbox(empty["sandbox"], caller) {
		return ""
	}
	return empty.Str("id")
}

func transcriptText(nodes []agent.Node) string {
	var lines []string
	for _, n := range nodes {
		switch n.Kind() {
		case "user_message":
			if from := n.Str("from"); from != "" {
				lines = append(lines, fmt.Sprintf("> (sent by session %s) %s", from, n.Str("text")))
			} else {
				lines = append(lines, "> "+n.Str("text"))
			}
		case "assistant_message":
			if t := n.Str("text"); t != "" {
				lines = append(lines, t)
			}
		case "tool_call":
			lines = append(lines, fmt.Sprintf("[%s] %s", n.Str("status"), n.Str("title")))
		case "plan":
			entries, _ := n["entries"].([]any)
			for _, e := range entries {
				m, _ := e.(map[string]any)
				mark := " "
				if m["status"] == "completed" {
					mark = "x"
				}
				lines = append(lines, fmt.Sprintf("- [%s] %v", mark, m["text"]))
			}
		case "request":
			waiting := ""
			if n.Str("status") == "pending" {
				waiting = " (waiting)"
			}
			lines = append(lines, "? "+n.Str("title")+waiting)
		case "notice":
			lines = append(lines, "! "+n.Str("text"))
		case "subagent":
			lines = append(lines, "[subagent] "+n.Str("title"))
		case "ask":
			what := n.Str("command")
			if u := n.Str("url"); u != "" {
				what = u
			}
			lines = append(lines, fmt.Sprintf("[ask %s] %s", n.Str("state"), what))
		}
	}
	return strings.Join(lines, "\n\n")
}
