package chats

import (
	"fmt"
	"strings"

	"github.com/ouijit/ouijit/ouid-go/internal/api"
	"github.com/ouijit/ouijit/ouid-go/internal/chats/agent"
)

const continuationBudget = 40_000

// continuationPrompt is a new chat's first message, carrying on chat from's
// conversation on the same task. From Ouijit's transcript rather than the
// agent's own fork, since the new chat may run a different agent.
func continuationPrompt(from, projectPath string, taskNumber int64, name, prompt string) (string, error) {
	source := GetSnapshot(from)
	if source == nil {
		return "", api.Errorf(404, "Chat %s not found", from)
	}
	if t := infoTaskID(source.Info); source.Info.Str("projectPath") != projectPath || t == nil || *t != taskNumber {
		return "", api.Errorf(400, "Chat %s is not on task %d", from, taskNumber)
	}
	text, trimmed := recentTranscript(source.Nodes)
	parts := []string{
		fmt.Sprintf("You are taking over from another agent (%s) that has been working on task %d, \"%s\", in this same worktree. Its changes are already here, and it may still be running, so check the current state before you act on anything it said.", source.Info.Str("agent"), taskNumber, name),
		`Its conversation so far follows. Lines starting with "> " are messages to it, and a line like "[completed] Run npm test" is a tool step and how it ended.`,
	}
	if trimmed {
		parts = append(parts, "Earlier parts of the conversation were left out; this is the most recent part.")
	}
	if prompt == "" {
		prompt = "Carry on from where it left off."
	}
	parts = append(parts, "<conversation>\n"+text+"\n</conversation>", prompt)
	return strings.Join(parts, "\n\n"), nil
}

func recentTranscript(nodes []agent.Node) (string, bool) {
	var blocks []string
	for _, n := range nodes {
		if b := transcriptText([]agent.Node{n}); b != "" {
			blocks = append(blocks, b)
		}
	}
	var kept []string
	length := 0
	for i := len(blocks) - 1; i >= 0; i-- {
		length += len(blocks[i]) + 2
		if length > continuationBudget {
			break
		}
		kept = append([]string{blocks[i]}, kept...)
	}
	if len(kept) == 0 && len(blocks) > 0 {
		last := blocks[len(blocks)-1]
		kept = []string{last[max(0, len(last)-continuationBudget):]}
	}
	text := strings.Join(kept, "\n\n")
	return text, len(text) < len(strings.Join(blocks, "\n\n"))
}
