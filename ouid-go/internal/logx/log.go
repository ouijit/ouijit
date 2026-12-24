// Package logx writes ouid's log beside its state, ouid/ouid.log.
package logx

import (
	"encoding/json"
	"fmt"
	"os"
	"sync"
	"time"
)

const maxBytes = 5 * 1024 * 1024

var (
	mu   sync.Mutex
	file string
)

func SetFile(path string) { file = path }

type Logger struct{ scope string }

func Scope(name string) Logger { return Logger{scope: name} }

func (l Logger) Scope(name string) Logger { return Logger{scope: l.scope + ":" + name} }

func (l Logger) Info(msg string, kv ...any)  { l.write("info", msg, kv) }
func (l Logger) Warn(msg string, kv ...any)  { l.write("warn", msg, kv) }
func (l Logger) Error(msg string, kv ...any) { l.write("error", msg, kv) }

func (l Logger) write(level, msg string, kv []any) {
	line := fmt.Sprintf("[%s] [%s] [%s] %s", time.Now().Format("2006-01-02 15:04:05.000"), level, l.scope, msg)
	if len(kv) > 0 {
		meta := map[string]any{}
		for i := 0; i+1 < len(kv); i += 2 {
			meta[fmt.Sprint(kv[i])] = kv[i+1]
		}
		if b, err := json.Marshal(meta); err == nil {
			line += " " + string(b)
		}
	}
	if os.Getenv("OUID_LOG_STDERR") == "1" {
		fmt.Fprintln(os.Stderr, line)
	}
	if file == "" {
		return
	}
	mu.Lock()
	defer mu.Unlock()
	if info, err := os.Stat(file); err == nil && info.Size() > maxBytes {
		_ = os.Rename(file, file+".old")
	}
	f, err := os.OpenFile(file, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err != nil {
		return
	}
	defer f.Close()
	_, _ = f.WriteString(line + "\n")
}
