package chats

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/api"
	"github.com/ouijit/ouijit/ouid-go/internal/auth"
	"github.com/ouijit/ouijit/ouid-go/internal/chats/agent"
	"github.com/ouijit/ouijit/ouid-go/internal/cliapi/sandbox"
	"github.com/ouijit/ouijit/ouid-go/internal/core"
	"github.com/ouijit/ouijit/ouid-go/internal/paths"
)

// StartOptions are ChatStartOptions as the app sends them.
type StartOptions struct {
	ID           string        `json:"id"`
	Agent        string        `json:"agent"`
	ProjectPath  string        `json:"projectPath"`
	Cwd          string        `json:"cwd"`
	TaskID       *int64        `json:"taskId"`
	WorktreePath string        `json:"worktreePath"`
	Sandbox      any           `json:"sandbox"`
	Label        string        `json:"label"`
	Resume       *agent.Resume `json:"resume"`
	Eager        bool          `json:"eager"`
	Background   bool          `json:"background"`
	Instructions string        `json:"instructions"`
	Role         string        `json:"role"`
	Mode         string        `json:"mode"`
	Model        string        `json:"model"`
	Reconfigure  bool          `json:"reconfigure"`
}

func mustJSON(v any) string {
	b, _ := json.Marshal(v)
	return string(b)
}

func sortInfos(infos []agent.Info) {
	sort.SliceStable(infos, func(i, j int) bool { return infos[i].Str("id") < infos[j].Str("id") })
}

// resolveSandbox is where a chat runs: a spec as given, the project's default
// for no placement, or nil on the host.
func resolveSandbox(projectPath string, placement any) any {
	if spec, ok := placement.(map[string]any); ok {
		return spec
	}
	provider, _ := placement.(string)
	if placement == nil {
		provider = chatSetting("defaultSandbox:" + projectPath)
	}
	if provider == "nono" || provider == "custom" {
		return map[string]any{"provider": provider, "settings": projectPath}
	}
	return nil
}

// Start opens a chat, resuming a stored one under its id.
func Start(o StartOptions) (*Snapshot, error) {
	h := host
	id := o.ID
	if id == "" {
		id = "pty-" + uuid()
	}
	h.mu.Lock()
	if live := h.sessions[id]; live != nil {
		if live.stopping != nil {
			l := live.stopping
			h.mu.Unlock()
			l.wait()
		} else {
			l := live.starting
			h.mu.Unlock()
			l.wait()
			h.mu.Lock()
			defer h.mu.Unlock()
			return live.snapshotL(), nil
		}
	} else {
		h.mu.Unlock()
	}

	stored := storedRow(id)
	role := o.Role
	if role == "" {
		role = "card"
	}
	if stored != nil && stored.Role != role {
		return nil, fmt.Errorf("Session %s already exists in another role", id)
	}
	placement := o.Sandbox
	if placement == nil {
		placement = "none"
	}
	if stored != nil && o.Reconfigure {
		stored = reconfigured(stored, o.Agent, resolveSandbox(o.ProjectPath, placement))
	}
	agentID := o.Agent
	var sandbox any
	var base agent.Info
	if stored != nil {
		if agent.IsID(stored.Agent) {
			agentID = stored.Agent
		}
		sandbox = stored.sandbox()
		base = stored.storedInfo()
	} else {
		sandbox = resolveSandbox(o.ProjectPath, placement)
		base = agent.Info{
			"id": id, "role": role, "agent": agentID, "agentSessionId": nil, "projectPath": o.ProjectPath, "cwd": o.Cwd,
			"worktreePath": nilIfEmpty(o.WorktreePath), "sandbox": sandbox, "taskId": taskIDValue(o.TaskID), "status": "starting",
			"capabilities": agent.NoCapabilities(), "models": []any{}, "efforts": []any{}, "modes": []any{}, "commands": []any{},
		}
		if o.Label != "" {
			base["label"] = o.Label
		}
	}
	row := rowFields{id: id, projectPath: o.ProjectPath, taskID: o.TaskID, cwd: o.Cwd, agent: agentID, sandbox: sandbox}
	if o.WorktreePath != "" {
		row.worktreePath = &o.WorktreePath
	}
	createdAt := isoNow()
	if stored != nil {
		row.projectPath, row.taskID, row.cwd, row.worktreePath = stored.ProjectPath, stored.TaskID, stored.Cwd, stored.WorktreePath
		createdAt = stored.CreatedAt
	}
	s := &session{
		h: h, info: base.Apply(agent.Patch{"status": "starting", "statusDetail": agent.Unset}), asks: map[string]chan agent.Answer{},
		queuedCommands: map[string]func() error{}, dirty: map[string]bool{}, removed: map[string]bool{}, createdAt: createdAt,
		row: row, processes: map[*agent.Process]bool{}, instructions: o.Instructions, launchModel: o.Model, background: o.Background,
	}
	if stored != nil {
		for _, n := range storedNodes(id) {
			if n.Kind() == "user_message" && n.Bool("unread") {
				n = n.With(map[string]any{"unread": agent.Unset, "held": true})
			}
			s.nodes = append(s.nodes, n)
		}
		s.seq = stored.Seq
	}
	for _, n := range s.nodes {
		if n.Kind() == "user_message" && n.Bool("held") {
			s.queued = append(s.queued, n)
		}
	}
	s.launchMode = o.Mode
	if s.launchMode == "" {
		s.launchMode = openersMode(id, o)
	}

	h.mu.Lock()
	for _, n := range settled(s.nodes) {
		s.nodeL(n)
	}
	h.sessions[id] = s
	if stored == nil {
		s.flushL()
	}
	resume := o.Resume
	if resume == nil {
		if asid, ok := base["agentSessionId"].(string); ok && asid != "" {
			resume = &agent.Resume{AgentSessionID: asid}
		}
	}
	if o.Resume != nil {
		if o.Resume.Fork {
			s.info["agentSessionId"] = nil
		} else {
			s.info["agentSessionId"] = o.Resume.AgentSessionID
		}
	}
	l := newLatch()
	s.starting = l
	h.mu.Unlock()
	go func() {
		h.launch(s, resume)
		l.finish()
	}()
	if !o.Eager {
		l.wait()
	}
	h.mu.Lock()
	defer h.mu.Unlock()
	return s.snapshotL(), nil
}

func nilIfEmpty(s string) any {
	if s == "" {
		return nil
	}
	return s
}

func taskIDValue(t *int64) any {
	if t == nil {
		return nil
	}
	return *t
}

func reconfigured(row *Row, agentID string, sandbox any) *Row {
	var stored *string
	if sandbox != nil {
		s := mustJSON(sandbox)
		stored = &s
	}
	if row.Agent == agentID && ((row.Sandbox == nil && stored == nil) || (row.Sandbox != nil && stored != nil && *row.Sandbox == *stored)) {
		return row
	}
	next := *row
	next.Agent = agentID
	next.Sandbox = stored
	next.AgentSessionID = nil
	var info map[string]any
	_ = json.Unmarshal([]byte(row.Info), &info)
	if info == nil {
		info = map[string]any{}
	}
	info["agent"], info["sandbox"], info["agentSessionId"] = agentID, sandbox, nil
	next.Info = mustJSON(info)
	_ = saveRow(&next, nil, nil)
	return &next
}

// openersMode: a chat starts in its opener's mode, where both run the same agent.
func openersMode(id string, o StartOptions) string {
	opener := OpenerOf(id, o.ProjectPath, o.TaskID)
	if opener == "" {
		return ""
	}
	host.mu.Lock()
	var info agent.Info
	if s := host.sessions[opener]; s != nil {
		info = s.info.Apply(nil)
	}
	host.mu.Unlock()
	if info == nil {
		if row := storedRow(opener); row != nil {
			info = row.storedInfo()
		}
	}
	if info == nil || info.Str("agent") != o.Agent {
		return ""
	}
	return info.Str("mode")
}

var loggedOut = regexp.MustCompile("(?i)not logged in|please run /login|run `?codex login|invalid api key|authentication_error|unauthorized|\\b401\\b|no api key|credentials? (?:not found|missing)")

type launchError struct {
	msg       string
	loggedOut bool
	sandbox   bool
}

func (e *launchError) Error() string { return e.msg }

const chatSurface = `You are talking with the user in Ouijit Chat, which renders your replies as Markdown. To show the user an image, such as a screenshot or a diagram you made, put it in your reply as a Markdown image with an absolute path: ![what it shows](/absolute/path/to/image.png). An image you only read with a tool is seen by you, not by the user.`

const chatReadOnly = `As Chat at View, you reach every project rather than one: every command that reads or lists works, as do following and unfollowing, your own tags and panels, drafts, and ouijit ask. Commands that move a task or message, answer or interrupt an agent are Forbidden; ask the user to raise Ouijit CLI access to Whole board in Chat's settings. Even then, tasks you start run in your sandbox, and you steer only the agents running in it.`

const cardChatFollows = "You follow the tasks and chats you start, open a chat on or message, and `ouijit chat follow` adds one. Ouijit messages you about them, in messages starting \"Ouijit:\", when one finishes a turn, waits on an approval, changes column or has a hook fail, even while this chat is not on screen. So don't sit waiting on that work: end your turn by saying what you are waiting on. Drop one with `ouijit chat unfollow`.\n\nChat, Ouijit's main chat, may be the one driving you rather than the user, and reads your replies when it does. Either way, say what came of the work in your reply itself."

func cliReference() string {
	b, _ := os.ReadFile(filepath.Join(paths.Home(), ".config", "Ouijit", "ouijit-cli-reference.md"))
	return string(b)
}

func (h *Host) probe(agentID string, fresh bool) agent.Probe {
	h.mu.Lock()
	known, ok := h.probed[agentID]
	h.mu.Unlock()
	if ok && !fresh {
		return known
	}
	driver := agent.Get(agentID)
	if driver == nil {
		return agent.Probe{Installed: false, Problem: "Unknown agent " + agentID}
	}
	probe := driver.Probe()
	h.mu.Lock()
	if probe.Installed && probe.Problem == "" && (probe.LoggedIn == nil || *probe.LoggedIn) {
		h.probed[agentID] = probe
	} else {
		delete(h.probed, agentID)
	}
	h.mu.Unlock()
	return probe
}

func (h *Host) launch(s *session, resume *agent.Resume) {
	h.mu.Lock()
	id := s.id()
	agentID := s.info.Str("agent")
	stopLaunchWatchL(s)
	s.patchL(agent.Patch{"status": "starting", "mcp": agent.Unset, "agentLogin": agent.Unset, "sandboxRefused": agent.Unset})
	h.mu.Unlock()
	driver := agent.Get(agentID)
	var login string
	err := func() error {
		if driver == nil {
			return fmt.Errorf("Unknown agent %s", agentID)
		}
		h.mu.Lock()
		noSandbox := ""
		if spec := sandbox.FromMap(asMap(s.row.sandbox)); spec != nil && spec.Provider == "nono" {
			noSandbox = sandbox.NonoUnsupported()
		}
		unsandboxed := s.info["unsandboxed"] == true
		if noSandbox == "" && unsandboxed {
			s.patchL(agent.Patch{"unsandboxed": agent.Unset})
		}
		h.mu.Unlock()
		if noSandbox != "" && !unsandboxed {
			return &launchError{msg: noSandbox, sandbox: true}
		}
		probe := h.probe(agentID, false)
		if !probe.Installed || probe.Problem != "" {
			if probe.Problem != "" {
				return errors.New(probe.Problem)
			}
			return fmt.Errorf("%s is not installed", driver.Label())
		}
		login = probe.Login
		if probe.LoggedIn != nil && !*probe.LoggedIn {
			return &launchError{msg: driver.Label() + " is not logged in.", loggedOut: true}
		}
		h.mu.Lock()
		if probe.Version != "" {
			s.patchL(agent.Patch{"agentVersion": probe.Version})
		}
		chosenMode := s.launchMode
		if chosenMode == "" && resume != nil {
			chosenMode, _ = s.info["pendingMode"].(string)
			if chosenMode == "" {
				chosenMode = s.info.Str("mode")
			}
		}
		sandboxed := s.row.sandbox != nil && s.info["unsandboxed"] != true
		role := s.info.Str("role")
		instructions := s.instructions
		h.mu.Unlock()
		scope := auth.Host
		if sandboxed {
			scope = auth.Sandbox
		}
		token := auth.Issue(id, scope)
		parts := []string{cliReference()}
		if role == "home" && sandboxed && sandboxAccess(s) == "read" {
			parts = append(parts, chatReadOnly)
		}
		if role == "card" {
			parts = append(parts, cardChatFollows)
		}
		parts = append(parts, chatSurface, instructions)
		var kept []string
		for _, p := range parts {
			if p != "" {
				kept = append(kept, p)
			}
		}
		ds, err := driver.Start(agent.Context{
			Cwd: s.row.cwd, ProjectPath: s.row.projectPath, SessionID: id, Resume: resume, Mode: chosenMode,
			Spawn:  func(sp agent.Spawn) (*agent.Process, error) { return h.spawn(s, token, sp) },
			Launch: func(sp agent.Spawn) (agent.Launch, error) { return h.launchFor(s, token, sp) },
			Sink:   &sink{h: h, s: s, login: login},
			Preferences: agent.Preferences{
				PiApprovals: chatSetting("chat:piApprovals") == "1",
				AcpCommand:  chatSetting("chat:acpCommand"),
			},
			Instructions: strings.Join(kept, "\n\n"),
		})
		if err != nil {
			return err
		}
		h.mu.Lock()
		s.driver = ds
		currentMode := s.info.Str("mode")
		launchModel := s.launchModel
		h.mu.Unlock()
		if ms, ok := ds.(agent.ModeSetter); ok && chosenMode != "" && currentMode != chosenMode {
			if err := ms.SetMode(chosenMode); err != nil {
				return err
			}
		}
		h.mu.Lock()
		if chosenMode != "" {
			s.patchL(agent.Patch{"mode": chosenMode, "pendingMode": nil})
		}
		h.mu.Unlock()
		if launchModel != "" {
			if err := h.chooseModel(s, ds, driver.Label(), launchModel); err != nil {
				return err
			}
			h.mu.Lock()
			s.launchModel = ""
			h.mu.Unlock()
		}
		h.mu.Lock()
		caps := ds.Capabilities()
		caps["commands"] = true
		patch := agent.Patch{"capabilities": caps, "commands": withConversationCommands(s.info["commands"], ds)}
		if s.info.Status() == "starting" {
			patch["status"] = "idle"
		}
		s.patchL(patch)
		held := false
		for _, q := range s.queued {
			if q.Bool("held") {
				held = true
			}
		}
		h.mu.Unlock()
		if held {
			go h.endTurn(s)
		}
		return nil
	}()
	if err == nil {
		return
	}
	detail := err.Error()
	log.Error("chat session failed to start", "id", id, "agent", agentID, "error", detail)
	var le *launchError
	isLaunch := errors.As(err, &le)
	out := (isLaunch && le.loggedOut) || loggedOut.MatchString(detail)
	h.mu.Lock()
	patch := agent.Patch{"status": "error", "statusDetail": detail}
	if out && login != "" {
		patch["agentLogin"] = login
	}
	if isLaunch && le.sandbox {
		patch["sandboxRefused"] = map[string]any{"reason": detail, "platform": platformName()}
	}
	s.patchL(patch)
	s.driver = nil
	h.mu.Unlock()
	auth.Revoke(id)
	if out && login != "" {
		h.watchUntil(s, resume, func() bool {
			probe := h.probe(agentID, true)
			return probe.LoggedIn == nil || *probe.LoggedIn
		})
	}
	if isLaunch && le.sandbox {
		h.mu.Lock()
		s.retryLaunch = func() { h.launch(s, resume) }
		h.mu.Unlock()
		h.watchUntil(s, resume, func() bool { return sandbox.NonoUnsupported() == "" })
	}
}

func platformName() string {
	name := runtime.GOOS
	switch name {
	case "darwin":
		name = "macOS"
	case "linux":
		name = "Linux"
	}
	arch := runtime.GOARCH
	if arch == "amd64" {
		arch = "x64"
	}
	return name + " " + arch
}

func sandboxAccess(s *session) string {
	spec, _ := s.row.sandbox.(map[string]any)
	settings, _ := spec["settings"].(string)
	if v := chatSetting("sandboxCliAccess:" + settings); v != "" {
		return v
	}
	return "all"
}

const modelsWait = 30 * time.Second

func (h *Host) chooseModel(s *session, ds agent.Session, label, wanted string) error {
	fail := func(err error) error {
		_ = ds.Close()
		return err
	}
	ms, ok := ds.(agent.ModelSetter)
	if !ok {
		return fail(fmt.Errorf("%s cannot choose a model here", label))
	}
	deadline := time.Now().Add(modelsWait)
	var models []any
	for {
		h.mu.Lock()
		models, _ = s.info["models"].([]any)
		h.mu.Unlock()
		if len(models) > 0 || time.Now().After(deadline) {
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	if len(models) == 0 {
		return fail(fmt.Errorf("%s did not say which models it has", label))
	}
	asked := strings.ToLower(wanted)
	var ids []string
	for _, m := range models {
		o, _ := m.(map[string]any)
		mid, _ := o["id"].(string)
		mlabel, _ := o["label"].(string)
		ids = append(ids, mid)
		if strings.ToLower(mid) == asked || strings.ToLower(mlabel) == asked {
			if err := ms.SetModel(mid); err != nil {
				return fail(err)
			}
			h.mu.Lock()
			s.patchL(agent.Patch{"model": mid})
			h.mu.Unlock()
			return nil
		}
	}
	return fail(fmt.Errorf("No model called %s for %s. Choose one of: %s", wanted, label, strings.Join(ids, ", ")))
}

const loginCheck = 5 * time.Second

// watchUntil starts the session once ready says it can, and what was sent meanwhile goes to it.
func (h *Host) watchUntil(s *session, resume *agent.Resume, ready func() bool) {
	h.mu.Lock()
	stop := make(chan struct{})
	s.launchWatch = stop
	h.mu.Unlock()
	go func() {
		ticker := time.NewTicker(loginCheck)
		defer ticker.Stop()
		for {
			select {
			case <-stop:
				return
			case <-ticker.C:
			}
			if !ready() {
				continue
			}
			h.mu.Lock()
			if s.launchWatch != stop {
				h.mu.Unlock()
				return
			}
			stopLaunchWatchL(s)
			l := newLatch()
			s.starting = l
			h.mu.Unlock()
			h.launch(s, resume)
			l.finish()
			return
		}
	}()
}

// RunUnsandboxed starts a chat that is waiting for want of a sandbox without one: the user's choice, for this chat alone.
func RunUnsandboxed(id string) error {
	h := host
	h.mu.Lock()
	s := h.sessions[id]
	if s == nil || !truthy(s.info["sandboxRefused"]) || s.retryLaunch == nil {
		h.mu.Unlock()
		return errors.New("This chat is not waiting on a sandbox")
	}
	retry := s.retryLaunch
	stopLaunchWatchL(s)
	s.patchL(agent.Patch{"unsandboxed": true})
	l := newLatch()
	s.starting = l
	h.mu.Unlock()
	go func() {
		retry()
		l.finish()
	}()
	return nil
}

func stopLaunchWatchL(s *session) {
	s.retryLaunch = nil
	if s.launchWatch != nil {
		close(s.launchWatch)
	}
	s.launchWatch = nil
}

// relaunch starts the agent again on its conversation, so it reads its config afresh.
func (h *Host) relaunch(s *session) {
	h.mu.Lock()
	s.relaunchPending = false
	previous := s.driver
	s.driver = nil
	var resume *agent.Resume
	if asid, ok := s.info["agentSessionId"].(string); ok && asid != "" {
		resume = &agent.Resume{AgentSessionID: asid}
	}
	l := newLatch()
	s.starting = l
	h.mu.Unlock()
	if previous != nil {
		_ = previous.Close()
	}
	h.launch(s, resume)
	l.finish()
}

func (h *Host) launchFor(s *session, token string, sp agent.Spawn) (agent.Launch, error) {
	h.mu.Lock()
	var spec *sandbox.Spec
	if s.info["unsandboxed"] != true {
		spec = sandbox.FromMap(asMap(s.row.sandbox))
	}
	id, project, taskID, worktree := s.row.id, s.row.projectPath, s.row.taskID, s.row.worktreePath
	home, background := s.info.Str("role") == "home", s.background
	cwd := sp.Cwd
	if cwd == "" {
		cwd = s.row.cwd
	}
	h.mu.Unlock()

	env := hostEnv(spec)
	if token != "" {
		for k, v := range sessionEnv(id, token, env["PATH"]) {
			env[k] = v
		}
		if spec != nil {
			env["OUIJIT_SANDBOX_REFERENCE_FILE"] = referenceFile(spec)
		}
	}
	for k, v := range sp.Env {
		if v == nil {
			delete(env, k)
		} else {
			env[k] = *v
		}
	}
	l := agent.Launch{File: sp.Command, Args: sp.Args, Cwd: cwd, Env: env}
	if spec == nil || replaying() {
		return replayed(l)
	}
	ctx := sandbox.Context{ProjectPath: project, Settings: spec.Settings, Cwd: cwd, APIPort: api.Port()}
	if taskID != nil {
		n := int(*taskID)
		ctx.TaskID = &n
	}
	if worktree != nil {
		ctx.WorktreePath = *worktree
	}
	if home {
		ctx.ReadPaths = chatReadPaths(background)
	}
	wrapped, dir, err := sandbox.Wrap(*spec, sandbox.Launch{File: l.File, Args: l.Args, Env: l.Env}, ctx)
	if err != nil {
		return agent.Launch{}, &launchError{msg: err.Error(), sandbox: true}
	}
	return agent.Launch{File: wrapped.File, Args: wrapped.Args, Cwd: dir, Env: wrapped.Env}, nil
}

// hostEnv is what an agent starts from; a sandboxed one gets the environment
// ouid was launched with and the shell's PATH, not the secrets the shell exports.
func hostEnv(spec *sandbox.Spec) map[string]string {
	if spec != nil {
		return core.SandboxedEnv()
	}
	core.RefreshUserEnv()
	env := map[string]string{}
	for _, kv := range os.Environ() {
		if k, v, ok := strings.Cut(kv, "="); ok {
			env[k] = v
		}
	}
	return env
}

func sessionEnv(id, token, path string) map[string]string {
	wrapper := paths.WrapperBinDir()
	env := map[string]string{
		"OUIJIT_SESSION_ID":            id,
		"OUIJIT_API_URL":               fmt.Sprintf("http://127.0.0.1:%d", api.Port()),
		"OUIJIT_API_TOKEN":             token,
		"OUIJIT_WRAPPER_DIR":           wrapper,
		"OUIJIT_SHELL_INTEGRATION_DIR": filepath.Join(paths.OuijitDir(), "shell-integration"),
		"PATH":                         wrapper + ":" + path,
		"OUIJIT_USER_DATA":             paths.UserData(),
	}
	agentSocket := filepath.Join(paths.OuidDir(), "agent.sock")
	if _, err := os.Readlink(agentSocket); err == nil {
		env["SSH_AUTH_SOCK"] = agentSocket
	}
	return env
}

// referenceFile is the CLI reference for the sandbox's backend and CLI access,
// so an agent is not told of commands it will be refused.
func referenceFile(spec *sandbox.Spec) string {
	access := chatSetting("sandboxCliAccess:" + spec.Settings)
	if access != "read" && access != "task" && access != "all" {
		access = "read"
		if spec.Settings == HomeChatDir() {
			access = "all"
		}
	}
	return filepath.Join(paths.OuijitDir(), fmt.Sprintf("ouijit-cli-reference-%s-%s.md", spec.Provider, access))
}

func (h *Host) spawn(s *session, token string, sp agent.Spawn) (*agent.Process, error) {
	l, err := h.launchFor(s, token, sp)
	if err != nil {
		return nil, err
	}
	log.Info("spawning agent", "id", s.row.id, "file", l.File)
	p, err := agent.StartProcess(l)
	if err != nil {
		return nil, err
	}
	h.mu.Lock()
	s.processes[p] = true
	h.mu.Unlock()
	go func() {
		<-p.Done()
		h.mu.Lock()
		delete(s.processes, p)
		h.mu.Unlock()
	}()
	return p, nil
}
