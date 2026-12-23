// Package systemtrash puts what Ouijit deletes in the user's Trash, where it can be got back.
package systemtrash

import (
	"fmt"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"syscall"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/paths"
)

// Move puts path in the Trash, or deletes it where there is none.
func Move(path string) error {
	if _, err := os.Lstat(path); os.IsNotExist(err) {
		return nil
	}
	abs, err := filepath.Abs(path)
	if err != nil {
		return err
	}
	if runtime.GOOS == "darwin" && byCommand(abs) || runtime.GOOS != "darwin" && freedesktop(abs) {
		return nil
	}
	return os.RemoveAll(abs)
}

func byCommand(path string) bool {
	bin, err := exec.LookPath("trash")
	if err != nil {
		return false
	}
	_ = exec.Command(bin, path).Run()
	_, err = os.Lstat(path)
	return os.IsNotExist(err)
}

// freedesktop follows the Trash spec: the home Trash, else, for a path on
// another volume, that volume's own .Trash-<uid>.
func freedesktop(path string) bool {
	data := os.Getenv("XDG_DATA_HOME")
	if data == "" {
		data = filepath.Join(paths.Home(), ".local", "share")
	}
	if into(filepath.Join(data, "Trash"), path) {
		return true
	}
	top := mountTop(path)
	return top != "" && into(filepath.Join(top, ".Trash-"+strconv.Itoa(os.Getuid())), path)
}

func into(trash, path string) bool {
	files, info := filepath.Join(trash, "files"), filepath.Join(trash, "info")
	if os.MkdirAll(files, 0o700) != nil || os.MkdirAll(info, 0o700) != nil {
		return false
	}
	base := filepath.Base(path)
	for i := 1; i < 1000; i++ {
		name := base
		if i > 1 {
			name = fmt.Sprintf("%s.%d", base, i)
		}
		record := filepath.Join(info, name+".trashinfo")
		f, err := os.OpenFile(record, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
		if os.IsExist(err) {
			continue
		}
		if err != nil {
			return false
		}
		_, _ = fmt.Fprintf(f, "[Trash Info]\nPath=%s\nDeletionDate=%s\n", (&url.URL{Path: path}).EscapedPath(), time.Now().Format("2006-01-02T15:04:05"))
		_ = f.Close()
		if os.Rename(path, filepath.Join(files, name)) != nil {
			_ = os.Remove(record)
			return false
		}
		return true
	}
	return false
}

func mountTop(path string) string {
	device := func(p string) (uint64, bool) {
		var st syscall.Stat_t
		if syscall.Lstat(p, &st) != nil {
			return 0, false
		}
		return uint64(st.Dev), true
	}
	dev, ok := device(path)
	if !ok {
		return ""
	}
	top := path
	for parent := filepath.Dir(top); parent != top; parent = filepath.Dir(top) {
		if d, ok := device(parent); !ok || d != dev {
			break
		}
		top = parent
	}
	return top
}
