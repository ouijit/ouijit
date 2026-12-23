package automations

import (
	"encoding/json"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/api"
)

const (
	duplicateWindow = 24 * time.Hour
	pendingLimit    = 100
	maxPayloadBytes = 256 * 1024
)

var errPayloadTooLarge = api.Errorf(413, "A payload is at most %d KB", maxPayloadBytes/1024)

type delivery struct {
	Source  string
	Key     string
	Words   string
	Payload *string
	Caller  *Caller
}

type triggerResult struct {
	Status   string `json:"status"`
	Delivery int64  `json:"delivery"`
}

var intakeMu sync.Mutex

// deliver is every trigger's way in. A delivery is logged with what became of
// it, and an accepted one waits, with any others, for the automation's next run.
func deliver(d *Definition, in delivery, now time.Time) (triggerResult, error) {
	if in.Payload != nil && len(*in.Payload) > maxPayloadBytes {
		return triggerResult{}, errPayloadTooLarge
	}
	manual := in.Source == "manual"
	key := in.Key
	if key == "" {
		key = in.Source + ":" + newUUID()
	}
	ms := now.UnixMilli()
	intakeMu.Lock()
	status := "accepted"
	switch {
	case !manual && d.State != "active":
		status = "paused"
	case seenKey(d.ID, key, ms-duplicateWindow.Milliseconds()):
		status = "duplicate"
	case !manual && acceptedSince(d.ID, ms-time.Hour.Milliseconds()) >= d.Cap:
		status = "capped"
	case len(pendingDeliveries(d.ID)) >= pendingLimit:
		status = "refused"
	}
	row := &deliveryRow{AutomationID: d.ID, At: ms, Source: in.Source, Key: key, Words: in.Words,
		Payload: in.Payload, Status: status}
	row.CallerSession, row.CallerRun, row.CallerAutomation = callerColumns(in.Caller)
	id := addDelivery(row)
	intakeMu.Unlock()
	if status == "accepted" {
		go next(d.ID)
	}
	return triggerResult{Status: status, Delivery: id}, nil
}

// logSkipped records a schedule time missed while the machine slept or ouid was stopped.
func logSkipped(id string, in delivery, at int64) {
	key := in.Key
	if key == "" {
		key = in.Source + ":" + newUUID()
	}
	addDelivery(&deliveryRow{AutomationID: id, At: at, Source: in.Source, Key: key, Words: in.Words,
		Payload: in.Payload, Status: "skipped"})
}

// callKey is what a call is deduplicated by: its own key, else its payload's id.
func callKey(key string, payload *string) string {
	if key != "" || payload == nil {
		return key
	}
	var parsed map[string]any
	if json.Unmarshal([]byte(*payload), &parsed) != nil {
		return ""
	}
	switch id := parsed["id"].(type) {
	case string:
		return id
	case float64:
		return strconv.FormatFloat(id, 'f', -1, 64)
	}
	return ""
}

func callerColumns(c *Caller) (session, run, automation *string) {
	if c == nil {
		return nil, nil, nil
	}
	return c.Session, c.Run, c.Automation
}

// callerOf names who made an API call by the id its token was issued to: a
// terminal or chat, an automation run's agent (its chat) or command (the run's
// own id), or a kept command (kept-<automation>).
func callerOf(tokenID string) *Caller {
	if tokenID == "" {
		return nil
	}
	if id, ok := strings.CutPrefix(tokenID, "kept-"); ok {
		return &Caller{Automation: &id}
	}
	if r := getRun(tokenID); r != nil {
		return &Caller{Run: &r.ID, Automation: &r.AutomationID}
	}
	c := &Caller{Session: &tokenID}
	if r := runBySession(tokenID); r != nil {
		c.Run, c.Automation = &r.ID, &r.AutomationID
	}
	return c
}
