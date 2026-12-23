package github

import (
	"crypto/rand"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/api"
)

// parseInt reads a number as JavaScript's parseInt does: leading digits, the rest ignored.
func parseInt(s string) (int, bool) {
	s = strings.TrimLeft(s, " \t\n\r\v\f")
	end := 0
	if end < len(s) && (s[end] == '-' || s[end] == '+') {
		end++
	}
	for end < len(s) && s[end] >= '0' && s[end] <= '9' {
		end++
	}
	n, err := strconv.Atoi(s[:end])
	return n, err == nil
}

func requireInt(r *api.Request, param, label string) (int, error) {
	n, ok := parseInt(r.Params[param])
	if !ok {
		return 0, api.Errorf(400, "%s must be an integer", label)
	}
	return n, nil
}

func prNumber(r *api.Request) (int, error) { return requireInt(r, "pr", "Pull request number") }

func isoNow() string { return time.Now().UTC().Format("2006-01-02T15:04:05.000Z") }

func uuid() string {
	b := make([]byte, 16)
	_, _ = rand.Read(b)
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:])
}

func bodyInt(r *api.Request, key string) (int, bool) {
	f, ok := r.Body[key].(float64)
	return int(f), ok
}
