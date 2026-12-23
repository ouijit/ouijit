package store

import (
	"database/sql"
	"errors"
)

type migration struct {
	version int
	up      func(tx *sql.Tx) error
}

var errNotPorted = errors.New("not ported yet")

func notPorted(*sql.Tx) error { return errNotPorted }

// migrations are src/db/migrations, one for one.
var migrations = func() []migration {
	out := make([]migration, 30)
	for i := range out {
		out[i] = migration{version: i + 1, up: notPorted}
	}
	return out
}()
