package terminals

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/ouijit/ouijit/ouid-go/internal/paths"
)

// Options are a terminal as it was asked for, less its sandbox placement.
// The JSON is src/types.ts's PtySpawnOptions, as the TypeScript ouid writes it
// into a terminal record, so either server reads the other's.
type Options struct {
	Cwd          string            `json:"cwd"`
	ProjectPath  string            `json:"projectPath,omitempty"`
	Command      string            `json:"command,omitempty"`
	Cols         int               `json:"cols,omitempty"`
	Rows         int               `json:"rows,omitempty"`
	Label        string            `json:"label,omitempty"`
	TaskID       *int              `json:"taskId,omitempty"`
	WorktreePath string            `json:"worktreePath,omitempty"`
	IsRunner     bool              `json:"isRunner,omitempty"`
	ParentPtyID  string            `json:"parentPtyId,omitempty"`
	AskID        string            `json:"askId,omitempty"`
	Env          map[string]string `json:"env,omitempty"`
}

func (o Options) project() string {
	if o.ProjectPath != "" {
		return o.ProjectPath
	}
	return o.Cwd
}

// Sandbox is where a session runs: a backend, under the settings kept against
// a project's path or Chat's folder. A host session has none.
type Sandbox struct {
	Provider string `json:"provider"`
	Settings string `json:"settings"`
}

// Record is what ouid keeps on disk for each terminal it runs
// (src/ouid/terminalRecords.ts), so a restarted ouid can reattach to its
// holder and one after a reboot can start it again in the same place.
type Record struct {
	PtyID        string   `json:"ptyId"`
	Options      Options  `json:"options"`
	Sandbox      *Sandbox `json:"sandbox"`
	Label        string   `json:"label"`
	Command      string   `json:"command"`
	HolderSocket string   `json:"holderSocket"`
	Token        string   `json:"token"`
	Scope        string   `json:"scope"`
	ResumeToken  string   `json:"resumeToken"`
	Cols         int      `json:"cols"`
	Rows         int      `json:"rows"`
	CreatedAt    string   `json:"createdAt"`
}

// A saved screen is what a fresh shell is shown under after a reboot, not a log.
const screenBytes = 256 * 1024

var safeID = regexp.MustCompile(`^[\w.-]+$`)

func recordsDir() string {
	return paths.MustPrivate(filepath.Join(paths.OuidDir(), "terminals"))
}

func recordFile(ptyID, ext string) (string, error) {
	if !safeID.MatchString(ptyID) {
		return "", fmt.Errorf("Bad terminal id: %s", ptyID)
	}
	return filepath.Join(recordsDir(), ptyID+"."+ext), nil
}

func writePrivate(target string, data []byte) error {
	tmp := target + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, target)
}

func saveRecord(r *Record) {
	file, err := recordFile(r.PtyID, "json")
	if err != nil {
		return
	}
	b, _ := json.Marshal(r)
	if err := writePrivate(file, b); err != nil {
		log.Warn("terminal record not saved", "ptyId", r.PtyID, "error", err.Error())
	}
}

func loadRecords() []*Record {
	dir := recordsDir()
	entries, _ := os.ReadDir(dir)
	var out []*Record
	for _, e := range entries {
		if !strings.HasSuffix(e.Name(), ".json") {
			continue
		}
		b, err := os.ReadFile(filepath.Join(dir, e.Name()))
		if err != nil {
			continue
		}
		var r Record
		if json.Unmarshal(b, &r) == nil && r.PtyID != "" {
			out = append(out, &r)
		}
	}
	return out
}

func saveScreen(ptyID string, output []byte) {
	file, err := recordFile(ptyID, "screen")
	if err != nil {
		return
	}
	if len(output) > screenBytes {
		output = output[len(output)-screenBytes:]
	}
	_ = writePrivate(file, output)
}

func loadScreen(ptyID string) string {
	file, err := recordFile(ptyID, "screen")
	if err != nil {
		return ""
	}
	b, err := os.ReadFile(file)
	if err != nil {
		return ""
	}
	return strings.ToValidUTF8(string(b), "\uFFFD")
}

func forgetRecord(ptyID string) {
	for _, ext := range []string{"json", "screen"} {
		if file, err := recordFile(ptyID, ext); err == nil {
			_ = os.Remove(file)
		}
	}
}
