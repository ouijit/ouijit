package machines

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"github.com/ouijit/ouijit/ouid-go/internal/chats/agent"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/ouijit/ouijit/ouid-go/internal/core"
	"github.com/ouijit/ouijit/ouid-go/internal/paths"
	"github.com/ouijit/ouijit/ouid-go/internal/wire"
)

const remoteDir = ".ouijit/ouid"

// ownLine: what a login shell prints as it starts, as fish does from
// config.fish even for a command, may not end its line; a newline of ours
// first keeps our own first line whole.
const ownLine = "echo"

const probeScript = ownLine + `
d="$HOME/` + remoteDir + `"
echo "system=$(uname -s) $(uname -m)"
if ldd --version 2>&1 | grep -qi musl; then echo libc=musl; else echo libc=glibc; echo "glibc=$(getconf GNU_LIBC_VERSION 2>/dev/null | sed 's/^glibc //')"; fi
echo "version=$(cat "$d/version" 2>/dev/null)"
echo "runtime=$(cat "$d/runtime" 2>/dev/null)"
echo "generation=$(cat "$d/generation" 2>/dev/null)"
echo "noSandbox=$(cat "$d/no-sandbox" 2>/dev/null)"
echo "nono=$("$d/bin/nono" --version 2>/dev/null | head -n 1)"
if [ -r /etc/os-release ]; then (. /etc/os-release; echo "os=$NAME $VERSION_ID"); elif command -v sw_vers >/dev/null 2>&1; then echo "os=macOS $(sw_vers -productVersion)"; fi
n=$(command -v node 2>/dev/null) && echo "node=$n" && echo "nodeVersion=$("$n" -v 2>/dev/null)"
true`

// unbuildable is how the install says the machine cannot build the holder.
const unbuildable = 3

// glibcFloor is the oldest glibc the `ouijit` command's Node runs on; ouid itself is static.
const glibcFloor = "2.34"

// nodeMajor is the oldest Node the Claude helper runs on; a machine with less, or none, is given Node with ouid.
const nodeMajor = 22

// runtimeStamp tells this build's install from one an older app made, which ran
// ouid under Node, and says which Node runs the Claude helper there: one that
// changes means installing again.
func runtimeStamp(f facts) string {
	if node := remoteNode(f); node != "" {
		return "go:" + node
	}
	return "go:shipped"
}

var nodeMajorIn = regexp.MustCompile(`^v(\d+)`)

func remoteNode(f facts) string {
	m := nodeMajorIn.FindStringSubmatch(f["nodeVersion"])
	if m == nil || f["node"] == "" {
		return ""
	}
	if major, _ := strconv.Atoi(m[1]); major < nodeMajor {
		return ""
	}
	return f["node"]
}

type facts map[string]string

func probe(host string, m *machine) (facts, error) {
	out, err := sshRun(host, posix(probeScript), nil, m)
	if err != nil {
		return nil, err
	}
	f := facts{}
	for _, line := range strings.Split(out, "\n") {
		if at := strings.Index(line, "="); at > 0 {
			f[line[:at]] = strings.TrimSpace(line[at+1:])
		}
	}
	return f, nil
}

// systemOf is "Ubuntu 24.04, x86_64", from what the probe found.
func systemOf(f facts) string {
	parts := strings.Fields(f["system"])
	arch := ""
	if len(parts) > 1 {
		arch = parts[1]
		if arch == "aarch64" {
			arch = "arm64"
		}
	}
	name := f["os"]
	if name == "" && len(parts) > 0 {
		name = parts[0]
	}
	if name == "" {
		return ""
	}
	if arch == "" {
		return name
	}
	return name + ", " + arch
}

type target struct {
	os, arch string
	musl     bool
}

func (t target) name() string {
	n := t.os + "-" + t.arch
	if t.musl {
		n += "-musl"
	}
	return n
}

func parseTarget(uname, libc string) *target {
	parts := strings.Fields(uname)
	if len(parts) < 2 {
		return nil
	}
	var t target
	switch parts[0] {
	case "Darwin":
		t.os = "darwin"
	case "Linux":
		t.os = "linux"
	default:
		return nil
	}
	switch parts[1] {
	case "x86_64", "amd64":
		t.arch = "x64"
	case "arm64", "aarch64":
		t.arch = "arm64"
	default:
		return nil
	}
	t.musl = t.os == "linux" && strings.TrimSpace(libc) == "musl"
	return &t
}

func localTarget() target {
	arch := runtime.GOARCH
	if arch == "amd64" {
		arch = "x64"
	}
	return target{os: runtime.GOOS, arch: arch}
}

func goArch(arch string) string {
	if arch == "x64" {
		return "amd64"
	}
	return arch
}

// payload is what this build installs on another machine: ouid itself, and
// from the app's resources the `ouijit` command, the holder and nono.
type payload struct {
	version string
	bin     string
}

func currentPayload() *payload {
	res := paths.Resources()
	if res == "" {
		return nil
	}
	bin := filepath.Join(res, "bin")
	if _, err := os.Stat(filepath.Join(bin, "ouijit")); err != nil {
		return nil
	}
	return &payload{version: core.Version, bin: bin}
}

func release(version string) string { return strings.SplitN(version, "+", 2)[0] }

// ouidFor is this executable for its own system, and for another the build beside it named ouid-<os>-<arch>.
// Built static, one Linux build runs on glibc and musl alike.
func ouidFor(t target) (string, error) {
	exe, err := os.Executable()
	if err != nil {
		return "", err
	}
	exe, _ = filepath.EvalSymlinks(exe)
	if t.os == runtime.GOOS && goArch(t.arch) == runtime.GOARCH {
		return exe, nil
	}
	sibling := filepath.Join(filepath.Dir(exe), fmt.Sprintf("ouid-%s-%s", t.os, goArch(t.arch)))
	if _, err := os.Stat(sibling); err == nil {
		return sibling, nil
	}
	return "", fmt.Errorf("No ouid built for %s", t.name())
}

// holderFor prefers the one under remote/: it is static, so it runs on any
// libc, where this system's own needs a glibc as new as it was built against.
func holderFor(p *payload, t target) string {
	built := filepath.Join(p.bin, "remote", t.os+"-"+t.arch, "ouijit-holder")
	if exists(built) {
		return built
	}
	own := filepath.Join(p.bin, "ouijit-holder")
	local := localTarget()
	if t.os != local.os || t.musl || !exists(own) {
		return ""
	}
	if t.arch == local.arch {
		return own
	}
	if runtime.GOOS == "darwin" {
		out, _ := exec.Command("lipo", "-archs", own).Output()
		wanted := "arm64"
		if t.arch == "x64" {
			wanted = "x86_64"
		}
		for _, a := range strings.Fields(string(out)) {
			if a == wanted {
				return own
			}
		}
	}
	return ""
}

// holderSource is compiled there when no holder is built for the machine.
func holderSource() string {
	exe, _ := os.Executable()
	for _, candidate := range []string{
		filepath.Join(filepath.Dir(exe), "holder.c"),
		filepath.Join(paths.Resources(), "holder.c"),
		filepath.Join(paths.Resources(), "..", "src", "ouid", "holder.c"),
	} {
		if exists(candidate) {
			return candidate
		}
	}
	return ""
}

func cliFor(p *payload, t target) (string, error) {
	if t.name() == localTarget().name() {
		return filepath.Join(p.bin, "ouijit"), nil
	}
	built := filepath.Join(p.bin, "remote", t.name(), "ouijit")
	if exists(built) {
		return built, nil
	}
	return "", fmt.Errorf("No ouijit command built for %s", t.name())
}

var semverIn = regexp.MustCompile(`(\d+\.\d+\.\d+)`)

func nonoVersion(binary string) string {
	out, err := exec.Command(binary, "--version").Output()
	if err != nil {
		return ""
	}
	return semverIn.FindString(string(out))
}

// nonoTo is this build's nono, or the same version for another system, checked against its release's checksums.
func nonoTo(p *payload, t target) (string, error) {
	own := filepath.Join(p.bin, "nono")
	version := ""
	if exists(own) {
		version = nonoVersion(own)
	}
	if version == "" {
		return "", errors.New("this build has no nono to copy")
	}
	if t.name() == localTarget().name() {
		return own, nil
	}
	return nonoFor(t, version)
}

func nonoFor(t target, version string) (string, error) {
	if t.musl && t.arch != "x64" {
		return "", errors.New("nono has no build for musl on arm64")
	}
	arch := "aarch64"
	if t.arch == "x64" {
		arch = "x86_64"
	}
	triple := arch + "-apple-darwin"
	if t.os == "linux" {
		libc := "gnu"
		if t.musl {
			libc = "musl"
		}
		triple = arch + "-unknown-linux-" + libc
	}
	dir := filepath.Join(paths.OuidDir(), "runtimes", fmt.Sprintf("nono-v%s-%s", version, triple))
	binary := filepath.Join(dir, "nono")
	if exists(binary) {
		return binary, nil
	}
	base := os.Getenv("OUIJIT_NONO_RELEASES")
	if base == "" {
		base = "https://github.com/nolabs-ai/nono/releases/download"
	}
	base += "/v" + version
	file := fmt.Sprintf("nono-v%s-%s.tar.gz", version, triple)
	sums, err := download(base + "/SHA256SUMS.txt")
	if err != nil {
		return "", err
	}
	expected := ""
	for _, line := range strings.Split(string(sums), "\n") {
		if strings.HasSuffix(strings.TrimSpace(line), " "+file) {
			expected = strings.Fields(line)[0]
		}
	}
	if expected == "" {
		return "", fmt.Errorf("No checksum published for %s", file)
	}
	archive, err := download(base + "/" + file)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(archive)
	if hex.EncodeToString(sum[:]) != expected {
		return "", fmt.Errorf("%s failed its checksum", file)
	}
	staging := dir + ".partial"
	_ = os.RemoveAll(staging)
	if err := os.MkdirAll(staging, 0o755); err != nil {
		return "", err
	}
	untar := exec.Command("tar", "-xzf", "-", "-C", staging)
	untar.Stdin = strings.NewReader(string(archive))
	if err := untar.Run(); err != nil {
		return "", err
	}
	_ = os.RemoveAll(dir)
	return binary, os.Rename(staging, dir)
}

func download(url string) ([]byte, error) {
	client := http.Client{Timeout: 5 * time.Minute}
	resp, err := client.Get(url)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return nil, fmt.Errorf("%s: %d", url, resp.StatusCode)
	}
	return io.ReadAll(resp.Body)
}

func exists(p string) bool {
	_, err := os.Stat(p)
	return err == nil
}

// stage links the files ouid runs from there into dir under the names they
// take. Without a verified nono, a `no-sandbox` file says why, and the ouid
// there refuses sandboxed launches with it.
func stage(p *payload, t target, shipNode bool, dir string) error {
	link := func(source, name string) error {
		full := filepath.Join(dir, name)
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			return err
		}
		return os.Symlink(source, full)
	}
	ouid, err := ouidFor(t)
	if err != nil {
		return err
	}
	if err := link(ouid, "ouid"); err != nil {
		return err
	}
	if helper := agent.HelperScript(); exists(helper) {
		if err := link(helper, "claude-helper.cjs"); err != nil {
			return err
		}
		if shipNode {
			node, err := nodeFor(t)
			if err != nil {
				return err
			}
			if err := link(node, "node/bin/node"); err != nil {
				return err
			}
		}
	}
	cli, err := cliFor(p, t)
	if err != nil {
		return err
	}
	if err := link(cli, "bin/ouijit"); err != nil {
		return err
	}
	if holder := holderFor(p, t); holder != "" {
		err = link(holder, "bin/ouijit-holder")
	} else if source := holderSource(); source != "" {
		err = link(source, "src/holder.c")
	} else {
		err = fmt.Errorf("No terminal holder for %s", t.name())
	}
	if err != nil {
		return err
	}
	if nono, err := nonoTo(p, t); err == nil {
		return link(nono, "bin/nono")
	} else {
		reason := fmt.Sprintf("No sandbox here: nono could not be verified (%s)", err)
		return os.WriteFile(filepath.Join(dir, "no-sandbox"), []byte(reason), 0o644)
	}
}

func stamps(version string, f facts) [][2]string {
	return [][2]string{{"version", version}, {"runtime", runtimeStamp(f)}, {"generation", strconv.Itoa(wire.Generation)}}
}

// installDecision: "newer" is never installed over, since another computer,
// or a newer copy of the app, put it there and still talks to it.
func installDecision(f facts, version string) string {
	if f["version"] == "" {
		return "install"
	}
	if compareVersions(f["version"], version) > 0 {
		return "newer"
	}
	if f["version"] == version && f["runtime"] == runtimeStamp(f) && f["generation"] == strconv.Itoa(wire.Generation) {
		return "current"
	}
	return "install"
}

func installScript(p *payload, f facts) string {
	var stamped strings.Builder
	if node := remoteNode(f); node != "" {
		fmt.Fprintf(&stamped, "mkdir -p node/bin; ln -sf %s node/bin/node\n", shellQuote(node))
	}
	for _, s := range stamps(p.version, f) {
		fmt.Fprintf(&stamped, "printf %%s %s > %s\n", shellQuote(s[1]), s[0])
	}
	return fmt.Sprintf(`set -e
t="$HOME/%[1]s"
rm -rf "$t.next"; mkdir -p "$t.next"; tar -xzf - -C "$t.next"; cd "$t.next"
if [ -f src/holder.c ]; then
  mkdir -p bin
  libs=; [ "$(uname -s)" = Linux ] && libs=-lutil
  cc -O2 -o bin/ouijit-holder src/holder.c $libs 2>/dev/null || { echo "It has no C compiler to build Ouijit's terminal holder with" >&2; exit %[2]d; }
fi
if [ "$(uname -s)" = Darwin ]; then
  for b in ouid bin/ouijit; do codesign -v "$b" 2>/dev/null || codesign --sign - --force "$b"; done
fi
chmod 755 ouid
%[3]srm -rf "$t.old"; [ ! -d "$t" ] || mv "$t" "$t.old"; mv "$t.next" "$t"; rm -rf "$t.old"`, remoteDir, unbuildable, stamped.String())
}

// install puts this build's ouid on the machine, made for its system. Only ever on the user's say-so.
func install(m *machine, f facts, t target, force bool) error {
	p := currentPayload()
	if p == nil {
		return errors.New("No ouid build to install")
	}
	if !force && installDecision(f, p.version) == "current" {
		return nil
	}
	m.set(func() {
		m.status = "installing"
		if m.adding != nil {
			m.adding = &adding{Step: "installing"}
		}
	})
	announce()
	log.Info("installing ouid", "host", m.host, "version", p.version, "target", t.name())
	dir, err := os.MkdirTemp("", "ouid-install-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	if err := stage(p, t, shipsNode(f), dir); err != nil {
		return err
	}
	tar := exec.Command("tar", "-czhf", "-", "-C", dir, ".")
	tar.Env = append(os.Environ(), "COPYFILE_DISABLE=1")
	tar.Stderr = os.Stderr
	archive, err := tar.StdoutPipe()
	if err != nil {
		return err
	}
	if err := tar.Start(); err != nil {
		return err
	}
	_, err = sshRun(m.host, posix(installScript(p, f)), archive, m)
	_ = tar.Wait()
	if err != nil {
		var sshErr *sshError
		if errors.As(err, &sshErr) && sshErr.code == unbuildable {
			m.set(func() {
				m.status = "unsupported"
				m.detail = err.Error()
			})
		}
		return err
	}
	reason, _ := os.ReadFile(filepath.Join(dir, "no-sandbox"))
	m.set(func() {
		m.noSandbox = string(reason)
		m.sandbox = ""
		if m.noSandbox == "" {
			m.sandbox = nonoVersion(filepath.Join(p.bin, "nono"))
		}
	})
	return nil
}

func megabytes(n int64) string {
	mb := (n + 500_000) / 1_000_000
	if mb < 1 {
		mb = 1
	}
	return fmt.Sprintf("%d MB", mb)
}

func size(file string) int64 {
	if info, err := os.Stat(file); err == nil {
		return info.Size()
	}
	return 0
}

type consentRow struct {
	What  string `json:"what"`
	Where string `json:"where"`
	Size  string `json:"size,omitempty"`
}

// consentRows are what installing would copy there, for the user to agree to.
func consentRows(f facts, t target) []consentRow {
	p := currentPayload()
	if p == nil {
		return []consentRow{}
	}
	arch := t.arch
	if parts := strings.Fields(f["system"]); len(parts) > 1 {
		arch = parts[1]
	}
	system := "Linux " + arch
	if t.os == "darwin" {
		system = "macOS " + arch
	}
	var bytes int64
	if ouid, err := ouidFor(t); err == nil {
		bytes += size(ouid)
	}
	bytes += size(filepath.Join(p.bin, "ouijit"))
	rows := []consentRow{{What: fmt.Sprintf("Ouijit %s for %s", release(p.version), system), Where: "~/" + remoteDir + "/ouid", Size: megabytes(bytes)}}
	if shipsNode(f) {
		rows = append(rows, consentRow{What: fmt.Sprintf("Node %s, to run Claude chats", nodeVersion), Where: "~/" + remoteDir + "/node"})
	}
	if nono, err := nonoTo(p, t); err == nil {
		verified := ""
		if t.name() != localTarget().name() {
			verified = " · checksum verified"
		}
		what := "nono sandbox"
		if v := nonoVersion(nono); v != "" {
			what = "nono " + v + " sandbox"
		}
		rows = append(rows, consentRow{What: what, Where: "~/" + remoteDir + "/bin/nono", Size: megabytes(size(nono)) + verified})
	} else {
		rows = append(rows, consentRow{What: "No sandbox", Where: "~/" + remoteDir + "/bin/nono", Size: "nono couldn't be verified"})
	}
	return append(rows, consentRow{What: "Settings and session data", Where: "~/.ouijit/"})
}

func installsText(f facts) string {
	version := ""
	if p := currentPayload(); p != nil {
		version = release(p.version)
	}
	withNode := ""
	if shipsNode(f) {
		withNode = ", with Node for Claude chats"
	}
	return fmt.Sprintf("Copies Ouijit %s to ~/%s%s.", version, remoteDir, withNode)
}

// shipsNode: only a build with the Claude helper needs Node there, and only where the machine has none new enough.
func shipsNode(f facts) bool { return remoteNode(f) == "" && exists(agent.HelperScript()) }

// compareVersions is semver, a prerelease before its release, then the build stamp after `+`.
func compareVersions(a, b string) int {
	type parsed struct {
		core  [3]int
		pre   string
		stamp int
	}
	parse := func(v string) parsed {
		var p parsed
		main, stamp, _ := strings.Cut(v, "+")
		p.stamp, _ = strconv.Atoi(stamp)
		coreText := main
		if dash := strings.Index(main, "-"); dash >= 0 {
			coreText, p.pre = main[:dash], main[dash+1:]
		}
		for i, part := range strings.SplitN(coreText, ".", 3) {
			p.core[i], _ = strconv.Atoi(part)
		}
		return p
	}
	sign := func(n int) int {
		switch {
		case n > 0:
			return 1
		case n < 0:
			return -1
		}
		return 0
	}
	x, y := parse(a), parse(b)
	for i := 0; i < 3; i++ {
		if d := x.core[i] - y.core[i]; d != 0 {
			return sign(d)
		}
	}
	if x.pre != y.pre {
		if x.pre == "" {
			return 1
		}
		if y.pre == "" {
			return -1
		}
		xs, ys := strings.Split(x.pre, "."), strings.Split(y.pre, ".")
		for i := 0; i < len(xs) || i < len(ys); i++ {
			if i >= len(xs) {
				return -1
			}
			if i >= len(ys) {
				return 1
			}
			xn, errX := strconv.Atoi(xs[i])
			yn, errY := strconv.Atoi(ys[i])
			if errX == nil && errY == nil {
				if d := xn - yn; d != 0 {
					return sign(d)
				}
			} else if c := strings.Compare(xs[i], ys[i]); c != 0 {
				return c
			}
		}
	}
	return sign(x.stamp - y.stamp)
}
