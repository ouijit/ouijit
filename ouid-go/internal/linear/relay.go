package linear

import (
	"encoding/json"
	"errors"
	"os"
	"sync"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
)

// A machine reached over SSH keeps no key: each request goes to the ouid it is
// reached from, which sends it with its own key and hands back the answer.

type RelayRequest struct {
	ID      int    `json:"id"`
	Project string `json:"project"`
	Body    string `json:"body"`
}

const relayTimeout = 30 * time.Second

var (
	relayMu sync.Mutex
	waiting = map[int]chan *answer{}
	nextID  int
)

func relayedFetch(apiKey, body string) (*answer, error) {
	relayMu.Lock()
	nextID++
	id := nextID
	ch := make(chan *answer, 1)
	waiting[id] = ch
	relayMu.Unlock()
	defer func() {
		relayMu.Lock()
		delete(waiting, id)
		relayMu.Unlock()
	}()
	ipc.Push("linear:relay", RelayRequest{ID: id, Project: apiKey[len(relayedPrefix):], Body: body})
	select {
	case a := <-ch:
		return a, nil
	case <-time.After(relayTimeout):
		return nil, errors.New("No answer from the machine Ouijit is reached from")
	}
}

func answerRelay(id int, a answer) {
	relayMu.Lock()
	ch := waiting[id]
	relayMu.Unlock()
	if ch != nil {
		ch <- &a
	}
}

// SendRelayed is the near side: a machine's request, sent with this machine's
// key for the project as this machine names it.
func SendRelayed(project, body string) json.RawMessage {
	c := readCredential(project)
	key := ""
	if c != nil && c.storage != "relayed" {
		key = c.apiKey
	}
	b, _ := json.Marshal(sendWithKey(key, body))
	return b
}

func sendWithKey(apiKey, body string) answer {
	if apiKey == "" {
		host, _ := os.Hostname()
		message := "No Linear API key on " + host + ". Add one in App Settings."
		errBody, _ := json.Marshal(map[string]any{"errors": []any{map[string]any{"message": message,
			"extensions": map[string]string{"type": "authentication error"}}}})
		return answer{Status: 401, Headers: [][]string{{"content-type", "application/json"}}, Body: string(errBody)}
	}
	a, err := direct(apiKey, body)
	if err != nil {
		return answer{Status: 502, Headers: [][]string{}}
	}
	return *a
}

func init() {
	ipc.Handle("linear:relay-answer", func(a ipc.Args) (any, error) {
		var ans answer
		if err := a.Bind(1, &ans); err != nil {
			return nil, err
		}
		answerRelay(int(a.Int(0)), ans)
		return nil, nil
	})
	ipc.Handle("linear:legacy-keys", func(ipc.Args) (any, error) { return legacyCredentials(), nil })
	ipc.Handle("linear:adopt-key", func(a ipc.Args) (any, error) {
		return adoptLegacyCredential(a.String(0), a.String(1)), nil
	})
}
