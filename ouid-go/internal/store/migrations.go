package store

import (
	"database/sql"
	"fmt"
	"slices"
)

type migration struct {
	version int
	up      func(tx *sql.Tx) error
}

// migrations are src/db/migrations, one for one: a database either server
// left at any version has to end at the schema the other would give it.
var migrations = []migration{
	{1, sqlStep(m001)},
	{2, sqlStep(m002)},
	{3, sqlStep(m003)},
	{4, sqlStep(m004)},
	{5, projectSortOrder},
	{6, scriptsTable},
	{7, sqlStep(m007hooks, m007settings)},
	{8, sqlStep(`ALTER TABLE tasks ADD COLUMN parent_task_number INTEGER`)},
	{9, sqlStep(m009)},
	{10, addColumnUnlessPresent("projects", "icon_color", "TEXT")},
	{11, dropColumnIfPresent("projects", "icon_data_url")},
	{12, perRunnableRestart},
	{13, dropColumnIfPresent("tasks", "sandboxed")},
	{14, githubDiffAndNotes},
	{15, sqlStep(m015)},
	{16, linearTaskFields},
	{17, sqlStep(m017)},
	{18, addColumnUnlessPresent("hooks", "sandbox", "TEXT")},
	{19, sqlStep(`DROP TABLE IF EXISTS task_tags; DROP TABLE IF EXISTS tags;`)},
	{20, sqlStep(m020)},
	{21, sqlStep(m021)},
	{22, sqlStep(`DROP TABLE IF EXISTS chat_task_owners`)},
	{23, addColumnUnlessPresent("tasks", "surface", "TEXT")},
	{24, sqlStep(m024)},
	{25, untieProjectOrder},
	{26, addColumnUnlessPresent("projects", "icon_image", "TEXT")},
	{27, sqlStep(m027)},
	{28, automationRunsDone},
	{29, automationRunOutput},
	{30, automationCallers},
}

func sqlStep(statements ...string) func(*sql.Tx) error {
	return func(tx *sql.Tx) error {
		for _, s := range statements {
			if _, err := tx.Exec(s); err != nil {
				return err
			}
		}
		return nil
	}
}

func columns(tx *sql.Tx, table string) ([]string, error) {
	rows, err := tx.Query(`SELECT name FROM pragma_table_info(?)`, table)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			return nil, err
		}
		out = append(out, name)
	}
	return out, rows.Err()
}

func hasColumn(tx *sql.Tx, table, column string) (bool, error) {
	cols, err := columns(tx, table)
	return slices.Contains(cols, column), err
}

func hasTable(tx *sql.Tx, name string) (bool, error) {
	var n int
	err := tx.QueryRow(`SELECT count(*) FROM sqlite_master WHERE type='table' AND name=?`, name).Scan(&n)
	return n > 0, err
}

func addColumns(tx *sql.Tx, table string, defs [][2]string) error {
	have, err := columns(tx, table)
	if err != nil {
		return err
	}
	for _, d := range defs {
		if slices.Contains(have, d[0]) {
			continue
		}
		if _, err := tx.Exec(fmt.Sprintf(`ALTER TABLE %s ADD COLUMN %s %s`, table, d[0], d[1])); err != nil {
			return err
		}
	}
	return nil
}

func addColumnUnlessPresent(table, column, def string) func(*sql.Tx) error {
	return func(tx *sql.Tx) error { return addColumns(tx, table, [][2]string{{column, def}}) }
}

func dropColumnIfPresent(table, column string) func(*sql.Tx) error {
	return func(tx *sql.Tx) error {
		has, err := hasColumn(tx, table, column)
		if err != nil || !has {
			return err
		}
		_, err = tx.Exec(fmt.Sprintf(`ALTER TABLE %s DROP COLUMN %s`, table, column))
		return err
	}
}

func renumberProjects(tx *sql.Tx, order string) error {
	rows, err := tx.Query(`SELECT path FROM projects ORDER BY ` + order)
	if err != nil {
		return err
	}
	var paths []string
	for rows.Next() {
		var p string
		if err := rows.Scan(&p); err != nil {
			rows.Close()
			return err
		}
		paths = append(paths, p)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	for i, p := range paths {
		if _, err := tx.Exec(`UPDATE projects SET sort_order = ? WHERE path = ?`, i, p); err != nil {
			return err
		}
	}
	return nil
}

func projectSortOrder(tx *sql.Tx) error {
	has, err := hasColumn(tx, "projects", "sort_order")
	if err != nil || has {
		return err
	}
	if _, err := tx.Exec(`ALTER TABLE projects ADD COLUMN sort_order INTEGER DEFAULT 0`); err != nil {
		return err
	}
	return renumberProjects(tx, `name COLLATE NOCASE`)
}

func untieProjectOrder(tx *sql.Tx) error {
	return renumberProjects(tx, `sort_order, name COLLATE NOCASE`)
}

func scriptsTable(tx *sql.Tx) error {
	has, err := hasTable(tx, "scripts")
	if err != nil || has {
		return err
	}
	_, err = tx.Exec(m006)
	return err
}

func perRunnableRestart(tx *sql.Tx) error {
	for _, table := range []string{"scripts", "hooks"} {
		if err := addColumns(tx, table, [][2]string{{"restart_if_running", "INTEGER NOT NULL DEFAULT 0"}}); err != nil {
			return err
		}
	}
	has, err := hasTable(tx, "project_settings")
	if err != nil || !has {
		return err
	}
	_, err = tx.Exec(`DROP TABLE project_settings`)
	return err
}

func githubDiffAndNotes(tx *sql.Tx) error {
	if err := addColumns(tx, "tasks", [][2]string{{"github_pr_number", "INTEGER"}, {"github_issue_number", "INTEGER"}}); err != nil {
		return err
	}
	_, err := tx.Exec(m014)
	return err
}

func linearTaskFields(tx *sql.Tx) error {
	return addColumns(tx, "tasks", [][2]string{
		{"linear_issue_id", "TEXT"},
		{"linear_issue_identifier", "TEXT"},
		{"suggested_branch", "TEXT"},
	})
}

func automationRunsDone(tx *sql.Tx) error {
	if _, err := tx.Exec(`UPDATE automation_runs SET outcome = 'done' WHERE outcome IN ('nothing', 'reported', 'needs')`); err != nil {
		return err
	}
	for _, column := range []string{"report_path", "opened_at"} {
		if err := dropColumnIfPresent("automation_runs", column)(tx); err != nil {
			return err
		}
	}
	return nil
}

func automationRunOutput(tx *sql.Tx) error {
	return addColumns(tx, "automation_runs", [][2]string{{"output", "TEXT"}, {"exit_code", "INTEGER"}})
}

func automationCallers(tx *sql.Tx) error {
	caller := [][2]string{{"caller_session", "TEXT"}, {"caller_run", "TEXT"}, {"caller_automation", "TEXT"}}
	if err := addColumns(tx, "automation_deliveries", caller); err != nil {
		return err
	}
	if err := addColumns(tx, "automation_runs", caller); err != nil {
		return err
	}
	return addColumns(tx, "tasks", [][2]string{{"created_by_run", "TEXT"}, {"started_by_run", "TEXT"}})
}
