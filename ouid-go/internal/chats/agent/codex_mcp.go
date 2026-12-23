package agent

import (
	"bytes"
	"encoding/json"
	"path/filepath"
	"sync"
)

var codexStartupStates = map[string]string{"starting": "pending", "ready": "connected", "failed": "failed", "cancelled": "failed"}

type codexStartup struct {
	status string
	err    string
}

type codexLayer struct {
	Config         json.RawMessage `json:"config"`
	DisabledReason *string         `json:"disabledReason"`
	Name           struct {
		Type string `json:"type"`
	} `json:"name"`
}

// codexMcp is Codex's servers: which there are and where each is set comes from
// its config layers, how each is doing from the startup notifications. A
// project's layer stays off until Codex trusts the project, which is the
// approval it asks for.
type codexMcp struct {
	rpc         *RPC
	sink        Sink
	cwd         string
	projectPath string
	threadID    func() string
	mu          sync.Mutex
	startup     map[string]codexStartup
}

func (m *codexMcp) startupStatus(params J) {
	err, _ := params.Str("error")
	m.mu.Lock()
	m.startup[params.S("name")] = codexStartup{status: params.S("status"), err: err}
	m.mu.Unlock()
	go m.refresh()
}

func (m *codexMcp) refresh() {
	layers, err := m.layers()
	if err == nil {
		var auth map[string]string
		if auth, err = m.auth(); err == nil {
			m.sink.Session(Patch{"mcp": map[string]any{"servers": m.servers(layers, auth)}})
			return
		}
	}
	m.sink.Log("codex mcp status failed", "error", err.Error())
}

func (m *codexMcp) servers(layers []codexLayer, auth map[string]string) []any {
	m.mu.Lock()
	defer m.mu.Unlock()
	var order []string
	byName := map[string]map[string]any{}
	for _, layer := range layers {
		project := layer.Name.Type == "project"
		names, configs := serversIn(layer.Config)
		for _, name := range names {
			startup, started := m.startup[name]
			var state string
			switch {
			case project && layer.DisabledReason != nil && *layer.DisabledReason != "":
				state = "needs-approval"
			case configs[name]["enabled"] == false:
				state = "disabled"
			case started && startup.status == "failed" && auth[name] == "notLoggedIn":
				state = "needs-auth"
			case started:
				state = codexStartupStates[startup.status]
				if state == "" {
					state = "pending"
				}
			default:
				state = "pending"
			}
			scope := "user"
			if project {
				scope = "project"
			}
			server := map[string]any{"name": name, "scope": scope, "state": state}
			if state == "failed" && startup.err != "" {
				server["error"] = startup.err
			}
			if _, seen := byName[name]; !seen {
				order = append(order, name)
			}
			byName[name] = server
		}
	}
	out := []any{}
	for _, name := range order {
		out = append(out, byName[name])
	}
	return out
}

func (m *codexMcp) layers() ([]codexLayer, error) {
	raw, err := m.rpc.Call("config/read", map[string]any{"cwd": m.cwd, "includeLayers": true})
	if err != nil {
		return nil, err
	}
	var response struct {
		Layers []codexLayer `json:"layers"`
	}
	_ = json.Unmarshal(raw, &response)
	return response.Layers, nil
}

func (m *codexMcp) auth() (map[string]string, error) {
	auth := map[string]string{}
	cursor := ""
	for {
		var thread any
		if id := m.threadID(); id != "" {
			thread = id
		}
		params := map[string]any{"detail": "toolsAndAuthOnly", "threadId": thread}
		if cursor != "" {
			params["cursor"] = cursor
		}
		raw, err := m.rpc.Call("mcpServerStatus/list", params)
		if err != nil {
			return nil, err
		}
		page := ParseJ(raw)
		for _, server := range page.Objs("data") {
			auth[server.S("name")] = server.S("authStatus")
		}
		cursor, _ = page.Str("nextCursor")
		if cursor == "" {
			return auth, nil
		}
	}
}

func (m *codexMcp) do(action map[string]any) (string, error) {
	a := J(action)
	switch a.S("kind") {
	case "refresh":
		m.refresh()
	case "add":
		spec := a.Obj("spec")
		value := map[string]any{"command": opt(spec, "command"), "args": []any{}}
		if spec.Has("args") && spec["args"] != nil {
			value["args"] = spec["args"]
		}
		if url, ok := spec["url"].(string); ok && url != "" {
			value = map[string]any{"url": url}
		}
		for k, v := range value {
			if IsUnset(v) {
				delete(value, k)
			}
		}
		edit := map[string]any{"keyPath": "mcp_servers." + spec.S("name"), "value": value, "mergeStrategy": "upsert"}
		if err := m.write(a.S("scope"), []any{edit}); err != nil {
			return "", err
		}
		if a.S("scope") == "project" {
			if err := m.trust(); err != nil {
				return "", err
			}
		}
		return "", m.reload()
	case "remove":
		layers, err := m.layers()
		if err != nil {
			return "", err
		}
		rest := map[string]any{}
		for _, layer := range layers {
			if layer.Name.Type == a.S("scope") {
				names, configs := serversIn(layer.Config)
				for _, name := range names {
					if name != a.S("name") {
						rest[name] = configs[name]
					}
				}
				break
			}
		}
		if err := m.write(a.S("scope"), []any{map[string]any{"keyPath": "mcp_servers", "value": rest, "mergeStrategy": "replace"}}); err != nil {
			return "", err
		}
		m.mu.Lock()
		delete(m.startup, a.S("name"))
		m.mu.Unlock()
		return "", m.reload()
	case "approve":
		if err := m.trust(); err != nil {
			return "", err
		}
		return "", m.reload()
	case "sign-in":
		var thread any
		if id := m.threadID(); id != "" {
			thread = id
		}
		raw, err := m.rpc.Call("mcpServer/oauth/login", map[string]any{"name": a.S("name"), "threadId": thread})
		if err != nil {
			return "", err
		}
		return ParseJ(raw).S("authorizationUrl"), nil
	}
	return "", nil
}

func (m *codexMcp) signedIn(params J) {
	if params.Bool("success") {
		go func() { _ = m.reload() }()
		return
	}
	m.sink.Log("codex mcp sign-in failed", "name", params["name"], "error", params["error"])
}

// trust marks the project trusted; Codex looks up a worktree's trust under its main checkout.
func (m *codexMcp) trust() error {
	_, err := m.rpc.Call("config/batchWrite", map[string]any{"edits": []any{map[string]any{
		"keyPath": "projects", "value": map[string]any{m.projectPath: map[string]any{"trust_level": "trusted"}}, "mergeStrategy": "upsert"}}})
	return err
}

func (m *codexMcp) write(scope string, edits []any) error {
	params := map[string]any{"edits": edits}
	if scope == "project" {
		params["filePath"] = filepath.Join(m.cwd, ".codex", "config.toml")
	}
	_, err := m.rpc.Call("config/batchWrite", params)
	return err
}

func (m *codexMcp) reload() error {
	if _, err := m.rpc.Call("config/mcpServer/reload", nil); err != nil {
		return err
	}
	m.refresh()
	return nil
}

// serversIn is the layer's mcp_servers, its names in the order the config gives them.
func serversIn(config json.RawMessage) ([]string, map[string]map[string]any) {
	var holder struct {
		Servers json.RawMessage `json:"mcp_servers"`
	}
	_ = json.Unmarshal(config, &holder)
	configs := map[string]map[string]any{}
	if json.Unmarshal(holder.Servers, &configs) != nil {
		return nil, map[string]map[string]any{}
	}
	dec := json.NewDecoder(bytes.NewReader(holder.Servers))
	var names []string
	if _, err := dec.Token(); err != nil {
		return nil, configs
	}
	for dec.More() {
		key, err := dec.Token()
		if err != nil {
			break
		}
		names = append(names, key.(string))
		var skip json.RawMessage
		if dec.Decode(&skip) != nil {
			break
		}
	}
	return names, configs
}
