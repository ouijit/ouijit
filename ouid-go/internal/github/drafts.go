package github

import (
	"database/sql"
	"errors"
	"fmt"
	"strings"

	"github.com/ouijit/ouijit/ouid-go/internal/api"
	"github.com/ouijit/ouijit/ouid-go/internal/auth"
	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
	"github.com/ouijit/ouijit/ouid-go/internal/store"
)

type Draft struct {
	ID               string `json:"id"`
	ProjectPath      string `json:"projectPath"`
	PrNumber         int    `json:"prNumber"`
	Path             string `json:"path"`
	Line             int    `json:"line"`
	Side             string `json:"side"`
	StartLine        int    `json:"startLine"`
	Unplaceable      bool   `json:"unplaceable,omitempty"`
	Body             string `json:"body"`
	CreatedAt        string `json:"createdAt"`
	Origin           string `json:"origin"`
	ReplyToThreadID  string `json:"replyToThreadId,omitempty"`
	ReplyToCommentID *int   `json:"replyToCommentId,omitempty"`
}

type draftRow struct {
	Draft
	startLine sql.NullInt64
	snippet   sql.NullString
	headSha   sql.NullString
	threadID  sql.NullString
	commentID sql.NullInt64
}

type SaveDraftInput struct {
	ID               *string `json:"id"`
	PrNumber         int     `json:"prNumber"`
	Path             string  `json:"path"`
	Line             int     `json:"line"`
	Side             string  `json:"side"`
	StartLine        *int    `json:"startLine"`
	Snippet          *string `json:"snippet"`
	HeadSha          *string `json:"headSha"`
	Body             string  `json:"body"`
	ReplyToThreadID  *string `json:"replyToThreadId"`
	ReplyToCommentID *int    `json:"replyToCommentId"`
	Origin           *string `json:"origin"`
}

type PrHead struct {
	BaseSha string `json:"baseSha"`
	HeadSha string `json:"headSha"`
}

const draftColumns = `id, project_path, pr_number, path, line, side, start_line, snippet, head_sha, body,
	reply_to_thread_id, reply_to_comment_id, created_at, origin`

func scanDraft(scan func(...any) error) (*draftRow, error) {
	var d draftRow
	err := scan(&d.ID, &d.ProjectPath, &d.PrNumber, &d.Path, &d.Line, &d.Side, &d.startLine, &d.snippet, &d.headSha,
		&d.Body, &d.threadID, &d.commentID, &d.CreatedAt, &d.Origin)
	if err != nil {
		return nil, err
	}
	return &d, nil
}

func (d *draftRow) toDraft(head string) Draft {
	out := d.Draft
	out.StartLine = d.Line
	if d.startLine.Valid {
		out.StartLine = int(d.startLine.Int64)
	}
	out.Unplaceable = head != "" && d.headSha.Valid && d.headSha.String != "" && d.headSha.String != head
	out.ReplyToThreadID = d.threadID.String
	if d.commentID.Valid {
		id := int(d.commentID.Int64)
		out.ReplyToCommentID = &id
	}
	return out
}

func getDraft(id string) (*draftRow, error) {
	d, err := scanDraft(store.DB().QueryRow(`SELECT `+draftColumns+` FROM github_review_drafts WHERE id = ?`, id).Scan)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	return d, err
}

func draftRows(project string, pr int) ([]*draftRow, error) {
	rows, err := store.DB().Query(`SELECT `+draftColumns+` FROM github_review_drafts
		WHERE project_path = ? AND pr_number = ? ORDER BY path, line, created_at`, project, pr)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []*draftRow
	for rows.Next() {
		d, err := scanDraft(rows.Scan)
		if err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

// ListDrafts is a pull request's drafts; given a head, each is first followed into its diff.
func ListDrafts(project string, pr int, head *PrHead) ([]Draft, error) {
	rows, err := draftRows(project, pr)
	if err != nil {
		return nil, err
	}
	headSha := ""
	if head != nil {
		reanchorDrafts(project, pr, rows, *head)
		headSha = head.HeadSha
	}
	out := make([]Draft, 0, len(rows))
	for _, d := range rows {
		out = append(out, d.toDraft(headSha))
	}
	return out, nil
}

// reanchorDrafts moves drafts written against an earlier head onto where their
// code sits now. One that cannot be found keeps its old anchor and head, which
// marks it unplaceable rather than losing it to a force-push.
func reanchorDrafts(project string, pr int, rows []*draftRow, head PrHead) {
	diffs := map[string]*FileDiff{}
	for _, d := range rows {
		if d.headSha.String == head.HeadSha || !d.snippet.Valid || d.snippet.String == "" || d.commentID.Valid {
			continue
		}
		diff, seen := diffs[d.Path]
		if !seen {
			diff, _ = PrFileDiff(project, pr, head.BaseSha, head.HeadSha, d.Path, nil, "")
			diffs[d.Path] = diff
		}
		near := d.Line
		if d.startLine.Valid {
			near = int(d.startLine.Int64)
		}
		start, line, ok := locate(diff, d.Side, d.snippet.String, near)
		if !ok {
			continue
		}
		d.startLine = sql.NullInt64{Int64: int64(start), Valid: true}
		d.Line = line
		d.headSha = sql.NullString{String: head.HeadSha, Valid: true}
		_, _ = store.DB().Exec(`UPDATE github_review_drafts SET start_line = ?, line = ?, head_sha = ? WHERE id = ?`,
			start, line, head.HeadSha, d.ID)
	}
}

func SaveDraft(project string, in SaveDraftInput) (Draft, error) {
	var existing *draftRow
	if in.ID != nil && *in.ID != "" {
		var err error
		if existing, err = getDraft(*in.ID); err != nil {
			return Draft{}, err
		}
	}
	if existing != nil && (existing.ProjectPath != project || existing.PrNumber != in.PrNumber) {
		return Draft{}, fmt.Errorf("Draft %s belongs to another pull request", *in.ID)
	}
	id := uuid()
	if in.ID != nil && *in.ID != "" {
		id = *in.ID
	}
	start := in.Line
	if in.StartLine != nil {
		start = *in.StartLine
	}
	created := isoNow()
	if existing != nil {
		created = existing.CreatedAt
	}
	origin := "human"
	if in.Origin != nil {
		origin = *in.Origin
	}
	_, err := store.DB().Exec(`INSERT INTO github_review_drafts
           (id, project_path, pr_number, path, line, side, start_line, snippet, head_sha, body, reply_to_thread_id, reply_to_comment_id, created_at, origin)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           body = excluded.body,
           reply_to_thread_id = excluded.reply_to_thread_id,
           reply_to_comment_id = excluded.reply_to_comment_id,
           origin = excluded.origin`,
		id, project, in.PrNumber, in.Path, in.Line, in.Side, start, in.Snippet, in.HeadSha, in.Body,
		in.ReplyToThreadID, in.ReplyToCommentID, created, origin)
	if err != nil {
		return Draft{}, err
	}
	saved, err := getDraft(id)
	if err != nil || saved == nil {
		return Draft{}, err
	}
	return saved.toDraft(""), nil
}

// DiscardDraft deletes a draft only from the project, and the pull request when one is named, that it is on.
func DiscardDraft(project, id string, pr *int) (map[string]bool, error) {
	d, err := getDraft(id)
	if err != nil {
		return nil, err
	}
	if d == nil || d.ProjectPath != project || (pr != nil && d.PrNumber != *pr) {
		return map[string]bool{"success": false}, nil
	}
	if _, err := store.DB().Exec(`DELETE FROM github_review_drafts WHERE id = ?`, id); err != nil {
		return nil, err
	}
	return map[string]bool{"success": true}, nil
}

func draftCounts(project string) (map[int]int, error) {
	rows, err := store.DB().Query(`SELECT pr_number, COUNT(*) FROM github_review_drafts WHERE project_path = ? GROUP BY pr_number`, project)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[int]int{}
	for rows.Next() {
		var pr, n int
		if err := rows.Scan(&pr, &n); err != nil {
			return nil, err
		}
		out[pr] = n
	}
	return out, rows.Err()
}

func guardSandboxDraft(r *api.Request, origin string, found bool) error {
	if r.Caller.Scope == auth.Sandbox && found && origin != "sandbox" {
		return api.Errorf(403, "A sandboxed terminal cannot change the user's own drafts")
	}
	return nil
}

func draftInput(r *api.Request) (SaveDraftInput, error) {
	var in SaveDraftInput
	path, _ := r.Str("path")
	line, hasLine := r.Body["line"].(float64)
	text, _ := r.Str("body")
	if path == "" {
		return in, api.Errorf(400, "Missing path")
	}
	if !hasLine {
		return in, api.Errorf(400, "Missing line")
	}
	if strings.TrimSpace(text) == "" {
		return in, api.Errorf(400, "Missing body")
	}
	in.Path, in.Line, in.Body, in.Side = path, int(line), text, "RIGHT"
	if side, _ := r.Str("side"); side == "LEFT" {
		in.Side = "LEFT"
	}
	if start, ok := r.Body["startLine"].(float64); ok {
		s := int(start)
		in.StartLine = &s
	}
	if id, ok := r.Str("id"); ok {
		in.ID = &id
	}
	return in, nil
}

// A draft written over the API happened in another process, so the window
// cannot have noticed; this names the one pull request that moved.
func pushDraftsChanged(r *api.Request, route *api.Route, _ any) {
	if route.Mutating && len(r.Segments) > 2 && r.Segments[0] == "pulls" && r.Segments[2] == "drafts" {
		pr, _ := parseInt(r.Segments[1])
		ipc.Push("github:drafts-changed", map[string]any{"projectPath": r.Query.Get("project"), "prNumber": pr})
	}
}

func init() {
	api.After(pushDraftsChanged)
	ipc.Handle("github:drafts", func(a ipc.Args) (any, error) {
		var head *PrHead
		if !a.IsNull(2) {
			head = &PrHead{}
			if err := a.Bind(2, head); err != nil {
				return nil, err
			}
		}
		return ListDrafts(a.String(0), int(a.Int(1)), head)
	})
	ipc.Handle("github:save-draft", func(a ipc.Args) (any, error) {
		var in SaveDraftInput
		if err := a.Bind(1, &in); err != nil {
			return nil, err
		}
		return SaveDraft(a.String(0), in)
	})
	ipc.Handle("github:discard-draft", func(a ipc.Args) (any, error) {
		return DiscardDraft(a.String(0), a.String(1), nil)
	})

	api.Handle("GET", "pulls/:pr/drafts", func(r *api.Request) (any, error) {
		project, err := r.Project()
		if err != nil {
			return nil, err
		}
		pr, err := prNumber(r)
		if err != nil {
			return nil, err
		}
		return ListDrafts(project, pr, nil)
	}, api.Sandboxed(api.Read))

	api.Handle("POST", "pulls/:pr/drafts", func(r *api.Request) (any, error) {
		project, err := r.Project()
		if err != nil {
			return nil, err
		}
		if id, ok := r.Str("id"); ok {
			d, err := getDraft(id)
			if err != nil {
				return nil, err
			}
			if d != nil {
				if err := guardSandboxDraft(r, d.Origin, true); err != nil {
					return nil, err
				}
			}
		}
		in, err := draftInput(r)
		if err != nil {
			return nil, err
		}
		if in.PrNumber, err = prNumber(r); err != nil {
			return nil, err
		}
		origin := "cli"
		if r.Caller.Scope == auth.Sandbox {
			origin = "sandbox"
		} else if o, ok := r.Str("origin"); ok {
			origin = o
		}
		in.Origin = &origin
		draft, err := SaveDraft(project, in)
		if err != nil {
			return nil, err
		}
		return draft, nil
	}, api.Mutating(), api.Sandboxed(api.Read))

	api.Handle("DELETE", "pulls/:pr/drafts/:id", func(r *api.Request) (any, error) {
		id := r.Params["id"]
		project, err := r.Project()
		if err != nil {
			return nil, err
		}
		d, err := getDraft(id)
		if err != nil {
			return nil, err
		}
		if d != nil {
			if err := guardSandboxDraft(r, d.Origin, true); err != nil {
				return nil, err
			}
		}
		pr, err := prNumber(r)
		if err != nil {
			return nil, err
		}
		result, err := DiscardDraft(project, id, &pr)
		if err != nil {
			return nil, err
		}
		if !result["success"] {
			return nil, api.Errorf(404, "No draft %s on pull request %d", id, pr)
		}
		return result, nil
	}, api.Mutating(), api.Sandboxed(api.Read))
}
