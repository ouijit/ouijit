package chats

import (
	"regexp"
	"strings"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/chats/agent"
)

const (
	titleTimeout = 30 * time.Second
	maxTitle     = 60
)

func titlePrompt(message string) string {
	if r := []rune(message); len(r) > 2000 {
		message = string(r[:2000])
	}
	return strings.Join([]string{
		"Write a title of two to five words for a conversation that opens with the message below. Reply with the title alone.",
		"",
		"<message>",
		message,
		"</message>",
	}, "\n")
}

var (
	titleColors  = regexp.MustCompile(`\x1b\[[0-9;]*m`)
	titleLabel   = regexp.MustCompile(`(?i)^title:\s*`)
	titleMarkup  = regexp.MustCompile("[*_`#]")
	titleQuotes  = regexp.MustCompile(`^["'“‘]+|["'”’]+$`)
	titleClosing = regexp.MustCompile(`[.!]+$`)
)

// cleanTitle is the last line an agent printed, as a title: no quotes, markup or closing full stop. "" for nothing usable.
func cleanTitle(output string) string {
	line := ""
	for _, l := range strings.Split(titleColors.ReplaceAllString(output, ""), "\n") {
		if t := strings.TrimSpace(l); t != "" {
			line = t
		}
	}
	title := titleLabel.ReplaceAllString(line, "")
	title = titleMarkup.ReplaceAllString(title, "")
	title = titleQuotes.ReplaceAllString(title, "")
	title = strings.TrimSpace(titleClosing.ReplaceAllString(title, ""))
	if title == "" || len([]rune(title)) > maxTitle {
		return ""
	}
	return title
}

// suggestTitle is a short title for a conversation that opens with message,
// from a one-shot of its agent in the session's sandbox; "" where the agent
// has no one-shot, or it fails.
func suggestTitle(id, message string) string {
	host.mu.Lock()
	s := host.sessions[id]
	agentID := ""
	if s != nil {
		agentID = s.info.Str("agent")
	}
	host.mu.Unlock()
	oneShotter, ok := agent.Get(agentID).(agent.OneShotter)
	if s == nil || !ok || replaying() {
		return ""
	}
	spawn := oneShotter.OneShot(titlePrompt(message))
	if spawn == nil {
		return ""
	}
	// Without the session's token: a one-shot has no business with the API.
	proc, err := host.spawn(s, "", *spawn)
	if err != nil {
		return ""
	}
	// Claude reads a piped stdin as more of the prompt, and waits for it to close.
	_ = proc.Stdin.Close()
	timer := time.AfterFunc(titleTimeout, func() { proc.Terminate(3 * time.Second) })
	defer timer.Stop()
	var lines []string
	agent.Lines(proc.Stdout, func(line string) { lines = append(lines, line) })
	if proc.ExitCode() != 0 {
		return ""
	}
	return cleanTitle(strings.Join(lines, "\n"))
}
