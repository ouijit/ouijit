package chats

import (
	"bytes"
	"regexp"
	"strings"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/chats/agent"
)

const (
	titleTimeout = 30 * time.Second
	maxTitle     = 60
)

var (
	titleEscapes = regexp.MustCompile(`\x1b\[[0-9;]*m`)
	titlePrefix  = regexp.MustCompile(`(?i)^(title:\s*)`)
	titleMarkup  = regexp.MustCompile("[*_`#]")
	titleQuotes  = regexp.MustCompile(`^["'“‘]+|["'”’]+$`)
	titleStop    = regexp.MustCompile(`[.!]+$`)
)

func titlePrompt(message string) string {
	if runes := []rune(message); len(runes) > 2000 {
		message = string(runes[:2000])
	}
	return strings.Join([]string{
		"Write a title of two to five words for a conversation that opens with the message below. Reply with the title alone.",
		"",
		"<message>",
		message,
		"</message>",
	}, "\n")
}

// cleanTitle is the last line an agent printed, as a title: no quotes, markup or closing full stop; "" for nothing usable.
func cleanTitle(output string) string {
	line := ""
	for _, l := range strings.Split(titleEscapes.ReplaceAllString(output, ""), "\n") {
		if l = strings.TrimSpace(l); l != "" {
			line = l
		}
	}
	title := titlePrefix.ReplaceAllString(line, "")
	title = titleMarkup.ReplaceAllString(title, "")
	title = titleQuotes.ReplaceAllString(title, "")
	title = strings.TrimSpace(titleStop.ReplaceAllString(title, ""))
	if len([]rune(title)) > maxTitle {
		return ""
	}
	return title
}

// suggestTitle is a short title from a one-shot of the session's agent, in its
// own sandbox and without its Ouijit token; "" where the agent has none, or it fails.
func suggestTitle(id, message string) string {
	host.mu.Lock()
	s := host.sessions[id]
	var agentID string
	if s != nil {
		agentID = s.info.Str("agent")
	}
	host.mu.Unlock()
	one, ok := agent.Get(agentID).(agent.OneShotter)
	if s == nil || !ok || replaying() {
		return ""
	}
	spawn := one.OneShot(titlePrompt(message))
	if spawn == nil {
		return ""
	}
	proc, err := host.spawn(s, "", *spawn)
	if err != nil {
		return ""
	}
	_ = proc.Stdin.Close()
	var out bytes.Buffer
	read := make(chan struct{})
	go func() {
		_, _ = out.ReadFrom(proc.Stdout)
		close(read)
	}()
	timer := time.AfterFunc(titleTimeout, func() { proc.Terminate(3 * time.Second) })
	code := proc.ExitCode()
	timer.Stop()
	select {
	case <-read:
	case <-time.After(500 * time.Millisecond):
		return ""
	}
	if code != 0 {
		return ""
	}
	return cleanTitle(out.String())
}
