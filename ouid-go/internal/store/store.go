// Package store is ouid's SQLite database: the same file, schema and
// migrations as src/db, so either server opens what the other wrote.
package store

import (
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"sync"

	_ "modernc.org/sqlite"
)

var (
	db     *sql.DB
	closed bool
	once   sync.Mutex
)

// Open opens the database at path, migrating it to this build's schema.
func Open(path string) (*sql.DB, error) {
	once.Lock()
	defer once.Unlock()
	if db != nil && !closed {
		return db, nil
	}
	conn, err := connect(path)
	if err != nil {
		return nil, err
	}
	db, closed = conn, false
	return db, nil
}

// connect opens path as better-sqlite3 does in src/db/database.ts: WAL, foreign
// keys on, a 5 s busy timeout, and double-quoted strings never taken as literals.
func connect(path string) (*sql.DB, error) {
	conn, err := sql.Open("sqlite", path+"?_dqs=0&_pragma=journal_mode(WAL)&_pragma=foreign_keys(1)&_pragma=busy_timeout(5000)")
	if err != nil {
		return nil, err
	}
	// One connection: better-sqlite3 is one connection too, and SQLite serialises writers anyway.
	conn.SetMaxOpenConns(1)
	if err := migrate(conn, path); err != nil {
		conn.Close()
		return nil, err
	}
	return conn, nil
}

func DB() *sql.DB {
	if db == nil {
		panic("database not open")
	}
	return db
}

// Close keeps the closed handle, so what still writes while ouid stops gets an
// error back rather than a nil database.
func Close() {
	once.Lock()
	defer once.Unlock()
	if db != nil && !closed {
		db.Close()
		closed = true
	}
}

func applied(conn *sql.DB) (map[int]bool, error) {
	rows, err := conn.Query(`SELECT version FROM schema_migrations`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[int]bool{}
	for rows.Next() {
		var v int
		if err := rows.Scan(&v); err != nil {
			return nil, err
		}
		out[v] = true
	}
	return out, rows.Err()
}

func migrate(conn *sql.DB, path string) error {
	if _, err := conn.Exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );`); err != nil {
		return err
	}
	done, err := applied(conn)
	if err != nil {
		return err
	}
	if err := backUpBeforeMigrating(conn, path, done); err != nil {
		return err
	}
	for _, m := range migrations {
		if done[m.version] {
			continue
		}
		tx, err := conn.Begin()
		if err != nil {
			return err
		}
		if err := m.up(tx); err != nil {
			tx.Rollback()
			return fmt.Errorf("migration %d: %w", m.version, err)
		}
		if _, err := tx.Exec(`INSERT INTO schema_migrations (version) VALUES (?)`, m.version); err != nil {
			tx.Rollback()
			return err
		}
		if err := tx.Commit(); err != nil {
			return err
		}
	}
	return nil
}

// backUpBeforeMigrating keeps the database as it was before this build's migrations,
// for going back to the release it came from: backups/ouijit-v<version>.db.
func backUpBeforeMigrating(conn *sql.DB, path string, done map[int]bool) error {
	if len(done) == 0 {
		return nil
	}
	highest, pending := 0, false
	for v := range done {
		highest = max(highest, v)
	}
	for _, m := range migrations {
		if !done[m.version] {
			pending = true
		}
	}
	if !pending {
		return nil
	}
	dest := filepath.Join(filepath.Dir(path), "backups", fmt.Sprintf("ouijit-v%d.db", highest))
	if _, err := os.Stat(dest); err == nil {
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil {
		return err
	}
	_, err := conn.Exec(`VACUUM INTO ?`, dest)
	return err
}
