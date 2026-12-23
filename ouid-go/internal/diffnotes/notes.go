// Package diffnotes is the notes and folds on a worktree's diff: what a person
// writes against an agent's changes, and what they have folded away.
package diffnotes

import (
	"crypto/rand"
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/api"
	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
	"github.com/ouijit/ouijit/ouid-go/internal/sessions"
	"github.com/ouijit/ouijit/ouid-go/internal/store"
)

type Note struct {
	ID           string  `json:"id"`
	WorktreePath string  `json:"worktreePath"`
	Path         string  `json:"path"`
	Line         int     `json:"line"`
	StartLine    int     `json:"startLine"`
	Side         string  `json:"side"`
	Snippet      *string `json:"snippet"`
	Body         string  `json:"body"`
	CreatedAt    string  `json:"createdAt"`
}

type saveInput struct {
	ID           *string `json:"id"`
	WorktreePath string  `json:"worktreePath"`
	Path         string  `json:"path"`
	Line         int     `json:"line"`
	StartLine    *int    `json:"startLine"`
	Side         string  `json:"side"`
	Snippet      *string `json:"snippet"`
	Body         string  `json:"body"`
}

var success = map[string]bool{"success": true}

func init() {
	ipc.Handle("diff-notes:list", func(a ipc.Args) (any, error) {
		var keep []string
		_ = a.Bind(1, &keep)
		return Live(a.String(0), keep)
	})
	ipc.Handle("diff-notes:save", func(a ipc.Args) (any, error) {
		var in saveInput
		if err := a.Bind(0, &in); err != nil {
			return nil, err
		}
		return success, save(in)
	})
	ipc.Handle("diff-notes:discard", func(a ipc.Args) (any, error) {
		_, err := store.DB().Exec(`DELETE FROM diff_notes WHERE id = ?`, a.String(0))
		return success, err
	})
	ipc.Handle("diff-notes:clear", func(a ipc.Args) (any, error) {
		_, err := store.DB().Exec(`DELETE FROM diff_notes WHERE worktree_path = ?`, a.String(0))
		return success, err
	})

	api.Handle("GET", "diff-notes", func(r *api.Request) (any, error) {
		s, ok := sessions.Get(r.Caller.PtyID)
		if !ok {
			return nil, api.Errorf(404, "PTY %s not found or inactive", r.Caller.PtyID)
		}
		if s.WorktreePath != "" {
			return Live(s.WorktreePath, nil)
		}
		return Live(s.ProjectPath, nil)
	}, api.Sandboxed(api.Read))

	api.Handle("GET", "tasks/:number/diff-notes", func(r *api.Request) (any, error) {
		project, err := r.Project()
		if err != nil {
			return nil, err
		}
		num, err := r.Int("number", "Task number")
		if err != nil {
			return nil, err
		}
		worktree, found, err := taskWorktree(project, num)
		if err != nil {
			return nil, err
		}
		if !found {
			return nil, api.Errorf(404, "Task %d not found", num)
		}
		if worktree == "" {
			return nil, api.Errorf(404, "Task %d has no worktree", num)
		}
		return Live(worktree, nil)
	})
}

func save(in saveInput) error {
	id := ""
	if in.ID != nil {
		id = *in.ID
	} else {
		id = uuid()
	}
	start := in.Line
	if in.StartLine != nil {
		start = *in.StartLine
	}
	_, err := store.DB().Exec(`INSERT INTO diff_notes (id, worktree_path, path, line, start_line, side, snippet, body, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET body = excluded.body`,
		id, in.WorktreePath, in.Path, in.Line, start, in.Side, in.Snippet, in.Body, isoNow())
	return err
}

// Live is the notes still standing, each followed to where its code went. keep
// holds back notes being edited, which a sweep must not delete from under an open box.
func Live(worktreePath string, keep []string) ([]Note, error) {
	rows, err := store.DB().Query(`SELECT id, worktree_path, path, line, start_line, side, snippet, body, created_at
		FROM diff_notes WHERE worktree_path = ? ORDER BY path, line, created_at`, worktreePath)
	if err != nil {
		return nil, err
	}
	var notes []Note
	for rows.Next() {
		var n Note
		var start sql.NullInt64
		if err := rows.Scan(&n.ID, &n.WorktreePath, &n.Path, &n.Line, &start, &n.Side, &n.Snippet, &n.Body, &n.CreatedAt); err != nil {
			rows.Close()
			return nil, err
		}
		n.StartLine = n.Line
		if start.Valid {
			n.StartLine = int(start.Int64)
		}
		notes = append(notes, n)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}

	held := map[string]bool{}
	for _, id := range keep {
		held[id] = true
	}
	files := map[string][]string{}
	out := []Note{}
	for _, n := range notes {
		if held[n.ID] {
			out = append(out, n)
			continue
		}
		lines, read := files[n.Path]
		if !read {
			lines = readLines(worktreePath, n.Path)
			files[n.Path] = lines
		}
		v := Judge(Anchor{Side: n.Side, StartLine: n.StartLine, Line: n.Line, Snippet: n.Snippet}, lines)
		switch v.Kind {
		case "drop":
			if _, err := store.DB().Exec(`DELETE FROM diff_notes WHERE id = ?`, n.ID); err != nil {
				return nil, err
			}
			continue
		case "move":
			n.StartLine, n.Line = v.StartLine, v.Line
			if _, err := store.DB().Exec(`UPDATE diff_notes SET start_line = ?, line = ? WHERE id = ?`, v.StartLine, v.Line, n.ID); err != nil {
				return nil, err
			}
		}
		out = append(out, n)
	}
	return out, nil
}

func readLines(worktreePath, file string) []string {
	b, err := os.ReadFile(filepath.Join(worktreePath, file))
	if err != nil {
		return nil
	}
	return strings.Split(string(b), "\n")
}

func isoNow() string { return time.Now().UTC().Format("2006-01-02T15:04:05.000Z") }

func uuid() string {
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:])
}
