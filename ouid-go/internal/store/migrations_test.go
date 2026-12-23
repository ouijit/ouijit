package store

import (
	"compress/gzip"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

type fixture struct {
	Schema []map[string]any `json:"schema"`
	Rows   map[string]any   `json:"rows"`
}

func readJSON(t *testing.T, name string, into any) {
	t.Helper()
	b, err := os.ReadFile(filepath.Join("testdata", name))
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(b, into); err != nil {
		t.Fatal(err)
	}
}

func unzipTo(t *testing.T, name, dest string) {
	t.Helper()
	f, err := os.Open(filepath.Join("testdata", name))
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	z, err := gzip.NewReader(f)
	if err != nil {
		t.Fatal(err)
	}
	out, err := os.Create(dest)
	if err != nil {
		t.Fatal(err)
	}
	defer out.Close()
	if _, err := io.Copy(out, z); err != nil {
		t.Fatal(err)
	}
}

// asJSON round-trips through JSON so Go's scanned values compare with what
// better-sqlite3 wrote out.
func asJSON(t *testing.T, v any) any {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	var out any
	if err := json.Unmarshal(b, &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func query(t *testing.T, db *sql.DB, q string) []map[string]any {
	t.Helper()
	rows, err := db.Query(q)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	cols, _ := rows.Columns()
	var out []map[string]any
	for rows.Next() {
		vals := make([]any, len(cols))
		ptrs := make([]any, len(cols))
		for i := range vals {
			ptrs[i] = &vals[i]
		}
		if err := rows.Scan(ptrs...); err != nil {
			t.Fatal(err)
		}
		row := map[string]any{}
		for i, c := range cols {
			row[c] = vals[i]
		}
		out = append(out, row)
	}
	return out
}

func schemaOf(t *testing.T, db *sql.DB) any {
	return asJSON(t, query(t, db, `SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_autoindex%' ORDER BY name`))
}

func rowsOf(t *testing.T, db *sql.DB) any {
	out := map[string]any{}
	for _, table := range query(t, db, `SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`) {
		name := table["name"].(string)
		rows := query(t, db, fmt.Sprintf(`SELECT * FROM "%s" ORDER BY rowid`, name))
		if name == "schema_migrations" {
			versions := []any{}
			for _, r := range rows {
				versions = append(versions, r["version"])
			}
			out[name] = versions
			continue
		}
		if rows == nil {
			rows = []map[string]any{}
		}
		out[name] = rows
	}
	return asJSON(t, out)
}

func TestADatabaseFromAnyVersionMigratesToTheFreshSchemaWithItsRows(t *testing.T) {
	var fresh any
	readJSON(t, "fresh.json", &fresh)

	dir := t.TempDir()
	db, err := connect(filepath.Join(dir, "ouijit.db"))
	if err != nil {
		t.Fatal(err)
	}
	if got := schemaOf(t, db); !reflect.DeepEqual(got, fresh) {
		t.Fatalf("fresh schema differs from TypeScript's:\n%v\nwant\n%v", got, fresh)
	}
	db.Close()
	if _, err := os.Stat(filepath.Join(dir, "backups")); !os.IsNotExist(err) {
		t.Fatalf("a fresh database was backed up: %v", err)
	}

	for n := 1; n < len(migrations); n++ {
		t.Run(fmt.Sprintf("v%d", n), func(t *testing.T) {
			var want fixture
			readJSON(t, fmt.Sprintf("v%d.json", n), &want)
			dir := t.TempDir()
			path := filepath.Join(dir, "ouijit.db")
			unzipTo(t, fmt.Sprintf("v%d.db.gz", n), path)

			db, err := connect(path)
			if err != nil {
				t.Fatal(err)
			}
			defer db.Close()
			if got := schemaOf(t, db); !reflect.DeepEqual(got, fresh) {
				t.Errorf("schema differs from a fresh one:\n%v\nwant\n%v", got, fresh)
			}
			if got := rowsOf(t, db); !reflect.DeepEqual(got, asJSON(t, want.Rows)) {
				t.Errorf("rows differ from TypeScript's:\n%v\nwant\n%v", got, want.Rows)
			}

			backup, err := sql.Open("sqlite", filepath.Join(dir, "backups", fmt.Sprintf("ouijit-v%d.db", n))+"?mode=ro")
			if err != nil {
				t.Fatal(err)
			}
			defer backup.Close()
			var highest int
			if err := backup.QueryRow(`SELECT max(version) FROM schema_migrations`).Scan(&highest); err != nil || highest != n {
				t.Errorf("backup is at version %d (%v), want %d", highest, err, n)
			}
		})
	}
}
