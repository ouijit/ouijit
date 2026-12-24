// Package wire is ouid's socket protocol: one JSON message per line, both ways.
//
//	client: {"id":1,"call":"<channel>","args":[...],"rid":"<uuid>"} → server: {"id":1,"ok":<value>} | {"id":1,"error":"..."}
//	client: {"send":"<channel>","args":[...]}
//	server: {"push":"<channel>","args":[...]}
//	server, first: {"hello":Hello}
//
// Bytes travel as {"$bytes":"<base64>"}, and undefined in an argument list as
// {"$undefined":1}, since handlers tell an omitted argument from null.
package wire

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
)

// Generation is what the messages mean: an ouid talks only to one of the same generation.
const Generation = 1

type Hello struct {
	Generation int      `json:"generation"`
	ID         string   `json:"id"`
	Version    string   `json:"version"`
	Pid        int      `json:"pid"`
	Host       string   `json:"host"`
	Invoke     []string `json:"invoke"`
	Send       []string `json:"send"`
	Draining   bool     `json:"draining"`
}

// Incoming is a message a client sends.
type Incoming struct {
	ID   *int64            `json:"id,omitempty"`
	Call string            `json:"call,omitempty"`
	Send string            `json:"send,omitempty"`
	Rid  string            `json:"rid,omitempty"`
	Args []json.RawMessage `json:"args"`
}

// Bytes marshals as {"$bytes":"<base64>"}.
type Bytes []byte

func (b Bytes) MarshalJSON() ([]byte, error) {
	return json.Marshal(map[string]string{"$bytes": base64.StdEncoding.EncodeToString(b)})
}

// Undefined marshals as {"$undefined":1}; only meaningful inside an argument list.
type Undefined struct{}

func (Undefined) MarshalJSON() ([]byte, error) { return []byte(`{"$undefined":1}`), nil }

func Line(v any) []byte {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		return []byte(`{"error":"unencodable"}` + "\n")
	}
	return buf.Bytes()
}

func Reply(id int64, ok any) []byte {
	if ok == nil {
		ok = json.RawMessage("null")
	}
	return Line(struct {
		ID int64 `json:"id"`
		OK any   `json:"ok"`
	}{id, ok})
}

func ReplyError(id int64, message string) []byte {
	return Line(struct {
		ID    int64  `json:"id"`
		Error string `json:"error"`
	}{id, message})
}

func Push(channel string, args []any) []byte {
	if args == nil {
		args = []any{}
	}
	return Line(struct {
		Push string `json:"push"`
		Args []any  `json:"args"`
	}{channel, args})
}

// IsUndefined reports whether an argument was sent as {"$undefined":1}, or not at all.
func IsUndefined(raw json.RawMessage) bool {
	if len(raw) == 0 {
		return true
	}
	trimmed := bytes.TrimSpace(raw)
	return bytes.Equal(trimmed, []byte(`{"$undefined":1}`))
}

// DecodeBytes reads a {"$bytes":...} argument; ok is false for anything else.
func DecodeBytes(raw json.RawMessage) ([]byte, bool) {
	var tagged struct {
		Bytes *string `json:"$bytes"`
	}
	if json.Unmarshal(raw, &tagged) != nil || tagged.Bytes == nil {
		return nil, false
	}
	out, err := base64.StdEncoding.DecodeString(*tagged.Bytes)
	return out, err == nil
}
