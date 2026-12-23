package projects

import (
	"encoding/json"
	"fmt"
	"os/exec"
	"regexp"
	"strings"

	"github.com/ouijit/ouijit/ouid-go/internal/api"
	"github.com/ouijit/ouijit/ouid-go/internal/store"
)

var chatAgentIDs = []string{"claude", "codex", "pi", "opencode", "acp"}

func oneOf(value any, ids []string) bool {
	s, ok := value.(string)
	if !ok {
		return false
	}
	for _, id := range ids {
		if s == id {
			return true
		}
	}
	return false
}

func record(v any) map[string]any {
	if m, ok := v.(map[string]any); ok {
		return m
	}
	return map[string]any{}
}

func storedJSON(key string) map[string]any {
	raw, _ := store.GlobalSetting(key)
	var v any
	if raw != "" {
		_ = json.Unmarshal([]byte(raw), &v)
	}
	return record(v)
}

func setJSON(key string, v any) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return store.SetGlobalSetting(key, string(b))
}

var chatHookTypes = []string{"start", "continue", "review", "done"}

type chatHook struct {
	Script  string `json:"script"`
	Message string `json:"message"`
	Sandbox string `json:"sandbox,omitempty"`
}

type taskOpening struct {
	Surface   string              `json:"surface"`
	Agent     *string             `json:"agent"`
	ChatHooks map[string]chatHook `json:"chatHooks"`
}

func taskOpeningKey(project string) string { return "chat:taskStart:" + project }

func loadTaskOpening(project string) taskOpening {
	stored := storedJSON(taskOpeningKey(project))
	hooks := record(stored["chatHooks"])
	_, hasSetup := stored["setup"]
	_, hasFirst := stored["firstMessage"]
	legacy := stored["chatHooks"] == nil && (hasSetup || hasFirst)
	if legacy {
		hooks["start"] = map[string]any{"script": stored["setup"], "message": stored["firstMessage"]}
	}
	opening := taskOpening{Surface: "chat", ChatHooks: map[string]chatHook{}}
	if stored["surface"] == "terminal" {
		opening.Surface = "terminal"
	}
	if oneOf(stored["agent"], chatAgentIDs) && !(legacy && stored["agent"] == "claude") {
		agent := stored["agent"].(string)
		opening.Agent = &agent
	}
	for _, t := range chatHookTypes {
		hook := record(hooks[t])
		fallback := chatHook{}
		if t == "start" {
			fallback.Message = "$OUIJIT_TASK_DESCRIPTION"
		}
		h := chatHook{Script: text(hook["script"], fallback.Script), Message: text(hook["message"], fallback.Message)}
		if t == "done" {
			h.Message = ""
		}
		if oneOf(hook["sandbox"], sandboxProviderIDs) {
			h.Sandbox = hook["sandbox"].(string)
		}
		opening.ChatHooks[t] = h
	}
	return opening
}

func text(v any, fallback string) string {
	if s, ok := v.(string); ok {
		return s
	}
	return fallback
}

func taskAgent() string {
	v, _ := store.GlobalSetting("chat:taskAgent")
	if oneOf(v, chatAgentIDs) {
		return v
	}
	return "claude"
}

func describeTaskOpening(project string) map[string]any {
	opening := loadTaskOpening(project)
	agent, effective := "default", taskAgent()
	if opening.Agent != nil {
		agent, effective = *opening.Agent, *opening.Agent
	}
	return map[string]any{"surface": opening.Surface, "agent": agent, "effectiveAgent": effective}
}

func outwardChatHook(h chatHook) chatHook {
	h.Sandbox = outwardSandbox(h.Sandbox)
	return h
}

var sandboxProviderIDs = []string{"none", "nono", "custom"}

func outwardSandbox(id string) string {
	if id == "none" {
		return "host"
	}
	return id
}

// jsString is how String(value) reads in the TypeScript server's messages.
func jsString(v any) string {
	switch x := v.(type) {
	case string:
		return x
	case nil:
		return "null"
	case bool:
		return fmt.Sprint(x)
	case float64:
		return fmt.Sprint(x)
	case []any:
		parts := make([]string, len(x))
		for i, e := range x {
			parts[i] = jsString(e)
		}
		return strings.Join(parts, ",")
	default:
		return "[object Object]"
	}
}

func projectOf(r *api.Request) (string, error) { return r.Project() }

func putTaskOpening(r *api.Request) (any, error) {
	if err := hostOnly(r); err != nil {
		return nil, err
	}
	project, err := projectOf(r)
	if err != nil {
		return nil, err
	}
	surface, hasSurface := r.Body["surface"]
	agent, hasAgent := r.Body["agent"]
	if hasSurface && surface != "terminal" && surface != "chat" {
		return nil, api.Errorf(400, "Invalid surface: %s. Must be terminal or chat", jsString(surface))
	}
	if hasAgent && agent != "default" && !oneOf(agent, chatAgentIDs) {
		return nil, api.Errorf(400, "Invalid agent: %s. Must be default or one of: %s", jsString(agent), strings.Join(chatAgentIDs, ", "))
	}
	opening := loadTaskOpening(project)
	if hasSurface {
		opening.Surface = surface.(string)
	}
	if hasAgent {
		opening.Agent = nil
		if a := agent.(string); a != "default" {
			opening.Agent = &a
		}
	}
	if err := setJSON(taskOpeningKey(project), opening); err != nil {
		return nil, err
	}
	return describeTaskOpening(project), nil
}

func chatHookType(segment string) (string, error) {
	if oneOf(segment, chatHookTypes) {
		return segment, nil
	}
	return "", api.Errorf(400, "Invalid chat hook: %s. Must be one of: %s", segment, strings.Join(chatHookTypes, ", "))
}

func getChatHooks(r *api.Request) (any, error) {
	project, err := projectOf(r)
	if err != nil {
		return nil, err
	}
	out := map[string]chatHook{}
	for t, h := range loadTaskOpening(project).ChatHooks {
		out[t] = outwardChatHook(h)
	}
	return out, nil
}

func putChatHook(r *api.Request) (any, error) {
	if err := hostOnly(r); err != nil {
		return nil, err
	}
	project, err := projectOf(r)
	if err != nil {
		return nil, err
	}
	t, err := chatHookType(r.Params["type"])
	if err != nil {
		return nil, err
	}
	sandbox := "default"
	if r.Body["sandbox"] != "default" {
		if sandbox, err = bodySandbox(r, "sandbox", "sandbox"); err != nil {
			return nil, err
		}
	}
	script, hasScript := r.Body["script"]
	message, hasMessage := r.Body["message"]
	if _, ok := script.(string); hasScript && !ok {
		return nil, api.Errorf(400, "script must be a string")
	}
	if _, ok := message.(string); hasMessage && !ok {
		return nil, api.Errorf(400, "message must be a string")
	}
	if hasMessage && t == "done" {
		return nil, api.Errorf(400, "The done hook has no message: done closes the task's chats")
	}
	if !hasScript && !hasMessage && sandbox == "" {
		return nil, api.Errorf(400, "Give a script, a message, a sandbox, or any of them")
	}
	opening := loadTaskOpening(project)
	hook := opening.ChatHooks[t]
	if hasScript {
		hook.Script = script.(string)
	}
	if hasMessage {
		hook.Message = message.(string)
	}
	switch sandbox {
	case "default":
		hook.Sandbox = ""
	case "":
	default:
		hook.Sandbox = sandbox
	}
	opening.ChatHooks[t] = hook
	if err := setJSON(taskOpeningKey(project), opening); err != nil {
		return nil, err
	}
	return outwardChatHook(hook), nil
}

func deleteChatHook(r *api.Request) (any, error) {
	if err := hostOnly(r); err != nil {
		return nil, err
	}
	project, err := projectOf(r)
	if err != nil {
		return nil, err
	}
	t, err := chatHookType(r.Params["type"])
	if err != nil {
		return nil, err
	}
	opening := loadTaskOpening(project)
	opening.ChatHooks[t] = chatHook{}
	if err := setJSON(taskOpeningKey(project), opening); err != nil {
		return nil, err
	}
	return map[string]any{"success": true}, nil
}

var worktreeModes = []string{"quick-start", "clean-checkout"}

type worktreeSettings struct {
	Mode string
	Base string
}

func worktreeKey(project string) string { return "worktree:" + project }

func loadWorktreeSettings(project string) worktreeSettings {
	stored := storedJSON(worktreeKey(project))
	s := worktreeSettings{Mode: "quick-start"}
	if oneOf(stored["mode"], worktreeModes) {
		s.Mode = stored["mode"].(string)
	}
	s.Base, _ = stored["base"].(string)
	return s
}

func (s worktreeSettings) describe() map[string]any {
	var base any
	if s.Base != "" {
		base = s.Base
	}
	return map[string]any{"mode": s.Mode, "branchFrom": base}
}

func (s worktreeSettings) store(project string) error {
	v := map[string]any{"mode": s.Mode}
	if s.Base != "" {
		v["base"] = s.Base
	}
	return setJSON(worktreeKey(project), v)
}

var branchRef = regexp.MustCompile(`^refs/(?:remotes/[^/]+|heads)/(.+)$`)

func isBranch(project, ref string) bool {
	out, err := exec.Command("git", "-C", project, "rev-parse", "--verify", "--quiet", "--symbolic-full-name", ref).Output()
	return err == nil && branchRef.MatchString(strings.TrimSpace(string(out)))
}

func putWorktreeSettings(r *api.Request) (any, error) {
	if err := hostOnly(r); err != nil {
		return nil, err
	}
	project, err := projectOf(r)
	if err != nil {
		return nil, err
	}
	mode, hasMode := r.Body["mode"]
	branchFrom, hasBranch := r.Body["branchFrom"]
	if hasMode && !oneOf(mode, worktreeModes) {
		return nil, api.Errorf(400, "Invalid mode: %s. Must be one of: %s", jsString(mode), strings.Join(worktreeModes, ", "))
	}
	base, isString := branchFrom.(string)
	if hasBranch && branchFrom != nil && !isString {
		return nil, api.Errorf(400, "branchFrom must be a string or null")
	}
	if base != "" && !isBranch(project, base) {
		return nil, api.Errorf(400, "%s isn't a branch in this repository", base)
	}
	next := loadWorktreeSettings(project)
	if hasMode {
		next.Mode = mode.(string)
	}
	if hasBranch {
		next.Base = base
	}
	if err := next.store(project); err != nil {
		return nil, err
	}
	return next.describe(), nil
}

func init() {
	api.Handle("GET", "task-opening", func(r *api.Request) (any, error) {
		project, err := projectOf(r)
		if err != nil {
			return nil, err
		}
		return describeTaskOpening(project), nil
	})
	api.Handle("PUT", "task-opening", putTaskOpening, api.Mutating())
	api.Handle("GET", "chat-hooks", getChatHooks)
	api.Handle("PUT", "chat-hooks/:type", putChatHook, api.Mutating())
	api.Handle("DELETE", "chat-hooks/:type", deleteChatHook, api.Mutating())
	api.Handle("GET", "worktree-settings", func(r *api.Request) (any, error) {
		project, err := projectOf(r)
		if err != nil {
			return nil, err
		}
		return loadWorktreeSettings(project).describe(), nil
	})
	api.Handle("PUT", "worktree-settings", putWorktreeSettings, api.Mutating())
}
