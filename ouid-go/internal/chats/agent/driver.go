package agent

// Sink is how a driver reports. Node ids are the driver's and must be stable
// across a resume where the agent's history gives it ids. Its calls come in
// the order the agent said things, and none may be made while the host waits
// on the same driver.
type Sink interface {
	Node(n Node)
	Append(id, field, delta string)
	Remove(ids []string)
	// Read says the agent has taken in a message sent while it was busy.
	Read(userMessageID string)
	Session(p Patch)
	// Ask blocks on a person, and returns the first answer, or Cancel if the session ends first.
	Ask(request Node) Answer
	// History replaces the transcript with the agent's own record, for a resume; an empty one is ignored.
	History(nodes []Node)
	// Reset says the agent dropped its conversation: the transcript starts over.
	Reset()
	Log(message string, kv ...any)
	// Relaunch starts the agent again on this conversation once its turn is over.
	Relaunch()
}

// Spawn is a process a driver asks for; the host completes its environment and sandbox.
type Spawn struct {
	Command string             `json:"command"`
	Args    []string           `json:"args"`
	Env     map[string]*string `json:"env,omitempty"`
	Cwd     string             `json:"cwd,omitempty"`
}

type Resume struct {
	AgentSessionID string `json:"agentSessionId"`
	Fork           bool   `json:"fork"`
}

type Preferences struct {
	PiApprovals bool   `json:"piApprovals"`
	AcpCommand  string `json:"acpCommand"`
}

type Context struct {
	Cwd         string
	ProjectPath string
	SessionID   string
	Resume      *Resume
	Mode        string
	Spawn       func(Spawn) (*Process, error)
	// Launch is the command Spawn would run, for a driver whose process starts elsewhere.
	Launch       func(Spawn) (Launch, error)
	Sink         Sink
	Instructions string
	Preferences  Preferences
}

// Session is a running agent. Optional abilities are the interfaces below.
type Session interface {
	Capabilities() map[string]any
	Prompt(in UserInput) error
	// Send delivers mid-turn; only called where steer or queue is supported.
	Send(in UserInput, delivery string) error
	Interrupt() error
	// Close stops the agent process. Safe to call twice.
	Close() error
}

type ModelSetter interface{ SetModel(model string) error }
type EffortSetter interface{ SetEffort(effort string) error }
type ModeSetter interface{ SetMode(mode string) error }

// ModeMidTurner says whether a new mode is taken during a turn.
type ModeMidTurner interface{ ModeMidTurn() bool }
type Rewinder interface {
	Rewind(userMessageID string) error
}
type Compacter interface {
	Compact(instructions string) error
}
type BackgroundStopper interface{ StopBackground(taskID string) error }
type BackgroundReader interface {
	BackgroundOutput(taskID string) (string, error)
}
type Clearer interface{ Clear() error }

// Mcp manages the agent's MCP servers; sign-in returns the page to open, or "" where the agent opens it.
type Mcp interface {
	Mcp(action map[string]any) (string, error)
}

type Probe struct {
	Installed bool   `json:"installed"`
	Version   string `json:"version,omitempty"`
	Problem   string `json:"problem,omitempty"`
	LoggedIn  *bool  `json:"loggedIn,omitempty"`
	Login     string `json:"login,omitempty"`
	CheckedAt int64  `json:"checkedAt,omitempty"`
}

type Driver interface {
	ID() string
	Label() string
	Probe() Probe
	Start(ctx Context) (Session, error)
}

// OneShotter is a driver whose agent answers one prompt on stdout and exits.
type OneShotter interface {
	OneShot(prompt string) *Spawn
}

var drivers = map[string]Driver{}

func Register(d Driver) { drivers[d.ID()] = d }

func Get(id string) Driver { return drivers[id] }
