package agent

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/paths"
)

// The `/api` server this driver speaks arrived with opencode 2. Older releases go through `opencode acp`.
const opencodeServerVersion = "2.0.0"

func opencodeCapabilities() map[string]any {
	return map[string]any{
		"images": true, "steer": true, "queue": true, "interrupt": true, "models": true, "effort": true,
		"modes": false, "commands": true, "fork": true, "rewind": true, "compact": true,
	}
}

func opencodeToolKind(name string) string {
	switch name {
	case "bash", "shell":
		return "command"
	case "read":
		return "read"
	case "edit", "write", "patch", "apply_patch", "multiedit":
		return "edit"
	case "grep", "glob", "list":
		return "search"
	case "webfetch", "websearch":
		return "fetch"
	case "task", "subagent":
		return "subagent"
	}
	if strings.Contains(name, "_") && !strings.HasPrefix(name, "todo") {
		return "mcp"
	}
	return "other"
}

func firstStr(j J, keys ...string) (string, bool) {
	for _, key := range keys {
		if s, ok := j.Str(key); ok {
			return s, true
		}
	}
	return "", false
}

func opencodeToolTitle(name string, input J) string {
	path, hasPath := firstStr(input, "filePath", "path", "file_path")
	or := func(s string, ok bool, fallback string) string {
		if ok {
			return s
		}
		return fallback
	}
	switch opencodeToolKind(name) {
	case "command":
		s, ok := firstStr(input, "description", "command")
		return or(s, ok, "Run a command")
	case "read":
		return "Read " + or(path, hasPath, "a file")
	case "edit":
		return "Edit " + or(path, hasPath, "files")
	case "search":
		s, _ := firstStr(input, "pattern", "query")
		return strings.TrimSpace("Search for " + s)
	case "fetch":
		s, _ := firstStr(input, "url", "query")
		return strings.TrimSpace("Fetch " + s)
	case "subagent":
		s, ok := input.Str("description")
		return or(s, ok, "Run a subagent")
	}
	if name == "skill" {
		s, ok := input.Str("name")
		return "/" + or(s, ok, "skill")
	}
	return name
}

func opencodeToolContent(content any) string {
	parts, ok := content.([]any)
	if !ok {
		return ""
	}
	var texts []string
	for _, p := range parts {
		part, _ := p.(map[string]any)
		if part["type"] == "text" {
			if text := J(part).S("text"); text != "" {
				texts = append(texts, text)
			}
		}
	}
	return strings.Join(texts, "\n")
}

func opencodeToolFiles(name string, input J, metadata any) []any {
	if opencodeToolKind(name) != "edit" {
		return []any{}
	}
	meta, _ := metadata.(map[string]any)
	path, ok := firstStr(input, "filePath", "path")
	if !ok {
		path, ok = J(meta).Str("filePath")
	}
	if !ok || path == "" {
		return []any{}
	}
	change := "modify"
	if name == "write" {
		change = "add"
	}
	file := map[string]any{"path": path, "change": change}
	if diff, ok := J(meta).Str("diff"); ok {
		file["diff"] = diff
	}
	return []any{file}
}

func opencodeTextID(messageID, kind string, ordinal any) string {
	n, _ := ordinal.(float64)
	return "oc-" + messageID + "-" + kind + "-" + strconv.FormatFloat(n, 'f', -1, 64)
}

func opencodeTextKind(kind string) string {
	if kind == "text" {
		return "assistant_message"
	}
	return "reasoning"
}

func opencodeTool(id, name string, input J, parentID any) Node {
	node := Node{
		"id": "oc-tool-" + id, "kind": "tool_call", "parentId": parentID, "createdAt": Now(),
		"tool": opencodeToolKind(name), "name": name, "title": opencodeToolTitle(name, input),
		"input": map[string]any(input), "output": "", "files": []any{}, "status": "running",
	}
	if opencodeToolKind(name) == "command" {
		if command, ok := input.Str("command"); ok {
			node["command"] = command
		}
	}
	return node
}

func opencodeHistory(messages []J) []Node {
	var nodes []Node
	for _, message := range messages {
		createdAt := any(Now())
		if created, ok := message.Obj("time").Num("created"); ok {
			createdAt = created
		}
		switch message.S("type") {
		case "user":
			nodes = append(nodes, Node{"id": "oc-user-" + message.S("id"), "kind": "user_message", "parentId": nil,
				"createdAt": createdAt, "text": message.S("text"), "attachments": []any{}, "delivery": "prompt"})
		case "assistant":
			ordinals := map[string]float64{}
			for _, part := range message.Objs("content") {
				switch part.S("type") {
				case "text", "reasoning":
					kind := part.S("type")
					nodes = append(nodes, Node{"id": opencodeTextID(message.S("id"), kind, ordinals[kind]),
						"kind": opencodeTextKind(kind), "parentId": nil, "createdAt": createdAt, "text": part.S("text"), "status": "completed"})
					ordinals[kind]++
				case "tool":
					state := part.Obj("state")
					input := state.Obj("input")
					node := opencodeTool(part.S("id"), part.S("name"), input, nil)
					status := "running"
					switch state.S("status") {
					case "completed":
						status = "completed"
					case "error":
						status = "failed"
					}
					nodes = append(nodes, node.With(map[string]any{"createdAt": createdAt, "output": opencodeToolContent(state["content"]),
						"files": opencodeToolFiles(node.Str("name"), input, state["metadata"]), "status": status}))
				}
			}
		case "compaction":
			nodes = append(nodes, Node{"id": "oc-compact-" + message.S("id"), "kind": "compaction", "parentId": nil, "createdAt": createdAt, "trigger": "auto"})
		}
	}
	return nodes
}

type opencodeModel struct {
	ID         string `json:"id"`
	ProviderID string `json:"providerID"`
	Variant    string `json:"variant,omitempty"`
}

// OpencodeSession drives `opencode serve`: requests over its HTTP API, and
// what happens from its event stream.
type OpencodeSession struct {
	mu             sync.Mutex
	url            string
	auth           string
	proc           *Process
	sink           Sink
	sessionID      string
	instructions   string
	tools          map[string]Node
	children       map[string]string
	sent           map[string]string
	deliveredEarly map[string]bool
	model          *opencodeModel
	variants       map[string][]string
	contextWindows map[string]float64
	stepModel      string
	commands       map[string]bool
	closing        bool
	stopEvents     context.CancelFunc
	mcp            *opencodeMcp
}

func (s *OpencodeSession) Capabilities() map[string]any { return opencodeCapabilities() }

func (s *OpencodeSession) call(method, path string, body any) ([]byte, error) {
	var reader io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return nil, err
		}
		reader = bytes.NewReader(b)
	}
	req, err := http.NewRequest(method, s.url+path, reader)
	if err != nil {
		return nil, err
	}
	req.Header.Set("authorization", s.auth)
	if body != nil {
		req.Header.Set("content-type", "application/json")
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	text, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode < 200 || resp.StatusCode > 299 {
		return nil, fmt.Errorf("opencode %s %s: %d %s", method, path, resp.StatusCode, truncate(string(text), 300))
	}
	return text, nil
}

// data is the `data` of an answer shaped `{ data }`.
func (s *OpencodeSession) data(method, path string, body any) (J, error) {
	text, err := s.call(method, path, body)
	if err != nil {
		return nil, err
	}
	return ParseJ(text).Obj("data"), nil
}

func (s *OpencodeSession) list(path string) ([]J, error) {
	text, err := s.call("GET", path, nil)
	if err != nil {
		return nil, err
	}
	return ParseJ(text).Objs("data"), nil
}

func (s *OpencodeSession) id() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.sessionID
}

func (s *OpencodeSession) setID(id string) {
	s.mu.Lock()
	s.sessionID = id
	s.mu.Unlock()
}

func (s *OpencodeSession) open(resume *Resume, cwd string) error {
	go s.subscribe()
	switch {
	case resume != nil && resume.Fork:
		forked, err := s.data("POST", "/api/session/"+resume.AgentSessionID+"/fork", map[string]any{})
		if err != nil {
			return err
		}
		s.setID(forked.S("id"))
	case resume != nil:
		s.setID(resume.AgentSessionID)
	default:
		created, err := s.data("POST", "/api/session", map[string]any{"location": map[string]any{"directory": cwd}})
		if err != nil {
			return err
		}
		s.setID(created.S("id"))
	}
	if resume != nil {
		s.moveTo(cwd)
	}
	s.putInstructions()
	s.sink.Session(Patch{"agentSessionId": s.id()})
	if resume != nil {
		messages, err := s.messages()
		if err != nil {
			return err
		}
		s.sink.History(opencodeHistory(messages))
	}
	go s.loadMetadata()
	go s.mcp.refresh()
	return nil
}

func (s *OpencodeSession) putInstructions() {
	if s.instructions == "" {
		return
	}
	_, err := s.call("PUT", "/api/experimental/session/"+s.id()+"/instructions/entries/ouijit", map[string]any{"value": s.instructions})
	if err != nil {
		s.sink.Log("opencode instructions not set", "error", err.Error())
	}
}

// moveTo moves a session resumed from another folder to this one: a session
// keeps the folder it was created in, wherever its server runs, and its tools work there.
func (s *OpencodeSession) moveTo(directory string) {
	session, err := s.data("GET", "/api/session/"+s.id(), nil)
	if err == nil {
		if session.Obj("location").S("directory") == directory {
			return
		}
		_, err = s.call("POST", "/api/session/"+s.id()+"/move", map[string]any{"directory": directory})
	}
	if err != nil {
		s.sink.Log("opencode session not moved", "directory", directory, "error", err.Error())
	}
}

// messages is the whole conversation, oldest first, a page at a time: the server serves at most 200 per request.
func (s *OpencodeSession) messages() ([]J, error) {
	var all []J
	cursor := ""
	for {
		// The cursor carries the order it was issued for; the server refuses both together.
		query := "order=asc&limit=200"
		if cursor != "" {
			query = "limit=200&cursor=" + encodeURIComponent(cursor)
		}
		text, err := s.call("GET", "/api/session/"+s.id()+"/message?"+query, nil)
		if err != nil {
			return nil, err
		}
		page := ParseJ(text)
		data := page.Objs("data")
		all = append(all, data...)
		next, _ := page.Obj("cursor").Str("next")
		if len(data) == 0 || next == "" {
			return all, nil
		}
		cursor = next
	}
}

func (s *OpencodeSession) loadMetadata() {
	var session J
	var models, commands []J
	errs := make([]error, 3)
	var wg sync.WaitGroup
	wg.Add(3)
	go func() { defer wg.Done(); session, errs[0] = s.data("GET", "/api/session/"+s.id(), nil) }()
	go func() { defer wg.Done(); models, errs[1] = s.list("/api/model") }()
	go func() { defer wg.Done(); commands, errs[2] = s.list("/api/command") }()
	wg.Wait()
	if err := errors.Join(errs...); err != nil {
		s.sink.Log("opencode metadata load failed", "error", err.Error())
		return
	}
	s.mu.Lock()
	if current := session.Obj("model"); session.Has("model") && session["model"] != nil {
		variant, _ := current.Str("variant")
		s.model = &opencodeModel{ID: current.S("id"), ProviderID: current.S("providerID"), Variant: variant}
	}
	options := []any{}
	for _, model := range models {
		if enabled, ok := model["enabled"].(bool); ok && !enabled {
			continue
		}
		modelID := model.S("id")
		if model.Has("modelID") && model["modelID"] != nil {
			modelID = model.S("modelID")
		}
		id := model.S("providerID") + "/" + modelID
		var variants []string
		for _, v := range model.Objs("variants") {
			variants = append(variants, v.S("id"))
		}
		s.variants[id] = variants
		if window, ok := model.Obj("limit").Num("context"); ok {
			s.contextWindows[id] = window
		}
		label := model.S("id")
		if model.Has("name") && model["name"] != nil {
			label = model.S("name")
		}
		options = append(options, map[string]any{"id": id, "label": label, "description": model.S("providerID")})
	}
	s.commands = map[string]bool{}
	commandList := []any{}
	for _, command := range commands {
		s.commands[command.S("name")] = true
		commandList = append(commandList, cleanOptions([]any{map[string]any{"name": command.S("name"), "description": command.OptStr("description")}})[0])
	}
	patch := Patch{"models": options, "efforts": []any{}, "commands": commandList, "model": Unset, "effort": Unset}
	if s.model != nil {
		modelID := s.model.ProviderID + "/" + s.model.ID
		patch["model"] = modelID
		patch["efforts"] = effortOptions(s.variants[modelID])
		if s.model.Variant != "" {
			patch["effort"] = s.model.Variant
		}
	}
	s.mu.Unlock()
	s.sink.Session(patch)
}

func effortOptions(variants []string) []any {
	out := []any{}
	for _, v := range variants {
		out = append(out, map[string]any{"id": v, "label": v})
	}
	return out
}

// subscribe reads the event stream, reconnecting when it drops: it is volatile by contract.
func (s *OpencodeSession) subscribe() {
	for {
		s.mu.Lock()
		if s.closing {
			s.mu.Unlock()
			return
		}
		ctx, cancel := context.WithCancel(context.Background())
		s.stopEvents = cancel
		s.mu.Unlock()
		err := s.readEvents(ctx)
		cancel()
		s.mu.Lock()
		closing := s.closing
		s.mu.Unlock()
		if closing {
			return
		}
		if err != nil {
			s.sink.Log("opencode event stream dropped", "error", err.Error())
		}
		time.Sleep(500 * time.Millisecond)
	}
}

func (s *OpencodeSession) readEvents(ctx context.Context) error {
	req, err := http.NewRequestWithContext(ctx, "GET", s.url+"/api/event", nil)
	if err != nil {
		return err
	}
	req.Header.Set("authorization", s.auth)
	req.Header.Set("accept", "text/event-stream")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	reader := bufio.NewReaderSize(resp.Body, 1<<16)
	var data []string
	for {
		line, err := reader.ReadString('\n')
		if err != nil {
			return err
		}
		line = strings.TrimSuffix(line, "\n")
		if line == "" {
			if len(data) > 0 {
				s.event(strings.Join(data, "\n"))
			}
			data = nil
			continue
		}
		if strings.HasPrefix(line, "data:") {
			data = append(data, strings.TrimLeft(line[5:], " \t"))
		}
	}
}

// parentFor is the node a session's events go under: nil for this session, a
// subagent's for one of its children, and false for a session not this one's.
func (s *OpencodeSession) parentFor(sessionID string) (any, bool) {
	if sessionID == s.sessionID {
		return nil, true
	}
	if id, ok := s.children[sessionID]; ok {
		return id, true
	}
	return nil, false
}

func (s *OpencodeSession) event(raw string) {
	var event J
	if json.Unmarshal([]byte(raw), &event) != nil || event == nil {
		return
	}
	kind := event.S("type")
	data := event.Obj("data")
	if kind == "mcp.status.changed" || kind == "config.updated" {
		go s.mcp.refresh()
		return
	}
	s.mu.Lock()
	if kind == "session.created" {
		info := data
		if data.Has("info") && data["info"] != nil {
			info = data.Obj("info")
		}
		parent := info.S("parentID")
		_, nested := s.children[parent]
		if parent != s.sessionID && !nested {
			s.mu.Unlock()
			return
		}
		id := "oc-session-" + info.S("id")
		s.children[info.S("id")] = id
		s.mu.Unlock()
		title := "Subagent"
		if info.Has("title") && info["title"] != nil {
			title = info.S("title")
		}
		s.sink.Node(Node{"id": id, "kind": "subagent", "parentId": nil, "createdAt": Now(), "title": title, "status": "running"})
		return
	}
	sessionID, ok := data.Str("sessionID")
	if !ok {
		s.mu.Unlock()
		return
	}
	parentID, ours := s.parentFor(sessionID)
	if !ours {
		s.mu.Unlock()
		return
	}
	top := parentID == nil
	s.mu.Unlock()
	switch kind {
	case "session.execution.started":
		if top {
			s.sink.Session(Patch{"status": "running"})
		}
	case "session.inbox.delivered":
		inboxID, ok := data.Str("inboxID")
		if !top || !ok {
			return
		}
		s.mu.Lock()
		sent := ""
		for input, messageID := range s.sent {
			if messageID == inboxID {
				sent = input
			}
		}
		if sent == "" {
			s.deliveredEarly[inboxID] = true
		}
		s.mu.Unlock()
		if sent != "" {
			s.sink.Read(sent)
		}
	case "session.execution.succeeded", "session.execution.interrupted":
		if top {
			if kind == "session.execution.interrupted" {
				s.sink.Node(StoppedNode(fmt.Sprintf("oc-stopped-%d", Now())))
			}
			s.sink.Session(Patch{"status": "idle"})
		} else {
			s.finishChild(sessionID, "completed")
		}
	case "session.execution.failed":
		message := "opencode reported an error"
		if e := data.Obj("error"); e.Has("message") && e["message"] != nil {
			message = e.S("message")
		}
		s.notice("error", message, parentID)
		if top {
			s.sink.Session(Patch{"status": "idle"})
		} else {
			s.finishChild(sessionID, "failed")
		}
	case "session.text.started", "session.reasoning.started":
		textKind := strings.Split(strings.TrimPrefix(kind, "session."), ".")[0]
		s.sink.Node(Node{"id": opencodeTextID(data.S("assistantMessageID"), textKind, data["ordinal"]), "kind": opencodeTextKind(textKind),
			"parentId": parentID, "createdAt": Now(), "text": "", "status": "running"})
	case "session.text.delta", "session.reasoning.delta":
		textKind := strings.Split(strings.TrimPrefix(kind, "session."), ".")[0]
		s.sink.Append(opencodeTextID(data.S("assistantMessageID"), textKind, data["ordinal"]), "text", data.S("delta"))
	case "session.text.ended", "session.reasoning.ended":
		textKind := strings.Split(strings.TrimPrefix(kind, "session."), ".")[0]
		s.sink.Node(Node{"id": opencodeTextID(data.S("assistantMessageID"), textKind, data["ordinal"]), "kind": opencodeTextKind(textKind),
			"parentId": parentID, "createdAt": Now(), "text": data.S("text"), "status": "completed"})
	case "session.tool.input.started":
		node := opencodeTool(data.S("id"), data.S("name"), J{}, parentID)
		s.mu.Lock()
		s.tools[data.S("id")] = node
		s.mu.Unlock()
		s.sink.Node(node.With(map[string]any{"status": "pending"}))
	case "session.tool.called":
		s.mu.Lock()
		existing, known := s.tools[data.S("id")]
		name := "tool"
		if data.Has("name") && data["name"] != nil {
			name = data.S("name")
		}
		if known {
			name = existing.Str("name")
		}
		node := opencodeTool(data.S("id"), name, data.Obj("input"), parentID)
		if known {
			node["createdAt"] = existing["createdAt"]
		}
		s.tools[data.S("id")] = node
		s.mu.Unlock()
		s.sink.Node(node)
	case "session.tool.progress":
		output, ok := data.Obj("metadata").Str("output")
		s.mu.Lock()
		node, known := s.tools[data.S("id")]
		if !known || !ok {
			s.mu.Unlock()
			return
		}
		node = node.With(map[string]any{"output": output})
		s.tools[data.S("id")] = node
		s.mu.Unlock()
		s.sink.Node(node)
	case "session.tool.success", "session.tool.failed":
		s.mu.Lock()
		node, known := s.tools[data.S("id")]
		delete(s.tools, data.S("id"))
		s.mu.Unlock()
		if !known {
			return
		}
		output := opencodeToolContent(data["content"])
		if output == "" && kind == "session.tool.failed" {
			output = data.Obj("error").S("message")
		}
		input, _ := node["input"].(map[string]any)
		status := "failed"
		if kind == "session.tool.success" {
			status = "completed"
		}
		s.sink.Node(node.With(map[string]any{"output": output, "files": opencodeToolFiles(node.Str("name"), J(input), data["metadata"]), "status": status}))
	case "session.compaction.ended":
		s.sink.Node(Node{"id": fmt.Sprintf("oc-compact-%d", Now()), "kind": "compaction", "parentId": parentID, "createdAt": Now(), "trigger": "auto"})
		s.sink.Session(Patch{"usage": Unset})
	case "session.retry.scheduled":
		if !top {
			return
		}
		reason := "transient error"
		if data.Has("message") && data["message"] != nil {
			reason = data.S("message")
		}
		retrying := map[string]any{"reason": reason, "since": Now()}
		if attempt, ok := data.Num("attempt"); ok {
			retrying["attempt"] = attempt
		}
		s.sink.Session(Patch{"retrying": retrying})
	case "session.step.started":
		if top {
			model := data.Obj("model")
			s.mu.Lock()
			s.stepModel = model.S("providerID") + "/" + model.S("id")
			s.mu.Unlock()
		}
	case "session.step.ended":
		if !top {
			return
		}
		tokens := data.Obj("tokens")
		cache := tokens.Obj("cache")
		num := func(j J, key string) float64 { n, _ := j.Num(key); return n }
		usage := map[string]any{"contextTokens": num(tokens, "input") + num(tokens, "output") + num(tokens, "reasoning") + num(cache, "read") + num(cache, "write")}
		s.mu.Lock()
		if window, ok := s.contextWindows[s.stepModel]; ok && s.stepModel != "" {
			usage["contextWindow"] = window
		}
		s.mu.Unlock()
		s.sink.Session(Patch{"usage": usage})
	case "permission.asked":
		go s.permission(data, parentID)
	}
}

func (s *OpencodeSession) finishChild(sessionID, status string) {
	s.mu.Lock()
	id, ok := s.children[sessionID]
	s.mu.Unlock()
	if ok {
		s.sink.Node(Node{"id": id, "kind": "subagent", "parentId": nil, "createdAt": Now(), "title": "Subagent", "status": status})
	}
}

func (s *OpencodeSession) permission(request J, parentID any) {
	var resources []string
	for _, r := range request.Arr("resources") {
		resources = append(resources, J{"r": r}.S("r"))
	}
	title, ok := request.Str("message")
	if !ok {
		title = strings.TrimSpace(request.S("action") + " " + strings.Join(resources, ", "))
	}
	ask := Node{
		"id": "oc-permission-" + request.S("id"), "parentId": parentID, "request": "approval", "title": title,
		"options": []any{
			map[string]any{"id": "once", "label": "Allow", "kind": "allow_once"},
			map[string]any{"id": "always", "label": "Always allow", "kind": "allow_always"},
			map[string]any{"id": "reject", "label": "Reject", "kind": "reject_once"},
		},
		"questions": []any{},
	}
	if len(resources) > 0 {
		ask["detail"] = strings.Join(resources, "\n")
	}
	answer := s.sink.Ask(ask)
	reply := map[string]any{"decision": "reject"}
	if answer.Kind == "option" {
		reply["decision"] = answer.OptionID
		if answer.Message != "" {
			reply["message"] = answer.Message
		}
	}
	_, err := s.call("POST", "/api/session/"+request.S("sessionID")+"/permission/"+request.S("id")+"/reply", reply)
	if err != nil {
		s.sink.Log("opencode permission reply failed", "error", err.Error())
	}
}

func (s *OpencodeSession) notice(level, text string, parentID any) {
	random := make([]byte, 5)
	_, _ = rand.Read(random)
	node := Notice(fmt.Sprintf("oc-notice-%d-%s", Now(), hex.EncodeToString(random)), level, text)
	node["parentId"] = parentID
	s.sink.Node(node)
}

func opencodeFiles(in UserInput) ([]any, error) {
	files := []any{}
	for _, a := range in.Attachments {
		if strings.HasPrefix(a.MimeType, "image/") {
			data, err := os.ReadFile(a.Path)
			if err != nil {
				return nil, err
			}
			files = append(files, map[string]any{"uri": "data:" + a.MimeType + ";base64," + base64.StdEncoding.EncodeToString(data), "name": a.Name})
		} else {
			files = append(files, map[string]any{"uri": "file://" + a.Path, "name": a.Name})
		}
	}
	return files, nil
}

var slashCommand = regexp.MustCompile(`^/(\S+)\s*([\s\S]*)$`)

func (s *OpencodeSession) deliver(in UserInput, delivery string) error {
	files, err := opencodeFiles(in)
	if err != nil {
		return err
	}
	body := map[string]any{}
	if len(files) > 0 {
		body["files"] = files
	}
	if delivery != "" {
		body["delivery"] = delivery
	}
	s.mu.Lock()
	command := slashCommand.FindStringSubmatch(in.Text)
	isCommand := command != nil && s.commands[command[1]]
	s.mu.Unlock()
	if isCommand {
		body["name"], body["text"] = command[1], command[2]
		_, err := s.call("POST", "/api/session/"+s.id()+"/command", body)
		return err
	}
	body["text"] = in.Text
	sent, err := s.data("POST", "/api/session/"+s.id()+"/prompt", body)
	if err != nil {
		return err
	}
	messageID, ok := sent["id"]
	if !ok || messageID == nil || messageID == "" {
		return nil
	}
	id := sent.S("id")
	s.mu.Lock()
	s.sent[in.ID] = id
	early := s.deliveredEarly[id]
	delete(s.deliveredEarly, id)
	s.mu.Unlock()
	if early {
		s.sink.Read(in.ID)
	}
	return nil
}

func (s *OpencodeSession) Prompt(in UserInput) error { return s.deliver(in, "") }

func (s *OpencodeSession) Send(in UserInput, delivery string) error { return s.deliver(in, delivery) }

func (s *OpencodeSession) Interrupt() error {
	_, err := s.call("POST", "/api/session/"+s.id()+"/interrupt", nil)
	return err
}

func (s *OpencodeSession) SetModel(model string) error {
	slash := strings.Index(model, "/")
	s.mu.Lock()
	s.model = &opencodeModel{ProviderID: model[:max(slash, 0)], ID: model[slash+1:]}
	chosen := *s.model
	s.mu.Unlock()
	if _, err := s.call("POST", "/api/session/"+s.id()+"/model", map[string]any{"model": chosen}); err != nil {
		return err
	}
	s.mu.Lock()
	efforts := effortOptions(s.variants[model])
	s.mu.Unlock()
	s.sink.Session(Patch{"efforts": efforts})
	return nil
}

func (s *OpencodeSession) SetEffort(effort string) error {
	s.mu.Lock()
	if s.model == nil {
		s.mu.Unlock()
		return errors.New("Pick a model first")
	}
	s.model = &opencodeModel{ID: s.model.ID, ProviderID: s.model.ProviderID, Variant: effort}
	chosen := *s.model
	s.mu.Unlock()
	_, err := s.call("POST", "/api/session/"+s.id()+"/model", map[string]any{"model": chosen})
	return err
}

func (s *OpencodeSession) Rewind(userMessageID string) error {
	s.mu.Lock()
	messageID, ok := s.sent[userMessageID]
	s.mu.Unlock()
	if !ok {
		if !strings.HasPrefix(userMessageID, "oc-user-") {
			return errors.New("opencode has no record of that message")
		}
		messageID = strings.TrimPrefix(userMessageID, "oc-user-")
	}
	if _, err := s.call("POST", "/api/session/"+s.id()+"/revert/stage", map[string]any{"messageID": messageID, "files": true}); err != nil {
		return err
	}
	_, err := s.call("POST", "/api/session/"+s.id()+"/revert/commit", nil)
	return err
}

func (s *OpencodeSession) Clear() error {
	created, err := s.data("POST", "/api/session", map[string]any{})
	if err != nil {
		return err
	}
	s.mu.Lock()
	s.sessionID = created.S("id")
	s.tools = map[string]Node{}
	s.children = map[string]string{}
	s.sent = map[string]string{}
	s.mu.Unlock()
	s.putInstructions()
	s.sink.Reset()
	s.sink.Session(Patch{"agentSessionId": s.id()})
	return nil
}

func (s *OpencodeSession) Compact(instructions string) error {
	if instructions != "" {
		return errors.New("OpenCode compacts without instructions; send /compact alone")
	}
	_, err := s.call("POST", "/api/session/"+s.id()+"/compact", map[string]any{})
	return err
}

func (s *OpencodeSession) Mcp(action map[string]any) (string, error) { return s.mcp.do(action) }

func (s *OpencodeSession) Close() error {
	s.mu.Lock()
	s.closing = true
	stop := s.stopEvents
	s.mu.Unlock()
	if stop != nil {
		stop()
	}
	_ = s.proc.Stdin.Close()
	s.proc.Terminate(3 * time.Second)
	return nil
}

func freePort() (int, error) {
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return 0, err
	}
	defer l.Close()
	return l.Addr().(*net.TCPAddr).Port, nil
}

// serverURL waits for the line `opencode serve` prints with its address, and leaves the rest of stdout drained.
func serverURL(proc *Process) (string, error) {
	found := make(chan string, 1)
	go Lines(proc.Stdout, func(line string) {
		var message J
		if json.Unmarshal([]byte(line), &message) != nil {
			return
		}
		if url, ok := message.Str("url"); ok {
			select {
			case found <- url:
			default:
			}
		}
	})
	failed := func(fallback string) error {
		if tail := proc.StderrTail(); tail != "" {
			return errors.New(tail)
		}
		return errors.New(fallback)
	}
	select {
	case url := <-found:
		return url, nil
	case <-proc.Done():
		select {
		case url := <-found:
			return url, nil
		default:
		}
		return "", failed("opencode exited (code " + exitWords(proc.ExitCode()) + ")")
	case <-time.After(30 * time.Second):
		return "", failed("opencode did not start its server")
	}
}

func startOpencodeServer(ctx Context, binary string) (*OpencodeSession, error) {
	secret := make([]byte, 24)
	if _, err := rand.Read(secret); err != nil {
		return nil, err
	}
	password := hex.EncodeToString(secret)
	port, err := freePort()
	if err != nil {
		return nil, err
	}
	held, content := heldServers(ctx.Cwd, ctx.ProjectPath, paths.OuijitDir(), os.Getenv("OPENCODE_CONFIG_CONTENT"))
	env := map[string]*string{"OPENCODE_PASSWORD": &password}
	if content != "" {
		env["OPENCODE_CONFIG_CONTENT"] = &content
	}
	proc, err := ctx.Spawn(Spawn{Command: binary, Args: []string{"serve", "--stdio", "--port", strconv.Itoa(port), "--hostname", "127.0.0.1"}, Env: env})
	if err != nil {
		return nil, err
	}
	url, err := serverURL(proc)
	if err != nil {
		proc.Terminate(3 * time.Second)
		return nil, err
	}
	s := &OpencodeSession{
		url: strings.TrimSuffix(url, "/"), auth: "Basic " + base64.StdEncoding.EncodeToString([]byte("opencode:"+password)),
		proc: proc, sink: ctx.Sink, instructions: ctx.Instructions,
		tools: map[string]Node{}, children: map[string]string{}, sent: map[string]string{}, deliveredEarly: map[string]bool{},
		variants: map[string][]string{}, contextWindows: map[string]float64{}, commands: map[string]bool{},
	}
	s.mcp = &opencodeMcp{session: s, cwd: ctx.Cwd, projectPath: ctx.ProjectPath, spawn: ctx.Spawn, binary: binary, dataDir: paths.OuijitDir(), held: held}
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
			detail = "opencode exited (code " + exitWords(code) + ")"
		}
		ctx.Sink.Session(Patch{"status": status, "statusDetail": detail})
	}()
	if err := s.open(ctx.Resume, ctx.Cwd); err != nil {
		_ = s.Close()
		return nil, err
	}
	return s, nil
}

type opencodeDriver struct{}

func (opencodeDriver) ID() string    { return "opencode" }
func (opencodeDriver) Label() string { return "opencode" }

func (opencodeDriver) OneShot(prompt string) *Spawn {
	binary := ResolveBinary("opencode")
	if binary == "" {
		return nil
	}
	return &Spawn{Command: binary, Args: []string{"run", prompt}}
}

func (opencodeDriver) Probe() Probe {
	binary := ResolveBinary("opencode")
	if binary == "" {
		return Probe{Installed: false, Problem: "opencode is not installed. Install it from opencode.ai."}
	}
	return Probe{Installed: true, Version: BinaryVersion(binary)}
}

func (opencodeDriver) Start(ctx Context) (Session, error) {
	binary := ResolveBinary("opencode")
	if binary == "" {
		return nil, errors.New("opencode is not installed")
	}
	if version := BinaryVersion(binary); version != "" && CompareVersions(version, opencodeServerVersion) < 0 {
		return StartAcpSession(ctx, binary, []string{"acp"}, "oc", "opencode")
	}
	return startOpencodeServer(ctx, binary)
}

func init() { Register(opencodeDriver{}) }
