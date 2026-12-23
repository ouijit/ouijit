package cliapi

import (
	"net/url"
	"strings"

	"github.com/ouijit/ouijit/ouid-go/internal/api"
	"github.com/ouijit/ouijit/ouid-go/internal/sessions"
	"github.com/ouijit/ouijit/ouid-go/internal/window"
)

func init() {
	api.Handle("GET", "tags", func(*api.Request) (any, error) {
		result, err := tagOp(map[string]any{"action": "list"})
		if err != nil {
			return nil, err
		}
		if listing, ok := result["listing"]; ok && listing != nil {
			return listing, nil
		}
		return []any{}, nil
	})
	api.Handle("GET", "terminals/:ptyId/tags", func(r *api.Request) (any, error) {
		return terminalTags(map[string]any{"action": "get", "ptyId": r.Params["ptyId"]})
	}, api.Sandboxed(api.OwnTerminal))
	api.Handle("POST", "terminals/:ptyId/tags", func(r *api.Request) (any, error) {
		tag, _ := r.Body["tag"].(string)
		if tag = strings.TrimSpace(tag); tag == "" {
			return nil, api.Errorf(400, "Missing tag in body")
		}
		return terminalTags(map[string]any{"action": "add", "ptyId": r.Params["ptyId"], "tag": tag})
	}, api.Mutating(), api.Sandboxed(api.OwnTerminal))
	api.Handle("DELETE", "terminals/:ptyId/tags/:tag", func(r *api.Request) (any, error) {
		return terminalTags(map[string]any{"action": "remove", "ptyId": r.Params["ptyId"], "tag": unescape(r.Params["tag"])})
	}, api.Mutating(), api.Sandboxed(api.OwnTerminal))
	api.Handle("DELETE", "terminals/:ptyId/tags", func(r *api.Request) (any, error) {
		return terminalTags(map[string]any{"action": "clear", "ptyId": r.Params["ptyId"]})
	}, api.Mutating(), api.Sandboxed(api.OwnTerminal))
}

func tagOp(op map[string]any) (window.Response, error) {
	if id, _ := op["ptyId"].(string); id != "" && !sessions.IsLive(id) {
		return nil, api.Errorf(404, "PTY %s not found or inactive", id)
	}
	result := window.Tag(op)
	if !result.OK() {
		msg := result.Error()
		if msg == "" {
			msg = "Tag operation failed"
		}
		return nil, api.Errorf(404, "%s", msg)
	}
	return result, nil
}

func terminalTags(op map[string]any) (any, error) {
	result, err := tagOp(op)
	if err != nil {
		return nil, err
	}
	tags := result["tags"]
	if tags == nil {
		tags = []any{}
	}
	return map[string]any{"sessionId": op["ptyId"], "tags": tags}, nil
}

func unescape(segment string) string {
	if s, err := url.PathUnescape(segment); err == nil {
		return s
	}
	return segment
}
