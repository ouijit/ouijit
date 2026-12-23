package machines

import (
	"bytes"
	"encoding/json"
	"strings"
)

const scheme = "ssh://"

func remotePath(host, local string) string { return scheme + host + local }

// written are keys holding what a person wrote, which may quote another machine's path without being about it.
var written = map[string]bool{"text": true, "body": true, "prompt": true, "name": true, "description": true,
	"title": true, "note": true, "message": true, "query": true}

func decode(raw json.RawMessage) (any, bool) {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	var v any
	if dec.Decode(&v) != nil {
		return nil, false
	}
	return v, true
}

func encode(v any) json.RawMessage {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if enc.Encode(v) != nil {
		return json.RawMessage("null")
	}
	return bytes.TrimRight(buf.Bytes(), "\n")
}

func isBytes(m map[string]any) bool {
	_, ok := m["$bytes"]
	return ok && len(m) == 1
}

// mapStrings applies fn to every path in a value, keys included: a path may
// hold spaces, but text over several lines is never one.
func mapStrings(v any, fn func(string) string) any {
	switch t := v.(type) {
	case string:
		if strings.Contains(t, "\n") {
			return t
		}
		return fn(t)
	case []any:
		out := make([]any, len(t))
		for i, item := range t {
			out[i] = mapStrings(item, fn)
		}
		return out
	case map[string]any:
		if isBytes(t) {
			return t
		}
		out := make(map[string]any, len(t))
		for k, item := range t {
			out[mapStrings(k, fn).(string)] = mapStrings(item, fn)
		}
		return out
	}
	return v
}

func mapRaw(raw json.RawMessage, fn func(string) string) json.RawMessage {
	v, ok := decode(raw)
	if !ok {
		return raw
	}
	return encode(mapStrings(v, fn))
}

func anyString(v any, test func(string) bool) bool {
	switch t := v.(type) {
	case string:
		return test(t)
	case []any:
		for _, item := range t {
			if anyString(item, test) {
				return true
			}
		}
	case map[string]any:
		if isBytes(t) {
			return false
		}
		for k, item := range t {
			if !written[k] && anyString(item, test) {
				return true
			}
		}
	}
	return false
}

// toLocal is what a machine sends, its paths named as this one names them.
func toLocal(host string, roots []string, raw json.RawMessage) json.RawMessage {
	return mapRaw(raw, func(text string) string {
		for _, root := range roots {
			if text == root || strings.HasPrefix(text, root+"/") {
				return remotePath(host, text)
			}
		}
		return text
	})
}

// toRemote is what goes to a machine, its ssh:// paths made plain, in keys too.
func toRemote(host string, raw json.RawMessage) json.RawMessage {
	prefix := scheme + host + "/"
	if !bytes.Contains(raw, []byte(prefix)) {
		return raw
	}
	return mapRaw(raw, func(text string) string { return strings.ReplaceAll(text, prefix, "/") })
}

func toRemoteArgs(host string, args []json.RawMessage) []json.RawMessage {
	out := make([]json.RawMessage, len(args))
	for i, a := range args {
		out[i] = toRemote(host, a)
	}
	return out
}

func toLocalArgs(host string, roots []string, args []json.RawMessage) []json.RawMessage {
	out := make([]json.RawMessage, len(args))
	for i, a := range args {
		out[i] = toLocal(host, roots, a)
	}
	return out
}
