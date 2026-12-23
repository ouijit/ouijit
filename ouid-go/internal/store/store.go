// Package store is ouid's SQLite database: the same file, schema and
// migrations as src/db, so either server opens what the other wrote.
package store

import (
	"database/sql"
	_ "embed"
	"fmt"
	"os"
	"path/filepath"
	"sync"

	_ "modernc.org/sqlite"
)

//go:embed schema.sql
var freshSchema string

var (
	db   *sql.DB
	once sync.Mutex
)

// Open opens the database at path, migrating it to this build's schema.
func Open(path string) (*sql.DB, error) {
	once.Lock()
	defer once.Unlock()
	if db != nil {
		return db, nil
	}
	dsn := "file:" + path + "?_pragma=journal_mode(WAL)&_pragma=foreign_keys(1)&_pragma=busy_timeout(5000)"
	conn, err := sql.Open("sqlite", dsn)
	if err != nil {
		return nil, err
	}
	// One connection: better-sqlite3 is one connection too, and SQLite serialises writers anyway.
	conn.SetMaxOpenConns(1)
	if err := migrate(conn, path); err != nil {
		conn.Close()
		return nil, err
	}
	db = conn
	return db, nil
}

func DB() *sql.DB {
	if db == nil {
		panic("database not open")
	}
	return db
}

func Close() {
	once.Lock()
	defer once.Unlock()
	if db != nil {
		db.Close()
		db = nil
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
	if len(done) == 0 {
		return createFresh(conn)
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

// createFresh lays down the schema the migrations end at, recorded as each of them applied.
func createFresh(conn *sql.DB) error {
	tx, err := conn.Begin()
	if err != nil {
		return err
	}
	if _, err := tx.Exec(freshSchema); err != nil {
		tx.Rollback()
		return err
	}
	for _, m := range migrations {
		if _, err := tx.Exec(`INSERT INTO schema_migrations (version) VALUES (?)`, m.version); err != nil {
			tx.Rollback()
			return err
		}
	}
	return tx.Commit()
}

// backUpBeforeMigrating keeps the database as it was before this build's migrations,
// for going back to the release it came from: backups/ouijit-v<version>.db.
func backUpBeforeMigrating(conn *sql.DB, path string, done map[int]bool) error {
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
