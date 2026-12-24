package agent

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"
)

func acpToolKind(kind any) string {
	switch kind {
	case "execute":
		return "command"
	case "edit", "delete", "move":
		return "edit"
	case "read", "search", "fetch":
		return kind.(string)
	}
	return "other"
}

func acpToolStatus(status any) string {
	switch status {
	case "pending":
		return "pending"
	case "failed", "completed":
		return status.(string)
	}
	return "running"
}

// replacementDiff writes ACP's whole old and new text as a unified diff.
func replacementDiff(path string, oldText *string, newText string) string {
	var before []string
	if oldText != nil && *oldText != "" {
		before = strings.Split(*oldText, "\n")
	}
	after := strings.Split(newText, "\n")
	start := 0
	for start < len(before) && start < len(after) && before[start] == after[start] {
		start++
	}
	endBefore, endAfter := len(before), len(after)
	for endBefore > start && endAfter > start && before[endBefore-1] == after[endAfter-1] {
		endBefore--
		endAfter--
	}
	var lines []string
	for _, l := range before[start:endBefore] {
		lines = append(lines, "-"+l)
	}
	for _, l := range after[start:endAfter] {
		lines = append(lines, "+"+l)
	}
	header := fmt.Sprintf("@@ -%d,%d +%d,%d @@", start+1, endBefore-start, start+1, endAfter-start)
	return fmt.Sprintf("--- a/%s\n+++ b/%s\n%s\n%s", path, path, header, strings.Join(lines, "\n"))
}

func acpContentText(content []J) string {
	var parts []string
	for _, item := range content {
		if item.S("type") == "content" {
			inner := item.Obj("content")
			if inner.S("type") == "text" && inner.S("text") != "" {
				parts = append(parts, inner.S("text"))
			}
		}
	}
	return strings.Join(parts, "\n")
}

func acpContentFiles(content []J) []any {
	var files []any
	for _, item := range content {
		if item.S("type") != "diff" {
			continue
		}
		path := item.S("path")
		var old *string
		change := "add"
		if s, ok := item["oldText"].(string); ok {
			old = &s
			change = "modify"
		}
		files = append(files, map[string]any{"path": path, "change": change, "diff": replacementDiff(path, old, item.S("newText"))})
	}
	return files
}

func acpPlanEntries(entries []J) []any {
	out := []any{}
	for _, e := range entries {
		status := "pending"
		switch e.S("status") {
		case "completed", "in_progress":
			status = e.S("status")
		}
		out = append(out, map[string]any{"text": e.S("content"), "status": status})
	}
	return out
}

func acpOptionKind(kind string) string {
	switch kind {
	case "allow_once", "allow_always", "reject_once", "reject_always":
		return kind
	}
	return "other"
}

// SplitCommand splits a command line on whitespace, honouring single and double quotes.
func SplitCommand(line string) []string {
	var parts []string
	var current strings.Builder
	var quote rune
	started := false
	for _, c := range strings.TrimSpace(line) {
		switch {
		case quote != 0:
			if c == quote {
				quote = 0
			} else {
				current.WriteRune(c)
			}
		case c == '"' || c == '\'':
			quote = c
			started = true
		case unicode.IsSpace(c):
			if started || current.Len() > 0 {
				parts = append(parts, current.String())
			}
			current.Reset()
			started = false
		default:
			current.WriteRune(c)
		}
	}
	if started || current.Len() > 0 {
		parts = append(parts, current.String())
	}
	return parts
}

// InstructionsTag wraps the instructions an ACP agent, which has no system prompt, gets ahead of its first message.
const InstructionsTag = "ouijit-cli-reference"

var preamblePattern = regexp.MustCompile(`<` + InstructionsTag + `>[\s\S]*?</` + InstructionsTag + `>\s*`)

type acpStream struct {
	kind string
	id   string
}

type acpOpen struct {
	kind      string
	text      string
	createdAt int64
}

// AcpSession is an ACP v1 session. ACP streams chunks without ids, so a run of
// chunks of one kind is one node, and a tool call or a change of kind starts the next.
type AcpSession struct {
	mu           sync.Mutex
	rpc          *RPC
	sink         Sink
	proc         *Process
	prefix       string
	instructions string
	initial      string
	caps         map[string]any
	sessionID    string
	cwd          string
	stream       *acpStream
	counter      int
	streaming    map[string]*acpOpen
	order        []string
	tools        map[string]Node
	turn         int
	started      string
	closing      bool
	replaying    bool
	replayed     []Node
}

func (s *AcpSession) Capabilities() map[string]any {
	s.mu.Lock()
	defer s.mu.Unlock()
	return copyMap(s.caps)
}

func copyMap(m map[string]any) map[string]any {
	out := make(map[string]any, len(m))
	for k, v := range m {
		out[k] = v
	}
	return out
}

func (s *AcpSession) open(cwd string, resume *Resume) error {
	s.cwd = cwd
	raw, err := s.rpc.Call("initialize", map[string]any{
		"protocolVersion":    1,
		"clientCapabilities": map[string]any{"fs": map[string]any{"readTextFile": false, "writeTextFile": false}, "terminal": false},
		"clientInfo":         map[string]any{"name": "ouijit", "title": "Ouijit", "version": "1"},
	})
	if err != nil {
		return err
	}
	init := ParseJ(raw)
	agentCaps := init.Obj("agentCapabilities")
	s.mu.Lock()
	s.caps["images"] = agentCaps.Obj("promptCapabilities").Bool("image")
	s.mu.Unlock()
	var response J
	if resume != nil && !resume.Fork && agentCaps.Bool("loadSession") {
		s.mu.Lock()
		s.sessionID = resume.AgentSessionID
		s.replaying = true
		s.mu.Unlock()
		raw, err = s.rpc.Call("session/load", map[string]any{"sessionId": resume.AgentSessionID, "cwd": cwd, "mcpServers": []any{}})
		s.mu.Lock()
		s.replaying = false
		replayed := s.replayed
		s.replayed = nil
		s.mu.Unlock()
		if err != nil {
			return err
		}
		s.sink.History(replayed)
		response = ParseJ(raw)
	} else {
		raw, err = s.rpc.Call("session/new", map[string]any{"cwd": cwd, "mcpServers": []any{}})
		if err != nil {
			return err
		}
		response = ParseJ(raw)
		s.mu.Lock()
		s.sessionID = response.S("sessionId")
		s.mu.Unlock()
	}
	s.mu.Lock()
	if resume != nil && !resume.Fork {
		s.instructions = ""
	}
	id := s.sessionID
	s.mu.Unlock()
	s.sink.Session(Patch{"agentSessionId": id})
	s.applyModes(response.Obj("modes"))
	s.applyModels(response.Obj("models"))
	return nil
}

func (s *AcpSession) applyModes(modes J) {
	available := modes.Objs("availableModes")
	if len(available) == 0 {
		return
	}
	var list []any
	for _, m := range available {
		label := m.S("name")
		if !m.Has("name") || m["name"] == nil {
			label = m.S("id")
		}
		list = append(list, map[string]any{"id": m.S("id"), "label": label, "description": m.OptStr("description")})
	}
	s.mu.Lock()
	s.caps["modes"] = true
	caps := copyMap(s.caps)
	s.mu.Unlock()
	s.sink.Session(Patch{"capabilities": caps, "mode": modes.OptStr("currentModeId"), "modes": cleanOptions(list)})
}

func (s *AcpSession) applyModels(models J) {
	available := models.Objs("availableModels")
	if len(available) == 0 {
		return
	}
	var list []any
	for _, m := range available {
		label := m.S("name")
		if !m.Has("name") || m["name"] == nil {
			label = m.S("modelId")
		}
		list = append(list, map[string]any{"id": m.S("modelId"), "label": label, "description": m.OptStr("description")})
	}
	s.mu.Lock()
	s.caps["models"] = true
	caps := copyMap(s.caps)
	s.mu.Unlock()
	s.sink.Session(Patch{"capabilities": caps, "model": models.OptStr("currentModelId"), "models": cleanOptions(list)})
}

// cleanOptions drops fields left Unset, as JSON drops undefined.
func cleanOptions(list []any) []any {
	out := []any{}
	for _, item := range list {
		m := item.(map[string]any)
		for k, v := range m {
			if IsUnset(v) {
				delete(m, k)
			}
		}
		out = append(out, m)
	}
	return out
}

func (s *AcpSession) id(rest string) string {
	if s.replaying {
		return s.prefix + "-" + rest
	}
	return s.prefix + "-" + s.started + "-" + rest
}

// emit is called with s.mu held; it releases it around the sink.
func (s *AcpSession) emit(n Node) {
	if s.replaying {
		for i, existing := range s.replayed {
			if existing.ID() == n.ID() {
				s.replayed[i] = n
				return
			}
		}
		s.replayed = append(s.replayed, n)
		return
	}
	s.mu.Unlock()
	s.sink.Node(n)
	s.mu.Lock()
}

func (s *AcpSession) appendText(kind, text string) {
	if s.stream == nil || s.stream.kind != kind {
		id := s.id(fmt.Sprintf("%d-%d", s.turn, s.counter))
		s.counter++
		s.stream = &acpStream{kind, id}
		createdAt := Now()
		if kind == "user_message" {
			s.emit(Node{"id": id, "kind": kind, "parentId": nil, "createdAt": createdAt, "text": text, "attachments": []any{}, "delivery": "prompt"})
		} else {
			status := "running"
			if s.replaying {
				status = "completed"
			}
			if !s.replaying {
				s.streaming[id] = &acpOpen{kind, text, createdAt}
				s.order = append(s.order, id)
			}
			s.emit(Node{"id": id, "kind": kind, "parentId": nil, "createdAt": createdAt, "text": text, "status": status})
		}
		return
	}
	if s.replaying {
		for i, existing := range s.replayed {
			if existing.ID() == s.stream.id {
				s.replayed[i] = existing.With(map[string]any{"text": existing.Str("text") + text})
			}
		}
		return
	}
	if open := s.streaming[s.stream.id]; open != nil {
		open.text += text
	}
	id := s.stream.id
	s.mu.Unlock()
	s.sink.Append(id, "text", text)
	s.mu.Lock()
}

func (s *AcpSession) notification(method string, params J) {
	if method != "session/update" {
		return
	}
	update := params.Obj("update")
	chunk := update.Obj("content")
	s.mu.Lock()
	defer s.mu.Unlock()
	switch update.S("sessionUpdate") {
	case "agent_message_chunk":
		if chunk.S("type") == "text" {
			s.appendText("assistant_message", chunk.S("text"))
		}
	case "agent_thought_chunk":
		if chunk.S("type") == "text" {
			s.appendText("reasoning", chunk.S("text"))
		}
	case "user_message_chunk":
		if s.replaying && chunk.S("type") == "text" {
			if text := preamblePattern.ReplaceAllString(chunk.S("text"), ""); text != "" {
				s.appendText("user_message", text)
			}
		}
	case "tool_call", "tool_call_update":
		s.stream = nil
		s.toolCall(update)
	case "plan":
		s.emit(Node{"id": s.prefix + "-plan", "kind": "plan", "parentId": nil, "createdAt": Now(), "entries": acpPlanEntries(update.Objs("entries"))})
	case "available_commands_update":
		commands := update.Objs("availableCommands")
		s.caps["commands"] = len(commands) > 0
		list := []any{}
		for _, c := range commands {
			hint := c.Obj("input").OptStr("hint")
			list = append(list, map[string]any{"name": c.S("name"), "description": c.OptStr("description"), "argumentHint": hint})
		}
		caps := copyMap(s.caps)
		s.mu.Unlock()
		s.sink.Session(Patch{"capabilities": caps, "commands": cleanOptions(list)})
		s.mu.Lock()
	case "current_mode_update":
		s.mu.Unlock()
		s.sink.Session(Patch{"mode": update.S("currentModeId")})
		s.mu.Lock()
	case "usage_update":
		if used, ok := update.Num("used"); ok {
			usage := map[string]any{"contextTokens": used}
			if size, ok := update.Num("size"); ok {
				usage["contextWindow"] = size
			}
			s.mu.Unlock()
			s.sink.Session(Patch{"usage": usage})
			s.mu.Lock()
		}
	}
}

func (s *AcpSession) toolCall(update J) {
	toolCallID := update.S("toolCallId")
	node, ok := s.tools[toolCallID]
	if ok {
		node = node.Clone()
	} else {
		node = Node{"id": s.id("tool-" + toolCallID), "kind": "tool_call", "parentId": nil, "createdAt": Now(), "tool": "other",
			"name": "tool", "title": "Tool call", "input": map[string]any{}, "output": "", "files": []any{}, "status": "running"}
	}
	if title, ok := update.Str("title"); ok {
		node["title"] = title
	}
	if kind, ok := update["kind"]; ok && kind != nil {
		node["tool"] = acpToolKind(kind)
		node["name"] = update.S("kind")
	}
	if status, ok := update["status"]; ok && status != nil {
		node["status"] = acpToolStatus(status)
	}
	if raw, ok := update["rawInput"]; ok && raw != nil {
		node["input"] = raw
		if m, ok := raw.(map[string]any); ok {
			if command, ok := m["command"].(string); ok && node["tool"] == "command" {
				node["command"] = command
			}
		}
	}
	if update.Has("content") && update["content"] != nil {
		content := update.Objs("content")
		if text := acpContentText(content); text != "" {
			node["output"] = text
		}
		if files := acpContentFiles(content); len(files) > 0 {
			node["files"] = files
		}
	}
	if raw, ok := update["rawOutput"]; ok && raw != nil && node.Str("output") == "" {
		switch v := raw.(type) {
		case string:
			node["output"] = v
		case map[string]any:
			if out, ok := v["output"].(string); ok {
				node["output"] = out
			} else {
				b, _ := json.Marshal(v)
				node["output"] = string(b)
			}
		default:
			b, _ := json.Marshal(v)
			node["output"] = string(b)
		}
	}
	s.tools[toolCallID] = node
	s.emit(node)
}

func (s *AcpSession) request(method string, params J) (any, error) {
	if method != "session/request_permission" {
		return nil, &RPCError{Code: -32601, Message: "ACP agent does not provide " + method}
	}
	toolCall := params.Obj("toolCall")
	callID := toolCall.S("toolCallId")
	s.mu.Lock()
	tool, known := s.tools[callID]
	title := "Allow this?"
	if t, ok := toolCall.Str("title"); ok {
		title = t
	} else if known {
		title = tool.Str("title")
	}
	toolNodeID := s.id("tool-" + callID)
	if known {
		toolNodeID = tool.ID()
	}
	prefix := s.prefix
	s.mu.Unlock()
	var options []any
	for _, o := range params.Objs("options") {
		options = append(options, map[string]any{"id": o.S("optionId"), "label": o.S("name"), "kind": acpOptionKind(o.S("kind"))})
	}
	if options == nil {
		options = []any{}
	}
	answer := s.sink.Ask(Node{
		"id":         fmt.Sprintf("%s-permission-%s-%d", prefix, callID, Now()),
		"parentId":   nil,
		"request":    "approval",
		"title":      title,
		"toolCallId": toolNodeID,
		"options":    options,
		"questions":  []any{},
	})
	if answer.Kind == "option" {
		return map[string]any{"outcome": map[string]any{"outcome": "selected", "optionId": answer.OptionID}}, nil
	}
	return map[string]any{"outcome": map[string]any{"outcome": "cancelled"}}, nil
}

func (s *AcpSession) blocks(in UserInput) ([]any, error) {
	var blocks []any
	s.mu.Lock()
	if s.instructions != "" {
		blocks = append(blocks, map[string]any{"type": "text", "text": "<" + InstructionsTag + ">\n" + s.instructions + "\n</" + InstructionsTag + ">"})
		s.instructions = ""
	}
	images, _ := s.caps["images"].(bool)
	s.mu.Unlock()
	if in.Text != "" {
		blocks = append(blocks, map[string]any{"type": "text", "text": in.Text})
	}
	for _, a := range in.Attachments {
		if strings.HasPrefix(a.MimeType, "image/") && images {
			data, err := os.ReadFile(a.Path)
			if err != nil {
				return nil, err
			}
			blocks = append(blocks, map[string]any{"type": "image", "mimeType": a.MimeType, "data": base64.StdEncoding.EncodeToString(data)})
		} else {
			blocks = append(blocks, map[string]any{"type": "resource_link", "uri": "file://" + a.Path, "name": a.Name, "mimeType": a.MimeType})
		}
	}
	if blocks == nil {
		blocks = []any{}
	}
	return blocks, nil
}

func (s *AcpSession) Prompt(in UserInput) error {
	s.mu.Lock()
	s.turn++
	s.stream = nil
	s.mu.Unlock()
	prompt, err := s.blocks(in)
	if err != nil {
		return err
	}
	s.sink.Session(Patch{"status": "running"})
	s.mu.Lock()
	id := s.sessionID
	s.mu.Unlock()
	s.rpc.Go("session/prompt", map[string]any{"sessionId": id, "prompt": prompt}, func(raw json.RawMessage, err error) {
		s.mu.Lock()
		if err != nil && s.closing {
			s.mu.Unlock()
			return
		}
		s.finishStreams()
		if err != nil {
			s.notice("error", err.Error())
		} else {
			switch ParseJ(raw).S("stopReason") {
			case "cancelled":
				s.emit(StoppedNode(s.id(fmt.Sprintf("stopped-%d", s.turn))))
			case "refusal":
				s.notice("warning", "The agent refused this request")
			case "max_tokens":
				s.notice("warning", "The agent hit its token limit")
			}
		}
		s.mu.Unlock()
		s.sink.Session(Patch{"status": "idle"})
	})
	return nil
}

func (s *AcpSession) finishStreams() {
	s.stream = nil
	order := s.order
	streaming := s.streaming
	s.order = nil
	s.streaming = map[string]*acpOpen{}
	for _, id := range order {
		open := streaming[id]
		s.mu.Unlock()
		s.sink.Node(Node{"id": id, "kind": open.kind, "parentId": nil, "createdAt": open.createdAt, "text": open.text, "status": "completed"})
		s.mu.Lock()
	}
}

func (s *AcpSession) notice(level, text string) {
	id := fmt.Sprintf("%s-notice-%d-%d", s.prefix, Now(), s.counter)
	s.counter++
	s.mu.Unlock()
	s.sink.Node(Notice(id, level, text))
	s.mu.Lock()
}

func (s *AcpSession) Send(in UserInput, _ string) error { return s.Prompt(in) }

func (s *AcpSession) Clear() error {
	raw, err := s.rpc.Call("session/new", map[string]any{"cwd": s.cwd, "mcpServers": []any{}})
	if err != nil {
		return err
	}
	s.mu.Lock()
	s.sessionID = ParseJ(raw).S("sessionId")
	s.instructions = s.initial
	s.stream = nil
	s.tools = map[string]Node{}
	id := s.sessionID
	s.mu.Unlock()
	s.sink.Reset()
	s.sink.Session(Patch{"agentSessionId": id})
	return nil
}

func (s *AcpSession) Interrupt() error {
	s.mu.Lock()
	id := s.sessionID
	s.mu.Unlock()
	s.rpc.Notify("session/cancel", map[string]any{"sessionId": id})
	return nil
}

func (s *AcpSession) SetMode(mode string) error {
	_, err := s.rpc.Call("session/set_mode", map[string]any{"sessionId": s.sessionID, "modeId": mode})
	return err
}

func (s *AcpSession) SetModel(model string) error {
	_, err := s.rpc.Call("session/set_model", map[string]any{"sessionId": s.sessionID, "modelId": model})
	return err
}

func (s *AcpSession) Close() error {
	s.mu.Lock()
	s.closing = true
	s.mu.Unlock()
	s.rpc.Dispose()
	_ = s.proc.Stdin.Close()
	s.proc.Terminate(3 * time.Second)
	return nil
}

// StartAcpSession runs any ACP agent over stdio, for `acp` and for agents whose own protocol is ACP.
func StartAcpSession(ctx Context, command string, args []string, prefix, label string) (*AcpSession, error) {
	proc, err := ctx.Spawn(Spawn{Command: command, Args: args})
	if err != nil {
		return nil, err
	}
	s := &AcpSession{
		sink: ctx.Sink, proc: proc, prefix: prefix, instructions: ctx.Instructions, initial: ctx.Instructions,
		caps:      map[string]any{"images": false, "steer": false, "queue": false, "interrupt": true, "models": false, "effort": false, "modes": false, "commands": false, "fork": false, "rewind": false, "compact": false},
		streaming: map[string]*acpOpen{}, tools: map[string]Node{}, started: strconv.FormatInt(Now(), 36),
	}
	s.rpc = NewRPC(proc, RPCHandlers{
		Notification: func(method string, params json.RawMessage) { s.notification(method, ParseJ(params)) },
		Request:      func(method string, params json.RawMessage) (any, error) { return s.request(method, ParseJ(params)) },
	}, true, ctx.Sink.Log)
	go func() {
		code := proc.ExitCode()
		s.mu.Lock()
		closing := s.closing
		s.mu.Unlock()
		if closing {
			return
		}
		status := "error"
		if code == 0 {
			status = "exited"
		}
		detail := proc.StderrTail()
		if detail == "" {
			detail = fmt.Sprintf("%s exited (code %s)", label, exitWords(code))
		}
		ctx.Sink.Session(Patch{"status": status, "statusDetail": detail})
	}()
	if err := s.open(ctx.Cwd, ctx.Resume); err != nil {
		_ = s.Close()
		if tail := proc.StderrTail(); tail != "" {
			return nil, errors.New(tail)
		}
		return nil, err
	}
	return s, nil
}

type acpDriver struct{}

func (acpDriver) ID() string    { return "acp" }
func (acpDriver) Label() string { return "ACP agent" }
func (acpDriver) Probe() Probe  { return Probe{Installed: true} }

func (acpDriver) Start(ctx Context) (Session, error) {
	parts := SplitCommand(ctx.Preferences.AcpCommand)
	if len(parts) == 0 || parts[0] == "" {
		return nil, errors.New("Set the ACP agent command in Settings → Chat to use an ACP agent.")
	}
	command := parts[0]
	resolved := command
	if !strings.Contains(command, "/") {
		if found := ResolveBinary(command); found != "" {
			resolved = found
		}
	}
	return StartAcpSession(ctx, resolved, parts[1:], "acp", command)
}

func init() { Register(acpDriver{}) }
