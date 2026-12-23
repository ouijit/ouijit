package automations

import (
	"strings"
	"time"
)

// Find is an automation's name and state, as `ouijit chat following` lists it.
func Find(id string) (name, state string, ok bool) {
	d, err := readDefinition(id)
	if err != nil || d == nil {
		return "", "", false
	}
	s := summarize(d, time.Now())
	return s.Name, s.State, true
}

// Exists is whether id names an automation.
func Exists(id string) bool {
	d, err := readDefinition(id)
	return err == nil && d != nil
}

// OfSession is the automation whose run a session is, or "".
func OfSession(sessionID string) string {
	if r := runBySession(sessionID); r != nil {
		return r.AutomationID
	}
	return ""
}

// OfRun is the automation a run belongs to, or "".
func OfRun(runID string) string {
	if runID == "" {
		return ""
	}
	if r := getRun(runID); r != nil {
		return r.AutomationID
	}
	return ""
}

// CalledBy is the automation whose run called for id's latest delivery that names one, and when.
type CalledBy struct {
	Automation string `json:"automation"`
	At         int64  `json:"at"`
}

// OverviewAutomation is an automation as the Overview shows it.
type OverviewAutomation struct {
	Key         string    `json:"key"`
	ID          string    `json:"id"`
	Name        string    `json:"name"`
	ProjectPath *string   `json:"projectPath"`
	Folder      string    `json:"folder"`
	State       string    `json:"state"`
	Next        *int64    `json:"next"`
	Last        *int64    `json:"last"`
	NeedsYou    bool      `json:"needsYou"`
	Failing     bool      `json:"failing"`
	Triggers    []string  `json:"triggers"`
	LastSummary *string   `json:"lastSummary"`
	Agent       *string   `json:"agent"`
	CalledBy    *CalledBy `json:"calledBy"`
}

const callsLookedAt = 50

// ForOverview is every automation but drafts, as the Overview shows them.
func ForOverview() []OverviewAutomation {
	out := []OverviewAutomation{}
	for _, s := range listAutomations("", false) {
		a := OverviewAutomation{Key: automationKey(s.ID), ID: s.ID, Name: s.Name, ProjectPath: s.Project, Folder: s.Folder,
			State: s.State, Next: s.Next, Last: s.Last, NeedsYou: s.NeedsYou,
			Failing: s.FailingUnseen || s.State == "failed" || s.State == "degraded", Triggers: []string{}}
		if d, err := readDefinition(s.ID); err == nil && d != nil {
			view := viewOf(d)
			for _, t := range view.Triggers {
				a.Triggers = append(a.Triggers, t.Words)
			}
			a.LastSummary = view.LastSummary
			if strings.TrimSpace(d.Instructions) != "" {
				agent := view.Agent
				a.Agent = &agent
			}
		}
		for _, d := range deliveriesPage(s.ID, callsLookedAt, nil) {
			if d.CallerAutomation != nil && *d.CallerAutomation != "" && *d.CallerAutomation != s.ID {
				a.CalledBy = &CalledBy{Automation: automationKey(*d.CallerAutomation), At: d.At}
				break
			}
		}
		out = append(out, a)
	}
	return out
}
