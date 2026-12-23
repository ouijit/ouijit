package automations

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"time"
)

// trash moves a folder to the user's Trash, where a deleted automation can be got back.
func trash(dir string) error {
	if runtime.GOOS != "darwin" {
		if gio, err := exec.LookPath("gio"); err == nil {
			return exec.Command(gio, "trash", dir).Run()
		}
		return errors.New("no trash on this machine")
	}
	bin := filepath.Join(homeDir(), ".Trash")
	dest := filepath.Join(bin, filepath.Base(dir))
	if _, err := os.Lstat(dest); err == nil {
		dest = fmt.Sprintf("%s %s", dest, time.Now().Format("15.04.05"))
	}
	return os.Rename(dir, dest)
}
