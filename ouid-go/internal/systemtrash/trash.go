// Package systemtrash puts what Ouijit deletes in the user's Trash, where it can be got back.
package systemtrash

import (
	"errors"
	"fmt"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/paths"
)

// NSFileManager rather than Finder: moving to the Trash through Finder asks for Automation access.
const nsTrash = `function run(argv) {
  ObjC.import('Foundation');
  const error = Ref();
  const url = $.NSURL.fileURLWithPath(argv[0]);
  if (!$.NSFileManager.defaultManager.trashItemAtURLResultingItemURLError(url, null, error)) {
    throw new Error(ObjC.unwrap(error[0].localizedDescription));
  }
}`

// Move puts path in the Trash: a `trash` on the user's PATH (macOS's own from
// 15 on, or trash-cli), else the system's. Deleted outright only on a system
// with no Trash.
func Move(path string) error {
	if _, err := os.Lstat(path); os.IsNotExist(err) {
		return nil
	}
	abs, err := filepath.Abs(path)
	if err != nil {
		return err
	}
	if bin, err := exec.LookPath("trash"); err == nil {
		return run(bin, abs)
	}
	switch runtime.GOOS {
	case "darwin":
		return run("/usr/bin/osascript", "-l", "JavaScript", "-e", nsTrash, abs)
	case "linux":
		return freedesktop(abs)
	}
	return os.RemoveAll(abs)
}

func run(name string, args ...string) error {
	out, err := exec.Command(name, args...).CombinedOutput()
	if err != nil {
		if msg := strings.TrimSpace(string(out)); msg != "" {
			return errors.New(msg)
		}
	}
	return err
}

// freedesktop moves path into the home Trash with the record a file manager restores it from.
func freedesktop(path string) error {
	data := os.Getenv("XDG_DATA_HOME")
	if data == "" {
		data = filepath.Join(paths.Home(), ".local", "share")
	}
	trash := filepath.Join(data, "Trash")
	files, info := filepath.Join(trash, "files"), filepath.Join(trash, "info")
	if err := os.MkdirAll(files, 0o700); err != nil {
		return err
	}
	if err := os.MkdirAll(info, 0o700); err != nil {
		return err
	}
	base := filepath.Base(path)
	for n := 1; ; n++ {
		name := base
		if n > 1 {
			name = fmt.Sprintf("%s.%d", base, n)
		}
		record := filepath.Join(info, name+".trashinfo")
		f, err := os.OpenFile(record, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
		if os.IsExist(err) {
			continue
		}
		if err != nil {
			return err
		}
		_, _ = fmt.Fprintf(f, "[Trash Info]\nPath=%s\nDeletionDate=%s\n", (&url.URL{Path: path}).EscapedPath(), time.Now().Format("2006-01-02T15:04:05"))
		_ = f.Close()
		target := filepath.Join(files, name)
		err = os.Rename(path, target)
		if errors.Is(err, syscall.EXDEV) {
			if err = run("cp", "-RP", path, target); err == nil {
				err = os.RemoveAll(path)
			}
		}
		if err != nil {
			_ = os.Remove(record)
		}
		return err
	}
}
