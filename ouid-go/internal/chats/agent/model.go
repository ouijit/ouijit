// Package agent is what the chat host drives: the agents' model, the driver
// contract, and a driver per agent. Nothing outside a driver sees an agent's
// wire format.
package agent

import (
	"encoding/json"
	"time"
)

var IDs = []string{"claude", "codex", "pi", "opencode", "acp"}

func IsID(v any) bool {
	s, ok := v.(string)
	if !ok {
		return false
	}
	for _, id := range IDs {
		if id == s {
			return true
		}
	}
	return false
}

var Labels = map[string]string{
	"claude":   "Claude Code",
	"codex":    "Codex",
	"pi":       "Pi",
	"opencode": "opencode",
	"acp":      "ACP agent",
}

// Node is a transcript node as clients see it, kept as its JSON object so
// fields a driver adds pass through untouched.
type Node map[string]any

func (n Node) ID() string            { s, _ := n["id"].(string); return s }
func (n Node) Kind() string          { s, _ := n["kind"].(string); return s }
func (n Node) Str(key string) string { s, _ := n[key].(string); return s }
func (n Node) Bool(key string) bool  { b, _ := n[key].(bool); return b }

// With is a copy of n with fields set; a field set to Unset is removed.
func (n Node) With(fields map[string]any) Node {
	out := make(Node, len(n)+len(fields))
	for k, v := range n {
		out[k] = v
	}
	for k, v := range fields {
		if _, unset := v.(unsetT); unset {
			delete(out, k)
		} else {
			out[k] = v
		}
	}
	return out
}

func (n Node) Clone() Node { return n.With(nil) }

type unsetT struct{}

func (unsetT) MarshalJSON() ([]byte, error) { return []byte("null"), nil }

// Unset in a patch or a With removes the field, as `undefined` does in a spread.
var Unset any = unsetT{}

func IsUnset(v any) bool { _, ok := v.(unsetT); return ok }

// Patch is part of a session's info; a key set to Unset clears it and is left out on the wire.
type Patch map[string]any

func (p Patch) MarshalJSON() ([]byte, error) {
	out := make(map[string]any, len(p))
	for k, v := range p {
		if !IsUnset(v) {
			out[k] = v
		}
	}
	return json.Marshal(out)
}

// Info is a session's info, as ChatSessionInfo.
type Info map[string]any

func (i Info) Str(key string) string { s, _ := i[key].(string); return s }
func (i Info) Status() string        { return i.Str("status") }

// Apply merges a patch, as `{...info, ...patch}`.
func (i Info) Apply(p Patch) Info {
	out := make(Info, len(i)+len(p))
	for k, v := range i {
		out[k] = v
	}
	for k, v := range p {
		if IsUnset(v) {
			delete(out, k)
		} else {
			out[k] = v
		}
	}
	return out
}

func Now() int64 { return time.Now().UnixMilli() }

type Attachment struct {
	Path     string `json:"path"`
	Name     string `json:"name"`
	MimeType string `json:"mimeType"`
}

type UserInput struct {
	ID          string       `json:"id"`
	Text        string       `json:"text"`
	Attachments []Attachment `json:"attachments"`
}

// Answer is a ChatAnswer: kind option, answers or cancel.
type Answer struct {
	Kind     string              `json:"kind"`
	OptionID string              `json:"optionId,omitempty"`
	Message  string              `json:"message,omitempty"`
	Answers  map[string][]string `json:"answers,omitempty"`
}

var Cancel = Answer{Kind: "cancel"}

func NoCapabilities() map[string]any {
	return map[string]any{
		"images": false, "steer": false, "queue": false, "interrupt": false, "models": false,
		"effort": false, "modes": false, "commands": false, "fork": false, "rewind": false, "compact": false,
	}
}

func StoppedNode(id string) Node {
	return Node{"id": id, "kind": "notice", "level": "info", "parentId": nil, "createdAt": Now(), "text": "Stopped"}
}

func Notice(id, level, text string) Node {
	return Node{"id": id, "kind": "notice", "parentId": nil, "createdAt": Now(), "level": level, "text": text}
}
