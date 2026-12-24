// Package files serves what the app shows from disk: markdown panels, the
// images they show, and attachments kept in ouid's own store.
package files

import (
	"path/filepath"
	"sync"
	"time"

	"github.com/fsnotify/fsnotify"
)

const settle = 200 * time.Millisecond

// watchFile calls onChange each time file is saved, until stop. The folder is
// watched rather than the file: most editors save by writing a new file and
// renaming it over the old one, and a watch on the file stays on the one replaced.
func watchFile(file string, onChange func()) (stop func(), err error) {
	w, err := fsnotify.NewWatcher()
	if err != nil {
		return nil, err
	}
	if err := w.Add(filepath.Dir(file)); err != nil {
		w.Close()
		return nil, err
	}
	name := filepath.Base(file)
	var mu sync.Mutex
	var timer *time.Timer
	go func() {
		for {
			select {
			case event, ok := <-w.Events:
				if !ok {
					return
				}
				if filepath.Base(event.Name) != name {
					continue
				}
				mu.Lock()
				if timer != nil {
					timer.Stop()
				}
				timer = time.AfterFunc(settle, onChange)
				mu.Unlock()
			case _, ok := <-w.Errors:
				if !ok {
					return
				}
			}
		}
	}()
	return func() {
		mu.Lock()
		if timer != nil {
			timer.Stop()
		}
		mu.Unlock()
		w.Close()
	}, nil
}
