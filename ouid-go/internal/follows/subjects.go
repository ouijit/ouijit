// Package follows is what Chat follows: each task, or chat with no task, is
// followed by whoever last set it work, and that chat is told what happens to
// it through a mailbox that holds the news until the chat is free.
package follows

import (
	"encoding/json"
	"fmt"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/ouijit/ouijit/ouid-go/internal/automations"
	"github.com/ouijit/ouijit/ouid-go/internal/board"
	"github.com/ouijit/ouijit/ouid-go/internal/chats"
	"github.com/ouijit/ouijit/ouid-go/internal/chats/agent"
	"github.com/ouijit/ouijit/ouid-go/internal/machines"
	"github.com/ouijit/ouijit/ouid-go/internal/sessions"
)

func taskKey(projectPath string, n int) string { return fmt.Sprintf("%s#%d", projectPath, n) }

func automationKey(id string) string { return "automation:" + id }

func automationOfKey(key string) string {
	if id, ok := strings.CutPrefix(key, "automation:"); ok {
		return id
	}
	return ""
}

func taskOfKey(key string) (string, int, bool) {
	at := strings.LastIndex(key, "#")
	if at == -1 {
		return "", 0, false
	}
	n, err := strconv.Atoi(key[at+1:])
	if err != nil {
		return "", 0, false
	}
	return key[:at], n, true
}

// chatInfo is what follows reads of a chat, here or on another machine.
type chatInfo struct {
	ID          string `json:"id"`
	ProjectPath string `json:"projectPath"`
	TaskID      *int   `json:"taskId"`
	Label       string `json:"label"`
	Status      string `json:"status"`
	Role        string `json:"role"`
}

func infoOf(info agent.Info) *chatInfo {
	raw, _ := json.Marshal(info)
	var c chatInfo
	_ = json.Unmarshal(raw, &c)
	return &c
}

func localChat(id string) *chatInfo {
	snap := chats.GetSnapshot(id)
	if snap == nil {
		return nil
	}
	return infoOf(snap.Info)
}

// findChat is a chat here or on another machine; err when its machine is not connected.
func findChat(id string) (*chatInfo, error) {
	data, handled, err := machines.GetFrom([]any{id}, []string{"chats", id}, nil)
	if !handled {
		return localChat(id), nil
	}
	if err != nil {
		return nil, err
	}
	var snap struct {
		Info *chatInfo `json:"info"`
	}
	if data == nil || json.Unmarshal(data, &snap) != nil {
		return nil, nil
	}
	return snap.Info, nil
}

func findChatInfo(id string) agent.Info {
	data, handled, err := machines.GetFrom([]any{id}, []string{"chats", id}, nil)
	if !handled {
		if snap := chats.GetSnapshot(id); snap != nil {
			return snap.Info
		}
		return nil
	}
	var snap struct {
		Info agent.Info `json:"info"`
	}
	if err != nil || data == nil || json.Unmarshal(data, &snap) != nil {
		return nil
	}
	return snap.Info
}

type taskInfo struct {
	Name   string `json:"name"`
	Status string `json:"status"`
}

// findTask is a task here or on another machine; err when its machine is not connected.
func findTask(projectPath string, n int) (*taskInfo, error) {
	data, handled, err := machines.GetFrom([]any{projectPath}, []string{"tasks", strconv.Itoa(n)}, [][2]string{{"project", projectPath}})
	if !handled {
		t := board.GetTask(projectPath, n)
		if t == nil {
			return nil, nil
		}
		return &taskInfo{Name: t.Name, Status: t.Status}, nil
	}
	if err != nil {
		return nil, err
	}
	var t *taskInfo
	if data == nil || json.Unmarshal(data, &t) != nil {
		return nil, nil
	}
	return t, nil
}

func taskName(projectPath string, n int) string {
	if t, _ := findTask(projectPath, n); t != nil {
		return t.Name
	}
	return fmt.Sprintf("T-%d", n)
}

// describeTask is a task as Chat is told of it: its name, number and project.
func describeTask(projectPath string, n int) string {
	return fmt.Sprintf("%s (T-%d in %s)", taskName(projectPath, n), n, filepath.Base(projectPath))
}

func describeSession(info *chatInfo) string {
	who := info.Label
	if info.TaskID != nil {
		who = describeTask(info.ProjectPath, *info.TaskID)
	} else if who == "" {
		who = info.ID
	}
	return fmt.Sprintf("%s, chat %s,", who, info.ID)
}

// sessionName is a session as the person reading the transcript knows it.
func sessionName(info *chatInfo) string {
	if info.TaskID != nil {
		return taskName(info.ProjectPath, *info.TaskID)
	}
	if info.Label != "" {
		return info.Label
	}
	return "A chat"
}

func eventNote(who, what, subject string) map[string]any {
	note := map[string]any{"kind": "event", "text": who + " " + what, "who": who}
	if subject != "" {
		note["subject"] = subject
	}
	return note
}

func carryOnHint(info *chatInfo) string {
	if info.TaskID != nil {
		if t, _ := findTask(info.ProjectPath, *info.TaskID); t != nil && t.Status == "done" {
			return "Its task is done."
		}
	}
	return "Message it again and it picks up where it left off."
}

// sessionTask is the task a live session works on.
func sessionTask(id string) (string, int, bool) {
	s, ok := sessions.Get(id)
	if !ok || s.TaskID == nil {
		return "", 0, false
	}
	return s.ProjectPath, *s.TaskID, true
}

// sessionSubject: a task's chat is heard about as its task, and an automation's
// run as its automation, so a new session is still the work Chat set going.
func sessionSubject(id string) string {
	if project, n, ok := sessionTask(id); ok {
		return taskKey(project, n)
	}
	if chats.RoleOf(id) == "automation" {
		if a := automations.OfSession(id); a != "" {
			return automationKey(a)
		}
	}
	return id
}

// chatSubject is what following a chat follows: its task's key if it has a task; "" for no such chat.
func chatSubject(id string) (string, error) {
	info, err := findChat(id)
	if err != nil {
		return "", err
	}
	if info == nil {
		if _, _, ok := sessionTask(id); ok {
			return sessionSubject(id), nil
		}
		return "", nil
	}
	if info.TaskID != nil {
		return taskKey(info.ProjectPath, *info.TaskID), nil
	}
	return id, nil
}

func followSubject(id string) (string, error) {
	subject, err := chatSubject(id)
	if subject != "" || err != nil {
		return subject, err
	}
	if automations.Exists(id) {
		return automationKey(id), nil
	}
	return "", nil
}

func describeSubject(subject string) (string, string) {
	if a := automationOfKey(subject); a != "" {
		return "the automation " + a, a
	}
	if project, n, ok := taskOfKey(subject); ok {
		return describeTask(project, n), taskName(project, n)
	}
	name := "A chat"
	if info, _ := findChat(subject); info != nil {
		name = sessionName(info)
	}
	return fmt.Sprintf("%s (chat %s)", name, subject), name
}
