package automations

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/api"
	"github.com/ouijit/ouijit/ouid-go/internal/paths"
)

const sharedPort = 7591

var endpointPath = regexp.MustCompile(`^/automations/([a-z0-9-]+)/?$`)

// endpointPort is 7591 for the installed build's automations; a build with
// its own folder takes a port of its own, so the installed build's calls never reach it.
func endpointPort() int {
	root := paths.Automations()
	if root == filepath.Join(homeDir(), "Ouijit", "automations") {
		return sharedPort
	}
	sum := sha256.Sum256([]byte(root))
	n, _ := strconv.ParseInt(hex.EncodeToString(sum[:])[:4], 16, 64)
	return sharedPort + 1 + int(n%400)
}

// tailnetAddress is this machine's address on a Tailscale tailnet, in 100.64.0.0/10.
func tailnetAddress() string {
	addrs, err := net.InterfaceAddrs()
	if err != nil {
		return ""
	}
	for _, a := range addrs {
		ipnet, ok := a.(*net.IPNet)
		if !ok || ipnet.IP.IsLoopback() {
			continue
		}
		if ip := ipnet.IP.To4(); ip != nil && ip[0] == 100 && ip[1] >= 64 && ip[1] < 128 {
			return ip.String()
		}
	}
	return ""
}

func addressOf(id, listen string) string {
	host := "127.0.0.1"
	if listen == "tailnet" {
		if host = tailnetAddress(); host == "" {
			host = "no-tailnet"
		}
	}
	return fmt.Sprintf("http://%s:%d/automations/%s", host, endpointPort(), id)
}

var statusCode = map[string]int{"accepted": 202, "duplicate": 200, "capped": 429, "refused": 429, "paused": 409,
	"skipped": 503}

func send(w http.ResponseWriter, status int, body any) {
	b, _ := json.Marshal(body)
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_, _ = w.Write(b)
}

func secretMatches(id, header string) bool {
	stored := getState(id).SecretHash
	scheme, given, ok := strings.Cut(strings.TrimSpace(header), " ")
	if stored == nil || !ok || !strings.EqualFold(scheme, "bearer") || strings.TrimSpace(given) == "" {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(hashSecret(strings.TrimSpace(given))), []byte(*stored)) == 1
}

func serveEndpoint(from string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		m := endpointPath.FindStringSubmatch(r.URL.Path)
		if r.Method != http.MethodPost || m == nil {
			send(w, 404, map[string]string{"error": "Not found"})
			return
		}
		id := m[1]
		d, _ := readDefinition(id)
		var url string
		if d != nil {
			if e := d.endpoint(); e != nil {
				url = e.URL
			}
		}
		// An automation listening on this machine alone is not there to the tailnet.
		if d == nil || url == "" || (from == "tailnet" && url != "tailnet") {
			send(w, 404, map[string]string{"error": "Not found"})
			return
		}
		if !secretMatches(id, r.Header.Get("Authorization")) {
			send(w, 401, map[string]string{"error": "Unauthorized"})
			return
		}
		body, err := io.ReadAll(io.LimitReader(r.Body, maxPayloadBytes+1))
		if err == nil && len(body) > maxPayloadBytes {
			_, _ = io.Copy(io.Discard, r.Body)
			send(w, 413, map[string]string{"error": errPayloadTooLarge.Error()})
			return
		}
		fields := map[string]any{}
		if len(body) > 0 {
			fields["payload"] = string(body)
		}
		result, err := triggerCall(id, fields, "url", r.Header.Get("Idempotency-Key"), nil)
		if err != nil {
			status := 500
			if e, ok := err.(*api.Error); ok {
				status = e.Status
			}
			send(w, status, map[string]string{"error": err.Error()})
			return
		}
		send(w, statusCode[result.Status], result)
	}
}

var endpoints = struct {
	sync.Mutex
	servers map[string]*http.Server
}{servers: map[string]*http.Server{}}

func listenOn(host, from string) {
	if endpoints.servers[host] != nil {
		return
	}
	addr := net.JoinHostPort(host, strconv.Itoa(endpointPort()))
	ln, err := net.Listen("tcp", addr)
	if err != nil {
		log.Warn("endpoint not listening", "address", addr, "error", err.Error())
		return
	}
	server := &http.Server{Handler: serveEndpoint(from), ReadHeaderTimeout: 10 * time.Second}
	endpoints.servers[host] = server
	go func() { _ = server.Serve(ln) }()
}

func syncEndpoints() {
	wanted := map[string]bool{}
	for _, d := range listDefinitions() {
		if d.State != "active" && d.State != "paused" && d.State != "failed" {
			continue
		}
		if e := d.endpoint(); e != nil && e.URL != "" {
			wanted[e.URL] = true
		}
	}
	hosts := map[string]string{}
	if len(wanted) > 0 {
		hosts["127.0.0.1"] = "machine"
	}
	if wanted["tailnet"] {
		if t := tailnetAddress(); t != "" {
			hosts[t] = "tailnet"
		}
	}
	endpoints.Lock()
	defer endpoints.Unlock()
	for host, server := range endpoints.servers {
		if _, keep := hosts[host]; !keep {
			_ = server.Close()
			delete(endpoints.servers, host)
		}
	}
	for host, from := range hosts {
		listenOn(host, from)
	}
}

func stopEndpoints() {
	endpoints.Lock()
	defer endpoints.Unlock()
	for host, server := range endpoints.servers {
		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		_ = server.Shutdown(ctx)
		cancel()
		delete(endpoints.servers, host)
	}
}
