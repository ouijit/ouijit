package chats

import (
	"errors"

	"github.com/ouijit/ouijit/ouid-go/internal/chats/agent"
	"github.com/ouijit/ouijit/ouid-go/internal/core"
	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
	"github.com/ouijit/ouijit/ouid-go/internal/sessions"
)

func init() {
	ipc.Handle("chat:probe", func(a ipc.Args) (any, error) {
		p := host.probe(a.String(0), a.Bool(2))
		p.CheckedAt = agent.Now()
		return p, nil
	})
	ipc.Handle("chat:start", func(a ipc.Args) (any, error) {
		var o StartOptions
		if err := a.Bind(0, &o); err != nil {
			return nil, err
		}
		o.Role = ""
		return Start(o)
	})
	ipc.Handle("chat:snapshot", func(a ipc.Args) (any, error) { return nilSnapshot(GetSnapshot(a.String(0))), nil })
	ipc.Handle("chat:list-live", func(ipc.Args) (any, error) { return List(), nil })
	ipc.Handle("chat:list-cards", func(ipc.Args) (any, error) { return listCards(), nil })
	ipc.Handle("chat:since", func(a ipc.Args) (any, error) {
		if out := since(a.String(0), a.Int(1)); out != nil {
			return out, nil
		}
		return nil, nil
	})
	ipc.Handle("chat:latest-for-task", func(a ipc.Args) (any, error) {
		rows := rowsForTask(a.String(0), a.Int(1))
		if len(rows) == 0 {
			return nil, nil
		}
		return GetSnapshot(rows[0].ID), nil
	})
	ipc.Handle("chat:empty-for-task", func(a ipc.Args) (any, error) {
		if info := emptyTaskChat(a.String(0), a.Int(1)); info != nil {
			return info, nil
		}
		return nil, nil
	})
	ipc.Handle("chat:card-chats", func(a ipc.Args) (any, error) { return cardChats(a.String(0)), nil })
	ipc.Handle("chat:prompt", func(a ipc.Args) (any, error) {
		id := a.String(0)
		var in PromptInput
		if err := a.Bind(1, &in); err != nil {
			return nil, err
		}
		delivery := "auto"
		if a.Has(2) {
			delivery = a.String(2)
		}
		if !in.Typed {
			if snap := GetSnapshot(id); snap != nil {
				taskID := infoTaskID(snap.Info)
				if opener := OpenerOf(id, snap.Info.Str("projectPath"), taskID); opener != "" {
					in.From, in.Quiet = opener, true
				}
			}
		}
		messageID, err := Prompt(id, in, delivery)
		if err == nil && in.Typed {
			notifyTyped(id, in.Text)
		}
		return messageID, err
	})
	ipc.Handle("chat:answer", func(a ipc.Args) (any, error) {
		var answer agent.Answer
		if err := a.Bind(2, &answer); err != nil {
			return nil, err
		}
		ok, err := Answer(a.String(0), a.String(1), answer, false)
		if ok {
			notifyAnswered("", a.String(0), a.String(1), answer)
		}
		return ok, err
	})
	ipc.Handle("chat:interrupt", func(a ipc.Args) (any, error) { return nil, Interrupt(a.String(0)) })
	ipc.Handle("chat:kept-image", func(a ipc.Args) (any, error) { return readKeptImage(a.String(1)), nil })
	ipc.Handle("chat:local-image", func(a ipc.Args) (any, error) { return readLocalImage(a.String(1)), nil })
	withSession := func(fn func(s *session, a ipc.Args) (any, error)) ipc.Handler {
		return func(a ipc.Args) (any, error) {
			host.mu.Lock()
			s, err := host.requireL(a.String(0))
			host.mu.Unlock()
			if err != nil {
				return nil, err
			}
			return fn(s, a)
		}
	}
	ipc.Handle("chat:set-model", withSession(func(s *session, a ipc.Args) (any, error) { return nil, host.setModel(s, a.String(1)) }))
	ipc.Handle("chat:set-effort", withSession(func(s *session, a ipc.Args) (any, error) { return nil, host.setEffort(s, a.String(1)) }))
	ipc.Handle("chat:set-mode", withSession(func(s *session, a ipc.Args) (any, error) { return nil, host.setMode(s, a.String(1)) }))
	ipc.Handle("chat:rewind", withSession(func(s *session, a ipc.Args) (any, error) { return nil, host.rewind(s, a.String(1)) }))
	ipc.Handle("chat:compact", withSession(func(s *session, a ipc.Args) (any, error) {
		driver, err := host.readyDriver(s)
		if err != nil {
			return nil, err
		}
		c, ok := driver.(agent.Compacter)
		if !ok {
			return nil, errors.New("This agent cannot compact from chat")
		}
		return nil, host.compact(s, c, "")
	}))
	ipc.Handle("chat:stopBackground", withSession(func(s *session, a ipc.Args) (any, error) {
		return nil, host.stopBackground(s, a.String(1))
	}))
	ipc.Handle("chat:backgroundOutput", withSession(func(s *session, a ipc.Args) (any, error) {
		return host.backgroundOutput(s, a.String(1))
	}))
	ipc.Handle("chat:mcp", withSession(func(s *session, a ipc.Args) (any, error) {
		driver, err := host.readyDriver(s)
		if err != nil {
			return nil, err
		}
		m, ok := driver.(agent.Mcp)
		if !ok {
			return nil, errors.New("This agent has no MCP servers to manage")
		}
		var action map[string]any
		_ = a.Bind(1, &action)
		page, err := m.Mcp(action)
		if page == "" {
			return nil, err
		}
		return page, err
	}))
	ipc.Handle("chat:fork", func(a ipc.Args) (any, error) { return fork(a.String(0)) })
	ipc.Handle("chat:stop", func(a ipc.Args) (any, error) { Stop(a.String(0)); return nil, nil })
	ipc.Handle("chat:run-unsandboxed", func(a ipc.Args) (any, error) { return nil, RunUnsandboxed(a.String(0)) })
	ipc.Handle("chat:trash", func(a ipc.Args) (any, error) { return nil, trashProjectChat(a.String(0)) })
	ipc.Handle("trash:purge-chat", func(a ipc.Args) (any, error) { return nil, purgeChat(a.String(0)) })
	ipc.Handle("chat:restore", func(a ipc.Args) (any, error) { return nil, restoreProjectChat(a.String(0)) })

	sessions.Provide("chat", chatSessions)
	core.BusyChats = busyChats
	core.HoldQueues = holdQueues
	core.AtStop(60, func(core.How) {
		rememberLiveChats()
		killAll()
		agent.StopHelper()
	})
	core.AfterTerminals(resumeAtStart)
}

// nilSnapshot keeps a missing chat null on the wire rather than a typed nil.
func nilSnapshot(s *Snapshot) any {
	if s == nil {
		return nil
	}
	return s
}

func infoTaskID(info agent.Info) *int64 {
	if f, ok := info["taskId"].(float64); ok {
		n := int64(f)
		return &n
	}
	if n, ok := info["taskId"].(int64); ok {
		return &n
	}
	return nil
}

func stillWorking(info agent.Info) bool {
	bg, _ := info["background"].([]any)
	return info.Status() == "running" || len(bg) > 0
}

func holdsRestart(info agent.Info) bool {
	return info.Str("role") != "automation" && (stillWorking(info) || info.Status() == "awaiting")
}

func busyChats() []string {
	var out []string
	for _, info := range List() {
		if holdsRestart(info) {
			out = append(out, info.Str("id"))
		}
	}
	return out
}

func chatSessions() []sessions.Session {
	var out []sessions.Session
	for _, info := range List() {
		s := sessions.Session{PtyID: info.Str("id"), Surface: "chat", Label: info.Str("label"), ProjectPath: info.Str("projectPath"),
			WorktreePath: info.Str("worktreePath"), Role: info.Str("role"), Working: stillWorking(info), Awaiting: info.Status() == "awaiting"}
		if t := infoTaskID(info); t != nil {
			n := int(*t)
			s.TaskID = &n
		}
		if sb, ok := info["sandbox"].(map[string]any); ok {
			s.Sandbox = sb
		}
		var status *string
		switch {
		case stillWorking(info):
			v := "thinking"
			status = &v
		case info.Status() == "idle" || info.Status() == "awaiting":
			v := "ready"
			status = &v
		}
		s.AgentStatus = status
		if bg, _ := info["background"].([]any); len(bg) > 0 {
			s.Background = len(bg)
		}
		out = append(out, s)
	}
	return out
}

func emptyTaskChat(projectPath string, taskID int64) agent.Info {
	host.mu.Lock()
	defer host.mu.Unlock()
	for _, s := range host.sessions {
		info := s.info
		t := infoTaskID(info)
		if info.Str("role") != "card" || info.Str("projectPath") != projectPath || t == nil || *t != taskID {
			continue
		}
		if _, asked := firstAsked(s.nodes); asked || len(unreadL(s)) > 0 {
			continue
		}
		return info.Apply(nil)
	}
	return nil
}

func cardChats(projectPath string) []map[string]any {
	out := []map[string]any{}
	for _, row := range cardChatRows(projectPath) {
		snap := GetSnapshot(row.ID)
		if snap == nil || !agent.IsID(row.Agent) {
			continue
		}
		asked, ok := firstAsked(snap.Nodes)
		if !ok {
			continue
		}
		var taskID any
		if row.TaskID != nil {
			taskID = *row.TaskID
		}
		out = append(out, map[string]any{"id": row.ID, "taskId": taskID, "agent": row.Agent, "sandbox": row.sandbox(),
			"firstMessage": asked, "updatedAt": row.UpdatedAt})
	}
	return out
}

func fork(id string) (*Snapshot, error) {
	source := GetSnapshot(id)
	asid, _ := source.infoString("agentSessionId")
	if source == nil || asid == "" {
		return nil, errors.New("Nothing to fork yet: the agent has not started a conversation")
	}
	row := storedRow(id)
	o := StartOptions{Agent: source.Info.Str("agent"), ProjectPath: source.Info.Str("projectPath"), Cwd: source.Info.Str("cwd"),
		TaskID: infoTaskID(source.Info), Sandbox: "none", Resume: &agent.Resume{AgentSessionID: asid, Fork: true}}
	if row != nil {
		if row.WorktreePath != nil {
			o.WorktreePath = *row.WorktreePath
		}
		if sb := row.sandbox(); sb != nil {
			o.Sandbox = sb
		}
	}
	snap, err := Start(o)
	if err != nil {
		return nil, err
	}
	host.mu.Lock()
	defer host.mu.Unlock()
	forked := host.sessions[snap.Info.Str("id")]
	if forked == nil {
		return snap, nil
	}
	if len(forked.nodes) == 0 {
		forked.nodes = append([]agent.Node{}, source.Nodes...)
	}
	return forked.snapshotL(), nil
}

func (s *Snapshot) infoString(key string) (string, bool) {
	if s == nil {
		return "", false
	}
	v, ok := s.Info[key].(string)
	return v, ok
}

func trashProjectChat(id string) error {
	snap := GetSnapshot(id)
	if snap == nil || snap.Info.Str("role") != "card" || infoTaskID(snap.Info) != nil {
		return errors.New("Not a project's chat: " + id)
	}
	Stop(id)
	trashRow(id)
	return nil
}

func purgeChat(id string) error {
	if row := storedRow(id); row == nil || row.Role != "card" || row.TaskID != nil || row.TrashedAt == nil {
		return purgeHomeChat(id)
	}
	Stop(id)
	deleteRow(id)
	return nil
}

func restoreProjectChat(id string) error {
	row := storedRow(id)
	if row == nil || row.Role != "card" || row.TaskID != nil || row.TrashedAt == nil {
		return errors.New("No chat " + id + " in the trash")
	}
	restoreRow(id)
	return nil
}

var answeredHooks []func(from, id, requestID string, answer agent.Answer)

// OnAnswered hears each request a client answered, for whoever follows the chat.
func OnAnswered(fn func(from, id, requestID string, answer agent.Answer)) {
	answeredHooks = append(answeredHooks, fn)
}

func notifyAnswered(from, id, requestID string, answer agent.Answer) {
	for _, fn := range answeredHooks {
		go fn(from, id, requestID, answer)
	}
}
