package agent

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

var opencodeMcpStates = map[string]string{
	"connected": "connected", "pending": "pending", "disabled": "disabled", "failed": "failed", "needs_auth": "needs-auth",
}

// How long a sign-in waits for the browser before giving up, as opencode's own attempt does.
const opencodeSignInWait = 10 * time.Minute

// Where opencode reads a folder's own config.
var opencodeProjectConfigs = []string{"opencode.json", "opencode.jsonc", ".opencode/opencode.json", ".opencode/opencode.jsonc"}

func encodeURIComponent(s string) string {
	const unreserved = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.!~*'()"
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		if strings.IndexByte(unreserved, s[i]) >= 0 {
			b.WriteByte(s[i])
		} else {
			fmt.Fprintf(&b, "%%%02X", s[i])
		}
	}
	return b.String()
}

// stripJSONC is JSONC as plain JSON: comments and trailing commas gone, strings untouched.
func stripJSONC(text string) []byte {
	var out []byte
	for i := 0; i < len(text); i++ {
		c := text[i]
		switch {
		case c == '"':
			start := i
			for i++; i < len(text) && text[i] != '"'; i++ {
				if text[i] == '\\' {
					i++
				}
			}
			out = append(out, text[start:min(i+1, len(text))]...)
		case c == '/' && i+1 < len(text) && text[i+1] == '/':
			for i < len(text) && text[i] != '\n' {
				i++
			}
			i--
		case c == '/' && i+1 < len(text) && text[i+1] == '*':
			end := strings.Index(text[i+2:], "*/")
			if end < 0 {
				i = len(text)
			} else {
				i += end + 3
			}
		case c == '}' || c == ']':
			trimmed := bytes.TrimRight(out, " \t\r\n")
			if len(trimmed) > 0 && trimmed[len(trimmed)-1] == ',' {
				out = append(trimmed[:len(trimmed)-1], out[len(trimmed):]...)
			}
			out = append(out, c)
		default:
			out = append(out, c)
		}
	}
	return out
}

// orderedObject is a JSON object's keys in the order written, and their values; nothing for anything but an object.
func orderedObject(raw json.RawMessage) ([]string, map[string]json.RawMessage) {
	values := map[string]json.RawMessage{}
	dec := json.NewDecoder(bytes.NewReader(raw))
	if t, err := dec.Token(); err != nil || t != json.Delim('{') {
		return nil, values
	}
	var keys []string
	for dec.More() {
		t, err := dec.Token()
		if err != nil {
			return keys, values
		}
		key, _ := t.(string)
		var value json.RawMessage
		if dec.Decode(&value) != nil {
			return keys, values
		}
		if _, seen := values[key]; !seen {
			keys = append(keys, key)
		}
		values[key] = value
	}
	return keys, values
}

// opencodeServersIn is the servers a config sets, under `mcp` or its newer `mcp.servers`.
func opencodeServersIn(info json.RawMessage) ([]string, map[string]json.RawMessage) {
	_, top := orderedObject(info)
	mcpKeys, mcp := orderedObject(top["mcp"])
	var names []string
	servers := map[string]json.RawMessage{}
	for _, key := range mcpKeys {
		if key != "servers" {
			names = append(names, key)
			servers[key] = mcp[key]
		}
	}
	nestedKeys, nested := orderedObject(mcp["servers"])
	for _, key := range nestedKeys {
		if _, seen := servers[key]; !seen {
			names = append(names, key)
		}
		servers[key] = nested[key]
	}
	return names, servers
}

// opencode starts a project's servers without asking, and keeps no record of
// an approval, so Ouijit keeps one: the servers each folder may run.
func opencodeApprovalsFile(dataDir string) string {
	return filepath.Join(dataDir, "opencode-mcp-approvals.json")
}

func readOpencodeApprovals(dataDir string) map[string][]string {
	approvals := map[string][]string{}
	if b, err := os.ReadFile(opencodeApprovalsFile(dataDir)); err == nil {
		_ = json.Unmarshal(b, &approvals)
	}
	return approvals
}

func recordOpencodeApproval(projectPath, dataDir, name string) error {
	approvals := readOpencodeApprovals(dataDir)
	key := realpath(projectPath)
	for _, approved := range approvals[key] {
		if approved == name {
			return nil
		}
	}
	approvals[key] = append(approvals[key], name)
	if err := os.MkdirAll(dataDir, 0o755); err != nil {
		return err
	}
	b, _ := json.MarshalIndent(approvals, "", "  ")
	return os.WriteFile(opencodeApprovalsFile(dataDir), append(b, '\n'), 0o644)
}

// heldServers is the folder's servers not yet approved, and the inline config
// that keeps them from starting: `OPENCODE_CONFIG_CONTENT` outranks a
// project's own file. Approvals are the project's, so a worktree of it has them too.
func heldServers(cwd, projectPath, dataDir, inline string) ([]string, string) {
	var names []string
	servers := map[string]json.RawMessage{}
	for _, file := range opencodeProjectConfigs {
		text, err := os.ReadFile(filepath.Join(cwd, file))
		if err != nil || len(text) == 0 {
			continue
		}
		keys, found := opencodeServersIn(stripJSONC(string(text)))
		for _, key := range keys {
			if _, seen := servers[key]; !seen {
				names = append(names, key)
			}
			servers[key] = found[key]
		}
	}
	approved := map[string]bool{}
	for _, name := range readOpencodeApprovals(dataDir)[realpath(projectPath)] {
		approved[name] = true
	}
	held := []string{}
	for _, name := range names {
		if !approved[name] {
			held = append(held, name)
		}
	}
	if len(held) == 0 {
		return held, ""
	}
	base := map[string]any{}
	if inline != "" && json.Unmarshal([]byte(inline), &base) != nil {
		base = map[string]any{}
	}
	mcp := map[string]any{}
	if existing, ok := base["mcp"].(map[string]any); ok {
		mcp = existing
	}
	for _, name := range held {
		server := map[string]any{}
		_ = json.Unmarshal(servers[name], &server)
		server["enabled"] = false
		mcp[name] = server
	}
	base["mcp"] = mcp
	content, _ := json.Marshal(base)
	return held, string(content)
}

type opencodeDocument struct {
	Type string          `json:"type"`
	Path string          `json:"path"`
	Info json.RawMessage `json:"info"`
}

// opencodeMcp is opencode's servers. Its config documents say where each
// server is set, and it reloads them on its own when one changes, so an add
// or remove only has to reach the file. It starts them at the first turn, so
// until then they are listed as starting.
type opencodeMcp struct {
	session     *OpencodeSession
	cwd         string
	projectPath string
	spawn       func(Spawn) (*Process, error)
	binary      string
	dataDir     string
	held        []string
}

func (m *opencodeMcp) location() string {
	// Slashes kept as they are, so the path reads the same in a log or a recording as anywhere else.
	return "location[directory]=" + strings.ReplaceAll(encodeURIComponent(m.cwd), "%2F", "/")
}

func (m *opencodeMcp) documents() ([]opencodeDocument, error) {
	text, err := m.session.call("GET", "/api/config?"+m.location(), nil)
	if err != nil {
		return nil, err
	}
	var docs []opencodeDocument
	return docs, json.Unmarshal(text, &docs)
}

// inProject says a file in this folder is the project's; the rest are the user's own.
func (m *opencodeMcp) inProject(doc opencodeDocument) bool {
	return doc.Path != "" && strings.HasPrefix(doc.Path, m.cwd+string(filepath.Separator))
}

func (m *opencodeMcp) refresh() {
	if err := m.load(); err != nil {
		m.session.sink.Log("opencode mcp status failed", "error", err.Error())
	}
}

func (m *opencodeMcp) load() error {
	reported, err := m.session.list("/api/mcp?" + m.location())
	if err != nil {
		return err
	}
	docs, err := m.documents()
	if err != nil {
		return err
	}
	project := map[string]bool{}
	var names []string
	seen := map[string]bool{}
	add := func(name string) {
		if !seen[name] {
			seen[name] = true
			names = append(names, name)
		}
	}
	status := map[string]J{}
	for _, server := range reported {
		status[server.S("name")] = server.Obj("status")
		add(server.S("name"))
	}
	for _, doc := range docs {
		keys, _ := opencodeServersIn(doc.Info)
		for _, key := range keys {
			add(key)
			if m.inProject(doc) {
				project[key] = true
			}
		}
	}
	held := map[string]bool{}
	for _, name := range m.held {
		held[name] = true
	}
	servers := []any{}
	for _, name := range names {
		state := "pending"
		st, ok := status[name]
		switch {
		case held[name]:
			state = "needs-approval"
		case ok:
			if mapped, known := opencodeMcpStates[st.S("status")]; known {
				state = mapped
			}
		}
		scope := "user"
		if project[name] {
			scope = "project"
		}
		server := map[string]any{"name": name, "scope": scope, "state": state}
		if e, isString := st.Str("error"); state == "failed" && isString && e != "" {
			server["error"] = e
		}
		servers = append(servers, server)
	}
	m.session.sink.Session(Patch{"mcp": map[string]any{"servers": servers}})
	return nil
}

func (m *opencodeMcp) do(action map[string]any) (string, error) {
	a := J(action)
	switch a.S("kind") {
	case "refresh":
		m.refresh()
	case "add":
		return "", m.add(a.Obj("spec"), a.S("scope"))
	case "remove":
		return "", m.remove(a.S("name"), a.S("scope"))
	case "approve":
		if err := recordOpencodeApproval(m.projectPath, m.dataDir, a.S("name")); err != nil {
			return "", err
		}
		m.session.sink.Relaunch()
	case "sign-in":
		return m.signIn(a.S("name"))
	}
	return "", nil
}

func (m *opencodeMcp) add(spec J, scope string) error {
	target := []string{"--", spec.S("command")}
	for _, arg := range spec.Arr("args") {
		target = append(target, J{"a": arg}.S("a"))
	}
	if url, ok := spec.Str("url"); ok && url != "" {
		target = []string{"--url", url}
	}
	if scope == "project" {
		if err := recordOpencodeApproval(m.projectPath, m.dataDir, spec.S("name")); err != nil {
			return err
		}
	}
	args := []string{"mcp", "add"}
	if scope == "user" {
		args = append(args, "--global")
	}
	args = append(append(args, spec.S("name")), target...)
	_, err := runAgentCommand(m.spawn, m.binary, args, m.cwd)
	return err
}

// runAgentCommand runs one of the agent's own commands to its end, and is what it printed, or why it failed.
func runAgentCommand(spawn func(Spawn) (*Process, error), command string, args []string, cwd string) (string, error) {
	proc, err := spawn(Spawn{Command: command, Args: args, Cwd: cwd})
	if err != nil {
		return "", err
	}
	timer := time.AfterFunc(30*time.Second, func() { proc.Terminate(3 * time.Second) })
	defer timer.Stop()
	out, _ := io.ReadAll(proc.Stdout)
	if code := proc.ExitCode(); code != 0 {
		if tail := proc.StderrTail(); tail != "" {
			return "", errors.New(tail)
		}
		if text := strings.TrimSpace(string(out)); text != "" {
			return "", errors.New(text)
		}
		return "", fmt.Errorf("%s exited (code %s)", command, exitWords(code))
	}
	return string(out), nil
}

func (m *opencodeMcp) remove(name, scope string) error {
	docs, err := m.documents()
	if err != nil {
		return err
	}
	for _, doc := range docs {
		if m.inProject(doc) != (scope == "project") || doc.Path == "" {
			continue
		}
		if _, servers := opencodeServersIn(doc.Info); servers[name] == nil {
			continue
		}
		text, err := os.ReadFile(doc.Path)
		if err != nil {
			return err
		}
		_, top := orderedObject(stripJSONC(string(text)))
		_, nested := orderedObject(top["mcp"])
		at := []string{"mcp", name}
		if _, servers := orderedObject(nested["servers"]); servers[name] != nil {
			at = []string{"mcp", "servers", name}
		}
		if err := os.WriteFile(doc.Path, []byte(removeJSONCProperty(string(text), at)), 0o644); err != nil {
			return err
		}
	}
	return nil
}

func (m *opencodeMcp) signIn(name string) (string, error) {
	servers, err := m.session.list("/api/mcp?" + m.location())
	if err != nil {
		return "", err
	}
	integration := ""
	for _, server := range servers {
		if server.S("name") == name {
			integration, _ = server.Str("integrationID")
		}
	}
	if integration == "" {
		return "", fmt.Errorf("%s has nothing to sign in to", name)
	}
	info, err := m.session.data("GET", "/api/integration/"+integration+"?"+m.location(), nil)
	if err != nil {
		return "", err
	}
	method := J(nil)
	for _, candidate := range info.Objs("methods") {
		if candidate.S("type") == "oauth" {
			method = candidate
			break
		}
	}
	if method == nil {
		return "", fmt.Errorf("%s has nothing to sign in to", name)
	}
	attempt, err := m.session.data("POST", "/api/integration/"+integration+"/connect/oauth?"+m.location(), map[string]any{"methodID": method["id"]})
	if err != nil {
		return "", err
	}
	go m.awaitSignIn(integration, attempt.S("attemptID"))
	return attempt.S("url"), nil
}

func (m *opencodeMcp) awaitSignIn(integration, attempt string) {
	deadline := time.Now().Add(opencodeSignInWait)
	for time.Now().Before(deadline) {
		time.Sleep(1500 * time.Millisecond)
		status, err := m.session.data("GET", "/api/integration/"+integration+"/connect/oauth/"+attempt+"?"+m.location(), nil)
		if err != nil {
			m.session.sink.Log("opencode mcp sign-in check failed", "error", err.Error())
			return
		}
		if status.S("status") == "pending" {
			continue
		}
		m.refresh()
		return
	}
}

// removeJSONCProperty takes the property at path out of a JSONC document,
// with the comma that separated it, leaving the rest as written.
func removeJSONCProperty(text string, path []string) string {
	scan := &jsoncScanner{text: text, target: path, keyStart: -1}
	scan.value(nil)
	if scan.keyStart < 0 {
		return text
	}
	start, end := scan.keyStart, scan.valueEnd
	rest := end
	for rest < len(text) && strings.ContainsRune(" \t\r\n", rune(text[rest])) {
		rest++
	}
	if rest < len(text) && text[rest] == ',' {
		return text[:start] + strings.TrimLeft(text[rest+1:], " \t\r\n")
	}
	before := strings.TrimRight(text[:start], " \t\r\n")
	return strings.TrimSuffix(before, ",") + text[end:]
}

type jsoncScanner struct {
	text     string
	i        int
	target   []string
	keyStart int
	valueEnd int
}

func (s *jsoncScanner) skip() {
	for s.i < len(s.text) {
		switch {
		case strings.ContainsRune(" \t\r\n", rune(s.text[s.i])):
			s.i++
		case strings.HasPrefix(s.text[s.i:], "//"):
			for s.i < len(s.text) && s.text[s.i] != '\n' {
				s.i++
			}
		case strings.HasPrefix(s.text[s.i:], "/*"):
			if end := strings.Index(s.text[s.i+2:], "*/"); end >= 0 {
				s.i += end + 4
			} else {
				s.i = len(s.text)
			}
		default:
			return
		}
	}
}

func (s *jsoncScanner) str() string {
	start := s.i
	for s.i++; s.i < len(s.text) && s.text[s.i] != '"'; s.i++ {
		if s.text[s.i] == '\\' {
			s.i++
		}
	}
	s.i = min(s.i+1, len(s.text))
	var decoded string
	_ = json.Unmarshal([]byte(s.text[start:s.i]), &decoded)
	return decoded
}

func (s *jsoncScanner) value(path []string) {
	s.skip()
	if s.i >= len(s.text) {
		return
	}
	switch s.text[s.i] {
	case '{', '[':
		object := s.text[s.i] == '{'
		s.i++
		for s.i < len(s.text) {
			s.skip()
			if s.i >= len(s.text) {
				return
			}
			switch s.text[s.i] {
			case '}', ']':
				s.i++
				return
			case ',':
				s.i++
				continue
			}
			if !object {
				s.value(path)
				continue
			}
			keyStart := s.i
			child := append(append([]string{}, path...), s.str())
			s.skip()
			if s.i < len(s.text) && s.text[s.i] == ':' {
				s.i++
			}
			s.value(child)
			if s.keyStart < 0 && slices.Equal(child, s.target) {
				s.keyStart, s.valueEnd = keyStart, s.i
			}
		}
	case '"':
		s.str()
	default:
		for s.i < len(s.text) && !strings.ContainsRune(",}] \t\r\n/", rune(s.text[s.i])) {
			s.i++
		}
	}
}
