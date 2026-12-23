package terminals

// OSC 7577, program resume: https://www.superlogical.com/rex/docs/build/program-resume
//
// A program in a terminal reports the command that would bring it back, signed
// with the terminal's OSC7577_TOKEN. Ouijit keeps the latest valid report, and
// after a reboot or crash runs it again in the terminal's own sandbox. The
// state files under ouid/resume are src/ouid/resume.ts's, read by either server.

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
	"unicode/utf8"

	"github.com/ouijit/ouijit/ouid-go/internal/paths"
)

const (
	oscOpener = "\x1b]7577;"
	// The whole sequence, opener and terminator included; the spec's minimum is 2048.
	oscLimit     = 8192
	timeWindowS  = 60
	maxArgv      = 64
	maxOwners    = 256
	maxHops      = 128
	ownerCheckMs = 5000
)

type owner struct {
	Pid   int    `json:"pid"`
	Start string `json:"start"`
}

type resumeRecord struct {
	Owner       owner    `json:"owner"`
	Ancestors   []int    `json:"ancestors"`
	Argv        []string `json:"argv"`
	Cwd         *string  `json:"cwd"`
	CwdRequired bool     `json:"cwdRequired"`
	Time        int64    `json:"time"`
	Order       int      `json:"order"`
}

type ownerWord struct {
	Time   int64         `json:"time"`
	Record *resumeRecord `json:"record,omitempty"`
}

type resumeState struct {
	mu     sync.Mutex
	Owners map[string]*ownerWord `json:"owners"`
	Order  int                   `json:"order"`
}

func emptyState() *resumeState { return &resumeState{Owners: map[string]*ownerWord{}} }

type reportKind int

const (
	reportIgnored reportKind = iota
	reportRejected
	reportSet
	reportClear
)

type report struct {
	kind reportKind
	pid  int
	time int64
	argv []string
	cwd  *string
}

var (
	positive = regexp.MustCompile(`^[1-9][0-9]*$`)
	keyRe    = regexp.MustCompile(`^[a-z]+$`)
	valueRe  = regexp.MustCompile(`^[A-Za-z0-9_.,+/=-]*$`)
	base64Re = regexp.MustCompile(`^[A-Za-z0-9+/]*={0,2}$`)
	macRe    = regexp.MustCompile(`^[0-9a-f]{64}$`)
	controls = regexp.MustCompile("[\u0000-\u001f\u007f-\u009f]")
)

func signature(body, token string) string {
	sum := sha256.Sum256([]byte(body + ":" + token))
	return hex.EncodeToString(sum[:])
}

func decodeBase64(value string) (string, bool) {
	if !base64Re.MatchString(value) {
		return "", false
	}
	unpadded := strings.TrimRight(value, "=")
	if len(unpadded)%4 == 1 || (strings.Contains(value, "=") && len(value)%4 != 0) {
		return "", false
	}
	b, err := base64.RawStdEncoding.Strict().DecodeString(unpadded)
	if err != nil || !utf8.Valid(b) || controls.Match(b) {
		return "", false
	}
	return string(b), true
}

// readReport checks and reads one report's body, as the spec orders it: the mac before anything is decoded.
func readReport(body, token string, now float64) report {
	if body == "?" {
		return report{kind: reportIgnored}
	}
	at := strings.LastIndex(body, ":mac=")
	if at < 0 {
		return report{kind: reportIgnored}
	}
	signed, given := body[:at], body[at+5:]
	if !macRe.MatchString(given) || !hmac.Equal([]byte(signature(signed, token)), []byte(given)) {
		return report{kind: reportIgnored}
	}
	type pair struct{ key, value string }
	var pairs []*pair
	for _, p := range strings.Split(signed, ":") {
		if eq := strings.IndexByte(p, '='); eq >= 0 {
			pairs = append(pairs, &pair{p[:eq], p[eq+1:]})
		} else {
			pairs = append(pairs, nil)
		}
	}
	values := func(key string) []string {
		var out []string
		for _, p := range pairs {
			if p != nil && p.key == key {
				out = append(out, p.value)
			}
		}
		return out
	}
	same := func(list []string) bool {
		for _, v := range list {
			if v != list[0] {
				return false
			}
		}
		return len(list) > 0
	}
	times := values("time")
	if !same(times) || !positive.MatchString(times[0]) {
		return report{kind: reportIgnored}
	}
	t, err := strconv.ParseInt(times[0], 10, 64)
	if err != nil || t > 1<<53 || math.Abs(now-float64(t)) > timeWindowS {
		return report{kind: reportIgnored}
	}
	pids := values("pid")
	pid := 0
	if same(pids) && positive.MatchString(pids[0]) {
		if n, err := strconv.Atoi(pids[0]); err == nil && n <= 1<<53 {
			pid = n
		}
	}
	reject := report{kind: reportRejected, pid: pid}
	if pid == 0 {
		return reject
	}
	fields := map[string]string{}
	for _, p := range pairs {
		if p == nil || !keyRe.MatchString(p.key) || !valueRe.MatchString(p.value) {
			return reject
		}
		if _, dup := fields[p.key]; dup {
			return reject
		}
		fields[p.key] = p.value
	}
	if need, ok := fields["need"]; ok {
		for _, key := range strings.Split(need, ",") {
			switch key {
			case "pid", "time", "argv", "cwd", "clear", "need":
			default:
				return reject
			}
		}
	}
	argvField, hasArgv := fields["argv"]
	clear, hasClear := fields["clear"]
	if hasArgv == hasClear {
		return reject
	}
	if hasClear {
		if clear != "1" {
			return reject
		}
		return report{kind: reportClear, pid: pid, time: t}
	}
	parts := strings.Split(argvField, ",")
	if len(parts) > maxArgv {
		return reject
	}
	var argv []string
	for _, part := range parts {
		decoded, ok := decodeBase64(part)
		if !ok {
			return reject
		}
		argv = append(argv, decoded)
	}
	first := argv[0]
	bare := !strings.ContainsAny(first, `/\`) && !strings.HasPrefix(first, "-") && !regexp.MustCompile(`^[A-Za-z]:`).MatchString(first)
	if first == "" || !(filepath.IsAbs(first) || bare) {
		return reject
	}
	var cwd *string
	if raw, ok := fields["cwd"]; ok {
		decoded, ok := decodeBase64(raw)
		if !ok || !filepath.IsAbs(decoded) {
			return reject
		}
		cwd = &decoded
	}
	return report{kind: reportSet, pid: pid, time: t, argv: argv, cwd: cwd}
}

// A resumeScanner finds OSC 7577 sequences in output as it arrives, however it is split.
type resumeScanner struct {
	buffer string
	onBody func(string)
}

func (s *resumeScanner) feed(data string) {
	text := s.buffer + data
	s.buffer = ""
	for {
		start := strings.Index(text, oscOpener)
		if start < 0 {
			for keep := min(len(oscOpener)-1, len(text)); keep > 0; keep-- {
				if strings.HasPrefix(oscOpener, text[len(text)-keep:]) {
					s.buffer = text[len(text)-keep:]
					break
				}
			}
			return
		}
		rest := text[start+len(oscOpener):]
		bel := strings.IndexByte(rest, '\x07')
		st := strings.Index(rest, "\x1b\\")
		abort := strings.IndexAny(rest, "\x18\x1a")
		end := -1
		for _, i := range []int{bel, st} {
			if i >= 0 && (end < 0 || i < end) {
				end = i
			}
		}
		if abort >= 0 && (end < 0 || abort < end) {
			text = rest[abort+1:]
			continue
		}
		if end < 0 {
			if len(oscOpener)+len(rest) <= oscLimit {
				s.buffer = text[start:]
			}
			return
		}
		terminator := 2
		if end == bel {
			terminator = 1
		}
		if len(oscOpener)+end+terminator <= oscLimit {
			s.onBody(rest[:end])
		}
		text = rest[end+terminator:]
	}
}

type processInfo struct {
	ppid  int
	uid   int
	start string
}

var psLine = regexp.MustCompile(`^\s*(\d+)\s+(\d+)\s+(.+?)\s*$`)

func procInfo(pid int) *processInfo {
	cmd := exec.Command("ps", "-o", "ppid=,uid=,lstart=", "-p", strconv.Itoa(pid))
	cmd.Env = append(os.Environ(), "LC_ALL=C")
	out, err := cmd.Output()
	if err != nil {
		return nil
	}
	m := psLine.FindStringSubmatch(string(out))
	if m == nil {
		return nil
	}
	ppid, _ := strconv.Atoi(m[1])
	uid, _ := strconv.Atoi(m[2])
	return &processInfo{ppid: ppid, uid: uid, start: m[3]}
}

func processCwd(pid int) *string {
	if runtime.GOOS == "linux" {
		if dir, err := os.Readlink("/proc/" + strconv.Itoa(pid) + "/cwd"); err == nil {
			return &dir
		}
		return nil
	}
	out, err := exec.Command("lsof", "-a", "-d", "cwd", "-p", strconv.Itoa(pid), "-Fn").Output()
	if err != nil {
		return nil
	}
	for _, line := range strings.Split(string(out), "\n") {
		if strings.HasPrefix(line, "n") {
			dir := line[1:]
			return &dir
		}
	}
	return nil
}

// validOwner: alive, this user's, and the terminal's first process or one of its descendants.
func validOwner(pid, root int) (*owner, []int) {
	own := procInfo(pid)
	if own == nil || own.uid != os.Getuid() {
		return nil, nil
	}
	ancestors := []int{}
	current, info := pid, own
	for hops := 0; hops <= maxHops && info != nil; hops++ {
		if current == root {
			return &owner{Pid: pid, Start: own.start}, ancestors
		}
		if info.ppid <= 1 {
			return nil, nil
		}
		current = info.ppid
		ancestors = append(ancestors, current)
		info = procInfo(current)
	}
	return nil, nil
}

// resumeEnabled: off unless ouid's state is this user's alone, and never for root.
func resumeEnabled() bool {
	if os.Getuid() == 0 {
		return false
	}
	info, err := os.Stat(paths.OuidDir())
	if err != nil {
		return false
	}
	st, ok := info.Sys().(*syscall.Stat_t)
	return ok && int(st.Uid) == os.Getuid() && info.Mode().Perm()&0o077 == 0
}

// apply reports whether the state changed; root is the terminal's first process.
func (s *resumeState) apply(r report, root int) bool {
	key := strconv.Itoa(r.pid)
	switch r.kind {
	case reportIgnored:
		return false
	case reportRejected:
		if r.pid == 0 || s.Owners[key] == nil {
			return false
		}
		delete(s.Owners, key)
		return true
	}
	word := s.Owners[key]
	if word != nil && r.time < word.Time {
		return false
	}
	if r.kind == reportClear {
		s.Owners[key] = &ownerWord{Time: r.time}
		return true
	}
	o, ancestors := validOwner(r.pid, root)
	if o == nil {
		if word == nil {
			return false
		}
		delete(s.Owners, key)
		return true
	}
	cwd := r.cwd
	if cwd == nil {
		cwd = processCwd(r.pid)
	}
	s.Order++
	s.Owners[key] = &ownerWord{Time: r.time, Record: &resumeRecord{
		Owner: *o, Ancestors: ancestors, Argv: r.argv, Cwd: cwd, CwdRequired: r.cwd != nil, Time: r.time, Order: s.Order,
	}}
	if len(s.Owners) > maxOwners {
		oldest := ""
		for k, w := range s.Owners {
			if oldest == "" || w.Time < s.Owners[oldest].Time {
				oldest = k
			}
		}
		delete(s.Owners, oldest)
	}
	return true
}

// choose is the record to resume: an ancestor's over its descendants', then the latest.
func (s *resumeState) choose() *resumeRecord {
	owners := map[int]bool{}
	var records []*resumeRecord
	for _, w := range s.Owners {
		if w.Record != nil {
			records = append(records, w.Record)
			owners[w.Record.Owner.Pid] = true
		}
	}
	var outermost []*resumeRecord
	for _, r := range records {
		inner := false
		for _, pid := range r.Ancestors {
			if owners[pid] {
				inner = true
			}
		}
		if !inner {
			outermost = append(outermost, r)
		}
	}
	sort.Slice(outermost, func(i, j int) bool { return outermost[i].Order > outermost[j].Order })
	if len(outermost) == 0 {
		return nil
	}
	return outermost[0]
}

// dropExited forgets records whose owner exited while its terminal runs on: the user ended that program.
func (s *resumeState) dropExited() bool {
	changed := false
	for key, w := range s.Owners {
		if w.Record == nil {
			continue
		}
		pid, _ := strconv.Atoi(key)
		if info := procInfo(pid); info != nil && info.start == w.Record.Owner.Start {
			continue
		}
		delete(s.Owners, key)
		changed = true
	}
	return changed
}

func resumeFile(ptyID string) string {
	return filepath.Join(paths.MustPrivate(filepath.Join(paths.OuidDir(), "resume")), ptyID+".json")
}

func saveResumeState(ptyID string, s *resumeState) {
	if !safeID.MatchString(ptyID) {
		return
	}
	b, _ := json.Marshal(s)
	_ = writePrivate(resumeFile(ptyID), b)
}

func loadResumeState(ptyID string) *resumeState {
	if !safeID.MatchString(ptyID) {
		return emptyState()
	}
	file := resumeFile(ptyID)
	info, err := os.Lstat(file)
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0o077 != 0 {
		return emptyState()
	}
	if st, ok := info.Sys().(*syscall.Stat_t); !ok || int(st.Uid) != os.Getuid() {
		return emptyState()
	}
	b, err := os.ReadFile(file)
	s := emptyState()
	if err != nil || json.Unmarshal(b, s) != nil {
		return emptyState()
	}
	if s.Owners == nil {
		s.Owners = map[string]*ownerWord{}
	}
	return s
}

func forgetResumeState(ptyID string) {
	if safeID.MatchString(ptyID) {
		_ = os.Remove(resumeFile(ptyID))
	}
}

// shellQuote is one argument for a POSIX shell, taken as data whatever it holds.
func shellQuote(arg string) string { return "'" + strings.ReplaceAll(arg, "'", `'\''`) + "'" }

// resolveOnPath finds argv[0] on PATH, so no shell function or alias of the same name stands in for it.
func resolveOnPath(name, pathValue string) string {
	if filepath.IsAbs(name) {
		return name
	}
	for _, dir := range filepath.SplitList(pathValue) {
		if dir == "" {
			continue
		}
		candidate := filepath.Join(dir, name)
		if info, err := os.Stat(candidate); err == nil && info.Mode().IsRegular() && syscall.Access(candidate, 1) == nil {
			return candidate
		}
	}
	return ""
}

func nowSeconds() float64 { return float64(time.Now().UnixMilli()) / 1000 }
