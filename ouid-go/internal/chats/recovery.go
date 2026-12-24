package chats

import (
	"encoding/json"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/chats/agent"
	"github.com/ouijit/ouijit/ouid-go/internal/paths"
	"github.com/ouijit/ouijit/ouid-go/internal/stableapp"
)

// downGrace keeps a chat whose agent ended on its own on the live list a while,
// as a machine going down ends agents and ouid in no set order.
const downGrace = 10 * time.Second

type liveChat struct {
	ID      string `json:"id"`
	MidTurn *bool  `json:"midTurn,omitempty"`
}

var (
	liveMu  sync.Mutex
	endedAt = map[string]time.Time{}
	known   string
)

func liveFile() string { return filepath.Join(paths.OuidDir(), "live-chats.json") }

func liveChats() []liveChat {
	out := []liveChat{}
	liveMu.Lock()
	defer liveMu.Unlock()
	for _, info := range List() {
		if info.Str("role") == "automation" {
			continue
		}
		if info.Status() == "exited" {
			if at, ok := endedAt[info.Str("id")]; !ok || time.Since(at) >= downGrace {
				continue
			}
		}
		mid := holdsRestart(info)
		out = append(out, liveChat{ID: info.Str("id"), MidTurn: &mid})
	}
	return out
}

// rememberLiveChats keeps the chats running now on disk, and whether each is
// mid-turn, so ouid starting again after a restart or a crash resumes them.
func rememberLiveChats() {
	_ = os.WriteFile(liveFile(), []byte(mustJSON(liveChats())), 0o600)
}

func trackLiveChats() {
	known = mustJSON(liveChats())
	update := func() {
		now := mustJSON(liveChats())
		liveMu.Lock()
		changed := now != known
		known = now
		liveMu.Unlock()
		if changed {
			rememberLiveChats()
		}
	}
	Subscribe(func(id string, e Sequenced) {
		if e.Event["type"] != "session" {
			return
		}
		status, ok := e.Event["patch"].(agent.Patch)["status"].(string)
		if !ok {
			return
		}
		liveMu.Lock()
		if status == "exited" {
			endedAt[id] = time.Now()
			time.AfterFunc(downGrace, update)
		} else {
			delete(endedAt, id)
		}
		liveMu.Unlock()
		update()
	})
}

func liveChatsAtLastStop() []liveChat {
	b, err := os.ReadFile(liveFile())
	if err != nil {
		return nil
	}
	var raw []json.RawMessage
	if json.Unmarshal(b, &raw) != nil {
		return nil
	}
	var out []liveChat
	for _, r := range raw {
		var id string
		if json.Unmarshal(r, &id) == nil {
			out = append(out, liveChat{ID: id})
			continue
		}
		var c liveChat
		if json.Unmarshal(r, &c) == nil && c.ID != "" {
			out = append(out, c)
		}
	}
	return out
}

func resumeAtStart() {
	standIn()
	atLastStop := liveChatsAtLastStop()
	trackLiveChats()
	resumeChats(atLastStop)
	Resume(stableapp.TakeChats())
}

// Resume brings back the chats an app from before ouid had open, on their conversations.
func Resume(ids []string) {
	f := false
	var chats []liveChat
	for _, id := range ids {
		chats = append(chats, liveChat{ID: id, MidTurn: &f})
	}
	resumeChats(chats)
}

var cutOffHooks []func(id string)

// OnCutOff hears each chat resumed after a turn of it was cut off by ouid going.
func OnCutOff(fn func(id string)) { cutOffHooks = append(cutOffHooks, fn) }

func projectGone(projectPath string) bool {
	_, err := os.Stat(projectPath)
	return err != nil
}

// resumeChats starts each chat that was running again on its conversation. A
// turn that was cut off is marked interrupted and not carried on.
func resumeChats(chats []liveChat) {
	for _, c := range chats {
		row := storedRow(c.ID)
		if row == nil || row.TrashedAt != nil || !agent.IsID(row.Agent) || IsLive(c.ID) {
			continue
		}
		if row.Role != "home" && projectGone(row.ProjectPath) {
			continue
		}
		if row.TaskID != nil && !taskOpen(row.ProjectPath, *row.TaskID) {
			continue
		}
		cutOff := len(settled(storedNodes(c.ID))) > 0
		if c.MidTurn != nil {
			cutOff = *c.MidTurn
		}
		o := StartOptions{ID: c.ID, Agent: row.Agent, ProjectPath: row.ProjectPath, Cwd: row.Cwd, TaskID: row.TaskID, Eager: true, Role: row.Role}
		if row.WorktreePath != nil {
			o.WorktreePath = *row.WorktreePath
		}
		if row.Role == "home" {
			ResumeHomeChat(c.ID)
		} else if _, err := Start(o); err != nil {
			log.Warn("chat not resumed", "id", c.ID, "error", err.Error())
			continue
		}
		log.Info("resumed a chat", "id", c.ID, "cutOff", cutOff)
		if cutOff {
			for _, fn := range cutOffHooks {
				go fn(c.ID)
			}
		}
	}
}
