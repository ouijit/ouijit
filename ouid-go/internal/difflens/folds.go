package difflens

import (
	"crypto/sha1"
	"database/sql"
	"encoding/hex"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"sync"
	"syscall"

	"github.com/ouijit/ouijit/ouid-go/internal/store"
)

// A fold is a Viewed mark by path (or by section for part of a split file), a
// lens part by its id, or a folder by path and a trailing `/`. A mark with a
// file holds only while that file is as it was when marked, since the agent
// is still writing in this tree; one under a lens part holds only while that
// writing of the lens is stored for one of the worktree's comparisons.
type FoldChange struct {
	ID     string  `json:"id"`
	Folded bool    `json:"folded"`
	File   *string `json:"file"`
}

type foldRow struct {
	id, lens   string
	path, hash sql.NullString
}

// foldTurn keeps a write that hashes files from landing after a later one
// that did not, and a sweep from deleting a mark set while it read.
var foldTurn sync.Mutex

// contentHash hashes what git diffs: a symlink's target rather than what it
// points at, and a file's executable bit with its bytes. "" is unreadable,
// which says nothing about whether it changed.
func contentHash(worktree, file string) string {
	at := filepath.Join(worktree, file)
	info, err := os.Lstat(at)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) || errors.Is(err, syscall.ENOTDIR) {
			return "absent"
		}
		return ""
	}
	h := sha1.New()
	switch {
	case info.IsDir():
		return "directory"
	case info.Mode()&fs.ModeSymlink != 0:
		target, err := os.Readlink(at)
		if err != nil {
			return ""
		}
		h.Write([]byte("symlink\x00" + target))
	case info.Mode().IsRegular():
		if info.Mode()&0o100 != 0 {
			h.Write([]byte("executable\x00"))
		} else {
			h.Write([]byte("file\x00"))
		}
		f, err := os.Open(at)
		if err != nil {
			return ""
		}
		defer f.Close()
		if _, err := io.Copy(h, f); err != nil {
			return ""
		}
	default:
		return ""
	}
	return hex.EncodeToString(h.Sum(nil))
}

func hasher(worktree string) func(string) string {
	hashes := map[string]string{}
	return func(file string) string {
		if h, ok := hashes[file]; ok {
			return h
		}
		hashes[file] = contentHash(worktree, file)
		return hashes[file]
	}
}

func liveWritings(worktree string) (map[string]bool, error) {
	rows, err := store.DB().Query(`SELECT groups FROM diff_lenses WHERE instr(subject_key, ?) = 1 AND groups IS NOT NULL`,
		worktreeKeyPrefix(worktree))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	writings := map[string]bool{}
	for rows.Next() {
		var body string
		if err := rows.Scan(&body); err != nil {
			return nil, err
		}
		if groups := parseLens(body); groups != nil {
			writings[writingOf(groups)] = true
		}
	}
	return writings, rows.Err()
}

func sweep(worktree string, live map[string]bool, hashOf func(string) string) ([]string, error) {
	rows, err := store.DB().Query(`SELECT id, lens, path, content_hash FROM diff_folds WHERE worktree_path = ?`, worktree)
	if err != nil {
		return nil, err
	}
	var all []foldRow
	for rows.Next() {
		var r foldRow
		if err := rows.Scan(&r.id, &r.lens, &r.path, &r.hash); err != nil {
			rows.Close()
			return nil, err
		}
		all = append(all, r)
	}
	rows.Close()
	held, gone := []string{}, []string{}
	for _, r := range all {
		hash := ""
		if r.path.Valid {
			hash = hashOf(r.path.String)
		}
		if (r.lens == "" || live[r.lens]) && (hash == "" || hash == r.hash.String) {
			held = append(held, r.id)
		} else {
			gone = append(gone, r.id)
		}
	}
	return held, applyFolds(worktree, gone, nil)
}

func applyFolds(worktree string, removed []string, added []foldRow) error {
	if len(removed) == 0 && len(added) == 0 {
		return nil
	}
	tx, err := store.DB().Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, id := range removed {
		if _, err := tx.Exec(`DELETE FROM diff_folds WHERE worktree_path = ? AND id = ?`, worktree, id); err != nil {
			return err
		}
	}
	for _, r := range added {
		if _, err := tx.Exec(`INSERT OR REPLACE INTO diff_folds (worktree_path, id, lens, path, content_hash)
			VALUES (?, ?, ?, ?, ?)`, worktree, r.id, r.lens, r.path, r.hash); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func foldsInDiff(worktree string) ([]string, error) {
	foldTurn.Lock()
	defer foldTurn.Unlock()
	live, err := liveWritings(worktree)
	if err != nil {
		return nil, err
	}
	// A worktree moved to the trash would read every marked file as deleted.
	hashOf := func(string) string { return "" }
	if _, err := os.Stat(worktree); err == nil {
		hashOf = hasher(worktree)
	}
	return sweep(worktree, live, hashOf)
}

func setFolds(worktree string, changes []FoldChange) ([]string, error) {
	foldTurn.Lock()
	defer foldTurn.Unlock()
	live, err := liveWritings(worktree)
	if err != nil {
		return nil, err
	}
	hashOf := hasher(worktree)
	var removed []string
	var added []foldRow
	for _, c := range changes {
		if !c.Folded {
			removed = append(removed, c.ID)
			continue
		}
		r := foldRow{id: c.ID}
		if writing := writingOfPart(c.ID); live[writing] {
			r.lens = writing
		}
		if c.File != nil {
			r.path = sql.NullString{String: *c.File, Valid: true}
		}
		if c.File != nil && *c.File != "" {
			if h := hashOf(*c.File); h != "" {
				r.hash = sql.NullString{String: h, Valid: true}
			}
		}
		added = append(added, r)
	}
	if err := applyFolds(worktree, removed, added); err != nil {
		return nil, err
	}
	// An edited file is released by the list that follows the diff changing,
	// not by rereading every marked file on each click.
	return sweep(worktree, live, func(string) string { return "" })
}
