package chats

import (
	"encoding/json"
	"fmt"
	"strings"

	"github.com/ouijit/ouijit/ouid-go/internal/api"
	"github.com/ouijit/ouijit/ouid-go/internal/chats/agent"
	"github.com/ouijit/ouijit/ouid-go/internal/cliapi/sandbox"
	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
	"github.com/ouijit/ouijit/ouid-go/internal/store"
)

func init() {
	api.Handle("GET", "chat-settings", func(*api.Request) (any, error) { return describeChatSettings(), nil })
	api.Handle("PUT", "chat-settings", putChatSettings, api.Mutating())
}

func describeChatSettings() map[string]any {
	s := LoadHomeChatSettings()
	var launcher any
	if l := sandbox.Launcher(HomeChatDir()); l != "" {
		launcher = l
	}
	sb := s.Sandbox
	if sb == "none" {
		sb = "host"
	}
	return map[string]any{"enabled": chatSetting("chat:enabled") == "1", "agent": s.Agent, "sandbox": sb,
		"instructions": s.Instructions, "wake": s.Wake, "launcher": launcher, "taskAgent": taskAgent(),
		"pinned": pinnedHomeChatIDs()}
}

func taskAgent() string {
	if a := chatSetting("chat:taskAgent"); agent.IsID(a) {
		return a
	}
	return "claude"
}

func putChatSettings(r *api.Request) (any, error) {
	b := r.Body
	enabled, hasEnabled := b["enabled"]
	agentID, hasAgent := b["agent"]
	task, hasTask := b["taskAgent"]
	instructions, hasInstructions := b["instructions"]
	launcher, hasLauncher := b["launcher"]
	sandboxWord, hasSandbox := b["sandbox"]
	var placement string
	if hasSandbox {
		var err error
		if placement, err = parseSandbox(sandboxWord); err != nil {
			return nil, err
		}
	}
	if (hasSandbox || hasLauncher) && r.Caller.Sandboxed {
		return nil, api.Errorf(403, "Forbidden")
	}
	if _, ok := launcher.(string); hasLauncher && !ok {
		return nil, api.Errorf(400, "launcher must be a string")
	}
	if _, ok := enabled.(bool); hasEnabled && !ok {
		return nil, api.Errorf(400, "enabled must be a boolean")
	}
	ids := strings.Join(agent.IDs, ", ")
	if hasAgent && !agent.IsID(agentID) {
		return nil, api.Errorf(400, "Invalid agent: %s. Must be one of: %s", jsText(agentID), ids)
	}
	if hasTask && !agent.IsID(task) {
		return nil, api.Errorf(400, "Invalid taskAgent: %s. Must be one of: %s", jsText(task), ids)
	}
	if _, ok := instructions.(string); hasInstructions && !ok {
		return nil, api.Errorf(400, "instructions must be a string")
	}
	wakes, err := parseWakes(b["wake"])
	if err != nil {
		return nil, err
	}
	pinned, err := parsePinned(b["pinned"])
	if err != nil {
		return nil, err
	}

	before := LoadHomeChatSettings()
	launcherBefore := sandbox.Launcher(HomeChatDir())
	if hasLauncher {
		if err := sandbox.SetLauncher(HomeChatDir(), launcher.(string)); err != nil {
			return nil, api.Errorf(400, "%s", err.Error())
		}
	}
	launcherChanged := hasLauncher && strings.TrimSpace(launcher.(string)) != launcherBefore
	next := before
	if hasAgent {
		next.Agent = agentID.(string)
		_ = store.SetGlobalSetting("homeChat:agent", next.Agent)
	}
	if hasSandbox {
		next.Sandbox = placement
		_ = store.SetGlobalSetting("homeChat:sandbox", next.Sandbox)
	}
	if hasInstructions {
		next.Instructions = strings.TrimSpace(instructions.(string))
		_ = store.SetGlobalSetting("homeChat:userInstructions", next.Instructions)
	}
	if wakes != nil {
		merged := map[string]bool{}
		for k, v := range before.Wake {
			merged[k] = v
		}
		for k, v := range wakes {
			merged[k] = v
		}
		raw, _ := json.Marshal(merged)
		_ = store.SetGlobalSetting("homeChat:wake", string(raw))
	}
	if hasEnabled {
		on := ""
		if enabled.(bool) {
			on = "1"
		}
		_ = store.SetGlobalSetting("chat:enabled", on)
	}
	if hasTask {
		_ = store.SetGlobalSetting("chat:taskAgent", task.(string))
	}
	if pinned != nil {
		SetPinnedHomeChats(pinned)
	}
	if enabled != false && (next.Agent != before.Agent || next.Sandbox != before.Sandbox ||
		next.Instructions != before.Instructions || (launcherChanged && next.Sandbox == "custom")) {
		if _, err := ReconfigureHomeChats(); err != nil {
			return nil, err
		}
	}
	ipc.Push("cli:chat-settings-changed")
	return describeChatSettings(), nil
}

func parseSandbox(v any) (string, error) {
	s, _ := v.(string)
	if s == "host" {
		return "none", nil
	}
	if sandbox.IsProvider(s) {
		return s, nil
	}
	return "", api.Errorf(400, "Invalid sandbox: %s. Must be one of: host, nono, custom", jsText(v))
}

func parseWakes(v any) (map[string]bool, error) {
	if v == nil {
		return nil, nil
	}
	bad := api.Errorf(400, "wake must map events (%s) to true or false", strings.Join(wakeEvents, ", "))
	m, ok := v.(map[string]any)
	if !ok {
		return nil, bad
	}
	out := map[string]bool{}
	for k, on := range m {
		b, isBool := on.(bool)
		if !isBool || !contains(wakeEvents, k) {
			return nil, bad
		}
		out[k] = b
	}
	return out, nil
}

func parsePinned(v any) ([]string, error) {
	if v == nil {
		return nil, nil
	}
	list, ok := v.([]any)
	ids := []string{}
	for _, item := range list {
		id, isString := item.(string)
		if !isString {
			ok = false
			break
		}
		ids = append(ids, id)
	}
	if !ok {
		return nil, api.Errorf(400, "pinned must be an array of chat ids")
	}
	for _, id := range ids {
		if !IsPinnable(id) {
			return nil, api.Errorf(400, "Not a chat that can be pinned: %s", id)
		}
	}
	return ids, nil
}

func jsText(v any) string {
	if v == nil {
		return "null"
	}
	return fmt.Sprint(v)
}
