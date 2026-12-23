package chats

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/chats/agent"
	"github.com/ouijit/ouijit/ouid-go/internal/cliapi"
	"github.com/ouijit/ouijit/ouid-go/internal/core"
	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
	"github.com/ouijit/ouijit/ouid-go/internal/paths"
	"github.com/ouijit/ouijit/ouid-go/internal/store"
	"github.com/ouijit/ouijit/ouid-go/internal/systemtrash"
)

const homeChatIDPrefix = "home-"

var wakeEvents = []string{"turnEnded", "asked", "taskMoved", "hookFailed"}

// HomeChatDir is Chat's own folder, which its conversations share as their project.
func HomeChatDir() string { return filepath.Join(paths.UserData(), "chat") }

func conversationDir(id string) string { return filepath.Join(HomeChatDir(), "conversations", id) }

// IsHomeChat is whether id is one of Chat's conversations, and not in the trash.
func IsHomeChat(id string) bool {
	if RoleOf(id) != "home" {
		return false
	}
	row := storedRow(id)
	return row == nil || row.TrashedAt == nil
}

// CallerIsHomeChat is whether an API caller is Chat: a running session in the home role.
func CallerIsHomeChat(id string) bool {
	host.mu.Lock()
	defer host.mu.Unlock()
	s := host.sessions[id]
	return s != nil && s.info.Str("role") == "home"
}

type HomeChatSettings struct {
	Agent        string          `json:"agent"`
	Sandbox      string          `json:"sandbox"`
	Instructions string          `json:"instructions"`
	Wake         map[string]bool `json:"wake"`
}

func LoadHomeChatSettings() HomeChatSettings {
	s := HomeChatSettings{Agent: "claude", Sandbox: "none", Instructions: defaultHomeChatInstructions,
		Wake: map[string]bool{"turnEnded": true, "asked": true, "taskMoved": true, "hookFailed": true}}
	if a := chatSetting("homeChat:agent"); agent.IsID(a) {
		s.Agent = a
	}
	if sb := chatSetting("homeChat:sandbox"); sb == "none" || sb == "nono" || sb == "custom" {
		s.Sandbox = sb
	}
	if v, ok := store.GlobalSetting("homeChat:userInstructions"); ok {
		s.Instructions = v
	}
	var stored map[string]any
	if json.Unmarshal([]byte(chatSetting("homeChat:wake")), &stored) == nil {
		for _, e := range wakeEvents {
			if b, ok := stored[e].(bool); ok {
				s.Wake[e] = b
			}
		}
	}
	return s
}

var (
	homeMu  sync.Mutex
	current string
)

func newHomeID() string { return homeChatIDPrefix + uuid() }

func homeRows() []*Row {
	return queryRows(`role = 'home' AND trashed_at IS NULL ORDER BY created_at DESC`)
}

// CurrentHomeChat is the conversation Chat is in: the one chosen last, else the newest stored, else a new one.
func CurrentHomeChat() string {
	homeMu.Lock()
	defer homeMu.Unlock()
	if current != "" {
		return current
	}
	if chosen := chatSetting("homeChat:current"); chosen != "" && IsHomeChat(chosen) {
		current = chosen
	} else if rows := homeRows(); len(rows) > 0 {
		current = rows[0].ID
	} else {
		current = newHomeID()
	}
	return current
}

func choose(id string) {
	homeMu.Lock()
	current = id
	homeMu.Unlock()
	_ = store.SetGlobalSetting("homeChat:current", id)
}

func lastTurnAt(id string) (float64, bool) {
	var at *float64
	_ = store.DB().QueryRow(`SELECT MAX(json_extract(body, '$.createdAt')) FROM chat_nodes WHERE session_id = ? AND json_extract(body, '$.kind') = 'user_message'`, id).Scan(&at)
	if at == nil {
		return 0, false
	}
	return *at, true
}

func summary(id string, info agent.Info, createdAt string) map[string]any {
	var activeAt float64
	found := false
	if snap := GetSnapshot(id); snap != nil && IsLive(id) {
		for i := len(snap.Nodes) - 1; i >= 0; i-- {
			if snap.Nodes[i].Kind() == "user_message" {
				activeAt, found = toFloat(snap.Nodes[i]["createdAt"]), true
				break
			}
		}
	}
	if !found {
		activeAt, found = lastTurnAt(id)
	}
	if !found {
		if t, err := time.Parse(time.RFC3339Nano, createdAt); err == nil {
			activeAt = float64(t.UnixMilli())
		}
	}
	title := info.Str("label")
	if title == "" {
		title = untitledChat
	}
	return map[string]any{"id": id, "title": title, "createdAt": createdAt, "activeAt": activeAt, "working": IsLive(id) && stillWorking(info)}
}

func toFloat(v any) float64 {
	switch t := v.(type) {
	case float64:
		return t
	case int64:
		return float64(t)
	}
	return 0
}

func taskOfKey(key string) (string, int64, bool) {
	at := strings.LastIndex(key, "#")
	if at == -1 {
		return "", 0, false
	}
	n, err := strconv.ParseInt(key[at+1:], 10, 64)
	if err != nil {
		return "", 0, false
	}
	return key[:at], n, true
}

// FindChat is a chat's info, here or on another machine; nil for none or one
// that cannot be reached. The follows slice reaches other machines.
var FindChat = func(id string) agent.Info {
	if snap := GetSnapshot(id); snap != nil {
		return snap.Info
	}
	return nil
}

// HomeChatState is what the window shows of Chat's conversations and what every chat follows.
func HomeChatState() map[string]any {
	currentID := CurrentHomeChat()
	chats := []map[string]any{}
	listed := map[string]bool{}
	for _, row := range homeRows() {
		info := row.storedInfo()
		if snap := GetSnapshot(row.ID); snap != nil && IsLive(row.ID) {
			info = snap.Info
		}
		chats = append(chats, summary(row.ID, info, row.CreatedAt))
		listed[row.ID] = true
	}
	if snap := GetSnapshot(currentID); snap != nil && !listed[currentID] {
		chats = append(chats, summary(currentID, snap.Info, isoNow()))
	}
	sort.SliceStable(chats, func(i, j int) bool { return chats[i]["activeAt"].(float64) > chats[j]["activeAt"].(float64) })
	following := map[string][]any{}
	rows, err := store.DB().Query(`SELECT chat_id, subject FROM chat_subscriptions WHERE subject != chat_id ORDER BY rowid`)
	if err == nil {
		type pair struct{ chat, subject string }
		var pairs []pair
		for rows.Next() {
			var p pair
			if rows.Scan(&p.chat, &p.subject) == nil {
				pairs = append(pairs, p)
			}
		}
		rows.Close()
		for _, p := range pairs {
			if project, n, ok := taskOfKey(p.subject); ok {
				following[p.chat] = append(following[p.chat], map[string]any{"projectPath": project, "taskNumber": n})
			} else if info := FindChat(p.subject); info != nil {
				following[p.chat] = append(following[p.chat], map[string]any{"chat": p.subject, "projectPath": info.Str("projectPath"), "label": info.Str("label")})
			}
		}
	}
	pinned := pinnedHomeChatIDs()
	var shown []map[string]any
	for _, c := range chats {
		id := c["id"].(string)
		if c["title"] != untitledChat || id == currentID || contains(pinned, id) {
			shown = append(shown, c)
		}
	}
	if shown == nil {
		shown = []map[string]any{}
	}
	return map[string]any{"currentId": currentID, "chats": shown, "pinnedIds": pinned, "following": following}
}

func contains(list []string, s string) bool {
	for _, x := range list {
		if x == s {
			return true
		}
	}
	return false
}

func storedPins() ([]string, bool) {
	raw, ok := store.GlobalSetting("homeChat:pinned")
	if !ok {
		return nil, false
	}
	var parsed []any
	_ = json.Unmarshal([]byte(raw), &parsed)
	out := []string{}
	for _, p := range parsed {
		if s, ok := p.(string); ok {
			out = append(out, s)
		}
	}
	return out, true
}

// IsPinnable is one of Chat's conversations, or a project's own chat not in the trash.
func IsPinnable(id string) bool {
	if IsHomeChat(id) {
		return true
	}
	if strings.HasPrefix(id, "automation:/") || strings.HasPrefix(id, "automation:ssh://") {
		return true
	}
	row := storedRow(id)
	return row != nil && row.Role == "card" && row.TaskID == nil && row.TrashedAt == nil
}

func pinnedHomeChatIDs() []string {
	pins, _ := storedPins()
	out := []string{}
	for _, p := range pins {
		if IsPinnable(p) {
			out = append(out, p)
		}
	}
	return out
}

func writePins(ids []string) {
	if ids == nil {
		ids = []string{}
	}
	_ = store.SetGlobalSetting("homeChat:pinned", mustJSON(ids))
}

// SetPinnedHomeChats keeps only ids that can be pinned.
func SetPinnedHomeChats(ids []string) map[string]any {
	seen := map[string]bool{}
	var kept []string
	for _, id := range ids {
		if !seen[id] && IsPinnable(id) {
			kept = append(kept, id)
		}
		seen[id] = true
	}
	writePins(kept)
	AnnounceHomeChat()
	return HomeChatState()
}

// AnnounceHomeChat tells the window what Chat's conversations are and what every chat follows.
func AnnounceHomeChat() {
	ipc.Push("homeChat:changed", HomeChatState())
}

func startConversation(id string, eager, background bool) (*Snapshot, error) {
	dir := conversationDir(id)
	settings := LoadHomeChatSettings()
	_ = os.MkdirAll(dir, 0o755)
	var parts []string
	for _, p := range []string{homeChatInstructions, strings.TrimSpace(settings.Instructions)} {
		if p != "" {
			parts = append(parts, p)
		}
	}
	snap, err := Start(StartOptions{ID: id, Agent: settings.Agent, ProjectPath: HomeChatDir(), Cwd: dir, Sandbox: settings.Sandbox,
		Label: untitledChat, Instructions: strings.Join(parts, "\n\n"), Role: "home", Reconfigure: true, Eager: eager, Background: background})
	go AnnounceHomeChat()
	return snap, err
}

func startHomeChat() (*Snapshot, error) {
	id := CurrentHomeChat()
	creating := RoleOf(id) == ""
	snap, err := startConversation(id, true, false)
	if _, ok := storedPins(); creating && !ok && err == nil {
		writePins([]string{id})
		go AnnounceHomeChat()
	}
	return snap, err
}

func newHomeChat(id string) (*Snapshot, error) {
	if id == "" {
		id = newHomeID()
	}
	if RoleOf(id) != "" {
		return nil, fmt.Errorf("There is already a session %s", id)
	}
	choose(id)
	return startConversation(id, true, false)
}

func switchHomeChat(id string) (*Snapshot, error) {
	if !IsHomeChat(id) {
		return nil, fmt.Errorf("Not one of Chat's conversations: %s", id)
	}
	choose(id)
	return startConversation(id, true, false)
}

// ResumeHomeChat starts a conversation not running, to take what it has been sent.
func ResumeHomeChat(id string) {
	if !IsHomeChat(id) || IsLive(id) || chatSetting("chat:enabled") != "1" {
		return
	}
	_, _ = startConversation(id, true, true)
}

func restartHomeChat() (*Snapshot, error) {
	id := CurrentHomeChat()
	Stop(id)
	return startConversation(id, true, false)
}

var (
	restartMu       sync.Mutex
	restartWhenFree = map[string]bool{}
)

// ReconfigureHomeChats restarts each running conversation under new settings, now if free, else once its work is over.
func ReconfigureHomeChats() (*Snapshot, error) {
	for _, info := range List() {
		if info.Str("role") != "home" {
			continue
		}
		if !stillWorking(info) {
			restartConversation(info.Str("id"))
		} else {
			restartMu.Lock()
			restartWhenFree[info.Str("id")] = true
			restartMu.Unlock()
		}
	}
	id := CurrentHomeChat()
	if snap := GetSnapshot(id); snap != nil {
		return snap, nil
	}
	return startConversation(id, true, false)
}

func restartConversation(id string) {
	restartMu.Lock()
	delete(restartWhenFree, id)
	restartMu.Unlock()
	Stop(id)
	_, _ = startConversation(id, true, false)
}

func trashHomeChat(id string) (map[string]any, error) {
	if !IsHomeChat(id) {
		return nil, fmt.Errorf("Not one of Chat's conversations: %s", id)
	}
	wasCurrent := CurrentHomeChat() == id
	Stop(id)
	trashRow(id)
	var pins []string
	for _, p := range pinnedHomeChatIDs() {
		if p != id {
			pins = append(pins, p)
		}
	}
	writePins(pins)
	if wasCurrent {
		next := newHomeID()
		if rows := homeRows(); len(rows) > 0 {
			next = rows[0].ID
		}
		choose(next)
		_, _ = startConversation(next, true, false)
	}
	AnnounceHomeChat()
	return HomeChatState(), nil
}

func restoreHomeChat(id string) (map[string]any, error) {
	row := storedRow(id)
	if row == nil || row.Role != "home" || row.TrashedAt == nil {
		return nil, fmt.Errorf("No conversation %s in the trash", id)
	}
	restoreRow(id)
	AnnounceHomeChat()
	return HomeChatState(), nil
}

func purgeHomeChat(id string) error {
	row := storedRow(id)
	if row == nil || row.Role != "home" || row.TrashedAt == nil {
		return fmt.Errorf("No conversation %s in the trash", id)
	}
	Stop(id)
	deleteRow(id)
	_ = store.DeleteGlobalSetting("homeChat:panels:" + id)
	return systemtrash.Move(conversationDir(id))
}

func renameHomeChat(id, title string) error {
	if !IsHomeChat(id) {
		return fmt.Errorf("Not one of Chat's conversations: %s", id)
	}
	trimmed := strings.TrimSpace(title)
	if trimmed == "" {
		return errors.New("A title cannot be empty")
	}
	if !SetLabel(id, trimmed) {
		return fmt.Errorf("No conversation %s", id)
	}
	AnnounceHomeChat()
	return nil
}

var (
	titleLead  = regexp.MustCompile("^[\\s#>*`-]+")
	titleSpace = regexp.MustCompile(`\s+`)
	titleMarks = regexp.MustCompile("[`*_]")
	titleTail  = regexp.MustCompile(`[\s,.;:]+$`)
)

// titleFromMessage is a conversation's title until renamed: the start of what it was asked first.
func titleFromMessage(text string) string {
	line := ""
	for _, l := range strings.Split(text, "\n") {
		if l = strings.TrimSpace(titleLead.ReplaceAllString(l, "")); l != "" {
			line = l
			break
		}
	}
	if line == "" {
		return untitledChat
	}
	flat := []rune(titleMarks.ReplaceAllString(titleSpace.ReplaceAllString(line, " "), ""))
	if len(flat) <= 42 {
		return string(flat)
	}
	cut := string(flat[:42])
	if at := strings.LastIndex(cut, " "); at > 20 {
		cut = cut[:at]
	}
	return titleTail.ReplaceAllString(cut, "") + "…"
}

func installHomeChat() {
	Subscribe(func(id string, e Sequenced) {
		switch e.Event["type"] {
		case "session":
			patch := e.Event["patch"].(agent.Patch)
			_, status := patch["status"]
			_, background := patch["background"]
			if !(status || background) || !IsHomeChat(id) {
				return
			}
			restartMu.Lock()
			waiting := restartWhenFree[id]
			restartMu.Unlock()
			if snap := GetSnapshot(id); waiting && snap != nil && !stillWorking(snap.Info) && snap.Info.Status() != "starting" {
				go restartConversation(id)
			}
			AnnounceHomeChat()
		case "node":
			n := e.Event["node"].(agent.Node)
			if n.Kind() != "user_message" {
				return
			}
			if IsHomeChat(id) {
				AnnounceHomeChat()
			}
			if !n.Bool("wake") {
				nameUntitled(id, n.Str("text"))
			}
		}
	})
}

// nameUntitled names a chat with no task from the first thing it is asked.
func nameUntitled(id, message string) {
	snap := GetSnapshot(id)
	if snap == nil {
		return
	}
	if label := snap.Info.Str("label"); label != "" && label != untitledChat {
		return
	}
	placeholder := titleFromMessage(message)
	relabel := func(label string) {
		SetLabel(id, label)
		if IsHomeChat(id) {
			AnnounceHomeChat()
		}
	}
	relabel(placeholder)
	go func() {
		title := suggestTitle(id, message)
		if snap := GetSnapshot(id); title != "" && snap != nil && snap.Info.Str("label") == placeholder {
			relabel(title)
		}
	}()
}

func init() {
	installHomeChat()
	ipc.Handle("homeChat:start", func(ipc.Args) (any, error) { return startHomeChat() })
	ipc.Handle("homeChat:new", func(a ipc.Args) (any, error) { return newHomeChat(a.String(0)) })
	ipc.Handle("homeChat:switch", func(a ipc.Args) (any, error) { return switchHomeChat(a.String(0)) })
	ipc.Handle("homeChat:list", func(ipc.Args) (any, error) { return HomeChatState(), nil })
	ipc.Handle("homeChat:dir", func(ipc.Args) (any, error) { return HomeChatDir(), nil })
	ipc.Handle("homeChat:rename", func(a ipc.Args) (any, error) { return nil, renameHomeChat(a.String(0), a.String(1)) })
	ipc.Handle("homeChat:delete", func(a ipc.Args) (any, error) {
		cliapi.DropDecisionsFrom(a.String(0))
		return trashHomeChat(a.String(0))
	})
	ipc.Handle("homeChat:restore", func(a ipc.Args) (any, error) { return restoreHomeChat(a.String(0)) })
	ipc.Handle("homeChat:pin", func(a ipc.Args) (any, error) {
		id := a.String(0)
		if !IsPinnable(id) {
			return nil, fmt.Errorf("Not a chat that can be pinned: %s", id)
		}
		pins := pinnedHomeChatIDs()
		if !contains(pins, id) {
			writePins(append(pins, id))
		}
		AnnounceHomeChat()
		return HomeChatState(), nil
	})
	ipc.Handle("homeChat:unpin", func(a ipc.Args) (any, error) {
		var pins []string
		for _, p := range pinnedHomeChatIDs() {
			if p != a.String(0) {
				pins = append(pins, p)
			}
		}
		writePins(pins)
		AnnounceHomeChat()
		return HomeChatState(), nil
	})
	ipc.Handle("homeChat:setPinned", func(a ipc.Args) (any, error) {
		var ids []string
		_ = a.Bind(0, &ids)
		return SetPinnedHomeChats(ids), nil
	})
	ipc.Handle("homeChat:restart", func(ipc.Args) (any, error) { return restartHomeChat() })
	ipc.Handle("homeChat:reconfigure", func(ipc.Args) (any, error) { return ReconfigureHomeChats() })
}

const reachedRootsKey = "chat:reachedProtectedRoots"

// chatReadPaths are what Chat reads and changes only through tasks: every
// project and every worktree. nono looks at each grant, and macOS asks before
// ouid looks inside a folder it guards, so a project there is granted unasked
// only once a launch the user asked for has been let into that folder.
func chatReadPaths(background bool) []string {
	var reached []string
	_ = json.Unmarshal([]byte(chatSetting(reachedRootsKey)), &reached)
	before := len(reached)
	var granted []string
	rows, err := store.DB().Query(`SELECT path FROM projects`)
	if err == nil {
		defer rows.Close()
		for rows.Next() {
			var dir string
			if rows.Scan(&dir) != nil {
				continue
			}
			root := core.ProtectedRootOf(dir)
			if root == "" || slices.Contains(reached, root) {
				granted = append(granted, dir)
			} else if f, err := os.Open(dir); !background && err == nil {
				_ = f.Close()
				granted = append(granted, dir)
				reached = append(reached, root)
			}
		}
	}
	if len(reached) > before {
		b, _ := json.Marshal(reached)
		_ = store.SetGlobalSetting(reachedRootsKey, string(b))
	}
	return append(granted, paths.Worktrees())
}
