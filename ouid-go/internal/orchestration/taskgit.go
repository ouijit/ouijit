package orchestration

import (
	"context"
	"os/exec"
	"strconv"
	"strings"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/board"
	"github.com/ouijit/ouijit/ouid-go/internal/github"
)

type taskGitView struct {
	Branch      string  `json:"branch"`
	Base        string  `json:"base"`
	Dirty       int     `json:"dirty"`
	Ahead       int     `json:"ahead"`
	Behind      int     `json:"behind"`
	LastSubject *string `json:"lastSubject"`
	LastAt      *int64  `json:"lastAt"`
}

func git(dir string, args ...string) (string, bool) {
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "git", args...)
	cmd.Dir = dir
	out, err := cmd.Output()
	return strings.TrimSpace(string(out)), err == nil
}

func taskGit(projectPath string, n int) *taskGitView {
	t := board.GetTask(projectPath, n)
	if t == nil || t.WorktreePath == "" || t.Branch == "" {
		return nil
	}
	base := t.MergeTarget
	known, _ := github.TaskPullRequestsOf(projectPath)
	if pr := github.PullRequestOf(github.TaskRef{PR: t.GithubPrNumber, Branch: t.Branch}, known); pr != nil {
		base = pr.BaseRefName
	}
	if base == "" {
		base = "main"
	}
	dir := t.WorktreePath
	status, ok := git(dir, "status", "--porcelain")
	if !ok {
		return nil
	}
	v := &taskGitView{Branch: t.Branch, Base: base}
	if status != "" {
		v.Dirty = len(strings.Split(status, "\n"))
	}
	if counts, ok := git(dir, "rev-list", "--left-right", "--count", "origin/"+base+"...HEAD"); ok {
		if f := strings.Fields(counts); len(f) == 2 {
			v.Behind, _ = strconv.Atoi(f[0])
			v.Ahead, _ = strconv.Atoi(f[1])
		}
	}
	if last, ok := git(dir, "log", "-1", "--format=%ct%x09%s"); ok {
		if at, subject, found := strings.Cut(last, "\t"); found {
			secs, _ := strconv.ParseInt(at, 10, 64)
			ms := secs * 1000
			v.LastSubject, v.LastAt = &subject, &ms
		}
	}
	return v
}
