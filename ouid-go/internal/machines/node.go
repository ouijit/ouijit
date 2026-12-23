package machines

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"github.com/ouijit/ouijit/ouid-go/internal/paths"
)

// nodeVersion is the Node the app's own builds pin, src/ouid/nodeRuntime.json; the two change together.
const nodeVersion = "22.23.2"

// nodeSHA256 are the official builds' checksums, as scripts/build-ouid-payload.mjs pins them.
var nodeSHA256 = map[string]string{
	"darwin-arm64": "61130f394c1630d211dd50aecc4353d379480f36d3ac913cd85dbba1aed585c6",
	"darwin-x64":   "58e99022c2ff89395576cc7fd4d98cea24bb68081475d5f88b801ee8729fb026",
	"linux-arm64":  "013b59cfd2819703a6f4a14ab891fc46fc2a4e3f5bcd92de3fb4929b43e35b30",
	"linux-x64":    "b294a556e639d64338823920e5866c21c02741742d2e1529ee1a225c1ec9252a",
}

// nodeFor is Node for the target, fetched once and kept under ouid's own
// directory for the next machine like it. An official build is checked
// against its pinned checksum; a musl one, which only unofficial-builds
// publishes, against that release's SHASUMS256.
func nodeFor(t target) (string, error) {
	flavor := t.name()
	dir := filepath.Join(paths.OuidDir(), "runtimes", fmt.Sprintf("node-v%s-%s", nodeVersion, flavor))
	binary := filepath.Join(dir, "bin", "node")
	if exists(binary) {
		return binary, nil
	}
	base := "https://nodejs.org/dist/v" + nodeVersion
	if t.musl {
		base = "https://unofficial-builds.nodejs.org/download/release/v" + nodeVersion
	}
	name := fmt.Sprintf("node-v%s-%s", nodeVersion, flavor)
	file := name + ".tar.gz"
	expected := nodeSHA256[flavor]
	if expected == "" {
		sums, err := download(base + "/SHASUMS256.txt")
		if err != nil {
			return "", err
		}
		for _, line := range strings.Split(string(sums), "\n") {
			if strings.HasSuffix(strings.TrimSpace(line), " "+file) {
				expected = strings.Fields(line)[0]
			}
		}
		if expected == "" {
			return "", fmt.Errorf("No checksum published for %s", file)
		}
	}
	archive, err := download(base + "/" + file)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(archive)
	if hex.EncodeToString(sum[:]) != expected {
		return "", fmt.Errorf("%s failed its checksum", file)
	}
	partial := fmt.Sprintf("%s.%d.partial", dir, os.Getpid())
	_ = os.RemoveAll(partial)
	if err := os.MkdirAll(partial, 0o755); err != nil {
		return "", err
	}
	untar := exec.Command("tar", "-xzf", "-", "-C", partial, "--strip-components=1", name+"/bin/node")
	untar.Stdin = bytes.NewReader(archive)
	if err := untar.Run(); err != nil {
		_ = os.RemoveAll(partial)
		return "", err
	}
	// Another install may have unpacked the same Node meanwhile.
	if exists(binary) {
		_ = os.RemoveAll(partial)
		return binary, nil
	}
	_ = os.RemoveAll(dir)
	return binary, os.Rename(partial, dir)
}
