package machines

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"time"

)

// Linear, for a machine reached over SSH, keeps no key of its own: each
// request it would send goes instead to the ouid it is reached from, which
// sends it with its own key and hands back the response.

// RelayAnswer is Linear's response, as it crosses between machines.
type RelayAnswer struct {
	Status  int         `json:"status"`
	Headers [][2]string `json:"headers"`
	Body    string      `json:"body"`
}

type relayRequest struct {
	ID      int64  `json:"id"`
	Project string `json:"project"`
	Body    string `json:"body"`
}

const relayTimeout = 30 * time.Second

// LinearKey is this machine's key for a project, as the linear slice keeps it; "" for none.
var LinearKey = func(project string) string { return os.Getenv("LINEAR_API_KEY") }

func linearURL() string {
	if u := os.Getenv("OUIJIT_LINEAR_API_URL"); u != "" {
		return u
	}
	return "https://api.linear.app/graphql"
}

func (m *machine) relayLinear(raw json.RawMessage) {
	var req relayRequest
	if json.Unmarshal(raw, &req) != nil {
		return
	}
	project := ""
	if req.Project != "" {
		project = remotePath(m.host, req.Project)
	}
	answer := SendWithKey(LinearKey(project), req.Body)
	if c := m.connection(); c != nil {
		_, _ = c.call("linear:relay-answer", req.ID, answer)
	}
}

// SendWithKey sends a Linear request with apiKey, saying so in Linear's own terms when there is none.
func SendWithKey(apiKey, body string) RelayAnswer {
	if apiKey == "" {
		host, _ := os.Hostname()
		message := fmt.Sprintf("No Linear API key on %s. Add one in App Settings.", host)
		b, _ := json.Marshal(map[string]any{"errors": []any{map[string]any{"message": message,
			"extensions": map[string]string{"type": "authentication error"}}}})
		return RelayAnswer{Status: 401, Headers: [][2]string{{"content-type", "application/json"}}, Body: string(b)}
	}
	req, err := http.NewRequest("POST", linearURL(), strings.NewReader(body))
	if err != nil {
		return RelayAnswer{Status: 502, Headers: [][2]string{}}
	}
	req.Header.Set("Authorization", apiKey)
	req.Header.Set("Content-Type", "application/json")
	resp, err := (&http.Client{Timeout: relayTimeout}).Do(req)
	if err != nil {
		return RelayAnswer{Status: 502, Headers: [][2]string{}}
	}
	defer resp.Body.Close()
	text, _ := io.ReadAll(resp.Body)
	headers := [][2]string{}
	for k, vs := range resp.Header {
		for _, v := range vs {
			headers = append(headers, [2]string{strings.ToLower(k), v})
		}
	}
	return RelayAnswer{Status: resp.StatusCode, Headers: headers, Body: string(text)}
}

// RelaysLinear is whether this ouid is one another machine installed, which keeps no Linear key and sends through Relayed.
func RelaysLinear() bool { return installed }
