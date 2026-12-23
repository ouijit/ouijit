package chats

import (
	"fmt"
	"strings"

	"github.com/ouijit/ouijit/ouid-go/internal/chats/agent"
	"github.com/ouijit/ouijit/ouid-go/internal/cliapi"
	"github.com/ouijit/ouijit/ouid-go/internal/logx"
)

// Tell brings one conversation news it should act on, as an "Ouijit:" message
// that starts its turn. Follows replaces it with a mailbox that holds news
// until the conversation is free.
var Tell = func(id, text string, note map[string]any) {
	if _, err := Prompt(id, PromptInput{Text: "Ouijit: " + text, Wake: true, Notes: []any{note}}, "auto"); err != nil {
		logx.Scope("chat:tell").Warn("not delivered", "id", id, "error", err.Error())
	}
}

func init() {
	cliapi.TellAsker = tellAsker
	Subscribe(func(id string, e Sequenced) {
		patch, _ := e.Event["patch"].(agent.Patch)
		if e.Event["type"] == "session" && patch["status"] == "exited" && RoleOf(id) != "home" {
			cliapi.DropDecisionsFrom(id)
		}
	})
}

func tellAsker(from string, ask cliapi.AskRun, answer cliapi.Answer, quiet bool) {
	if ask.Wait || quiet || (!IsLive(from) && RoleOf(from) != "home") {
		return
	}
	status, _ := answer["status"].(string)
	exitCode := answer["exitCode"]
	stopped, _ := answer["stopped"].(bool)
	_, private := answer["private"]
	phase := status
	if status == "exited" {
		phase = endedPhase(exitCode, stopped)
	}
	note := map[string]any{"kind": "decision", "text": askLineText(phase, ask), "command": ask.Command, "askId": answer["id"]}
	Tell(from, describeOutcome(ask.Command, status, exitCode, stopped, private, answer["output"]), note)
}

func describeOutcome(command, status string, exitCode any, stopped, private bool, output any) string {
	switch status {
	case "opened":
		return fmt.Sprintf("the user opened `%s` beside you.", command)
	case "exited":
	default:
		return fmt.Sprintf("the user declined to run `%s`.", command)
	}
	verb, privately := "ran", ""
	if stopped {
		verb = "stopped"
	}
	if private {
		privately = " privately"
	}
	ran := fmt.Sprintf("the user %s `%s`%s; it exited with %s.", verb, command, privately, jsNumber(exitCode))
	if private {
		return ran
	}
	return fmt.Sprintf("%s\n\n%v", ran, orEmpty(output))
}

func jsNumber(v any) string {
	switch n := v.(type) {
	case nil:
		return "null"
	case float64:
		return fmt.Sprint(int64(n))
	}
	return fmt.Sprint(v)
}

func orEmpty(v any) any {
	if v == nil {
		return "undefined"
	}
	return v
}

func endedPhase(exitCode any, stopped bool) string {
	code, ok := exitCode.(float64)
	if i, isInt := exitCode.(int); isInt {
		code, ok = float64(i), true
	}
	switch {
	case stopped || !ok || code == 129 || code == 130 || code == 137 || code == 143:
		return "stopped"
	case code == 0:
		return "ran"
	}
	return "failed"
}

func askLineText(phase string, ask cliapi.AskRun) string {
	name := ask.Command
	if ask.ScriptName != "" {
		name = ask.ScriptName
	}
	if ask.URL != "" {
		name = ask.URL
	}
	name, _, _ = strings.Cut(strings.TrimSpace(name), "\n")
	switch phase {
	case "pending", "unanswered":
		if ask.URL != "" {
			return "Asked to open " + name
		}
		if ask.Shell {
			return "Asked to open a shell"
		}
		return "Asked to run " + name
	case "declined":
		return "Declined " + name
	case "opened":
		if ask.Shell {
			return "Opened a shell"
		}
		return "Opened " + name
	case "running":
		return "Running " + name
	case "in-tab":
		return "Running " + name + " in a tab"
	case "ran":
		return "Ran " + name
	case "failed":
		return name + " failed"
	}
	return "Stopped " + name
}
