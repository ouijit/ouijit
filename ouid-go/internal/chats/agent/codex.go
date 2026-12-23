package agent

import (
	"encoding/json"
	"errors"
	"fmt"
	"math/rand"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
)

// codexMinVersion is the oldest release the driver has been recorded against; app-server's v2 surface moves between releases.
const codexMinVersion = "0.149.0"

func codexCaps() map[string]any {
	return map[string]any{
		"images": true, "steer": true, "queue": false, "interrupt": true, "models": true, "effort": true,
		"modes": true, "commands": false, "fork": true, "rewind": false, "compact": true,
	}
}

func codexNodeID(itemID string) string { return "codex-" + itemID }

func codexItemStatus(status any) string {
	switch status {
	case "inProgress":
		return "running"
	case "failed", "declined":
		return status.(string)
	}
	return "completed"
}

func codexFileChanges(changes any) []any {
	list, ok := changes.([]any)
	if !ok {
		return []any{}
	}
	files := []any{}
	for _, raw := range list {
		change, _ := raw.(map[string]any)
		c := J(change)
		kind := c.Obj("kind")
		file := map[string]any{"path": c.S("path")}
		moved, isMove := kind["move_path"].(string)
		switch {
		case kind.S("type") == "add":
			file["change"] = "add"
		case kind.S("type") == "delete":
			file["change"] = "delete"
		case kind["move_path"] != nil && kind["move_path"] != "":
			file["change"] = "move"
		default:
			file["change"] = "modify"
		}
		if isMove {
			file["path"] = moved
			if moved != "" {
				file["movedFrom"] = c.S("path")
			}
		}
		if diff, ok := c["diff"].(string); ok {
			file["diff"] = diff
		}
		files = append(files, file)
	}
	return files
}

func codexText(content []J) string {
	var parts []string
	for _, part := range content {
		if part.S("type") == "text" {
			parts = append(parts, part.S("text"))
		}
	}
	return strings.Join(parts, "\n")
}

func joinStrings(list []any, sep string) string {
	parts := make([]string, 0, len(list))
	for _, v := range list {
		parts = append(parts, J{"v": v}.S("v"))
	}
	return strings.Join(parts, sep)
}

// present copies the keys item has, as a JS object literal drops undefined members.
func present(item J, keys ...string) map[string]any {
	out := map[string]any{}
	for _, k := range keys {
		if v, ok := item[k]; ok {
			out[k] = v
		}
	}
	return out
}

func codexTool(item J, fields map[string]any) Node {
	n := Node{"id": codexNodeID(item.S("id")), "kind": "tool_call", "parentId": nil, "createdAt": Now(), "files": []any{}, "output": ""}
	for k, v := range fields {
		if !IsUnset(v) {
			n[k] = v
		}
	}
	return n
}

// opt is item[key], or Unset where item lacks it, as undefined drops out of JSON.
func opt(item J, key string) any {
	if v, ok := item[key]; ok {
		return v
	}
	return Unset
}

// codexItemNode is one app-server item as a transcript node. The same shape arrives live and from thread/read.
func codexItemNode(item J) Node {
	id := codexNodeID(item.S("id"))
	createdAt := Now()
	switch item.S("type") {
	case "userMessage":
		if clientID, ok := item["clientId"].(string); ok {
			id = clientID
		}
		return Node{"id": id, "kind": "user_message", "parentId": nil, "createdAt": createdAt, "text": codexText(item.Objs("content")),
			"attachments": []any{}, "delivery": "prompt"}
	case "agentMessage":
		return Node{"id": id, "kind": "assistant_message", "parentId": nil, "createdAt": createdAt, "text": item.S("text"), "status": "completed"}
	case "reasoning":
		text := joinStrings(item.Arr("summary"), "\n\n")
		if text == "" {
			text = joinStrings(item.Arr("content"), "\n\n")
		}
		return Node{"id": id, "kind": "reasoning", "parentId": nil, "createdAt": createdAt, "text": text, "status": "completed"}
	case "plan":
		return Node{"id": id, "kind": "plan", "parentId": nil, "createdAt": createdAt, "entries": []any{}, "proposal": item.S("text")}
	case "commandExecution":
		n := codexTool(item, map[string]any{"tool": "command", "name": "shell", "title": item.S("command"),
			"input": present(item, "command", "cwd"), "command": item.S("command"), "output": item.S("aggregatedOutput"),
			"status": codexItemStatus(item["status"])})
		if cwd, ok := item["cwd"].(string); ok {
			n["cwd"] = cwd
		}
		if code, ok := item.Num("exitCode"); ok {
			n["exitCode"] = code
		}
		return n
	case "fileChange":
		files := codexFileChanges(item["changes"])
		title := fmt.Sprintf("Edit %d files", len(files))
		if len(files) == 1 {
			title = "Edit " + J(files[0].(map[string]any)).S("path")
		}
		return codexTool(item, map[string]any{"tool": "edit", "name": "apply_patch", "title": title,
			"input": opt(item, "changes"), "files": files, "status": codexItemStatus(item["status"])})
	case "mcpToolCall":
		output := ""
		if r, ok := item["result"]; ok && r != nil && r != false && r != "" {
			b, _ := json.Marshal(r)
			output = string(b)
		} else if e, ok := item["error"]; ok && e != nil && e != false && e != "" {
			b, _ := json.Marshal(e)
			output = string(b)
		}
		return codexTool(item, map[string]any{"tool": "mcp", "name": jsString(item["server"]) + "." + jsString(item["tool"]),
			"title": jsString(item["server"]) + ": " + jsString(item["tool"]), "input": opt(item, "arguments"),
			"output": output, "status": codexItemStatus(item["status"])})
	case "dynamicToolCall":
		name, title := "tool", "Tool"
		if item["tool"] != nil {
			name, title = item.S("tool"), item.S("tool")
		}
		return codexTool(item, map[string]any{"tool": "other", "name": name, "title": title,
			"input": opt(item, "arguments"), "status": codexItemStatus(item["status"])})
	case "collabAgentToolCall", "subAgentActivity":
		title := "Subagent"
		for _, k := range []string{"prompt", "description", "tool"} {
			if item[k] != nil {
				title = item.S(k)
				break
			}
		}
		return codexTool(item, map[string]any{"tool": "subagent", "name": item.S("type"), "title": title,
			"input": map[string]any(item), "status": codexItemStatus(item["status"])})
	case "webSearch":
		return codexTool(item, map[string]any{"tool": "fetch", "name": "web_search", "title": "Search: " + item.S("query"),
			"input": present(item, "query"), "status": "completed"})
	case "imageView":
		title := "View image"
		if item["path"] != nil {
			title = "View " + item.S("path")
		}
		return codexTool(item, map[string]any{"tool": "read", "name": "view_image", "title": title,
			"input": present(item, "path"), "status": "completed"})
	case "contextCompaction":
		return Node{"id": id, "kind": "compaction", "parentId": nil, "createdAt": createdAt, "trigger": "auto"}
	case "enteredReviewMode", "exitedReviewMode":
		text := "Review finished"
		if item.S("type") == "enteredReviewMode" {
			text = "Review started"
		}
		return Node{"id": id, "kind": "notice", "parentId": nil, "createdAt": createdAt, "level": "info", "text": text}
	}
	return nil
}

// jsString is String(value), with undefined and null spelled as JS spells them.
func jsString(v any) string {
	if v == nil {
		return "undefined"
	}
	return J{"v": v}.S("v")
}

func codexPlanEntries(plan []any) []any {
	out := []any{}
	for _, raw := range plan {
		step := J{}
		if m, ok := raw.(map[string]any); ok {
			step = J(m)
		}
		status := "pending"
		switch step.S("status") {
		case "completed":
			status = "completed"
		case "inProgress":
			status = "in_progress"
		}
		out = append(out, map[string]any{"text": step.S("step"), "status": status})
	}
	return out
}

func codexInput(in UserInput) []any {
	parts := []any{}
	if in.Text != "" {
		parts = append(parts, map[string]any{"type": "text", "text": in.Text, "text_elements": []any{}})
	}
	for _, a := range in.Attachments {
		if strings.HasPrefix(a.MimeType, "image/") {
			parts = append(parts, map[string]any{"type": "localImage", "path": a.Path})
		} else {
			parts = append(parts, map[string]any{"type": "mention", "name": a.Name, "path": a.Path})
		}
	}
	return parts
}

// codexApprovalModes are the policies Codex's /approvals offers; a thread starts on whatever the user's config says.
func codexApprovalModes() []any {
	return []any{
		map[string]any{"id": "untrusted", "label": "Ask first", "description": "Ask before running anything not known to be safe", "latitude": 1},
		map[string]any{"id": "on-request", "label": "Ask when needed", "description": "Ask when a command needs more than the sandbox allows", "latitude": 2},
		map[string]any{"id": "never", "label": "Never ask", "description": "Run without asking; failures go back to the model", "latitude": 3},
		map[string]any{"id": "full-access", "label": "Full access", "description": "No sandbox and no asking: network and every file", "latitude": 4},
	}
}

func codexApprovalOptions() []any {
	return []any{
		map[string]any{"id": "accept", "label": "Allow", "kind": "allow_once"},
		map[string]any{"id": "acceptForSession", "label": "Allow for this session", "kind": "allow_always"},
		map[string]any{"id": "decline", "label": "Decline", "kind": "reject_once"},
	}
}

func codexDecision(answer Answer) map[string]any {
	if answer.Kind != "option" {
		return map[string]any{"decision": "cancel"}
	}
	return map[string]any{"decision": answer.OptionID}
}

type CodexSession struct {
	mu             sync.Mutex
	rpc            *RPC
	sink           Sink
	proc           *Process
	threadID       string
	turnID         string
	effort         string
	model          string
	approvalPolicy string
	cwd            string
	instructions   string
	closing        bool
	mcp            *codexMcp
}

func (s *CodexSession) Capabilities() map[string]any { return codexCaps() }

func (s *CodexSession) thread() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.threadID
}

func (s *CodexSession) open(cwd, projectPath string, resume *Resume, instructions string) error {
	s.cwd, s.instructions = cwd, instructions
	if _, err := s.rpc.Call("initialize", map[string]any{
		"clientInfo":   map[string]any{"name": "ouijit", "title": "Ouijit", "version": "1"},
		"capabilities": map[string]any{"experimentalApi": true},
	}); err != nil {
		return err
	}
	s.rpc.Notify("initialized", nil)
	s.mcp = &codexMcp{rpc: s.rpc, sink: s.sink, cwd: cwd, projectPath: projectPath, threadID: s.thread, startup: map[string]codexStartup{}}
	params := map[string]any{"cwd": cwd}
	if instructions != "" {
		params["developerInstructions"] = instructions
	}
	method := "thread/start"
	if resume != nil {
		params["threadId"] = resume.AgentSessionID
		method = "thread/resume"
		if resume.Fork {
			method = "thread/fork"
		}
	}
	raw, err := s.rpc.Call(method, params)
	if err != nil {
		return err
	}
	response := ParseJ(raw)
	s.mu.Lock()
	s.threadID = response.Obj("thread").S("id")
	s.model, _ = response.Str("model")
	s.effort, _ = response.Str("reasoningEffort")
	patch := Patch{"modes": codexApprovalModes(), "agentSessionId": s.threadID}
	if s.model != "" {
		patch["model"] = s.model
	}
	if s.effort != "" {
		patch["effort"] = s.effort
	}
	s.mu.Unlock()
	if policy, ok := response.Str("approvalPolicy"); ok && policy != "" {
		patch["mode"] = policy
	}
	s.sink.Session(patch)
	if resume != nil {
		if err := s.importHistory(); err != nil {
			return err
		}
	}
	go s.loadModels()
	go s.mcp.refresh()
	return nil
}

func (s *CodexSession) importHistory() error {
	raw, err := s.rpc.Call("thread/read", map[string]any{"threadId": s.thread(), "includeTurns": true})
	if err != nil {
		return err
	}
	nodes := []Node{}
	for _, turn := range ParseJ(raw).Obj("thread").Objs("turns") {
		for _, item := range turn.Objs("items") {
			if node := codexItemNode(item); node != nil {
				nodes = append(nodes, node)
			}
		}
		if turn.S("status") == "interrupted" {
			nodes = append(nodes, StoppedNode("codex-stopped-"+turn.S("id")))
		}
	}
	s.sink.History(nodes)
	return nil
}

func (s *CodexSession) loadModels() {
	raw, err := s.rpc.Call("model/list", map[string]any{})
	if err != nil {
		s.sink.Log("codex model/list failed", "error", err.Error())
		return
	}
	s.mu.Lock()
	current := s.model
	s.mu.Unlock()
	models := []any{}
	var chosen, fallback J
	for _, m := range ParseJ(raw).Objs("data") {
		if m.Bool("hidden") {
			continue
		}
		id := m.S("id")
		if m["model"] != nil {
			id = m.S("model")
		}
		label := m.S("model")
		if m["displayName"] != nil {
			label = m.S("displayName")
		}
		models = append(models, map[string]any{"id": id, "label": label, "description": m.OptStr("description")})
		if chosen == nil && m["model"] == current && current != "" {
			chosen = m
		}
		if fallback == nil && m.Bool("isDefault") {
			fallback = m
		}
	}
	if chosen == nil {
		chosen = fallback
	}
	efforts := []any{}
	for _, raw := range chosen.Arr("supportedReasoningEfforts") {
		option, isObj := raw.(map[string]any)
		o := J(option)
		var id string
		switch {
		case !isObj:
			id = J{"v": raw}.S("v")
		case o["reasoningEffort"] != nil:
			id = o.S("reasoningEffort")
		case o["effort"] != nil:
			id = o.S("effort")
		default:
			id = "[object Object]"
		}
		efforts = append(efforts, map[string]any{"id": id, "label": id, "description": o.OptStr("description")})
	}
	s.sink.Session(Patch{"models": cleanOptions(models), "efforts": cleanOptions(efforts)})
}

func (s *CodexSession) notice(level, text string) {
	s.sink.Node(Notice(fmt.Sprintf("codex-notice-%d-%s", Now(), strconv.FormatInt(rand.Int63(), 36)), level, text))
}

func (s *CodexSession) notification(method string, params J) {
	switch method {
	case "turn/started":
		s.mu.Lock()
		s.turnID = params.Obj("turn").S("id")
		s.mu.Unlock()
		s.sink.Session(Patch{"status": "running"})
	case "turn/completed":
		turn := params.Obj("turn")
		s.mu.Lock()
		s.turnID = ""
		s.mu.Unlock()
		switch turn.S("status") {
		case "failed":
			message := "The turn failed"
			if e := turn.Obj("error"); e["message"] != nil {
				message = e.S("message")
			}
			s.notice("error", message)
		case "interrupted":
			s.sink.Node(StoppedNode("codex-stopped-" + turn.S("id")))
		}
		s.sink.Session(Patch{"status": "idle"})
	case "item/started", "item/completed":
		item := params.Obj("item")
		if item.S("type") == "userMessage" && item["clientId"] != nil && item["clientId"] != "" {
			if method == "item/started" {
				s.sink.Read(item.S("clientId"))
			}
			return
		}
		node := codexItemNode(item)
		if node == nil {
			return
		}
		if method == "item/started" && (node.Kind() == "assistant_message" || node.Kind() == "reasoning") {
			node["status"] = "running"
		}
		s.sink.Node(node)
	case "item/agentMessage/delta", "item/reasoning/summaryTextDelta", "item/reasoning/textDelta":
		s.sink.Append(codexNodeID(params.S("itemId")), "text", params.S("delta"))
	case "item/commandExecution/outputDelta":
		s.sink.Append(codexNodeID(params.S("itemId")), "output", params.S("delta"))
	case "turn/plan/updated":
		s.sink.Node(Node{"id": "codex-plan-" + params.S("turnId"), "kind": "plan", "parentId": nil, "createdAt": Now(),
			"entries": codexPlanEntries(params.Arr("plan"))})
	case "thread/tokenUsage/updated":
		usage := params.Obj("tokenUsage")
		tokens, _ := usage.Obj("last").Num("totalTokens")
		info := map[string]any{"contextTokens": tokens}
		if window, ok := usage.Num("modelContextWindow"); ok {
			info["contextWindow"] = window
		}
		s.sink.Session(Patch{"usage": info})
	case "error":
		message := "Codex reported an error"
		if e := params.Obj("error"); e["message"] != nil {
			message = e.S("message")
		}
		if params.Bool("willRetry") {
			s.sink.Session(Patch{"retrying": map[string]any{"reason": message, "since": Now()}})
		} else {
			s.notice("error", message)
		}
	case "warning", "configWarning", "deprecationNotice":
		text := method
		if params["message"] != nil {
			text = params.S("message")
		} else if params["summary"] != nil {
			text = params.S("summary")
		}
		s.notice("warning", text)
	case "mcpServer/startupStatus/updated":
		s.mcp.startupStatus(params)
	case "mcpServer/oauthLogin/completed":
		s.mcp.signedIn(params)
	case "thread/settings/updated":
		if model, ok := params.Str("model"); ok {
			s.sink.Session(Patch{"model": model})
		}
	}
}

func optDetail(params J) any {
	if reason, ok := params.Str("reason"); ok {
		return reason
	}
	return Unset
}

func (s *CodexSession) ask(n Node) Answer {
	for k, v := range n {
		if IsUnset(v) {
			delete(n, k)
		}
	}
	return s.sink.Ask(n)
}

func (s *CodexSession) request(method string, params J) (any, error) {
	switch method {
	case "item/commandExecution/requestApproval":
		title := "Run a command"
		if params["command"] != nil {
			title = "Run " + params.S("command")
		}
		approvalID := ""
		if params["approvalId"] != nil {
			approvalID = params.S("approvalId")
		}
		return codexDecision(s.ask(Node{"id": "codex-approval-" + params.S("itemId") + "-" + approvalID, "parentId": nil, "request": "approval",
			"title": title, "detail": optDetail(params), "toolCallId": codexNodeID(params.S("itemId")),
			"options": codexApprovalOptions(), "questions": []any{}})), nil
	case "item/fileChange/requestApproval":
		return codexDecision(s.ask(Node{"id": "codex-approval-" + params.S("itemId"), "parentId": nil, "request": "approval",
			"title": "Apply file changes", "detail": optDetail(params), "toolCallId": codexNodeID(params.S("itemId")),
			"options": codexApprovalOptions(), "questions": []any{}})), nil
	case "item/permissions/requestApproval":
		item := strconv.FormatInt(Now(), 10)
		if params["itemId"] != nil {
			item = params.S("itemId")
		}
		title := "Grant additional permissions"
		if params["reason"] != nil {
			title = params.S("reason")
		}
		return codexDecision(s.ask(Node{"id": "codex-permissions-" + item, "parentId": nil, "request": "approval",
			"title": title, "options": codexApprovalOptions(), "questions": []any{}})), nil
	case "item/tool/requestUserInput":
		questions := params.Objs("questions")
		title := "Codex has questions"
		if len(questions) == 1 {
			title = questions[0].S("question")
		}
		asked := []any{}
		for _, q := range questions {
			options := []any{}
			_, listed := q["options"].([]any)
			for _, raw := range q.Arr("options") {
				option, isObj := raw.(map[string]any)
				o := J(option)
				label := J{"v": raw}.S("v")
				if isObj {
					label = "[object Object]"
					if o["label"] != nil {
						label = o.S("label")
					}
				}
				entry := map[string]any{"label": label}
				if d, ok := o["description"].(string); ok {
					entry["description"] = d
				}
				options = append(options, entry)
			}
			question := map[string]any{"id": q.S("id"), "question": q.S("question"), "options": options, "multiSelect": false,
				"allowText": q["isOther"] == true || !listed}
			if header, ok := q["header"].(string); ok {
				question["header"] = header
			}
			asked = append(asked, question)
		}
		answer := s.ask(Node{"id": "codex-input-" + params.S("itemId"), "parentId": nil, "request": "questions", "title": title,
			"options": []any{}, "questions": asked})
		answers := map[string]any{}
		if answer.Kind == "answers" {
			for k, v := range answer.Answers {
				answers[k] = map[string]any{"answers": v}
			}
		}
		return map[string]any{"answers": answers}, nil
	}
	return nil, &RPCError{Code: -32601, Message: "Ouijit does not handle " + method}
}

func (s *CodexSession) Prompt(in UserInput) error {
	s.mu.Lock()
	params := map[string]any{"threadId": s.threadID, "clientUserMessageId": in.ID, "input": codexInput(in)}
	if s.model != "" {
		params["model"] = s.model
	}
	if s.effort != "" {
		params["effort"] = s.effort
	}
	switch s.approvalPolicy {
	case "":
	case "full-access":
		params["approvalPolicy"] = "never"
		params["sandboxPolicy"] = map[string]any{"type": "dangerFullAccess"}
	default:
		params["approvalPolicy"] = s.approvalPolicy
	}
	s.mu.Unlock()
	_, err := s.rpc.Call("turn/start", params)
	return err
}

func (s *CodexSession) Send(in UserInput, _ string) error {
	s.mu.Lock()
	thread, turn := s.threadID, s.turnID
	s.mu.Unlock()
	if turn == "" {
		return s.Prompt(in)
	}
	_, err := s.rpc.Call("turn/steer", map[string]any{"threadId": thread, "clientUserMessageId": in.ID,
		"input": codexInput(in), "expectedTurnId": turn})
	return err
}

func (s *CodexSession) Interrupt() error {
	s.mu.Lock()
	thread, turn := s.threadID, s.turnID
	s.mu.Unlock()
	if turn == "" {
		return nil
	}
	_, err := s.rpc.Call("turn/interrupt", map[string]any{"threadId": thread, "turnId": turn})
	return err
}

func (s *CodexSession) SetModel(model string) error {
	s.mu.Lock()
	s.model = model
	s.mu.Unlock()
	go s.loadModels()
	return nil
}

func (s *CodexSession) SetEffort(effort string) error {
	s.mu.Lock()
	s.effort = effort
	s.mu.Unlock()
	return nil
}

// SetMode applies from the next turn, as /approvals does in Codex's terminal UI.
func (s *CodexSession) SetMode(mode string) error {
	s.mu.Lock()
	s.approvalPolicy = mode
	s.mu.Unlock()
	return nil
}

func (s *CodexSession) Clear() error {
	params := map[string]any{"cwd": s.cwd}
	if s.instructions != "" {
		params["developerInstructions"] = s.instructions
	}
	raw, err := s.rpc.Call("thread/start", params)
	if err != nil {
		return err
	}
	s.mu.Lock()
	s.threadID = ParseJ(raw).Obj("thread").S("id")
	s.turnID = ""
	id := s.threadID
	s.mu.Unlock()
	s.sink.Reset()
	s.sink.Session(Patch{"agentSessionId": id})
	return nil
}

func (s *CodexSession) Compact(instructions string) error {
	if instructions != "" {
		return errors.New("Codex compacts without instructions; send /compact alone")
	}
	_, err := s.rpc.Call("thread/compact/start", map[string]any{"threadId": s.thread()})
	return err
}

func (s *CodexSession) Mcp(action map[string]any) (string, error) { return s.mcp.do(action) }

func (s *CodexSession) Close() error {
	s.mu.Lock()
	s.closing = true
	s.mu.Unlock()
	s.rpc.Dispose()
	_ = s.proc.Stdin.Close()
	s.proc.Terminate(3 * time.Second)
	return nil
}

type codexDriver struct{}

func (codexDriver) ID() string    { return "codex" }
func (codexDriver) Label() string { return "Codex" }

func (codexDriver) OneShot(prompt string) *Spawn {
	binary := ResolveBinary("codex")
	if binary == "" {
		return nil
	}
	return &Spawn{Command: binary, Args: []string{"exec", "--ephemeral", "--skip-git-repo-check", "-s", "read-only", prompt}}
}

func (codexDriver) Probe() Probe {
	binary := ResolveBinary("codex")
	if binary == "" {
		return Probe{Installed: false, Problem: "Codex is not installed. Install it from github.com/openai/codex."}
	}
	version := BinaryVersion(binary)
	if version != "" && CompareVersions(version, codexMinVersion) < 0 {
		return Probe{Installed: true, Version: version,
			Problem: fmt.Sprintf("Chat needs Codex %s or newer; %s is installed.", codexMinVersion, version)}
	}
	probe := Probe{Installed: true, Version: version, Login: ShellWord(binary) + " login --device-auth"}
	// `codex login status` exits 0 only when signed in; a key in the environment needs no login.
	if os.Getenv("OPENAI_API_KEY") == "" && os.Getenv("CODEX_API_KEY") == "" {
		if _, ok, ran := RunStatus(binary, "login", "status"); ran {
			probe.LoggedIn = &ok
		}
	}
	return probe
}

func (codexDriver) Start(ctx Context) (Session, error) {
	binary := ResolveBinary("codex")
	if binary == "" {
		return nil, errors.New("Codex is not installed")
	}
	proc, err := ctx.Spawn(Spawn{Command: binary, Args: []string{"app-server"}})
	if err != nil {
		return nil, err
	}
	s := &CodexSession{sink: ctx.Sink, proc: proc}
	s.rpc = NewRPC(proc, RPCHandlers{
		Notification: func(method string, params json.RawMessage) { s.notification(method, ParseJ(params)) },
		Request:      func(method string, params json.RawMessage) (any, error) { return s.request(method, ParseJ(params)) },
	}, false, ctx.Sink.Log)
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
			detail = fmt.Sprintf("Codex exited (code %s)", exitWords(code))
		}
		ctx.Sink.Session(Patch{"status": status, "statusDetail": detail})
	}()
	if err := s.open(ctx.Cwd, ctx.ProjectPath, ctx.Resume, ctx.Instructions); err != nil {
		_ = s.Close()
		if tail := proc.StderrTail(); tail != "" {
			return nil, errors.New(tail)
		}
		return nil, err
	}
	return s, nil
}

func init() { Register(codexDriver{}) }
