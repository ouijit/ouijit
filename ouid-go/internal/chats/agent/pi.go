package agent

import (
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/paths"
)

// piMinVersion is the oldest release the driver has been recorded against; RPC mode changed shape before it.
const piMinVersion = "0.84.0"

// piMcpVersion is where pi's MCP support settled into what the list and the config rely on.
const piMcpVersion = "1.0.0"

const piGatePrefix = "ouijit-gate:"

func piCapabilities() map[string]any {
	return map[string]any{"images": true, "steer": true, "queue": true, "interrupt": true, "models": true, "effort": true,
		"modes": false, "commands": true, "fork": true, "rewind": true, "compact": true}
}

func piToolKind(name string) string {
	switch name {
	case "bash":
		return "command"
	case "read":
		return "read"
	case "edit", "write":
		return "edit"
	case "grep", "find", "ls":
		return "search"
	}
	if strings.HasPrefix(name, "mcp__") {
		return "mcp"
	}
	return "other"
}

func piToolPath(args J) (string, bool) {
	if p, ok := args.Str("path"); ok {
		return p, true
	}
	return args.Str("file_path")
}

func piToolTitle(name string, args J) string {
	path, hasPath := piToolPath(args)
	or := func(s string, ok bool, fallback string) string {
		if ok {
			return s
		}
		return fallback
	}
	switch name {
	case "bash":
		command, ok := args.Str("command")
		return or(command, ok, "Run a command")
	case "read":
		return "Read " + or(path, hasPath, "a file")
	case "edit":
		return "Edit " + or(path, hasPath, "a file")
	case "write":
		return "Write " + or(path, hasPath, "a file")
	case "grep":
		pattern, ok := args.Str("pattern")
		return "Search for " + or(pattern, ok, "text")
	case "find":
		pattern, ok := args.Str("pattern")
		return "Find " + or(pattern, ok, "files")
	case "ls":
		return "List " + or(path, hasPath, ".")
	}
	if strings.HasPrefix(name, "mcp__") {
		parts := strings.Split(name, "__")
		tool := ""
		if len(parts) > 2 {
			tool = parts[2]
		}
		return strings.TrimSpace(parts[1] + ": " + tool)
	}
	return name
}

func piContentText(content any) string {
	switch v := content.(type) {
	case string:
		return v
	case []any:
		var parts []string
		for _, item := range v {
			part, _ := item.(map[string]any)
			if part["type"] == "text" {
				parts = append(parts, J(part).Text("text"))
			}
		}
		return strings.Join(parts, "\n")
	}
	return ""
}

func piFiles(name string, args J, details any) []any {
	path, ok := piToolPath(args)
	if !ok || path == "" || piToolKind(name) != "edit" {
		return []any{}
	}
	change := "modify"
	if name == "write" {
		change = "add"
	}
	file := map[string]any{"path": path, "change": change}
	if d, ok := details.(map[string]any); ok {
		if diff, ok := d["diff"].(string); ok {
			file["diff"] = diff
		}
	}
	return []any{file}
}

// piString is a field as String(value) has it in pi's messages, where ids are built from timestamps.
func piString(j J, key string) string {
	v, ok := j[key]
	if !ok {
		return "undefined"
	}
	if v == nil {
		return "null"
	}
	return j.S(key)
}

// piBlockID keys an assistant block on its message's timestamp, which a live message and get_messages share.
func piBlockID(timestamp string, index int) string {
	return fmt.Sprintf("pi-%s-%d", timestamp, index)
}

func piToolNode(toolCallID, name string, args J) Node {
	n := Node{"id": "pi-tool-" + toolCallID, "kind": "tool_call", "parentId": nil, "createdAt": Now(), "tool": piToolKind(name),
		"name": name, "title": piToolTitle(name, args), "input": map[string]any(args), "output": "", "files": piFiles(name, args, nil), "status": "running"}
	if command, ok := args.Str("command"); ok && name == "bash" {
		n["command"] = command
	}
	return n
}

// piStopped: a stop that lands while a tool runs reaches pi as an error carrying the abort signal's message.
func piStopped(message J) bool {
	return message.S("stopReason") == "aborted" ||
		(message.S("stopReason") == "error" && message.S("errorMessage") == "This operation was aborted")
}

func piHistoryNodes(messages []J) []Node {
	nodes := []Node{}
	tools := map[string]int{}
	for _, message := range messages {
		createdAt := Now()
		if ts, ok := message.Num("timestamp"); ok {
			createdAt = int64(ts)
		}
		stamp := piString(message, "timestamp")
		switch message.S("role") {
		case "user":
			if text := piContentText(message["content"]); text != "" {
				nodes = append(nodes, Node{"id": "pi-user-" + stamp, "kind": "user_message", "parentId": nil, "createdAt": createdAt,
					"text": text, "attachments": []any{}, "delivery": "prompt"})
			}
		case "assistant":
			for index, part := range message.Objs("content") {
				switch part.S("type") {
				case "text":
					nodes = append(nodes, Node{"id": piBlockID(stamp, index), "kind": "assistant_message", "parentId": nil,
						"createdAt": createdAt, "text": part.Text("text"), "status": "completed"})
				case "thinking":
					nodes = append(nodes, Node{"id": piBlockID(stamp, index), "kind": "reasoning", "parentId": nil,
						"createdAt": createdAt, "text": part.Text("thinking"), "status": "completed"})
				case "toolCall":
					node := piToolNode(part.S("id"), part.S("name"), part.Obj("arguments"))
					node["createdAt"] = createdAt
					node["status"] = "completed"
					tools[part.S("id")] = len(nodes)
					nodes = append(nodes, node)
				}
			}
			if piStopped(message) {
				nodes = append(nodes, StoppedNode("pi-stopped-"+stamp))
			}
		case "compactionSummary":
			nodes = append(nodes, Node{"id": "pi-compact-" + stamp, "kind": "compaction", "parentId": nil, "createdAt": createdAt, "trigger": "auto"})
		case "toolResult":
			if index, ok := tools[message.S("toolCallId")]; ok {
				node := nodes[index]
				status := "completed"
				if message.Bool("isError") {
					status = "failed"
				}
				input, _ := node["input"].(map[string]any)
				nodes[index] = node.With(map[string]any{"output": piContentText(message["content"]), "status": status,
					"files": piFiles(node.Str("name"), J(input), message["details"])})
			}
		}
	}
	return nodes
}

type piResult struct {
	data J
	err  error
}

type piUnread struct {
	id   string
	text string
}

type PiSession struct {
	mu        sync.Mutex
	proc      *Process
	sink      Sink
	nextID    int
	waiting   map[string]chan piResult
	exited    bool
	assistant *string
	// failed is a reply that failed, said only once pi has decided not to try it again.
	failed         string
	tools          map[string]Node
	contextWindows map[string]float64
	userOrder      []string
	// unread are messages sent mid-turn, with the text pi echoes as it takes each in, which it does in the order they were sent.
	unread  []piUnread
	closing bool
	mcp     *piMcp
}

func newPiSession(proc *Process, sink Sink) *PiSession {
	s := &PiSession{proc: proc, sink: sink, nextID: 1, waiting: map[string]chan piResult{}, tools: map[string]Node{}, contextWindows: map[string]float64{}}
	go func() {
		Lines(proc.Stdout, s.receive)
		<-proc.Done()
		s.mu.Lock()
		s.exited = true
		waiting := s.waiting
		s.waiting = map[string]chan piResult{}
		s.mu.Unlock()
		for _, ch := range waiting {
			ch <- piResult{err: errors.New("pi exited")}
		}
	}()
	return s
}

func (s *PiSession) Capabilities() map[string]any { return piCapabilities() }

func (s *PiSession) write(message map[string]any) error {
	b, err := json.Marshal(message)
	if err != nil {
		return err
	}
	_, err = s.proc.Stdin.Write(append(b, '\n'))
	return err
}

func (s *PiSession) command(command map[string]any) (J, error) {
	s.mu.Lock()
	if s.exited {
		s.mu.Unlock()
		return nil, errors.New("pi exited")
	}
	id := fmt.Sprintf("ouijit-%d", s.nextID)
	s.nextID++
	ch := make(chan piResult, 1)
	s.waiting[id] = ch
	s.mu.Unlock()
	message := map[string]any{"id": id}
	for k, v := range command {
		message[k] = v
	}
	if err := s.write(message); err != nil {
		s.mu.Lock()
		delete(s.waiting, id)
		s.mu.Unlock()
		return nil, err
	}
	result := <-ch
	return result.data, result.err
}

func (s *PiSession) open(resumed bool) error {
	state, err := s.command(map[string]any{"type": "get_state"})
	if err != nil {
		return err
	}
	patch := Patch{"agentSessionId": nil, "effort": state.OptStr("thinkingLevel")}
	if id, ok := state.Str("sessionId"); ok {
		patch["agentSessionId"] = id
	}
	if model, ok := state["model"].(map[string]any); ok && model != nil {
		m := J(model)
		key := m.S("provider") + "/" + m.S("id")
		if window, ok := m.Num("contextWindow"); ok {
			s.mu.Lock()
			s.contextWindows[key] = window
			s.mu.Unlock()
		}
		patch["model"] = key
	}
	s.sink.Session(patch)
	if resumed {
		history, err := s.command(map[string]any{"type": "get_messages"})
		if err != nil {
			return err
		}
		s.sink.History(piHistoryNodes(history.Objs("messages")))
	}
	go s.loadMetadata()
	return nil
}

func (s *PiSession) loadMetadata() {
	type reply struct {
		data J
		err  error
	}
	ask := func(kind string) chan reply {
		ch := make(chan reply, 1)
		go func() {
			data, err := s.command(map[string]any{"type": kind})
			ch <- reply{data, err}
		}()
		return ch
	}
	modelsCh, levelsCh, commandsCh := ask("get_available_models"), ask("get_available_thinking_levels"), ask("get_commands")
	models, levels, commands := <-modelsCh, <-levelsCh, <-commandsCh
	for _, r := range []reply{models, levels, commands} {
		if r.err != nil {
			s.sink.Log("pi metadata load failed", "error", r.err.Error())
			return
		}
	}
	options := []any{}
	for _, m := range models.data.Objs("models") {
		id := m.S("provider") + "/" + m.S("id")
		if window, ok := m.Num("contextWindow"); ok {
			s.mu.Lock()
			s.contextWindows[id] = window
			s.mu.Unlock()
		}
		label := m.S("id")
		if m.Has("name") && m["name"] != nil {
			label = m.S("name")
		}
		options = append(options, map[string]any{"id": id, "label": label, "description": m.S("provider")})
	}
	list := []any{}
	for _, c := range commands.data.Objs("commands") {
		list = append(list, map[string]any{"name": c.S("name"), "description": c.OptStr("description")})
	}
	s.sink.Session(Patch{"models": options, "efforts": piEfforts(levels.data), "commands": cleanOptions(list)})
}

func piEfforts(data J) []any {
	efforts := []any{}
	for _, level := range data.Arr("levels") {
		l := fmt.Sprint(level)
		efforts = append(efforts, map[string]any{"id": l, "label": l})
	}
	return efforts
}

func (s *PiSession) receive(line string) {
	var event J
	if json.Unmarshal([]byte(line), &event) != nil || event == nil {
		return
	}
	if event.S("type") == "response" {
		s.mu.Lock()
		ch, ok := s.waiting[event.S("id")]
		delete(s.waiting, event.S("id"))
		s.mu.Unlock()
		if !ok {
			return
		}
		if event.Bool("success") {
			data := event.Obj("data")
			ch <- piResult{data: data}
		} else if event.Has("error") && event["error"] != nil {
			ch <- piResult{err: errors.New(event.S("error"))}
		} else {
			ch <- piResult{err: errors.New("pi rejected " + piString(event, "command"))}
		}
		return
	}
	s.event(event)
}

func (s *PiSession) event(event J) {
	switch event.S("type") {
	case "agent_start":
		s.sink.Session(Patch{"status": "running"})
	case "agent_end":
		s.mu.Lock()
		failed := s.failed
		s.failed = ""
		s.mu.Unlock()
		if failed != "" && !event.Bool("willRetry") {
			s.notice("error", failed)
		}
	case "agent_settled":
		s.sink.Session(Patch{"status": "idle"})
	case "message_start":
		message := event.Obj("message")
		switch message.S("role") {
		case "assistant":
			stamp := piString(message, "timestamp")
			s.mu.Lock()
			s.assistant = &stamp
			s.mu.Unlock()
		case "user":
			text := piContentText(message["content"])
			s.mu.Lock()
			index := slices.IndexFunc(s.unread, func(u piUnread) bool { return u.text == text })
			read := slices.Clone(s.unread[:index+1])
			s.unread = s.unread[index+1:]
			s.mu.Unlock()
			for _, u := range read {
				s.sink.Read(u.id)
			}
		}
	case "message_update":
		s.update(event)
	case "message_end":
		message := event.Obj("message")
		if message.S("role") != "assistant" {
			return
		}
		stamp := piString(message, "timestamp")
		for index, part := range message.Objs("content") {
			switch part.S("type") {
			case "text":
				s.sink.Node(Node{"id": piBlockID(stamp, index), "kind": "assistant_message", "parentId": nil, "createdAt": Now(),
					"text": part.Text("text"), "status": "completed"})
			case "thinking":
				s.sink.Node(Node{"id": piBlockID(stamp, index), "kind": "reasoning", "parentId": nil, "createdAt": Now(),
					"text": part.Text("thinking"), "status": "completed"})
			}
		}
		s.reportContext(message)
		if piStopped(message) {
			s.sink.Node(StoppedNode("pi-stopped-" + stamp))
		} else if message.S("stopReason") == "error" && message.S("errorMessage") != "" {
			s.mu.Lock()
			s.failed = message.S("errorMessage")
			s.mu.Unlock()
		}
	case "tool_execution_start":
		node := piToolNode(event.S("toolCallId"), event.S("toolName"), event.Obj("args"))
		s.mu.Lock()
		s.tools[event.S("toolCallId")] = node
		s.mu.Unlock()
		s.sink.Node(node)
	case "tool_execution_update":
		partial, ok := event["partialResult"].(map[string]any)
		s.mu.Lock()
		node, known := s.tools[event.S("toolCallId")]
		if !known || !ok {
			s.mu.Unlock()
			return
		}
		node = node.With(map[string]any{"output": piContentText(partial["content"])})
		s.tools[event.S("toolCallId")] = node
		s.mu.Unlock()
		s.sink.Node(node)
	case "tool_execution_end":
		result := event.Obj("result")
		s.mu.Lock()
		node, known := s.tools[event.S("toolCallId")]
		delete(s.tools, event.S("toolCallId"))
		s.mu.Unlock()
		if !known {
			return
		}
		status := "completed"
		if event.Bool("isError") {
			status = "failed"
		}
		input, _ := node["input"].(map[string]any)
		s.sink.Node(node.With(map[string]any{"output": piContentText(result["content"]), "status": status,
			"files": piFiles(node.Str("name"), J(input), result["details"])}))
	case "compaction_end":
		if event.Bool("aborted") || truthyJSON(event["errorMessage"]) {
			return
		}
		trigger := "auto"
		if event.S("reason") == "manual" {
			trigger = "manual"
		}
		s.sink.Node(Node{"id": fmt.Sprintf("pi-compact-%d", Now()), "kind": "compaction", "parentId": nil, "createdAt": Now(), "trigger": trigger})
		// Its estimatedTokensAfter counts the summary alone, not the turns kept after it.
		s.sink.Session(Patch{"usage": Unset})
	case "auto_retry_start":
		retrying := map[string]any{"reason": "transient error", "since": Now()}
		if event.Has("errorMessage") && event["errorMessage"] != nil {
			retrying["reason"] = event.S("errorMessage")
		}
		if attempt, ok := event.Num("attempt"); ok {
			retrying["attempt"] = attempt
		}
		s.sink.Session(Patch{"retrying": retrying})
	case "extension_error":
		s.notice("error", "Extension error: "+event.Text("error"))
	case "extension_ui_request":
		go s.dialog(event)
	}
}

func truthyJSON(v any) bool {
	switch t := v.(type) {
	case nil:
		return false
	case string:
		return t != ""
	case bool:
		return t
	case float64:
		return t != 0
	}
	return true
}

func (s *PiSession) update(event J) {
	delta, ok := event["assistantMessageEvent"].(map[string]any)
	s.mu.Lock()
	assistant := s.assistant
	s.mu.Unlock()
	if !ok || assistant == nil {
		return
	}
	d := J(delta)
	index := 0
	if n, ok := d.Num("contentIndex"); ok {
		index = int(n)
	}
	id := piBlockID(*assistant, index)
	switch d.S("type") {
	case "text_start":
		s.sink.Node(Node{"id": id, "kind": "assistant_message", "parentId": nil, "createdAt": Now(), "text": "", "status": "running"})
	case "thinking_start":
		s.sink.Node(Node{"id": id, "kind": "reasoning", "parentId": nil, "createdAt": Now(), "text": "", "status": "running"})
	case "text_delta", "thinking_delta":
		s.sink.Append(id, "text", d.Text("delta"))
	}
}

func (s *PiSession) reportContext(message J) {
	usage := message.Obj("usage")
	var tokens float64
	for _, key := range []string{"input", "output", "cacheRead", "cacheWrite"} {
		n, _ := usage.Num(key)
		tokens += n
	}
	if tokens == 0 {
		return
	}
	report := map[string]any{"contextTokens": tokens}
	s.mu.Lock()
	window, ok := s.contextWindows[message.S("provider")+"/"+message.S("model")]
	s.mu.Unlock()
	if ok {
		report["contextWindow"] = window
	}
	s.sink.Session(Patch{"usage": report})
}

type piGate struct {
	toolCallID string
	title      string
	detail     any
}

// parseGate reads the approval gate extension's dialogs, whose titles carry the tool call they ask about.
func parseGate(request J) *piGate {
	title, ok := request.Str("title")
	if !ok || !strings.HasPrefix(title, piGatePrefix) {
		return nil
	}
	var gate J
	if json.Unmarshal([]byte(title[len(piGatePrefix):]), &gate) != nil || gate == nil {
		return nil
	}
	return &piGate{toolCallID: piString(gate, "toolCallId"), title: piString(gate, "title"), detail: gate.OptStr("detail")}
}

func (s *PiSession) dialog(request J) {
	method := request.S("method")
	id := request.S("id")
	if method == "notify" {
		level := "info"
		switch request.S("notifyType") {
		case "error":
			level = "error"
		case "warning":
			level = "warning"
		}
		s.notice(level, request.Text("message"))
		return
	}
	titleOr := func(fallback string) string {
		if request.Has("title") && request["title"] != nil {
			return request.S("title")
		}
		return fallback
	}
	askID := "pi-dialog-" + id
	switch method {
	case "select":
		gate := parseGate(request)
		labels := []string{}
		for _, o := range request.Arr("options") {
			labels = append(labels, J{"o": o}.S("o"))
		}
		options := []any{}
		for index, label := range labels {
			kind := "other"
			if gate != nil {
				switch index {
				case 0:
					kind = "allow_once"
				case len(labels) - 1:
					kind = "reject_once"
				default:
					kind = "allow_always"
				}
			}
			options = append(options, map[string]any{"id": label, "label": label, "kind": kind})
		}
		ask := Node{"id": askID, "parentId": nil, "request": "approval", "title": titleOr("pi is asking"), "options": options, "questions": []any{}}
		if gate != nil {
			ask["title"] = gate.title
			if !IsUnset(gate.detail) {
				ask["detail"] = gate.detail
			}
			ask["toolCallId"] = "pi-tool-" + gate.toolCallID
		}
		answer := s.sink.Ask(ask)
		if answer.Kind == "option" {
			s.respond(map[string]any{"id": id, "value": answer.OptionID})
		} else {
			s.respond(map[string]any{"id": id, "cancelled": true})
		}
	case "confirm":
		ask := Node{"id": askID, "parentId": nil, "request": "approval", "title": titleOr("Confirm"),
			"options": []any{
				map[string]any{"id": "yes", "label": "Yes", "kind": "allow_once"},
				map[string]any{"id": "no", "label": "No", "kind": "reject_once"},
			}, "questions": []any{}}
		if detail, ok := request.Str("message"); ok {
			ask["detail"] = detail
		}
		answer := s.sink.Ask(ask)
		if answer.Kind == "option" {
			s.respond(map[string]any{"id": id, "confirmed": answer.OptionID == "yes"})
		} else {
			s.respond(map[string]any{"id": id, "cancelled": true})
		}
	case "input", "editor":
		answer := s.sink.Ask(Node{"id": askID, "parentId": nil, "request": "questions", "title": titleOr("pi needs input"), "options": []any{},
			"questions": []any{map[string]any{"id": "value", "question": titleOr(""), "options": []any{}, "multiSelect": false, "allowText": true}}})
		if values := answer.Answers["value"]; answer.Kind == "answers" && len(values) > 0 {
			s.respond(map[string]any{"id": id, "value": values[0]})
		} else {
			s.respond(map[string]any{"id": id, "cancelled": true})
		}
	}
}

func (s *PiSession) respond(response map[string]any) {
	message := map[string]any{"type": "extension_ui_response"}
	for k, v := range response {
		message[k] = v
	}
	_ = s.write(message)
}

func (s *PiSession) notice(level, text string) {
	s.sink.Node(Notice(fmt.Sprintf("pi-notice-%d-%s", Now(), piRandom()), level, text))
}

func piRandom() string {
	b := make([]byte, 6)
	_, _ = rand.Read(b)
	n := uint64(0)
	for _, c := range b {
		n = n<<8 | uint64(c)
	}
	return strconv.FormatUint(n, 36)
}

func piUUID() string {
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:])
}

func piImages(in UserInput) ([]any, error) {
	images := []any{}
	for _, a := range in.Attachments {
		if !strings.HasPrefix(a.MimeType, "image/") {
			continue
		}
		data, err := os.ReadFile(a.Path)
		if err != nil {
			return nil, err
		}
		images = append(images, map[string]any{"type": "image", "data": base64.StdEncoding.EncodeToString(data), "mimeType": a.MimeType})
	}
	return images, nil
}

func piMessage(in UserInput) string {
	var parts []string
	if in.Text != "" {
		parts = append(parts, in.Text)
	}
	for _, a := range in.Attachments {
		if !strings.HasPrefix(a.MimeType, "image/") && a.Path != "" {
			parts = append(parts, "@"+a.Path)
		}
	}
	return strings.Join(parts, "\n")
}

func (s *PiSession) promptCommand(in UserInput, behavior string) error {
	images, err := piImages(in)
	if err != nil {
		return err
	}
	command := map[string]any{"type": "prompt", "message": piMessage(in)}
	if behavior != "" {
		command["streamingBehavior"] = behavior
	}
	if len(images) > 0 {
		command["images"] = images
	}
	_, err = s.command(command)
	return err
}

func (s *PiSession) Prompt(in UserInput) error {
	s.mu.Lock()
	s.userOrder = append(s.userOrder, in.ID)
	s.mu.Unlock()
	return s.promptCommand(in, "")
}

func (s *PiSession) Send(in UserInput, delivery string) error {
	s.mu.Lock()
	s.userOrder = append(s.userOrder, in.ID)
	s.unread = append(s.unread, piUnread{id: in.ID, text: piMessage(in)})
	s.mu.Unlock()
	behavior := "followUp"
	if delivery == "steer" {
		behavior = "steer"
	}
	return s.promptCommand(in, behavior)
}

func (s *PiSession) Interrupt() error {
	_, err := s.command(map[string]any{"type": "abort"})
	return err
}

func (s *PiSession) SetModel(model string) error {
	provider, id, _ := strings.Cut(model, "/")
	if _, err := s.command(map[string]any{"type": "set_model", "provider": provider, "modelId": id}); err != nil {
		return err
	}
	levels, err := s.command(map[string]any{"type": "get_available_thinking_levels"})
	if err != nil {
		return err
	}
	s.sink.Session(Patch{"efforts": piEfforts(levels)})
	return nil
}

func (s *PiSession) SetEffort(effort string) error {
	_, err := s.command(map[string]any{"type": "set_thinking_level", "level": effort})
	return err
}

func (s *PiSession) sessionID() error {
	state, err := s.command(map[string]any{"type": "get_state"})
	if err != nil {
		return err
	}
	var id any
	if sid, ok := state.Str("sessionId"); ok {
		id = sid
	}
	s.sink.Session(Patch{"agentSessionId": id})
	return nil
}

// Rewind forks from a user message into a new branch of pi's session; edits stay.
func (s *PiSession) Rewind(userMessageID string) error {
	forks, err := s.command(map[string]any{"type": "get_fork_messages"})
	if err != nil {
		return err
	}
	messages := forks.Objs("messages")
	s.mu.Lock()
	index := slices.Index(s.userOrder, userMessageID)
	at := len(messages) - (len(s.userOrder) - index)
	s.mu.Unlock()
	if index == -1 || at < 0 || at >= len(messages) {
		return errors.New("pi has no record of that message")
	}
	if _, err := s.command(map[string]any{"type": "fork", "entryId": messages[at].S("entryId")}); err != nil {
		return err
	}
	s.mu.Lock()
	s.userOrder = s.userOrder[:index]
	s.mu.Unlock()
	return s.sessionID()
}

func (s *PiSession) Clear() error {
	if _, err := s.command(map[string]any{"type": "new_session"}); err != nil {
		return err
	}
	s.mu.Lock()
	s.userOrder = nil
	s.mu.Unlock()
	state, err := s.command(map[string]any{"type": "get_state"})
	if err != nil {
		return err
	}
	s.sink.Reset()
	var id any
	if sid, ok := state.Str("sessionId"); ok {
		id = sid
	}
	s.sink.Session(Patch{"agentSessionId": id})
	return nil
}

func (s *PiSession) Compact(instructions string) error {
	command := map[string]any{"type": "compact"}
	if instructions != "" {
		command["customInstructions"] = instructions
	}
	_, err := s.command(command)
	return err
}

func (s *PiSession) Mcp(action map[string]any) (string, error) {
	if s.mcp == nil {
		return "", errors.New("This agent has no MCP servers to manage")
	}
	return s.mcp.do(action)
}

func (s *PiSession) Close() error {
	s.mu.Lock()
	s.closing = true
	s.mu.Unlock()
	_ = s.proc.Stdin.Close()
	s.proc.Terminate(3 * time.Second)
	return nil
}

func (s *PiSession) isClosing() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.closing
}

func piAgentDir() string {
	if dir := os.Getenv("PI_CODING_AGENT_DIR"); dir != "" {
		return dir
	}
	return filepath.Join(paths.Home(), ".pi", "agent")
}

func piSessionsDir() string {
	if dir := os.Getenv("PI_CODING_AGENT_SESSION_DIR"); dir != "" {
		return dir
	}
	return filepath.Join(piAgentDir(), "sessions")
}

// piSessionFile is the file of pi's session id, its first line set to name cwd.
// pi resumes a session by id only from the folder it was started in, and
// starts an empty one under that id anywhere else; a session opened by its
// file runs in the folder written in it. "" when there is no such session.
func piSessionFile(id, cwd string) string {
	root := piSessionsDir()
	folders, err := os.ReadDir(root)
	if err != nil {
		return ""
	}
	suffix := "_" + id + ".jsonl"
	for _, folder := range folders {
		names, _ := os.ReadDir(filepath.Join(root, folder.Name()))
		for _, entry := range names {
			if !strings.HasSuffix(entry.Name(), suffix) {
				continue
			}
			file := filepath.Join(root, folder.Name(), entry.Name())
			text, err := os.ReadFile(file)
			if err != nil {
				return ""
			}
			first, rest, hasRest := strings.Cut(string(text), "\n")
			var header map[string]any
			if json.Unmarshal([]byte(first), &header) != nil || header["type"] != "session" || header["id"] != id {
				break
			}
			if header["cwd"] != cwd {
				header["cwd"] = cwd
				rewritten, _ := json.Marshal(orderedHeader(first, header))
				out := string(rewritten)
				if hasRest {
					out += "\n" + rest
				}
				_ = os.WriteFile(file, []byte(out), 0o644)
			}
			return file
		}
	}
	return ""
}

// orderedHeader keeps the header's keys in the order pi wrote them, as a JSON
// object spread does, with only cwd's value changed.
func orderedHeader(line string, header map[string]any) json.RawMessage {
	dec := json.NewDecoder(strings.NewReader(line))
	if _, err := dec.Token(); err != nil {
		b, _ := json.Marshal(header)
		return b
	}
	var b strings.Builder
	b.WriteByte('{')
	seen := map[string]bool{}
	first := true
	for dec.More() {
		token, err := dec.Token()
		if err != nil {
			break
		}
		key, _ := token.(string)
		var skip json.RawMessage
		if dec.Decode(&skip) != nil {
			break
		}
		if !first {
			b.WriteByte(',')
		}
		first = false
		k, _ := json.Marshal(key)
		v, _ := json.Marshal(header[key])
		b.Write(k)
		b.WriteByte(':')
		b.Write(v)
		seen[key] = true
	}
	if !seen["cwd"] {
		if !first {
			b.WriteByte(',')
		}
		v, _ := json.Marshal(header["cwd"])
		b.WriteString(`"cwd":`)
		b.Write(v)
	}
	b.WriteByte('}')
	return json.RawMessage(b.String())
}

// piApprovalExtension makes pi ask before each tool call, which it otherwise
// never does, through the extension dialogs RPC mode sends us. The dialog title
// carries a JSON payload behind piGatePrefix, and the option order (allow,
// always, block) is what dialog reads.
const piApprovalExtension = `// Ouijit approval gate for pi chat sessions. Auto-installed; Ouijit recreates it.
interface ToolCallEvent { toolName: string; toolCallId: string; input: Record<string, unknown> }
interface Context { hasUI: boolean; ui: { select(title: string, options: string[]): Promise<string | undefined> } }
interface Api { on(event: 'tool_call', handler: (event: ToolCallEvent, ctx: Context) => Promise<unknown>): void }

const READ_ONLY = new Set(['read', 'grep', 'find', 'ls']);

export default function (pi: Api) {
  const always = new Set<string>();
  pi.on('tool_call', async (event, ctx) => {
    if (!ctx.hasUI || READ_ONLY.has(event.toolName) || always.has(event.toolName)) return undefined;
    const subject = typeof event.input.command === 'string' ? event.input.command : String(event.input.path ?? '');
    const title = '` + piGatePrefix + `' + JSON.stringify({
      toolCallId: event.toolCallId,
      title: subject ? event.toolName + ': ' + subject : 'Run ' + event.toolName,
    });
    const choice = await ctx.ui.select(title, ['Allow', 'Always allow ' + event.toolName, 'Block']);
    if (choice === 'Allow') return undefined;
    if (choice && choice.startsWith('Always')) {
      always.add(event.toolName);
      return undefined;
    }
    return { block: true, reason: 'The user blocked this tool call.' };
  });
}
`

func piApprovalExtensionPath() (string, error) {
	file := filepath.Join(paths.OuijitDir(), "pi", "ouijit-approvals.ts")
	if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
		return "", err
	}
	return file, os.WriteFile(file, []byte(piApprovalExtension), 0o644)
}

type piDriver struct{}

func (piDriver) ID() string    { return "pi" }
func (piDriver) Label() string { return "Pi" }

func (piDriver) OneShot(prompt string) *Spawn {
	binary := ResolveBinary("pi")
	if binary == "" {
		return nil
	}
	return &Spawn{Command: binary, Args: []string{"-p", "--no-session", "--no-tools", prompt}}
}

func (piDriver) Probe() Probe {
	binary := ResolveBinary("pi")
	if binary == "" {
		return Probe{Installed: false, Problem: "Pi is not installed. Install it from pi.dev."}
	}
	version := BinaryVersion(binary)
	if version != "" && CompareVersions(version, piMinVersion) < 0 {
		return Probe{Installed: true, Version: version,
			Problem: fmt.Sprintf("Chat needs Pi %s or newer; %s is installed.", piMinVersion, version)}
	}
	return Probe{Installed: true, Version: version}
}

func (piDriver) Start(ctx Context) (Session, error) {
	binary := ResolveBinary("pi")
	if binary == "" {
		return nil, errors.New("Pi is not installed")
	}
	args := []string{"--mode", "rpc"}
	file := ""
	if ctx.Resume != nil {
		file = piSessionFile(ctx.Resume.AgentSessionID, ctx.Cwd)
	}
	switch {
	case ctx.Resume != nil && ctx.Resume.Fork:
		from := file
		if from == "" {
			from = ctx.Resume.AgentSessionID
		}
		args = append(args, "--fork", from)
	case file != "":
		args = append(args, "--session", file)
	case ctx.Resume != nil:
		args = append(args, "--session-id", ctx.Resume.AgentSessionID)
	default:
		args = append(args, "--session-id", piUUID())
	}
	if ctx.Instructions != "" {
		args = append(args, "--append-system-prompt", ctx.Instructions)
	}
	if ctx.Preferences.PiApprovals {
		gate, err := piApprovalExtensionPath()
		if err != nil {
			return nil, err
		}
		args = append(args, "--extension", gate)
	}
	var mcp *piMcp
	if version := BinaryVersion(binary); version != "" && CompareVersions(version, piMcpVersion) >= 0 {
		mcp = &piMcp{ctx: ctx, binary: binary}
		if err := mcp.inheritTrust(); err != nil {
			return nil, err
		}
	}
	proc, err := ctx.Spawn(Spawn{Command: binary, Args: args})
	if err != nil {
		return nil, err
	}
	s := newPiSession(proc, ctx.Sink)
	go func() {
		code := proc.ExitCode()
		if s.isClosing() {
			return
		}
		status := "error"
		if code == 0 {
			status = "exited"
		}
		detail := proc.StderrTail()
		if detail == "" {
			detail = fmt.Sprintf("Pi exited (code %s)", exitWords(code))
		}
		ctx.Sink.Session(Patch{"status": status, "statusDetail": detail})
	}()
	if err := s.open(ctx.Resume != nil); err != nil {
		_ = s.Close()
		if tail := proc.StderrTail(); tail != "" {
			return nil, errors.New(tail)
		}
		return nil, err
	}
	if mcp != nil {
		s.mcp = mcp
		go mcp.refresh()
	} else {
		ctx.Sink.Session(Patch{"mcp": map[string]any{"problem": "MCP servers need Pi " + piMcpVersion + " or newer."}})
	}
	return s, nil
}

func init() { Register(piDriver{}) }
