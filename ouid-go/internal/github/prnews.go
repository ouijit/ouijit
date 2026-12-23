package github

import (
	"fmt"
	"log/slog"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/automations"
	"github.com/ouijit/ouijit/ouid-go/internal/core"
)

const prNewsEvery = time.Minute

type prState struct {
	reviewRequested bool
	reviewDecision  string
	commentCount    int
	checksState     string
	state           string
}

func stateOf(pr PullRequestSummary) prState {
	s := prState{pr.ReviewRequested, "", pr.CommentCount, pr.ChecksState, pr.State}
	if pr.ReviewDecision != nil {
		s.reviewDecision = *pr.ReviewDecision
	}
	return s
}

func prChanges(before, now prState) []string {
	var changes []string
	if now.reviewRequested && !before.reviewRequested {
		changes = append(changes, "review-requested")
	}
	if now.reviewDecision != before.reviewDecision && now.reviewDecision != "" && now.reviewDecision != "REVIEW_REQUIRED" {
		changes = append(changes, "reviewed")
	}
	if now.commentCount > before.commentCount {
		changes = append(changes, "commented")
	}
	if before.checksState == "pending" && (now.checksState == "success" || now.checksState == "failure") {
		changes = append(changes, "checks")
	}
	if now.state == "merged" && before.state != "merged" {
		changes = append(changes, "merged")
	}
	return changes
}

func prChangeWords(change string, pr PullRequestSummary) string {
	switch change {
	case "review-requested":
		return fmt.Sprintf("#%d asked for your review", pr.Number)
	case "reviewed":
		verdict := "changes requested"
		if pr.ReviewDecision != nil && *pr.ReviewDecision == "APPROVED" {
			verdict = "approved"
		}
		return fmt.Sprintf("#%d was reviewed: %s", pr.Number, verdict)
	case "commented":
		return fmt.Sprintf("#%d got a comment", pr.Number)
	case "checks":
		return fmt.Sprintf("#%d finished its checks: %s", pr.Number, pr.ChecksState)
	default:
		return fmt.Sprintf("#%d was merged", pr.Number)
	}
}

// pollPrNews reads a project's latest pull requests, and its tasks' however
// old, and returns what changed since before; a nil before learns where things
// stand without news.
func pollPrNews(project string, before map[int]prState) (map[int]prState, []automations.PRNews, error) {
	if !GetAvailability(project, false).Available {
		return nil, nil, nil
	}
	inbox, err := GetInbox(project, nil, []string{"OPEN", "MERGED"}, 50)
	if err != nil {
		return nil, nil, err
	}
	listed := map[int]bool{}
	for _, list := range [][]PullRequestSummary{inbox.NeedsReview, inbox.Mine, inbox.Others} {
		for _, pr := range list {
			listed[pr.Number] = true
		}
	}
	var older []PullRequestSummary
	tasks, _ := TaskPullRequestsOf(project)
	for _, pr := range tasks {
		if !listed[pr.Number] {
			older = append(older, pr)
		}
	}
	next := map[int]prState{}
	var news []automations.PRNews
	for _, list := range [][]PullRequestSummary{inbox.NeedsReview, inbox.Mine, inbox.Others, older} {
		for _, pr := range list {
			now := stateOf(pr)
			next[pr.Number] = now
			if before == nil {
				continue
			}
			was, known := before[pr.Number]
			var changes []string
			if known {
				changes = prChanges(was, now)
			} else if now.reviewRequested {
				changes = []string{"review-requested"}
			}
			for _, change := range changes {
				news = append(news, automations.PRNews{
					ProjectPath: project, Change: change, Words: prChangeWords(change, pr),
					ID:     fmt.Sprintf("#%d:%s:%s", pr.Number, change, pr.UpdatedAt),
					Number: pr.Number, Title: pr.Title, Author: pr.Author, URL: pr.URL, IsMine: pr.IsMine,
				})
			}
		}
	}
	return next, news, nil
}

// watchPrNews polls once a minute while an automation hears pr-changed, and
// at once when one starts to.
func watchPrNews() {
	seen := map[string]map[int]prState{}
	var last time.Time
	for {
		projects := automations.WatchedPRProjects()
		if len(projects) == 0 {
			clear(seen)
			last = time.Time{}
		} else if time.Since(last) >= prNewsEvery {
			last = time.Now()
			wanted := map[string]bool{}
			for _, project := range projects {
				wanted[project] = true
				next, news, err := pollPrNews(project, seen[project])
				if err != nil {
					slog.Info("pull requests not read", "projectPath", project, "error", err)
					continue
				}
				if next == nil {
					continue
				}
				seen[project] = next
				for _, n := range news {
					automations.PRChanged(n)
				}
			}
			for known := range seen {
				if !wanted[known] {
					delete(seen, known)
				}
			}
		}
		time.Sleep(5 * time.Second)
	}
}

func init() {
	core.AfterTerminals(func() { go watchPrNews() })
}
