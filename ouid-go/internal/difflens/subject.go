package difflens

import (
	"context"
	"database/sql"
	"errors"
	"github.com/ouijit/ouijit/ouid-go/internal/gitdiff"
	"sync"

	"github.com/ouijit/ouijit/ouid-go/internal/analysis"
	"github.com/ouijit/ouijit/ouid-go/internal/core"
	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
	"github.com/ouijit/ouijit/ouid-go/internal/logx"
	"github.com/ouijit/ouijit/ouid-go/internal/projects"
	"github.com/ouijit/ouijit/ouid-go/internal/store"
)

var log = logx.Scope("lens")

// Subject is what a pull request's diff and a worktree's differ on; reading
// and writing a lens is the same procedure for both.
type Subject interface {
	ProjectPath() string
	// Key is opaque to the store, and names the diff a pane matches on.
	Key() string
	EmptyMessage() string
	ListFiles() ([]gitdiff.ChangedFile, error)
	DiffFor(file gitdiff.ChangedFile) *gitdiff.FileDiff
	// Pin is compared with the stored one, never parsed; files are ones the
	// caller has already listed, or nil.
	Pin(files []gitdiff.ChangedFile) string
	// DropWhenStale is a pull request's choice, whose hunks a force-push
	// removes; a worktree keeps drawing a drifted lens.
	DropWhenStale() bool
	Describe() Description
}

type Running struct {
	LensID   string  `json:"lensId"`
	LensName string  `json:"lensName"`
	Since    *string `json:"since"`
	Live     bool    `json:"live"`
}

type StoredLens struct {
	Groups   []Group  `json:"groups"`
	LensID   *string  `json:"lensId"`
	LensName *string  `json:"lensName"`
	Stale    bool     `json:"stale"`
	Omitted  int      `json:"omitted"`
	Running  *Running `json:"running"`
}

type Result struct {
	Success bool   `json:"success"`
	Error   string `json:"error,omitempty"`
}

// live says which runs this process started: a row still marked running with
// none here was interrupted by a quit, and can be offered again.
var (
	liveMu sync.Mutex
	live   = map[string]*liveRun{}
)

type liveRun struct {
	lensID string
	cancel context.CancelFunc
}

func runKey(s Subject) string { return s.ProjectPath() + "\x00" + s.Key() }

func liveLens(s Subject) string {
	liveMu.Lock()
	defer liveMu.Unlock()
	if run := live[runKey(s)]; run != nil {
		return run.lensID
	}
	return ""
}

// AbortRuns stops every agent writing a lens, and leaves their rows marked so
// the next start reports them interrupted.
func AbortRuns() {
	liveMu.Lock()
	defer liveMu.Unlock()
	for key, run := range live {
		run.cancel()
		delete(live, key)
	}
}

func init() {
	core.AtStop(30, func(core.How) { AbortRuns() })
}

func announce(s Subject) {
	ipc.Push("lens:changed", struct {
		ProjectPath string `json:"projectPath"`
		SubjectKey  string `json:"subjectKey"`
	}{s.ProjectPath(), s.Key()})
}

type lensRow struct {
	pin, groups, lensID, lensName, runningLensID, runningSince sql.NullString
	omitted                                                    int
}

func ptr(s sql.NullString) *string {
	if !s.Valid {
		return nil
	}
	return &s.String
}

// ReadLens is nil only when nothing has been written. A stale lens still
// comes back named where its groups are dropped, so it can be written again.
func ReadLens(s Subject) (*StoredLens, error) {
	var row lensRow
	err := store.DB().QueryRow(`SELECT pin, groups, lens_id, lens_name, omitted, running_lens_id, running_since
		FROM diff_lenses WHERE project_path = ? AND subject_key = ?`, s.ProjectPath(), s.Key()).
		Scan(&row.pin, &row.groups, &row.lensID, &row.lensName, &row.omitted, &row.runningLensID, &row.runningSince)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	running := runningOn(s, row)
	if !row.groups.Valid || !row.pin.Valid {
		return &StoredLens{Running: running}, nil
	}
	stale := s.Pin(nil) != row.pin.String
	var groups []Group
	if !stale || !s.DropWhenStale() {
		groups = parseLens(row.groups.String)
	}
	return &StoredLens{Groups: groups, LensID: ptr(row.lensID), LensName: ptr(row.lensName), Stale: stale,
		Omitted: row.omitted, Running: running}, nil
}

func runningOn(s Subject, row lensRow) *Running {
	if !row.runningLensID.Valid || row.runningLensID.String == "" {
		return nil
	}
	for _, lens := range projects.Lenses(s.ProjectPath()) {
		if lens.ID == row.runningLensID.String {
			return &Running{LensID: lens.ID, LensName: lens.Name, Since: ptr(row.runningSince), Live: liveLens(s) == lens.ID}
		}
	}
	return nil
}

// WriteLens asks the project's lens agent to group the diff and stores what
// it answers. Every outcome announces, since a pane that asked and then
// reloaded has nothing else to clear its spinner.
func WriteLens(s Subject, lensID string) Result {
	defer announce(s)
	if err := writeLens(s, lensID); err != nil {
		return Result{Error: err.Error()}
	}
	return Result{Success: true}
}

func writeLens(s Subject, lensID string) error {
	var lens *projects.Lens
	for _, l := range projects.Lenses(s.ProjectPath()) {
		if l.ID == lensID {
			lens = &l
		}
	}
	if lens == nil {
		return errors.New("That lens is no longer part of this project")
	}
	a := resolveAgent(projects.LensAgentChoice(s.ProjectPath()))
	if a == nil {
		return errors.New("No supported agent is installed. A lens is written by Claude Code, Codex or pi.")
	}
	files, err := s.ListFiles()
	if err != nil {
		return err
	}
	if len(files) == 0 {
		return errors.New(s.EmptyMessage())
	}
	// Pinned before the agent runs: pinned after, a lens written over the
	// earlier diff would read as fresh.
	pin := s.Pin(files)

	db := store.DB()
	// Recorded before anything is spawned, so a quit mid-run leaves a trace
	// that the reader asked.
	if _, err := db.Exec(`INSERT INTO diff_lenses (project_path, subject_key, running_lens_id, running_since)
		VALUES (?, ?, ?, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
		ON CONFLICT(project_path, subject_key) DO UPDATE SET
		  running_lens_id = excluded.running_lens_id, running_since = excluded.running_since`,
		s.ProjectPath(), s.Key(), lens.ID); err != nil {
		return err
	}
	ctx, cancel := context.WithCancel(context.Background())
	run := &liveRun{lensID: lens.ID, cancel: cancel}
	liveMu.Lock()
	live[runKey(s)] = run
	liveMu.Unlock()
	defer func() {
		cancel()
		liveMu.Lock()
		ours := live[runKey(s)] == run
		if ours {
			delete(live, runKey(s))
		}
		liveMu.Unlock()
		if ours {
			_, _ = db.Exec(`UPDATE diff_lenses SET running_lens_id = NULL, running_since = NULL
				WHERE project_path = ? AND subject_key = ?`, s.ProjectPath(), s.Key())
		}
	}()

	log.Info("gathering context for a lens", "subject", s.Key(), "files", len(files), "lens", lens.Name)
	prompt, omitted := composePrompt(s, files, lens.Instruction)
	body, err := runAgent(ctx, a, prompt)
	if err != nil {
		return err
	}
	return saveLens(s, pin, body, lens, omitted)
}

func composePrompt(s Subject, files []gitdiff.ChangedFile, instruction string) (string, int) {
	paths := make([]string, len(files))
	for i, f := range files {
		paths[i] = f.Path
	}
	signals := make(chan *analysis.Signals, 1)
	go func() { signals <- analysis.DiffSignals(s.ProjectPath(), paths) }()
	return buildPrompt(s.Describe(), files, gather(s, files), instruction, <-signals)
}

// gather reads ten diffs at a time: each is a child process, and a 300-file
// change would otherwise start 300 at once.
func gather(s Subject, files []gitdiff.ChangedFile) map[string]*gitdiff.FileDiff {
	diffs := make(map[string]*gitdiff.FileDiff, len(files))
	var mu sync.Mutex
	for i := 0; i < len(files); i += 10 {
		var wg sync.WaitGroup
		for _, file := range files[i:min(i+10, len(files))] {
			wg.Add(1)
			go func() {
				defer wg.Done()
				d := s.DiffFor(file)
				mu.Lock()
				diffs[file.Path] = d
				mu.Unlock()
			}()
		}
		wg.Wait()
	}
	return diffs
}

func saveLens(s Subject, pin, groups string, lens *projects.Lens, omitted int) error {
	var id, name any
	if lens != nil {
		id, name = lens.ID, lens.Name
	}
	_, err := store.DB().Exec(`INSERT INTO diff_lenses (project_path, subject_key, pin, groups, lens_id, lens_name, omitted)
		VALUES (?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(project_path, subject_key) DO UPDATE SET
		  pin = excluded.pin, groups = excluded.groups, lens_id = excluded.lens_id, lens_name = excluded.lens_name,
		  omitted = excluded.omitted, running_lens_id = NULL, running_since = NULL`,
		s.ProjectPath(), s.Key(), pin, groups, id, name, omitted)
	return err
}

// PostLens stores groups an agent posted over the CLI, having read the diff
// itself, pinned as the subject pins and credited to none of the project's
// lenses. False when raw holds no readable group.
func PostLens(s Subject, raw any) ([]Group, bool, error) {
	groups := parseLensGroups(raw)
	if len(groups) == 0 {
		return nil, false, nil
	}
	body := jsJSON(map[string]any{"groups": groups})
	if err := saveLens(s, s.Pin(nil), body, nil, 0); err != nil {
		return nil, false, err
	}
	announce(s)
	return groups, true, nil
}

func ClearLens(s Subject) (Result, error) {
	defer announce(s)
	if _, err := store.DB().Exec(`DELETE FROM diff_lenses WHERE project_path = ? AND subject_key = ?`, s.ProjectPath(), s.Key()); err != nil {
		return Result{}, err
	}
	return Result{Success: true}, nil
}
