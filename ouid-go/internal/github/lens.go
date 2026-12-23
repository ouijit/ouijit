package github

import (
	"errors"
	"fmt"

	"github.com/ouijit/ouijit/ouid-go/internal/api"
	"github.com/ouijit/ouijit/ouid-go/internal/difflens"
	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
)

// prSubject is a pull request's diff read through a lens. A read is given the
// head the window shows; a write reads the pull request and pins to that.
type prSubject struct {
	project string
	pr      int
	headSha string
	detail  *PullRequestDetail
}

func (p *prSubject) ProjectPath() string  { return p.project }
func (p *prSubject) Key() string          { return fmt.Sprintf("pr:%d", p.pr) }
func (p *prSubject) EmptyMessage() string { return "This pull request has no files to group" }
func (p *prSubject) DropWhenStale() bool  { return true }

func (p *prSubject) ListFiles() ([]difflens.ChangedFile, error) {
	detail, err := GetPullRequest(p.project, p.pr)
	if err != nil {
		return nil, err
	}
	p.detail = detail
	listed, err := GetPullRequestFiles(p.project, p.pr, detail.BaseSha, detail.HeadSha)
	if err != nil {
		return nil, err
	}
	if len(listed.Files) == 0 && listed.Error != "" {
		return nil, errors.New(listed.Error)
	}
	files := make([]difflens.ChangedFile, len(listed.Files))
	for i, f := range listed.Files {
		files[i] = difflens.ChangedFile{Path: f.Path, Status: f.Status, OldPath: f.OldPath, Additions: f.Additions, Deletions: f.Deletions}
	}
	return files, nil
}

func (p *prSubject) DiffFor(file difflens.ChangedFile) *difflens.FileDiff {
	d, err := PrFileDiff(p.project, p.pr, p.detail.BaseSha, p.detail.HeadSha, file.Path, nil, file.OldPath)
	if err != nil || d == nil {
		return nil
	}
	out := &difflens.FileDiff{Path: d.Path, Binary: d.Binary}
	for _, h := range d.Hunks {
		hunk := difflens.DiffHunk{Header: h.Header}
		for _, l := range h.Lines {
			hunk.Lines = append(hunk.Lines, difflens.DiffLine{Type: l.Type, Content: l.Content, OldLineNo: l.OldLineNo, NewLineNo: l.NewLineNo})
		}
		out.Hunks = append(out.Hunks, hunk)
	}
	return out
}

// Pin prefers the head a write read, since a force-push moves the hunks a
// lens points at.
func (p *prSubject) Pin([]difflens.ChangedFile) string {
	if p.detail != nil {
		return p.detail.HeadSha
	}
	return p.headSha
}

func (p *prSubject) Describe() difflens.Description {
	return difflens.Description{
		Lead:    "You are grouping the changes in a pull request so a reviewer can read them in a sensible order.",
		Heading: fmt.Sprintf("# Pull request #%d: %s", p.detail.Number, p.detail.Title),
		Body:    p.detail.Body,
	}
}

func readPrLens(project string, pr int, head string) (any, error) {
	lens, err := difflens.ReadLens(&prSubject{project: project, pr: pr, headSha: head})
	if lens == nil || err != nil {
		return nil, err
	}
	return lens, nil
}

func init() {
	ipc.Handle("github:lens", func(a ipc.Args) (any, error) {
		return readPrLens(a.String(0), int(a.Int(1)), a.String(2))
	})
	ipc.Handle("github:run-lens", func(a ipc.Args) (any, error) {
		return difflens.WriteLens(&prSubject{project: a.String(0), pr: int(a.Int(1))}, a.String(2)), nil
	})

	api.Handle("GET", "pulls/:pr/lens", func(r *api.Request) (any, error) {
		project, err := r.Project()
		if err != nil {
			return nil, err
		}
		pr, err := prNumber(r)
		if err != nil {
			return nil, err
		}
		head := ""
		if v := r.Query["headSha"]; len(v) > 0 {
			head = v[0]
		}
		if head == "" {
			return nil, api.Errorf(400, "Missing ?headSha=")
		}
		return readPrLens(project, pr, head)
	}, api.Sandboxed(api.Read))

	api.Handle("PUT", "pulls/:pr/lens", func(r *api.Request) (any, error) {
		project, err := r.Project()
		if err != nil {
			return nil, err
		}
		pr, err := prNumber(r)
		if err != nil {
			return nil, err
		}
		head, _ := r.Str("headSha")
		if head == "" {
			return nil, api.Errorf(400, "Missing headSha")
		}
		groups, ok, err := difflens.PostLens(&prSubject{project: project, pr: pr, headSha: head}, map[string]any{"groups": r.Body["groups"]})
		if err != nil {
			return nil, err
		}
		if !ok {
			return nil, api.Errorf(400, `Expected {"groups":[{"title","slices":[{"path","ranges"}]}]}`)
		}
		return map[string]any{"success": true, "groups": groups}, nil
	}, api.Mutating(), api.Sandboxed(api.Read))

	api.Handle("DELETE", "pulls/:pr/lens", func(r *api.Request) (any, error) {
		project, err := r.Project()
		if err != nil {
			return nil, err
		}
		pr, err := prNumber(r)
		if err != nil {
			return nil, err
		}
		return difflens.ClearLens(&prSubject{project: project, pr: pr})
	}, api.Mutating(), api.Sandboxed(api.Read))
}
