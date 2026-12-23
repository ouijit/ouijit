package chats

import (
	"errors"
	"strings"

	"github.com/ouijit/ouijit/ouid-go/internal/automations"
	"github.com/ouijit/ouijit/ouid-go/internal/chats/agent"
)

type automationAgents struct{}

func init() {
	automations.Agents = automationAgents{}
	automations.DeleteChat = deleteRow
	automations.ChatRole = func(id string) string {
		if !IsLive(id) {
			return ""
		}
		return RoleOf(id)
	}
}

func (automationAgents) Start(a automations.AgentSession) error {
	var sandbox any = "none"
	if a.Sandbox != nil {
		sandbox = a.Sandbox
	}
	snap, err := Start(StartOptions{ID: a.ID, Agent: a.Agent, ProjectPath: a.ProjectPath, Cwd: a.Cwd, Sandbox: sandbox,
		Label: a.Label, Instructions: a.Instructions, Role: "automation", Background: true})
	if err != nil {
		return err
	}
	info := snap.Info
	switch {
	case ended(info):
		return errors.New(orDefault(info.Str("statusDetail"), "The agent would not start"))
	case truthy(info["agentLogin"]):
		return errors.New(a.Agent + " isn’t logged in on this machine")
	}
	if refused, ok := info["sandboxRefused"].(map[string]any); ok {
		reason, _ := refused["reason"].(string)
		return errors.New(reason)
	}
	return nil
}

func (automationAgents) Prompt(id, text string) error {
	_, err := Prompt(id, PromptInput{Text: text}, "auto")
	return err
}

func (automationAgents) Interrupt(id string) { _ = Interrupt(id) }

func (automationAgents) Stop(id string) { Stop(id) }

func (automationAgents) Ending(id string) (bool, string) {
	snap := GetSnapshot(id)
	if snap == nil {
		return false, ""
	}
	for i := len(snap.Nodes) - 1; i >= 0; i-- {
		n := snap.Nodes[i]
		switch {
		case n.Kind() == "assistant_message" && strings.TrimSpace(n.Str("text")) != "":
			return false, n.Str("text")
		case n.Kind() == "notice" && n.Str("level") == "error":
			return true, n.Str("text")
		}
	}
	return false, ""
}

func (automationAgents) Transcript(id string) string {
	snap := GetSnapshot(id)
	if snap == nil {
		return transcriptText([]agent.Node{})
	}
	return transcriptText(snap.Nodes)
}
