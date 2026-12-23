// Package linear is Linear through a key this machine keeps: the key never
// leaves ouid, and callers are told who it belongs to, never what it is.
package linear

import (
	"bytes"
	"encoding/json"
	"io"
	"math"
	"net/http"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/logx"
)

var log = logx.Scope("linear")

func apiURL() string {
	if u := os.Getenv("OUIJIT_LINEAR_API_URL"); u != "" {
		return u
	}
	return "https://api.linear.app/graphql"
}

const (
	maxAttempts    = 3
	maxBackoff     = 30 * time.Second
	requestTimeout = 30 * time.Second
)

// Error is a failed request, sorted into what the panel can render. It is built
// from the response, never the request, whose headers carry the key.
type Error struct {
	Kind       string
	Message    string
	retryAfter *time.Duration
}

func (e *Error) Error() string { return e.Message }

// answer is an HTTP response as a relay carries it.
type answer struct {
	Status  int        `json:"status"`
	Headers [][]string `json:"headers"`
	Body    string     `json:"body"`
}

func (a answer) header(name string) string {
	for _, h := range a.Headers {
		if len(h) == 2 && strings.EqualFold(h[0], name) {
			return h[1]
		}
	}
	return ""
}

type transport func(apiKey, body string) (*answer, error)

func direct(apiKey, body string) (*answer, error) {
	req, err := http.NewRequest("POST", apiURL(), strings.NewReader(body))
	if err != nil {
		return nil, err
	}
	// Bare, with no Bearer prefix: that is for OAuth tokens, and an API key sent with it is a silent 401.
	req.Header.Set("Authorization", apiKey)
	req.Header.Set("Content-Type", "application/json")
	client := http.Client{Timeout: requestTimeout}
	res, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	raw, err := io.ReadAll(res.Body)
	if err != nil {
		return nil, err
	}
	a := &answer{Status: res.StatusCode, Body: string(raw), Headers: [][]string{}}
	for k, vs := range res.Header {
		for _, v := range vs {
			a.Headers = append(a.Headers, []string{strings.ToLower(k), v})
		}
	}
	return a, nil
}

// request sends one document and decodes its data into v. idempotent false
// marks one that must not be sent twice: a lost answer is not a failed request.
func request(apiKey, query string, variables map[string]any, idempotent bool, v any) error {
	if variables == nil {
		variables = map[string]any{}
	}
	body, _ := json.Marshal(map[string]any{"query": query, "variables": variables})
	send := direct
	if strings.HasPrefix(apiKey, relayedPrefix) {
		send = relayedFetch
	}
	for attempt := 1; ; attempt++ {
		err := sendOnce(send, apiKey, string(body), v)
		if err == nil {
			return nil
		}
		failure, ok := err.(*Error)
		if !ok {
			failure = &Error{Kind: "unknown", Message: "Linear request failed"}
		}
		wait, retry := waitFor(failure, attempt, idempotent)
		if attempt >= maxAttempts || !retry {
			return failure
		}
		log.Warn("retrying after a failed request", "kind", failure.Kind, "attempt", attempt)
		time.Sleep(wait)
	}
}

type rawError struct {
	Message    string `json:"message"`
	Extensions *struct {
		Type                   string `json:"type"`
		Code                   string `json:"code"`
		UserPresentableMessage string `json:"userPresentableMessage"`
	} `json:"extensions"`
}

func sendOnce(send transport, apiKey, body string, v any) error {
	a, err := send(apiKey, body)
	if err != nil {
		return &Error{Kind: "network", Message: "Can't reach Linear. Check your connection."}
	}
	var parsed struct {
		Data   json.RawMessage `json:"data"`
		Errors []rawError      `json:"errors"`
	}
	_ = json.Unmarshal([]byte(a.Body), &parsed)
	ok := a.Status >= 200 && a.Status < 300
	if ok && len(parsed.Data) > 0 && string(parsed.Data) != "null" && len(parsed.Errors) == 0 {
		if v == nil {
			return nil
		}
		return json.NewDecoder(bytes.NewReader(parsed.Data)).Decode(v)
	}
	return classify(a, parsed.Errors)
}

var notLetters = regexp.MustCompile(`[^A-Z]`)

func normalized(s string) string { return notLetters.ReplaceAllString(strings.ToUpper(s), "") }

// classify reads a refusal. Exceeding a budget is HTTP 400 with a RATELIMITED
// code, not a 429, so the code is looked at before the status.
func classify(a *answer, errors []rawError) *Error {
	message := "Linear answered " + strconv.Itoa(a.Status) + "."
	types := []string{}
	if len(errors) > 0 {
		message = errors[0].Message
		if errors[0].Extensions != nil && errors[0].Extensions.UserPresentableMessage != "" {
			message = errors[0].Extensions.UserPresentableMessage
		}
	}
	for _, e := range errors {
		marks := []string{e.Message}
		if e.Extensions != nil {
			marks = append(marks, e.Extensions.Code, e.Extensions.Type)
			types = append(types, normalized(e.Extensions.Type))
		}
		for _, m := range marks {
			if normalized(m) == "RATELIMITED" {
				return &Error{Kind: "rate-limited", Message: message, retryAfter: resetDelay(a)}
			}
		}
	}
	has := func(t string) bool {
		for _, x := range types {
			if x == t {
				return true
			}
		}
		return false
	}
	switch {
	case has("USAGELIMITEXCEEDED"):
		return &Error{Kind: "rate-limited", Message: message, retryAfter: resetDelay(a)}
	case a.Status == 401 || a.Status == 403 || has("AUTHENTICATIONERROR") || has("FORBIDDEN"):
		return &Error{Kind: "unauthorized", Message: "Linear didn't accept the API key."}
	case a.Status >= 500 || has("NETWORKERROR") || has("INTERNALERROR"):
		return &Error{Kind: "network", Message: "Linear isn't responding. Try again in a moment."}
	}
	return &Error{Kind: "unknown", Message: message}
}

// resetDelay waits for whichever budget refills later; both headers are epoch milliseconds.
func resetDelay(a *answer) *time.Duration {
	latest := 0.0
	for _, name := range []string{"X-RateLimit-Requests-Reset", "X-RateLimit-Complexity-Reset"} {
		if v, err := strconv.ParseFloat(a.header(name), 64); err == nil && v > 0 {
			latest = math.Max(latest, v)
		}
	}
	if latest == 0 {
		return nil
	}
	d := time.Duration(math.Max(0, latest-float64(time.Now().UnixMilli()))) * time.Millisecond
	return &d
}

// waitFor waits out a budget that refills in seconds, not one that refills in
// minutes, and resends after a lost answer only what is safe to send twice.
func waitFor(failure *Error, attempt int, idempotent bool) (time.Duration, bool) {
	if failure.Kind == "network" {
		if !idempotent {
			return 0, false
		}
		return min(maxBackoff, time.Duration(math.Pow(2, float64(attempt))*500)*time.Millisecond), true
	}
	if failure.Kind != "rate-limited" || failure.retryAfter == nil || *failure.retryAfter > maxBackoff {
		return 0, false
	}
	return *failure.retryAfter, true
}
