package follows

import (
	"encoding/json"
	"fmt"
	"path/filepath"
	"regexp"
	"strings"
	"sync"

	"github.com/ouijit/ouijit/ouid-go/internal/board"
	"github.com/ouijit/ouijit/ouid-go/internal/chats"
	"github.com/ouijit/ouijit/ouid-go/internal/chats/agent"
	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
	"github.com/ouijit/ouijit/ouid-go/internal/machines"
)

var columns = map[string]string{"todo": "To do", "in_progress": "In progress", "in_review": "In review", "done": "Done"}

func column(status string) string {
	if c, ok := columns[status]; ok {
		return c
	}
	return status
}

// news is what is told about a subject, kept for a machine that connects
// after it happened, as one does to an ouid that has just started.
type news struct {
	Kind    *string        `json:"kind"`
	Text    string         `json:"text"`
	Note    map[string]any `json:"note"`
	Subject string         `json:"subject"`
	Seq     int            `json:"seq"`
}

const maxKeptNews = 100

var kept = struct {
	sync.Mutex
	news []news
	seq  int
}{news: []news{}}

func newsSince(seq int) []news {
	kept.Lock()
	defer kept.Unlock()
	out := []news{}
	for _, n := range kept.news {
		if n.Seq > seq {
			out = append(out, n)
		}
	}
	return out
}

// wakeFollower tells the chat following subject what happened, here or on
// any machine this one is connected to, when the wake settings ask for that kind.
func wakeFollower(kind, text string, note map[string]any, subject string, c *check) {
	if subject != "" {
		kept.Lock()
		kept.seq++
		n := news{Text: text, Note: note, Subject: subject, Seq: kept.seq}
		if kind != "" {
			n.Kind = &kind
		}
		kept.news = append(kept.news, n)
		if len(kept.news) > maxKeptNews {
			kept.news = kept.news[1:]
		}
		kept.Unlock()
		ipc.Push("chat:news", n)
	}
	tellFollower(kind, text, note, subject, false, c)
}

// tellFollower tells the chat here that follows subject; release ends the following once told.
func tellFollower(kind, text string, note map[string]any, subject string, release bool, c *check) {
	if subject == "" {
		return
	}
	to := chats.Follower(subject)
	if to == "" {
		return
	}
	if release {
		unfollow(subject)
	}
	if kind != "" && !chats.LoadHomeChatSettings().Wake[kind] {
		return
	}
	withSubject := map[string]any{}
	for k, v := range note {
		withSubject[k] = v
	}
	withSubject["subject"] = subject
	post(to, text, withSubject, c)
}

var quiet = struct {
	sync.Mutex
	moves map[string]bool
}{moves: map[string]bool{}}

// quietMove: a move a decision of Chat's makes is told as that decision's
// outcome, so the column change it causes is not told again.
func quietMove(projectPath string, n int) func() {
	key := taskKey(projectPath, n)
	quiet.Lock()
	quiet.moves[key] = true
	quiet.Unlock()
	return func() {
		quiet.Lock()
		delete(quiet.moves, key)
		quiet.Unlock()
	}
}

func moved(c board.StatusChange) {
	subject := taskKey(c.ProjectPath, c.TaskNumber)
	quiet.Lock()
	hushed := quiet.moves[subject]
	quiet.Unlock()
	if hushed {
		if c.To == "done" {
			unfollow(subject)
		}
		return
	}
	if chats.Follower(subject) == "" {
		return
	}
	to := column(c.To)
	go func() {
		tellFollower("taskMoved", fmt.Sprintf("%s moved from %s to %s.", describeTask(c.ProjectPath, c.TaskNumber), column(c.From), to),
			eventNote(taskName(c.ProjectPath, c.TaskNumber), "moved to "+to, ""), subject, c.To == "done", nil)
	}()
}

var statuses = struct {
	sync.Mutex
	last map[string]string
}{last: map[string]string{}}

func heard(id string, e chats.Sequenced) {
	switch e.Event["type"] {
	case "session":
		patch, _ := e.Event["patch"].(agent.Patch)
		st, _ := patch["status"].(string)
		if st == "" {
			return
		}
		if st == "idle" {
			go deliver(id)
		}
		statuses.Lock()
		before := statuses.last[id]
		statuses.last[id] = st
		if ended(st) {
			delete(statuses.last, id)
		}
		statuses.Unlock()
		if busy(before) && st == "idle" && chats.RoleOf(id) != "automation" {
			go func() {
				info := localChat(id)
				if info == nil {
					return
				}
				wakeFollower("turnEnded", describeSession(info)+" finished its turn.", eventNote(sessionName(info), "finished its turn", ""),
					sessionSubject(id), &check{Idle: id})
			}()
		}
	case "node":
		n, _ := e.Event["node"].(agent.Node)
		if n.Kind() != "request" {
			return
		}
		if n.Str("status") != "pending" {
			reviseRequest(id, n)
			return
		}
		go func() {
			info := localChat(id)
			if info == nil {
				return
			}
			wakeFollower("asked", fmt.Sprintf("%s is waiting on an approval: %s (request %s).", describeSession(info), n.Str("title"), n.ID()),
				requestNote(id, info, sessionName(info), n), sessionSubject(id), &check{Request: &requestCheck{Session: id, ID: n.ID()}})
		}()
	}
}

// tellUnreadSenders: whoever messaged a chat that ended before reading it
// would otherwise take the message as being worked on.
func tellUnreadSenders(id string, raw agent.Info, unread []chats.Unsent) {
	if len(unread) == 0 {
		return
	}
	info := infoOf(raw)
	who, name := describeSession(info), sessionName(info)
	var senders []string
	quoted := map[string][]string{}
	for _, m := range unread {
		if _, seen := quoted[m.From]; !seen {
			senders = append(senders, m.From)
		}
		quoted[m.From] = append(quoted[m.From], `"`+m.Text+`"`)
	}
	subject := id
	if info.TaskID != nil {
		subject = taskKey(info.ProjectPath, *info.TaskID)
	}
	for _, sender := range senders {
		post(sender, fmt.Sprintf("%s ended before reading your message %s. Nothing is working on it. %s", who, strings.Join(quoted[sender], ", "), carryOnHint(info)),
			eventNote(name, "ended before reading your message", subject), nil)
	}
}

var trailingDots = regexp.MustCompile(`[.…]+$`)

// requestNote is a worker's request as a line: what kind of thing it asks, with the request itself kept for showing in full.
func requestNote(sessionID string, info *chatInfo, name string, request agent.Node) map[string]any {
	var call agent.Node
	if snap := chats.GetSnapshot(sessionID); snap != nil {
		for _, n := range snap.Nodes {
			if n.Kind() == "tool_call" && n.ID() == request.Str("toolCallId") {
				call = n
			}
		}
	}
	command, edited := "", ""
	if call != nil && call.Str("tool") == "command" {
		command = call.Str("command")
		if command == "" {
			command = request.Str("title")
		}
	}
	if call != nil && call.Str("tool") == "edit" {
		edited = firstFile(call)
	}
	asks := "asked for approval"
	switch {
	case request.Str("request") == "questions":
		asks = "has a question"
	case command != "":
		asks = "asked to run a command"
	case edited != "":
		asks = "asked to edit " + filepath.Base(edited)
	}
	shown := name
	if info.TaskID != nil {
		shown = fmt.Sprintf("%s (T-%d)", name, *info.TaskID)
	}
	req := map[string]any{"session": sessionID, "name": shown, "node": request}
	if command != "" {
		req["command"] = command
		if title := strings.TrimSpace(call.Str("title")); title != "" && title != strings.TrimSpace(command) {
			req["step"] = trailingDots.ReplaceAllString(title, "")
		}
	}
	return map[string]any{"kind": "event", "text": name + " " + asks, "request": req}
}

func firstFile(call agent.Node) string {
	var c struct {
		Files []struct{ Path string } `json:"files"`
	}
	raw, _ := json.Marshal(call)
	_ = json.Unmarshal(raw, &c)
	if len(c.Files) == 0 {
		return ""
	}
	return c.Files[0].Path
}

func reviseRequest(sessionID string, request agent.Node) {
	chats.ReviseWakeNotes(func(note map[string]any) (map[string]any, bool) {
		r, _ := note["request"].(map[string]any)
		if r == nil || r["session"] != sessionID || nodeID(r["node"]) != request.ID() {
			return nil, false
		}
		revisedRequest := map[string]any{}
		for k, v := range r {
			revisedRequest[k] = v
		}
		revisedRequest["node"] = request
		revised := map[string]any{}
		for k, v := range note {
			revised[k] = v
		}
		revised["request"] = revisedRequest
		return revised, true
	})
}

func nodeID(v any) string {
	switch n := v.(type) {
	case agent.Node:
		return n.ID()
	case map[string]any:
		id, _ := n["id"].(string)
		return id
	}
	return ""
}

func heardMachine(n machines.News) {
	switch n.Kind {
	case "status":
		var c board.StatusChange
		if len(n.Args) > 0 && json.Unmarshal(n.Args[0], &c) == nil {
			moved(c)
		}
	case "news":
		var told news
		if len(n.Args) > 0 && json.Unmarshal(n.Args[0], &told) == nil {
			kind := ""
			if told.Kind != nil {
				kind = *told.Kind
			}
			go tellFollower(kind, told.Text, told.Note, told.Subject, false, nil)
		}
	}
}
