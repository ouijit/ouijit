package machines

import (
	"encoding/json"
	"os"
	"regexp"
	"testing"
)

func TestNodeIsTheOneTheAppPins(t *testing.T) {
	raw, err := os.ReadFile("../../../src/ouid/nodeRuntime.json")
	if err != nil {
		t.Fatal(err)
	}
	var runtime struct{ Version string }
	if err := json.Unmarshal(raw, &runtime); err != nil {
		t.Fatal(err)
	}
	if runtime.Version != nodeVersion {
		t.Errorf("src/ouid/nodeRuntime.json pins Node %s; nodeVersion is %s", runtime.Version, nodeVersion)
	}

	script, err := os.ReadFile("../../../scripts/build-ouid-payload.mjs")
	if err != nil {
		t.Fatal(err)
	}
	pinned := map[string]string{}
	for _, m := range regexp.MustCompile(`'((?:darwin|linux)-(?:arm64|x64))':\s*'([0-9a-f]{64})'`).FindAllStringSubmatch(string(script), -1) {
		pinned[m[1]] = m[2]
	}
	if len(pinned) == 0 {
		t.Fatal("found no checksums in scripts/build-ouid-payload.mjs")
	}
	for flavor, sum := range pinned {
		if nodeSHA256[flavor] != sum {
			t.Errorf("%s: build-ouid-payload.mjs pins %s; nodeSHA256 has %q", flavor, sum, nodeSHA256[flavor])
		}
	}
	if len(nodeSHA256) != len(pinned) {
		t.Errorf("nodeSHA256 has %d builds; build-ouid-payload.mjs pins %d", len(nodeSHA256), len(pinned))
	}
}
