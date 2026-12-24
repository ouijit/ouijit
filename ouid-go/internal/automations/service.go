package automations

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/api"
	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
	"github.com/ouijit/ouijit/ouid-go/internal/logx"
	"github.com/ouijit/ouijit/ouid-go/internal/store"
	"github.com/ouijit/ouijit/ouid-go/internal/systemtrash"
)

var log = logx.Scope("automations")

// Input is a create or edit body. A nil field is not given; Command and
// StartIn given as "" or null remove them.
type Input struct {
	Name         *string
	Instructions *string
	Command      *string
	Triggers     []Trigger
	HasTriggers  bool
	Project      *string
	HasProject   bool
	StartIn      *string
	HasStartIn   bool
	Sandbox      string
	Agent        string
	Cap          *float64
	TimeLimit    *float64
	HasCommand   bool
}

func inputFrom(body map[string]any) (Input, error) {
	var in Input
	text := func(key string) *string {
		if s, ok := body[key].(string); ok {
			return &s
		}
		return nil
	}
	orNull := func(key string) (*string, bool) {
		v, given := body[key]
		if !given {
			return nil, false
		}
		s, _ := v.(string)
		if s == "" {
			return nil, true
		}
		return &s, true
	}
	number := func(key string) *float64 {
		v, given := body[key]
		if !given || v == nil {
			return nil
		}
		var n float64
		switch x := v.(type) {
		case float64:
			n = x
		case string:
			if _, err := fmt.Sscanf(strings.TrimSpace(x), "%g", &n); err != nil {
				n = math.NaN()
			}
		default:
			n = math.NaN()
		}
		return &n
	}
	in.Name = text("name")
	in.Instructions = text("instructions")
	in.Command, in.HasCommand = orNull("command")
	in.Project, in.HasProject = orNull("project")
	in.StartIn, in.HasStartIn = orNull("startIn")
	if s := text("sandbox"); s != nil {
		in.Sandbox = *s
	}
	if s := text("agent"); s != nil {
		in.Agent = *s
	}
	in.Cap = number("cap")
	in.TimeLimit = number("timeLimit")
	if raw, ok := body["triggers"].([]any); ok {
		b, _ := json.Marshal(raw)
		if err := json.Unmarshal(b, &in.Triggers); err != nil {
			return in, api.Errorf(400, "Not a trigger: %s", err.Error())
		}
		if in.Triggers == nil {
			in.Triggers = []Trigger{}
		}
		in.HasTriggers = true
	}
	return in, nil
}

func checkTriggers(triggers []Trigger) error {
	endpoints := 0
	for _, t := range triggers {
		switch t.Kind {
		case "schedule":
			switch {
			case t.Every != nil:
				if *t.Every != math.Trunc(*t.Every) || *t.Every < 1 {
					return api.Errorf(400, "Not an interval")
				}
			case t.At != nil:
				if !clockAt.MatchString(*t.At) {
					return api.Errorf(400, "Not a time: %s", *t.At)
				}
			case t.Cron != nil:
				if _, err := parseCron(*t.Cron); err != nil {
					return api.Errorf(400, "%s", err.Error())
				}
			default:
				return api.Errorf(400, "A schedule needs every, at or cron")
			}
		case "event":
			if !oneOf(eventKinds, t.On) {
				return api.Errorf(400, "Not an event: %s", t.On)
			}
			if t.To != "" && !oneOf(columns, t.To) {
				return api.Errorf(400, "Not a column: %s", t.To)
			}
			if t.Hook != "" && !oneOf(hooks, t.Hook) {
				return api.Errorf(400, "Not a hook: %s", t.Hook)
			}
			if t.Change != "" && !oneOf(prChanges, t.Change) {
				return api.Errorf(400, "Not a change: %s", t.Change)
			}
		case "endpoint":
			endpoints++
		default:
			return api.Errorf(400, "Not a trigger: %s", t.Kind)
		}
	}
	if endpoints > 1 {
		return api.Errorf(400, "An automation has at most one endpoint")
	}
	return nil
}

func checkProject(p *string) error {
	if p == nil || *p == "" {
		return nil
	}
	for _, known := range allProjects() {
		if known.Path == *p {
			return nil
		}
	}
	return api.Errorf(400, "Not a project on this machine: %s", *p)
}

func setting(key string) string {
	v, _ := store.GlobalSetting(key)
	return v
}

// defaultAgent is its project's task agent, or for one standing alone Chat's.
func defaultAgent(project *string) string {
	if project == nil {
		if a := setting("homeChat:agent"); oneOf(agentIDs, a) {
			return a
		}
		return "claude"
	}
	var opening map[string]any
	_ = json.Unmarshal([]byte(setting("chat:taskStart:"+*project)), &opening)
	agent, _ := opening["agent"].(string)
	_, hasHooks := opening["chatHooks"]
	_, setup := opening["setup"]
	_, first := opening["firstMessage"]
	// Before the app had a task agent, every save wrote one, Claude unless picked otherwise.
	legacy := !hasHooks && (setup || first)
	if oneOf(agentIDs, agent) && !(legacy && agent == "claude") {
		return agent
	}
	if a := setting("chat:taskAgent"); oneOf(agentIDs, a) {
		return a
	}
	return "claude"
}

func runsIn(d *Definition) string {
	if d.Sandbox != "default" {
		return d.Sandbox
	}
	key := "homeChat:sandbox"
	if d.Project != nil {
		key = "defaultSandbox:" + *d.Project
	}
	if s := setting(key); oneOf(sandboxIDs, s) {
		return s
	}
	return "none"
}

func sandboxSpec(d *Definition) map[string]any {
	provider := runsIn(d)
	if provider == "none" {
		return nil
	}
	settings := d.projectPath()
	if settings == "" {
		settings = filepath.Join(homeDir(), "Ouijit", "chat")
	}
	return map[string]any{"provider": provider, "settings": settings}
}

func homeDir() string {
	h, _ := os.UserHomeDir()
	return h
}

func startIn(d *Definition) string {
	if d.Project != nil {
		return *d.Project
	}
	if d.StartIn != "" {
		return d.StartIn
	}
	return automationDir(d.ID)
}

func requireDefinition(id string) (*Definition, error) {
	d, err := readDefinition(id)
	if err != nil {
		return nil, err
	}
	if d == nil {
		return nil, api.Errorf(404, "No automation %s", id)
	}
	return d, nil
}

func checkSandbox(s string) (string, error) {
	if s == "" || s == "default" {
		return "default", nil
	}
	if !oneOf(sandboxIDs, s) {
		return "", api.Errorf(400, "Not a sandbox: %s", s)
	}
	return s, nil
}

func positive(v *float64, fallback int) (int, error) {
	if v == nil {
		return fallback, nil
	}
	if *v != math.Trunc(*v) || *v < 1 {
		return 0, api.Errorf(400, "Not a positive whole number: %s", jsNumber(*v))
	}
	return int(*v), nil
}

func jsNumber(f float64) string {
	if math.IsNaN(f) {
		return "NaN"
	}
	b, _ := json.Marshal(f)
	return string(b)
}

func trimmed(s *string) string {
	if s == nil {
		return ""
	}
	return strings.TrimSpace(*s)
}

func createAutomation(in Input, paused, draft bool) (*Definition, error) {
	name := trimmed(in.Name)
	if name == "" {
		return nil, api.Errorf(400, "An automation needs a name")
	}
	instructions, command := trimmed(in.Instructions), trimmed(in.Command)
	if instructions == "" && command == "" {
		return nil, api.Errorf(400, "An automation needs a command, instructions, or both")
	}
	triggers := in.Triggers
	if triggers == nil {
		triggers = []Trigger{}
	}
	if err := checkTriggers(triggers); err != nil {
		return nil, err
	}
	if err := checkProject(in.Project); err != nil {
		return nil, err
	}
	if in.Agent != "" && !oneOf(agentIDs, in.Agent) {
		return nil, api.Errorf(400, "Not an agent: %s", in.Agent)
	}
	sandbox, err := checkSandbox(in.Sandbox)
	if err != nil {
		return nil, err
	}
	capN, err := positive(in.Cap, defaultCap)
	if err != nil {
		return nil, err
	}
	limit, err := positive(in.TimeLimit, defaultTimeLimit)
	if err != nil {
		return nil, err
	}
	agent := in.Agent
	if agent == "" {
		agent = defaultAgent(in.Project)
	}
	state := "active"
	if draft {
		state = "draft"
	} else if paused {
		state = "paused"
	}
	d := &Definition{
		ID:           freeID(name),
		Name:         name,
		Project:      in.Project,
		Triggers:     triggers,
		Agent:        agent,
		Sandbox:      sandbox,
		State:        state,
		Cap:          capN,
		TimeLimit:    limit,
		Command:      command,
		Instructions: instructions,
	}
	if d.Project == nil && in.StartIn != nil {
		d.StartIn = *in.StartIn
	}
	if err := writeDefinition(d); err != nil {
		return nil, err
	}
	if state == "active" {
		now := time.Now().UnixMilli()
		updateState(d.ID, func(s *stateRow) { s.ScheduledThrough = &now })
	}
	announce()
	return d, nil
}

func editAutomation(id string, in Input) (*Definition, error) {
	d, err := requireDefinition(id)
	if err != nil {
		return nil, err
	}
	if in.HasTriggers {
		if err := checkTriggers(in.Triggers); err != nil {
			return nil, err
		}
	}
	if in.HasProject {
		if err := checkProject(in.Project); err != nil {
			return nil, err
		}
	}
	if in.Agent != "" && !oneOf(agentIDs, in.Agent) {
		return nil, api.Errorf(400, "Not an agent: %s", in.Agent)
	}
	if in.Name != nil && strings.TrimSpace(*in.Name) == "" {
		return nil, api.Errorf(400, "An automation needs a name")
	}
	next := *d
	if in.HasProject {
		next.Project = in.Project
	}
	switch {
	case next.Project != nil:
		next.StartIn = ""
	case in.HasStartIn:
		next.StartIn = ""
		if in.StartIn != nil {
			next.StartIn = *in.StartIn
		}
	}
	if in.Name != nil {
		next.Name = strings.TrimSpace(*in.Name)
	}
	if in.Instructions != nil {
		next.Instructions = strings.TrimSpace(*in.Instructions)
	}
	if in.HasCommand {
		next.Command = trimmed(in.Command)
	}
	if in.HasTriggers {
		next.Triggers = in.Triggers
	}
	if in.Agent != "" {
		next.Agent = in.Agent
	}
	if in.Sandbox != "" {
		if next.Sandbox, err = checkSandbox(in.Sandbox); err != nil {
			return nil, err
		}
	}
	if next.Cap, err = positive(in.Cap, d.Cap); err != nil {
		return nil, err
	}
	if next.TimeLimit, err = positive(in.TimeLimit, d.TimeLimit); err != nil {
		return nil, err
	}
	if next.Instructions == "" && next.Command == "" {
		return nil, api.Errorf(400, "An automation needs a command, instructions, or both")
	}
	if err := writeDefinition(&next); err != nil {
		return nil, err
	}
	announce()
	return &next, nil
}

func setStoredState(id, state string) (*Definition, error) {
	d, err := requireDefinition(id)
	if err != nil {
		return nil, err
	}
	d.State = state
	if err := writeDefinition(d); err != nil {
		return nil, err
	}
	if state == "active" {
		now := time.Now().UnixMilli()
		updateState(id, func(s *stateRow) {
			s.Failures, s.FailingSince, s.FailingSeen, s.Reason, s.ScheduledThrough = 0, nil, nil, nil, &now
		})
	}
	announce()
	return d, nil
}

func deleteAutomation(id string) (any, error) {
	if _, err := requireDefinition(id); err != nil {
		return nil, err
	}
	stopRun(id, "Deleted")
	for _, r := range runsPage(id, math.MaxInt32, true, nil) {
		if r.SessionID != nil {
			DeleteChat(*r.SessionID)
		}
	}
	deleteRows(id)
	_ = systemtrash.Move(automationDir(id))
	announce()
	return map[string]any{"deleted": id}, nil
}

func setNotes(id, notes string) error {
	if _, err := requireDefinition(id); err != nil {
		return err
	}
	if err := writeNotes(id, notes); err != nil {
		return err
	}
	announce()
	return nil
}

func restoreNotes(id, runID string) error {
	r := getRun(runID)
	if r == nil || r.AutomationID != id {
		return api.Errorf(404, "No run %s", runID)
	}
	before := ""
	if r.NotesBefore != nil {
		before = *r.NotesBefore
	}
	return setNotes(id, before)
}

type Summary struct {
	ID            string  `json:"id"`
	Name          string  `json:"name"`
	Project       *string `json:"project"`
	Folder        string  `json:"folder"`
	State         string  `json:"state"`
	Next          *int64  `json:"next"`
	Last          *int64  `json:"last"`
	WaitingOn     *string `json:"waitingOn"`
	FailingUnseen bool    `json:"failingUnseen"`
	NeedsYou      bool    `json:"needsYou"`
}

type KeptStatus struct {
	Since    *int64 `json:"since"`
	Restarts int    `json:"restarts"`
	Detail   string `json:"detail,omitempty"`
}

type TriggerView struct {
	Trigger
	Words   string      `json:"words"`
	Next    *int64      `json:"next,omitempty"`
	CLI     string      `json:"cli,omitempty"`
	Address string      `json:"address,omitempty"`
	Kept    *KeptStatus `json:"kept,omitempty"`
}

type View struct {
	Summary
	Triggers     []TriggerView `json:"triggers"`
	Agent        string        `json:"agent"`
	Sandbox      string        `json:"sandbox"`
	RunsIn       string        `json:"runsIn"`
	StartIn      string        `json:"startIn"`
	Cap          int           `json:"cap"`
	TimeLimit    int           `json:"timeLimit"`
	Command      *string       `json:"command"`
	Instructions string        `json:"instructions"`
	Notes        string        `json:"notes"`
	Reason       *string       `json:"reason"`
	Failures     int           `json:"failures"`
	LastOutcome  *string       `json:"lastOutcome"`
	LastSummary  *string       `json:"lastSummary"`
	Secret       string        `json:"secret,omitempty"`
}

func stateOf(d *Definition, failures int) string {
	switch {
	case d.State == "draft":
		return "draft"
	case isRunning(d.ID):
		return "running"
	case d.State == "failed" || d.State == "paused":
		return d.State
	case failures > 0 || keptRestarting(d.ID):
		return "degraded"
	}
	return "active"
}

func nextScheduled(d *Definition, state string, now time.Time) *int64 {
	if state != "active" && state != "degraded" {
		return nil
	}
	var soonest *int64
	for _, t := range d.Triggers {
		if !t.isSchedule() {
			continue
		}
		if at, ok := nextRunMs(t, now); ok && (soonest == nil || at < *soonest) {
			soonest = &at
		}
	}
	return soonest
}

func summarize(d *Definition, now time.Time) Summary {
	s := getState(d.ID)
	state := stateOf(d, s.Failures)
	var last *int64
	if r := lastRun(d.ID); r != nil {
		last = &r.StartedAt
	}
	waitingOn := waitingRun(d.ID)
	failing := d.State == "failed" || s.Failures > 0
	unseen := failing && s.FailingSince != nil && (s.FailingSeen == nil || *s.FailingSeen < *s.FailingSince)
	return Summary{
		ID:            d.ID,
		Name:          d.Name,
		Project:       d.Project,
		Folder:        automationDir(d.ID),
		State:         state,
		Next:          nextScheduled(d, state, now),
		Last:          last,
		WaitingOn:     waitingOn,
		FailingUnseen: unseen,
		NeedsYou:      waitingOn != nil || unseen,
	}
}

func projectNamer() func(string) string {
	names := map[string]string{}
	for _, p := range allProjects() {
		names[p.Path] = p.Name
	}
	return func(p string) string {
		if n, ok := names[p]; ok {
			return n
		}
		return filepath.Base(p)
	}
}

func projectName(p string) string { return projectNamer()(p) }

func viewOf(d *Definition) View {
	now := time.Now()
	summary := summarize(d, now)
	s := getState(d.ID)
	last := lastRun(d.ID)
	name := projectNamer()
	triggers := make([]TriggerView, 0, len(d.Triggers))
	for _, t := range d.Triggers {
		v := TriggerView{Trigger: t, Words: triggerWords(t, name)}
		if t.isSchedule() && summary.Next != nil {
			if at, ok := nextRunMs(t, now); ok {
				v.Next = &at
			}
		}
		if t.Kind == "endpoint" {
			v.CLI = "ouijit automation trigger " + d.ID + " --payload - --id <key>"
			if t.URL != "" {
				v.Address = addressOf(d.ID, t.URL)
			}
			if t.KeepRunning != "" {
				k := keptStatus(d.ID)
				v.Kept = &k
			}
		}
		triggers = append(triggers, v)
	}
	view := View{
		Summary:      summary,
		Triggers:     triggers,
		Agent:        d.Agent,
		Sandbox:      d.Sandbox,
		RunsIn:       runsIn(d),
		StartIn:      startIn(d),
		Cap:          d.Cap,
		TimeLimit:    d.TimeLimit,
		Instructions: d.Instructions,
		Notes:        readNotes(d.ID),
		Failures:     s.Failures,
	}
	if d.Command != "" {
		view.Command = &d.Command
	}
	if last != nil {
		view.LastOutcome, view.LastSummary = &last.Outcome, last.Summary
	}
	if summary.State == "degraded" || summary.State == "failed" {
		view.Reason = s.Reason
		if view.Reason == nil && last != nil {
			view.Reason = last.Summary
		}
	}
	return view
}

func listAutomations(projectFilter string, standalone bool) []Summary {
	now := time.Now()
	out := []Summary{}
	for _, d := range listDefinitions() {
		if d.State == "draft" {
			continue
		}
		if projectFilter != "" && d.projectPath() != projectFilter {
			continue
		}
		if projectFilter == "" && standalone && d.Project != nil {
			continue
		}
		out = append(out, summarize(d, now))
	}
	sort.SliceStable(out, func(i, j int) bool {
		a, b := strings.ToLower(out[i].Name), strings.ToLower(out[j].Name)
		if a != b {
			return a < b
		}
		return out[i].Name < out[j].Name
	})
	return out
}

// keyShown hides a key Ouijit made up, as a schedule's or Run now's, which says nothing the words don't.
func keyShown(source, key string) *string {
	if strings.HasPrefix(key, source+":") {
		return nil
	}
	return &key
}

type Caller struct {
	Session    *string `json:"session"`
	Run        *string `json:"run"`
	Automation *string `json:"automation"`
}

func callerFrom(session, run, automation *string) *Caller {
	if session == nil && run == nil && automation == nil {
		return nil
	}
	return &Caller{Session: session, Run: run, Automation: automation}
}

type RunView struct {
	ID           string  `json:"id"`
	AutomationID string  `json:"automationId"`
	SessionID    *string `json:"sessionId"`
	Trial        bool    `json:"trial"`
	StartedAt    int64   `json:"startedAt"`
	EndedAt      *int64  `json:"endedAt"`
	Outcome      string  `json:"outcome"`
	Summary      *string `json:"summary"`
	Woke         string  `json:"woke"`
	WokeSource   *string `json:"wokeSource"`
	WokeKey      *string `json:"wokeKey"`
	More         int     `json:"more"`
	Waiting      bool    `json:"waiting"`
	Output       *string `json:"output"`
	ExitCode     *int    `json:"exitCode"`
	Caller       *Caller `json:"caller"`
}

func runView(r *runRow) RunView {
	deliveries := deliveriesOfRun(r.ID)
	v := RunView{
		ID:           r.ID,
		AutomationID: r.AutomationID,
		SessionID:    r.SessionID,
		Trial:        r.Trial != 0,
		StartedAt:    r.StartedAt,
		EndedAt:      r.EndedAt,
		Outcome:      r.Outcome,
		Summary:      r.Summary,
		Woke:         "Run now",
		Output:       r.Output,
		ExitCode:     r.ExitCode,
		Caller:       callerFrom(r.CallerSession, r.CallerRun, r.CallerAutomation),
	}
	if w := waitingRun(r.AutomationID); w != nil && *w == r.ID {
		v.Waiting = true
	}
	if len(deliveries) > 0 {
		first := deliveries[0]
		v.Woke, v.WokeSource, v.WokeKey = first.Words, &first.Source, keyShown(first.Source, first.Key)
		v.More = len(deliveries) - 1
	}
	return v
}

func runsOf(id string, limit int, before *string) ([]RunView, error) {
	d, err := requireDefinition(id)
	if err != nil {
		return nil, err
	}
	// A draft's only runs are its trials, which are what its card shows.
	out := []RunView{}
	for _, r := range runsPage(id, limit, d.State == "draft", before) {
		out = append(out, runView(r))
	}
	return out, nil
}

type DeliveryView struct {
	ID     int64   `json:"id"`
	At     int64   `json:"at"`
	Source string  `json:"source"`
	Key    string  `json:"key"`
	Words  string  `json:"words"`
	Status string  `json:"status"`
	RunID  *string `json:"runId"`
	Caller *Caller `json:"caller"`
}

func deliveriesOf(id string, limit int) ([]DeliveryView, error) {
	if _, err := requireDefinition(id); err != nil {
		return nil, err
	}
	out := []DeliveryView{}
	for _, d := range deliveriesPage(id, limit, nil) {
		out = append(out, DeliveryView{
			ID: d.ID, At: d.At, Source: d.Source, Key: d.Key, Words: d.Words, Status: d.Status, RunID: d.RunID,
			Caller: callerFrom(d.CallerSession, d.CallerRun, d.CallerAutomation),
		})
	}
	return out, nil
}

type Original struct {
	At  int64 `json:"at"`
	Ran bool  `json:"ran"`
}

type SkippedView struct {
	ID       int64     `json:"id"`
	At       int64     `json:"at"`
	Words    string    `json:"words"`
	Key      *string   `json:"key"`
	Reason   string    `json:"reason"`
	Original *Original `json:"original"`
}

func skippedOf(id string, since *int64) ([]SkippedView, error) {
	if _, err := requireDefinition(id); err != nil {
		return nil, err
	}
	out := []SkippedView{}
	for _, d := range skippedDeliveries(id, since, 500) {
		v := SkippedView{ID: d.ID, At: d.At, Words: d.Words, Key: keyShown(d.Source, d.Key), Reason: "capped"}
		if d.Status == "duplicate" {
			v.Reason = "duplicate"
		}
		if d.OriginalAt != nil {
			v.Original = &Original{At: *d.OriginalAt}
			if d.OriginalStarted != nil {
				v.Original = &Original{At: *d.OriginalStarted, Ran: true}
			}
		}
		out = append(out, v)
	}
	return out, nil
}

// seeAutomation takes a failing automation out of Inbox until its state next changes.
func seeAutomation(id string) (Summary, error) {
	d, err := requireDefinition(id)
	if err != nil {
		return Summary{}, err
	}
	if getState(id).FailingSince != nil {
		now := time.Now().UnixMilli()
		updateState(id, func(s *stateRow) { s.FailingSeen = &now })
		announce()
	}
	return summarize(d, time.Now()), nil
}

func hashSecret(secret string) string {
	sum := sha256.Sum256([]byte(secret))
	return hex.EncodeToString(sum[:])
}

// rotateSecret makes a new secret for the URL, shown this once; only its hash is kept.
func rotateSecret(id string) (map[string]string, error) {
	if _, err := requireDefinition(id); err != nil {
		return nil, err
	}
	b := make([]byte, 24)
	_, _ = rand.Read(b)
	secret := "ouat_" + base64.RawURLEncoding.EncodeToString(b)
	hash := hashSecret(secret)
	updateState(id, func(s *stateRow) { s.SecretHash = &hash })
	return map[string]string{"secret": secret}, nil
}

func newUUID() string {
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	h := hex.EncodeToString(b)
	return h[:8] + "-" + h[8:12] + "-" + h[12:16] + "-" + h[16:20] + "-" + h[20:]
}

// announce must be called holding none of this package's locks.
func announce() {
	syncKept()
	syncEndpoints()
	resetScheduler()
	ipc.Push("automations:changed")
}
