package follows

import (
	"encoding/json"
	"fmt"
	"regexp"
	"strings"

	"github.com/ouijit/ouijit/ouid-go/internal/api"
	"github.com/ouijit/ouijit/ouid-go/internal/automations"
	"github.com/ouijit/ouijit/ouid-go/internal/board"
	"github.com/ouijit/ouijit/ouid-go/internal/chats"
	"github.com/ouijit/ouijit/ouid-go/internal/core"
	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
	"github.com/ouijit/ouijit/ouid-go/internal/machines"
)

func init() {
	api.Handle("GET", "following", func(r *api.Request) (any, error) {
		chat, err := chatCaller(r)
		if err != nil {
			return nil, err
		}
		return following(chat), nil
	}, api.Sandboxed(api.ChatListens))
	api.Handle("PUT", "following/tasks/:number", followTask, api.Mutating(), api.Sandboxed(api.ChatListens))
	api.Handle("DELETE", "following/tasks/:number", unfollowTask, api.Mutating(), api.Sandboxed(api.ChatListens))
	api.Handle("PUT", "following/chats/:id", followChat, api.Mutating(), api.Sandboxed(api.ChatListens))
	api.Handle("DELETE", "following/chats/:id", unfollowChat, api.Mutating(), api.Sandboxed(api.ChatListens))
	api.Before(followWhatItSetGoing)

	ipc.Handle("chat:unfollow", func(a ipc.Args) (any, error) {
		unfollow(a.String(0))
		return nil, nil
	})
	ipc.Handle("chat:news-since", func(a ipc.Args) (any, error) { return newsSince(int(a.Int(0))), nil })
	ipc.Handle("homeChat:wake", func(a ipc.Args) (any, error) {
		var about *struct {
			ProjectPath string `json:"projectPath"`
			TaskNumber  int    `json:"taskNumber"`
		}
		_ = a.Bind(3, &about)
		subject := ""
		if about != nil {
			subject = taskKey(about.ProjectPath, about.TaskNumber)
		}
		wakeFollower(a.String(0), a.String(1), map[string]any{"kind": "event", "text": a.String(2)}, subject, nil)
		return nil, nil
	})

	chats.FindChat = findChatInfo
	chats.Tell = func(id, text string, note map[string]any) { post(id, text, note, nil) }
	chats.Subscribe(heard)
	chats.OnEnded(tellUnreadSenders)
	chats.OnTyped(userTookOver)
	chats.OnAnswered(answered)
	chats.OnCutOff(cutOff)
	board.QuietMove = quietMove
	board.OnStatus(moved)
	board.OnStartedBy(func(caller api.Caller, project string, n int) {
		if caller.PtyID != "" && chats.IsLive(caller.PtyID) {
			chats.OpenedBy(taskKey(project, n), caller.PtyID)
		}
		follow(caller.PtyID, taskKey(project, n), nil)
	})
	automations.Follow = func(by, subject string) {
		if by != "" && chats.IsLive(by) {
			follow(by, subject, nil)
		}
	}
	automations.Unfollow = unfollow
	automations.WakeFollower = func(subject, text, note string) {
		wakeFollower("", text, map[string]any{"kind": "event", "text": note}, subject, nil)
	}
	machines.OnNews(heardMachine)
	core.AtRecover(func() {
		dropReports()
		restoreMailbox()
	})
}

// SentElsewhere hears a message sent from here to a chat on another machine,
// which is never told who sent it; the Overview sets it.
var SentElsewhere = func(from, to string) {}

// chatCaller is the chat making a request; only a chat follows work.
func chatCaller(r *api.Request) (string, error) {
	if r.Caller.PtyID == "" || !chats.IsLive(r.Caller.PtyID) {
		return "", api.Errorf(403, "Only a chat follows tasks and chats")
	}
	return r.Caller.PtyID, nil
}

func followTask(r *api.Request) (any, error) {
	project, err := r.Project()
	if err != nil {
		return nil, err
	}
	n, err := r.Int("number", "Task number")
	if err != nil {
		return nil, err
	}
	t, err := findTask(project, n)
	if err != nil {
		return nil, err
	}
	if t == nil {
		return nil, api.Errorf(404, "Task %d not found", n)
	}
	chat, err := chatCaller(r)
	if err != nil {
		return nil, err
	}
	follow(chat, taskKey(project, n), nil)
	return map[string]any{"success": true}, nil
}

func unfollowTask(r *api.Request) (any, error) {
	if _, err := chatCaller(r); err != nil {
		return nil, err
	}
	project, err := r.Project()
	if err != nil {
		return nil, err
	}
	n, err := r.Int("number", "Task number")
	if err != nil {
		return nil, err
	}
	unfollow(taskKey(project, n))
	return map[string]any{"success": true}, nil
}

func followChat(r *api.Request) (any, error) {
	id := r.Params["id"]
	subject, err := followSubject(id)
	if err != nil {
		return nil, err
	}
	if subject == "" {
		return nil, api.Errorf(404, "No chat or automation %s", id)
	}
	chat, err := chatCaller(r)
	if err != nil {
		return nil, err
	}
	follow(chat, subject, nil)
	return map[string]any{"success": true}, nil
}

func unfollowChat(r *api.Request) (any, error) {
	if _, err := chatCaller(r); err != nil {
		return nil, err
	}
	id := r.Params["id"]
	subject, _ := followSubject(id)
	if subject == "" {
		subject = id
	}
	unfollow(subject)
	return map[string]any{"success": true}, nil
}

func isTaskStart(r *api.Request) bool {
	s := r.Segments
	return r.Method == "POST" && s[0] == "tasks" && ((len(s) == 2 && s[1] == "start") || (len(s) == 3 && s[2] == "start"))
}

func requestValues(r *api.Request) []any {
	values := []any{}
	for _, s := range r.Segments {
		values = append(values, s)
	}
	for _, vs := range r.Query {
		for _, v := range vs {
			values = append(values, v)
		}
	}
	for _, v := range r.Body {
		values = append(values, v)
	}
	return values
}

// followWhatItSetGoing: a task a caller starts, or a chat it opens or
// messages, it follows, on whichever machine that is. A task started here is
// followed as the board starts it.
func followWhatItSetGoing(r *api.Request, route *api.Route) func(any) {
	if len(r.Segments) == 0 || (r.Segments[0] != "chats" && r.Segments[0] != "tasks") {
		return nil
	}
	elsewhere := machines.Named(requestValues(r)...) != ""
	if r.Segments[0] == "tasks" && !elsewhere {
		return nil
	}
	if elsewhere && !r.Caller.Sandboxed {
		setGoing(r, nil)
	}
	return func(result any) {
		setGoing(r, result)
		if reached := messagedChat(r, result); elsewhere && r.Caller.PtyID != "" && reached != "" {
			SentElsewhere(r.Caller.PtyID, reached)
		}
	}
}

func asMap(result any) map[string]any {
	raw, _ := json.Marshal(result)
	var m map[string]any
	_ = json.Unmarshal(raw, &m)
	return m
}

func setGoing(r *api.Request, result any) {
	by, s := r.Caller.PtyID, r.Segments
	if isTaskStart(r) {
		started := asMap(result)
		task, _ := started["task"].(map[string]any)
		n, ok := task["taskNumber"].(float64)
		if started["success"] == true && ok {
			follow(by, taskKey(r.Query.Get("project"), int(n)), nil)
		}
		return
	}
	if r.Method != "POST" || s[0] != "chats" {
		return
	}
	id := ""
	if len(s) == 1 {
		id, _ = asMap(result)["sessionId"].(string)
	} else if len(s) == 3 && s[2] == "messages" {
		if reportsTo(by, s[1]) {
			return
		}
		id = s[1]
	}
	if id == "" {
		return
	}
	if subject, _ := chatSubject(id); subject != "" {
		follow(by, subject, nil)
	}
}

// messagedChat is the chat a call sent a message to: one messaged, or one opened with a prompt.
func messagedChat(r *api.Request, result any) string {
	s := r.Segments
	if r.Method != "POST" || s[0] != "chats" {
		return ""
	}
	if len(s) == 3 && s[2] == "messages" {
		return s[1]
	}
	if prompt, _ := r.Str("prompt"); len(s) == 1 && strings.TrimSpace(prompt) != "" {
		id, _ := asMap(result)["sessionId"].(string)
		return id
	}
	return ""
}

var spaces = regexp.MustCompile(`\s+`)

func clip(text string) string {
	line := strings.TrimSpace(spaces.ReplaceAllString(text, " "))
	if r := []rune(line); len(r) > 80 {
		return string(r[:79]) + "…"
	}
	return line
}

// userTookOver: a message the user typed sets the chat work, so whoever followed it hears that, once.
func userTookOver(id, text string) {
	info := localChat(id)
	if info == nil {
		return
	}
	follow("", sessionSubject(id), &told{
		text: fmt.Sprintf("the user told %s \"%s\" and has taken it over. You won't hear from it again unless you message it.", describeSession(info), text),
		note: map[string]any{"kind": "decision", "text": fmt.Sprintf("You told %s: %s", sessionName(info), clip(text))},
	})
}

func cutOff(id string) {
	info := localChat(id)
	if info == nil {
		return
	}
	label := info.Label
	if label == "" {
		label = "A chat"
	}
	wakeFollower("", describeSession(info)+" was cut off mid-turn when Ouijit restarted. Its conversation is back, but the turn was not carried on; message it to continue.",
		eventNote(label, "was interrupted by a restart", ""), sessionSubject(id), nil)
}
