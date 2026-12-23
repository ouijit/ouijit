// Package ipc is ouid's side of the typed contract the app calls: handlers by
// channel, and pushes that go to every connected client.
package ipc

import (
	"encoding/json"
	"fmt"
	"sort"
	"sync"

	"github.com/ouijit/ouijit/ouid-go/internal/wire"
)

// Args are a call's arguments as sent. An argument sent as {"$undefined":1}
// or not sent at all reads as absent, which handlers tell apart from null.
type Args []json.RawMessage

func (a Args) Has(i int) bool { return i < len(a) && !wire.IsUndefined(a[i]) }

// IsNull is true for an argument that is absent or JSON null.
func (a Args) IsNull(i int) bool { return !a.Has(i) || string(a[i]) == "null" }

// Bind decodes argument i into v; an absent argument leaves v alone.
func (a Args) Bind(i int, v any) error {
	if !a.Has(i) {
		return nil
	}
	if err := json.Unmarshal(a[i], v); err != nil {
		return fmt.Errorf("argument %d: %w", i, err)
	}
	return nil
}

func (a Args) String(i int) string {
	var s string
	_ = a.Bind(i, &s)
	return s
}

func (a Args) Int(i int) int64 {
	var f float64
	_ = a.Bind(i, &f)
	return int64(f)
}

func (a Args) Bool(i int) bool {
	var b bool
	_ = a.Bind(i, &b)
	return b
}

// Bytes reads a {"$bytes":...} argument, or a plain string as its UTF-8.
func (a Args) Bytes(i int) []byte {
	if !a.Has(i) {
		return nil
	}
	if b, ok := wire.DecodeBytes(a[i]); ok {
		return b
	}
	var s string
	if json.Unmarshal(a[i], &s) == nil {
		return []byte(s)
	}
	return nil
}

type Handler func(args Args) (any, error)
type Sender func(args Args)
type Listener func(channel string, args []any)

var (
	mu        sync.RWMutex
	handlers  = map[string]Handler{}
	senders   = map[string]Sender{}
	listeners = map[int]Listener{}
	taps      = map[int]Listener{}
	nextID    int
)

// Handle registers the handler for an invoke channel; a later one replaces it.
func Handle(channel string, h Handler) {
	mu.Lock()
	handlers[channel] = h
	mu.Unlock()
}

// On registers the handler for a send channel, which gets no reply.
func On(channel string, s Sender) {
	mu.Lock()
	senders[channel] = s
	mu.Unlock()
}

func InvokeChannels() []string {
	mu.RLock()
	defer mu.RUnlock()
	out := make([]string, 0, len(handlers))
	for k := range handlers {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

func SendChannels() []string {
	mu.RLock()
	defer mu.RUnlock()
	out := make([]string, 0, len(senders))
	for k := range senders {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

func HasHandler(channel string) bool {
	mu.RLock()
	defer mu.RUnlock()
	_, ok := handlers[channel]
	return ok
}

func Invoke(channel string, args Args) (any, error) {
	mu.RLock()
	h, ok := handlers[channel]
	mu.RUnlock()
	if !ok {
		return nil, fmt.Errorf("No handler for %s", channel)
	}
	return h(args)
}

func Send(channel string, args Args) {
	mu.RLock()
	s, ok := senders[channel]
	mu.RUnlock()
	if ok {
		s(args)
	}
}

// Push goes to every connected client, after ouid's own taps.
func Push(channel string, args ...any) {
	if args == nil {
		args = []any{}
	}
	mu.RLock()
	ts := make([]Listener, 0, len(taps))
	for _, t := range taps {
		ts = append(ts, t)
	}
	ls := make([]Listener, 0, len(listeners))
	for _, l := range listeners {
		ls = append(ls, l)
	}
	mu.RUnlock()
	for _, t := range ts {
		safely(func() { t(channel, args) })
	}
	for _, l := range ls {
		safely(func() { l(channel, args) })
	}
}

func safely(f func()) {
	defer func() { _ = recover() }()
	f()
}

// OnPush adds a client; the returned func removes it.
func OnPush(l Listener) func() {
	mu.Lock()
	nextID++
	id := nextID
	listeners[id] = l
	mu.Unlock()
	return func() {
		mu.Lock()
		delete(listeners, id)
		mu.Unlock()
	}
}

// Tap hears pushes inside ouid itself, without counting as a client.
func Tap(l Listener) func() {
	mu.Lock()
	nextID++
	id := nextID
	taps[id] = l
	mu.Unlock()
	return func() {
		mu.Lock()
		delete(taps, id)
		mu.Unlock()
	}
}

// HasClients is whether anyone is listening, which a request that needs the app's window answers first.
func HasClients() bool {
	mu.RLock()
	defer mu.RUnlock()
	return len(listeners) > 0
}
