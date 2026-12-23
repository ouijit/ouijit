package follows

import (
	"encoding/json"
	"fmt"
	"strings"

	"github.com/ouijit/ouijit/ouid-go/internal/automations"
	"github.com/ouijit/ouijit/ouid-go/internal/chats"
	"github.com/ouijit/ouijit/ouid-go/internal/chats/agent"
	"github.com/ouijit/ouijit/ouid-go/internal/logx"
	"github.com/ouijit/ouijit/ouid-go/internal/store"
)

var log = logx.Scope("chat:wake")

func setFollower(subject, chat string) {
	_, _ = store.DB().Exec(`INSERT INTO chat_subscriptions (subject, chat_id) VALUES (?, ?)
		ON CONFLICT(subject) DO UPDATE SET chat_id = excluded.chat_id`, subject, chat)
}

func dropFollower(subject string) {
	_, _ = store.DB().Exec(`DELETE FROM chat_subscriptions WHERE subject = ?`, subject)
}

func subjectsOf(chat string) []string {
	rows, err := store.DB().Query(`SELECT subject FROM chat_subscriptions WHERE chat_id = ? AND subject != chat_id ORDER BY rowid`, chat)
	if err != nil {
		return nil
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var s string
		if rows.Scan(&s) == nil {
			out = append(out, s)
		}
	}
	return out
}

// Follow is one chat's following one subject, for the Overview.
type Follow struct {
	Subject string `json:"subject"`
	Chat    string `json:"chat"`
}

// All is every chat's following, in the order each began.
func All() []Follow {
	out := []Follow{}
	rows, err := store.DB().Query(`SELECT chat_id, subject FROM chat_subscriptions WHERE subject != chat_id ORDER BY rowid`)
	if err != nil {
		return out
	}
	defer rows.Close()
	for rows.Next() {
		var f Follow
		if rows.Scan(&f.Chat, &f.Subject) == nil {
			out = append(out, f)
		}
	}
	return out
}

// dropReports drops follows earlier versions took from a report: of one of
// Chat's conversations, or of the chat that already followed the follower.
func dropReports() {
	tx, err := store.DB().Begin()
	if err != nil {
		return
	}
	defer tx.Rollback()
	_, _ = tx.Exec(`DELETE FROM chat_subscriptions WHERE subject IN (SELECT id FROM chat_sessions WHERE role = 'home')`)
	_, _ = tx.Exec(`DELETE FROM chat_subscriptions WHERE rowid IN (
		SELECT report.rowid FROM chat_subscriptions report
		JOIN chat_sessions reporter ON reporter.id = report.chat_id
		JOIN chat_subscriptions directs ON directs.chat_id = report.subject
		WHERE directs.rowid < report.rowid
		  AND (directs.subject = reporter.id OR directs.subject = reporter.project_path || '#' || reporter.task_id))`)
	_ = tx.Commit()
}

type told struct {
	text string
	note map[string]any
}

// follow makes by, a chat, or "" for the user or a terminal, the one that
// follows subject. Whoever it passes from is told once, with heard if given.
func follow(by, subject string, heard *told) {
	role := ""
	if by != "" {
		role = chats.RoleOf(by)
	}
	to := ""
	if role != "" && role != "automation" {
		to = by
	}
	if by != "" && (subject == by || subject == sessionSubject(by)) {
		return
	}
	if chats.RoleOf(subject) == "home" {
		return
	}
	before := chats.Follower(subject)
	if before == to {
		return
	}
	if to != "" {
		setFollower(subject, to)
	} else {
		dropFollower(subject)
	}
	changed()
	if before == "" {
		return
	}
	go func() {
		t := heard
		if t == nil {
			t = takenOver(subject, to)
		}
		post(before, t.text, t.note, nil)
	}()
}

func unfollow(subject string) {
	dropFollower(subject)
	changed()
}

func changed() {
	go chats.AnnounceHomeChat()
	if overviewChanged != nil {
		overviewChanged()
	}
}

// overviewChanged is set by the Overview, which shows every follow.
var overviewChanged func()

// OnChange hears every change to what is followed.
func OnChange(f func()) { overviewChanged = f }

func takenOver(subject, by string) *told {
	what, name := describeSubject(subject)
	who := "a terminal"
	if by != "" {
		if info := localChat(by); info != nil {
			who = fmt.Sprintf("%s (chat %s)", sessionName(info), info.ID)
		}
	}
	return &told{
		text: fmt.Sprintf("%s set %s work and follows it now. You won't hear from it again unless you message it.", who, what),
		note: eventNote(name, "was taken over", subject),
	}
}

// reportsTo: a message to the chat that follows the sender, or opened it,
// reports back rather than setting that chat work.
func reportsTo(by, to string) bool {
	if chats.Follower(sessionSubject(by)) == to {
		return true
	}
	projectPath, taskID, _, ok := chats.Context(by)
	return ok && chats.OpenerOf(by, projectPath, taskID) == to
}

const unreachable = "unreachable"

// following is what a conversation follows; a task since deleted is dropped from it.
func following(chat string) []any {
	out := []any{}
	for _, subject := range subjectsOf(chat) {
		if a := automationOfKey(subject); a != "" {
			if name, state, ok := automations.Find(a); ok {
				out = append(out, map[string]any{"automation": a, "name": name, "status": state})
			} else {
				unfollow(subject)
			}
			continue
		}
		if project, n, ok := taskOfKey(subject); ok {
			t, err := findTask(project, n)
			switch {
			case err != nil:
				out = append(out, map[string]any{"task": n, "project": project, "name": fmt.Sprintf("T-%d", n), "status": unreachable})
			case t != nil:
				out = append(out, map[string]any{"task": n, "project": project, "name": t.Name, "status": t.Status})
			default:
				unfollow(subject)
			}
			continue
		}
		info, err := findChat(subject)
		switch {
		case err != nil:
			out = append(out, map[string]any{"chat": subject, "label": subject, "status": unreachable})
		case info != nil:
			label := info.Label
			if label == "" {
				label = subject
			}
			out = append(out, map[string]any{"chat": subject, "label": label, "status": info.Status})
		default:
			unfollow(subject)
		}
	}
	return out
}

// answered: an answer to one of a chat's requests is told to whoever follows it, unless that is who answered.
func answered(by, id, requestID string, answer agent.Answer) {
	to := chats.Follower(sessionSubject(id))
	snap := chats.GetSnapshot(id)
	if to == "" || to == by || snap == nil {
		return
	}
	info := infoOf(snap.Info)
	said := describeAnswer(snap, requestID, answer)
	who, name := describeSession(info), sessionName(info)
	if by == "" {
		post(to, fmt.Sprintf("the user answered %s request %s themselves: %s.", who, requestID, said),
			map[string]any{"kind": "decision", "text": fmt.Sprintf("You answered %s: %s", name, said)}, nil)
		return
	}
	whoAnswered := "a terminal"
	if answerer := localChat(by); answerer != nil {
		whoAnswered = fmt.Sprintf("%s (chat %s)", sessionName(answerer), by)
	}
	post(to, fmt.Sprintf("%s answered %s request %s: %s.", whoAnswered, who, requestID, said),
		eventNote(name, "was answered: "+said, sessionSubject(id)), nil)
}

func describeAnswer(snap *chats.Snapshot, requestID string, answer agent.Answer) string {
	switch answer.Kind {
	case "option":
		for _, n := range snap.Nodes {
			if n.ID() != requestID || n.Kind() != "request" {
				continue
			}
			var request struct {
				Options []struct{ ID, Label string } `json:"options"`
			}
			raw, _ := json.Marshal(n)
			_ = json.Unmarshal(raw, &request)
			for _, o := range request.Options {
				if o.ID == answer.OptionID && o.Label != "" {
					return o.Label
				}
			}
		}
		return answer.OptionID
	case "answers":
		var parts []string
		for question, reply := range answer.Answers {
			parts = append(parts, question+"="+strings.Join(reply, "/"))
		}
		return strings.Join(parts, ", ")
	}
	return answer.Kind
}

