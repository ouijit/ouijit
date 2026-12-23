package main

import (
	"encoding/json"
	"os"
	"slices"
	"testing"

	"github.com/ouijit/ouijit/ouid-go/internal/ipc"
)

// testdata/channels.json is the hello of today's TypeScript ouid under
// OUIJIT_E2E=1. The app binds exactly the channels a hello lists, so one
// missing here is a call the app cannot make.
var onlyUnderE2E = []string{"e2e:api", "e2e:token-for", "ouid:shutdown"}

func TestHelloListsTheChannelsTodaysServerDoes(t *testing.T) {
	b, err := os.ReadFile("testdata/channels.json")
	if err != nil {
		t.Fatal(err)
	}
	var want struct{ Invoke, Send []string }
	if err := json.Unmarshal(b, &want); err != nil {
		t.Fatal(err)
	}
	want.Invoke = slices.DeleteFunc(want.Invoke, func(c string) bool { return slices.Contains(onlyUnderE2E, c) })
	compare(t, "invoke", want.Invoke, ipc.InvokeChannels())
	compare(t, "send", want.Send, ipc.SendChannels())
}

func compare(t *testing.T, kind string, want, got []string) {
	t.Helper()
	var missing, extra []string
	for _, c := range want {
		if !slices.Contains(got, c) {
			missing = append(missing, c)
		}
	}
	for _, c := range got {
		if !slices.Contains(want, c) {
			extra = append(extra, c)
		}
	}
	if len(extra) > 0 {
		t.Errorf("%s channels today's server does not have: %v", kind, extra)
	}
	if len(missing) > 0 {
		t.Errorf("%d of %d %s channels missing: %v", len(missing), len(want), kind, missing)
	}
}
