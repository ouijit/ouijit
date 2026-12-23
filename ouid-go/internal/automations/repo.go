package automations

import (
	"database/sql"
	"strings"

	"github.com/ouijit/ouijit/ouid-go/internal/store"
)

type stateRow struct {
	SecretHash       *string
	Failures         int
	FailingSince     *int64
	FailingSeen      *int64
	Reason           *string
	ScheduledThrough *int64
}

type runRow struct {
	ID               string
	AutomationID     string
	SessionID        *string
	Trial            int
	StartedAt        int64
	EndedAt          *int64
	Outcome          string
	Summary          *string
	NotesBefore      *string
	NotesAfter       *string
	Output           *string
	ExitCode         *int
	CallerSession    *string
	CallerRun        *string
	CallerAutomation *string
}

type deliveryRow struct {
	ID               int64
	AutomationID     string
	At               int64
	Source           string
	Key              string
	Words            string
	Payload          *string
	Status           string
	RunID            *string
	CallerSession    *string
	CallerRun        *string
	CallerAutomation *string
}

const runColumns = `id, automation_id, session_id, trial, started_at, ended_at, outcome, summary,
	notes_before, notes_after, output, exit_code, caller_session, caller_run, caller_automation`

const deliveryColumns = `id, automation_id, at, source, key, words, payload, status, run_id,
	caller_session, caller_run, caller_automation`

type scanner interface{ Scan(...any) error }

func scanRun(s scanner) (*runRow, error) {
	r := &runRow{}
	err := s.Scan(&r.ID, &r.AutomationID, &r.SessionID, &r.Trial, &r.StartedAt, &r.EndedAt, &r.Outcome, &r.Summary,
		&r.NotesBefore, &r.NotesAfter, &r.Output, &r.ExitCode, &r.CallerSession, &r.CallerRun, &r.CallerAutomation)
	return r, err
}

func scanDelivery(s scanner) (*deliveryRow, error) {
	d := &deliveryRow{}
	err := s.Scan(&d.ID, &d.AutomationID, &d.At, &d.Source, &d.Key, &d.Words, &d.Payload, &d.Status, &d.RunID,
		&d.CallerSession, &d.CallerRun, &d.CallerAutomation)
	return d, err
}

func queryRuns(query string, args ...any) []*runRow {
	rows, err := store.DB().Query(query, args...)
	if err != nil {
		log.Warn("runs not read", "error", err.Error())
		return nil
	}
	defer rows.Close()
	var out []*runRow
	for rows.Next() {
		if r, err := scanRun(rows); err == nil {
			out = append(out, r)
		}
	}
	return out
}

func queryDeliveries(query string, args ...any) []*deliveryRow {
	rows, err := store.DB().Query(query, args...)
	if err != nil {
		log.Warn("deliveries not read", "error", err.Error())
		return nil
	}
	defer rows.Close()
	var out []*deliveryRow
	for rows.Next() {
		if d, err := scanDelivery(rows); err == nil {
			out = append(out, d)
		}
	}
	return out
}

func getState(id string) stateRow {
	var s stateRow
	err := store.DB().QueryRow(`SELECT secret_hash, failures, failing_since, failing_seen, reason, scheduled_through
		FROM automation_state WHERE automation_id = ?`, id).
		Scan(&s.SecretHash, &s.Failures, &s.FailingSince, &s.FailingSeen, &s.Reason, &s.ScheduledThrough)
	if err != nil {
		return stateRow{}
	}
	return s
}

func putState(id string, s stateRow) {
	_, err := store.DB().Exec(`INSERT INTO automation_state
		(automation_id, secret_hash, failures, failing_since, failing_seen, reason, scheduled_through)
		VALUES (?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(automation_id) DO UPDATE SET
		  secret_hash = excluded.secret_hash, failures = excluded.failures, failing_since = excluded.failing_since,
		  failing_seen = excluded.failing_seen, reason = excluded.reason, scheduled_through = excluded.scheduled_through`,
		id, s.SecretHash, s.Failures, s.FailingSince, s.FailingSeen, s.Reason, s.ScheduledThrough)
	if err != nil {
		log.Warn("state not written", "id", id, "error", err.Error())
	}
}

func updateState(id string, change func(*stateRow)) {
	s := getState(id)
	change(&s)
	putState(id, s)
}

func addDelivery(d *deliveryRow) int64 {
	res, err := store.DB().Exec(`INSERT INTO automation_deliveries (automation_id, at, source, key, words, payload,
		status, run_id, caller_session, caller_run, caller_automation) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		d.AutomationID, d.At, d.Source, d.Key, d.Words, d.Payload, d.Status, d.RunID,
		d.CallerSession, d.CallerRun, d.CallerAutomation)
	if err != nil {
		log.Warn("delivery not written", "id", d.AutomationID, "error", err.Error())
		return 0
	}
	id, _ := res.LastInsertId()
	return id
}

func seenKey(id, key string, since int64) bool {
	var one int
	err := store.DB().QueryRow(`SELECT 1 FROM automation_deliveries
		WHERE automation_id = ? AND key = ? AND at >= ? AND status = 'accepted' LIMIT 1`, id, key, since).Scan(&one)
	return err == nil
}

func acceptedSince(id string, since int64) int {
	var n int
	_ = store.DB().QueryRow(`SELECT COUNT(*) FROM automation_deliveries
		WHERE automation_id = ? AND at >= ? AND status = 'accepted' AND source != 'manual'`, id, since).Scan(&n)
	return n
}

func pendingDeliveries(id string) []*deliveryRow {
	return queryDeliveries(`SELECT `+deliveryColumns+` FROM automation_deliveries
		WHERE automation_id = ? AND status = 'accepted' AND run_id IS NULL ORDER BY id`, id)
}

func claim(ids []int64, runID string) {
	tx, err := store.DB().Begin()
	if err != nil {
		return
	}
	for _, id := range ids {
		_, _ = tx.Exec(`UPDATE automation_deliveries SET run_id = ? WHERE id = ?`, runID, id)
	}
	_ = tx.Commit()
}

func deliveriesPage(id string, limit int, before *int64) []*deliveryRow {
	return queryDeliveries(`SELECT `+deliveryColumns+` FROM automation_deliveries
		WHERE automation_id = ? AND (? IS NULL OR id < ?) ORDER BY id DESC LIMIT ?`, id, before, before, limit)
}

func deliveriesOfRun(runID string) []*deliveryRow {
	return queryDeliveries(`SELECT `+deliveryColumns+` FROM automation_deliveries WHERE run_id = ? ORDER BY id`, runID)
}

type skippedRow struct {
	deliveryRow
	OriginalAt      *int64
	OriginalStarted *int64
}

func skippedDeliveries(id string, since *int64, limit int) []skippedRow {
	rows, err := store.DB().Query(`SELECT `+prefixed("d.", deliveryColumns)+`, o.at, r.started_at
		FROM automation_deliveries d
		LEFT JOIN automation_deliveries o ON d.status = 'duplicate' AND o.id = (
		  SELECT p.id FROM automation_deliveries p
		  WHERE p.automation_id = d.automation_id AND p.key = d.key AND p.status = 'accepted' AND p.id < d.id
		  ORDER BY p.id DESC LIMIT 1)
		LEFT JOIN automation_runs r ON r.id = o.run_id
		WHERE d.automation_id = ? AND d.status IN ('duplicate', 'capped') AND (? IS NULL OR d.at >= ?)
		ORDER BY d.id DESC LIMIT ?`, id, since, since, limit)
	if err != nil {
		log.Warn("skipped not read", "error", err.Error())
		return nil
	}
	defer rows.Close()
	var out []skippedRow
	for rows.Next() {
		var s skippedRow
		d := &s.deliveryRow
		if rows.Scan(&d.ID, &d.AutomationID, &d.At, &d.Source, &d.Key, &d.Words, &d.Payload, &d.Status, &d.RunID,
			&d.CallerSession, &d.CallerRun, &d.CallerAutomation, &s.OriginalAt, &s.OriginalStarted) == nil {
			out = append(out, s)
		}
	}
	return out
}

func prefixed(prefix, columns string) string {
	parts := strings.Split(columns, ",")
	for i, p := range parts {
		parts[i] = prefix + strings.TrimSpace(p)
	}
	return strings.Join(parts, ", ")
}

func addRun(r *runRow) {
	_, err := store.DB().Exec(`INSERT INTO automation_runs (`+runColumns+`)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		r.ID, r.AutomationID, r.SessionID, r.Trial, r.StartedAt, r.EndedAt, r.Outcome, r.Summary,
		r.NotesBefore, r.NotesAfter, r.Output, r.ExitCode, r.CallerSession, r.CallerRun, r.CallerAutomation)
	if err != nil {
		log.Warn("run not written", "id", r.AutomationID, "error", err.Error())
	}
}

// updateRun sets the named columns, which are this file's own constants.
func updateRun(runID string, set map[string]any) {
	if len(set) == 0 {
		return
	}
	var assignments []string
	var args []any
	for column, value := range set {
		assignments = append(assignments, column+" = ?")
		args = append(args, value)
	}
	args = append(args, runID)
	if _, err := store.DB().Exec(`UPDATE automation_runs SET `+strings.Join(assignments, ", ")+` WHERE id = ?`,
		args...); err != nil {
		log.Warn("run not updated", "run", runID, "error", err.Error())
	}
}

func getRun(runID string) *runRow {
	r, err := scanRun(store.DB().QueryRow(`SELECT `+runColumns+` FROM automation_runs WHERE id = ?`, runID))
	if err != nil {
		return nil
	}
	return r
}

func runBySession(sessionID string) *runRow {
	r, err := scanRun(store.DB().QueryRow(`SELECT `+runColumns+` FROM automation_runs WHERE session_id = ?`, sessionID))
	if err != nil {
		return nil
	}
	return r
}

func runsPage(id string, limit int, trials bool, before *string) []*runRow {
	trial := "AND trial = 0"
	if trials {
		trial = ""
	}
	return queryRuns(`SELECT `+runColumns+` FROM automation_runs WHERE automation_id = ? `+trial+`
		AND (? IS NULL OR (started_at, rowid) < (SELECT started_at, rowid FROM automation_runs WHERE id = ?))
		ORDER BY started_at DESC, rowid DESC LIMIT ?`, id, before, before, limit)
}

func lastRun(id string) *runRow {
	runs := runsPage(id, 1, false, nil)
	if len(runs) == 0 {
		return nil
	}
	return runs[0]
}

func runningRuns() []*runRow {
	return queryRuns(`SELECT ` + runColumns + ` FROM automation_runs WHERE outcome = 'running'`)
}

func expiredSessions(doneBefore, before int64) [][2]string {
	rows, err := store.DB().Query(`SELECT id, session_id FROM automation_runs
		WHERE session_id IS NOT NULL AND ended_at IS NOT NULL
		  AND ((outcome IN ('done', 'interrupted') AND ended_at < ?) OR ended_at < ?)`, doneBefore, before)
	if err != nil {
		return nil
	}
	defer rows.Close()
	var out [][2]string
	for rows.Next() {
		var run, session string
		if rows.Scan(&run, &session) == nil {
			out = append(out, [2]string{run, session})
		}
	}
	return out
}

func forgetSession(runID string) {
	_, _ = store.DB().Exec(`UPDATE automation_runs SET session_id = NULL WHERE id = ?`, runID)
}

func deleteRows(id string) {
	tx, err := store.DB().Begin()
	if err != nil {
		return
	}
	for _, table := range []string{"automation_state", "automation_runs", "automation_deliveries"} {
		_, _ = tx.Exec(`DELETE FROM `+table+` WHERE automation_id = ?`, id)
	}
	_ = tx.Commit()
}

type project struct{ Path, Name string }

func allProjects() []project {
	rows, err := store.DB().Query(`SELECT path, name FROM projects ORDER BY sort_order`)
	if err != nil {
		return nil
	}
	defer rows.Close()
	var out []project
	for rows.Next() {
		var p project
		if rows.Scan(&p.Path, &p.Name) == nil {
			out = append(out, p)
		}
	}
	return out
}

func setTaskRun(projectPath string, taskNumber int, column, runID string) {
	if column != "created_by_run" && column != "started_by_run" {
		return
	}
	_, err := store.DB().Exec(`UPDATE tasks SET `+column+` = ? WHERE project_path = ? AND task_number = ?`,
		runID, projectPath, taskNumber)
	if err != nil {
		log.Warn("run not recorded on task", "error", err.Error())
	}
}

func deleteChatRows(sessionID string) {
	for _, q := range []string{
		`DELETE FROM chat_subscriptions WHERE chat_id = ?`,
		`DELETE FROM chat_sessions WHERE id = ?`,
	} {
		if _, err := store.DB().Exec(q, sessionID); err != nil && err != sql.ErrNoRows {
			log.Warn("chat not deleted", "session", sessionID, "error", err.Error())
		}
	}
}
