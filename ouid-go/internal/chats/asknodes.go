package chats

import (
	"strings"

	"github.com/ouijit/ouijit/ouid-go/internal/chats/agent"
	"github.com/ouijit/ouijit/ouid-go/internal/cliapi"
)

func init() {
	cliapi.OnAskChange = func(change cliapi.AskChange) {
		if RoleOf(change.Decision.From) == "" {
			return
		}
		PutNode(change.Decision.From, askNode(change))
	}
}

func askName(ask cliapi.AskRun) string {
	name := ask.Command
	if ask.ScriptName != "" {
		name = ask.ScriptName
	}
	if ask.URL != "" {
		name = ask.URL
	}
	name, _, _ = strings.Cut(strings.TrimSpace(name), "\n")
	return name
}

func askNode(c cliapi.AskChange) agent.Node {
	d := c.Decision
	n := agent.Node{"id": "ask-" + d.ID, "kind": "ask", "parentId": nil, "createdAt": d.At, "askId": d.ID,
		"command": d.Ask.Command, "name": askName(d.Ask), "state": c.State}
	if d.Message != "" {
		n["message"] = d.Message
	}
	if d.Ask.Shell {
		n["shell"] = true
	}
	if d.Ask.URL != "" {
		n["url"] = d.Ask.URL
	}
	if c.Privately {
		n["private"] = true
	}
	if c.State == "exited" {
		if c.ExitCode != nil {
			n["exitCode"] = *c.ExitCode
		} else {
			n["exitCode"] = nil
		}
	}
	if c.Stopped {
		n["stopped"] = true
	}
	if c.StartedAt != 0 {
		n["startedAt"] = c.StartedAt
	}
	if c.EndedAt != 0 {
		n["endedAt"] = c.EndedAt
	}
	if c.Output != "" {
		n["output"] = c.Output
	}
	return n
}
