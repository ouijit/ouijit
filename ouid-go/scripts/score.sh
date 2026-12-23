#!/bin/sh
# The scoreboard: the whole acceptance suite against ouid-go, as passed/total.
set -e
HERE=$(cd "$(dirname "$0")/../.." && pwd)
OUT=${1:-/tmp/ouid-go-score.json}
"$HERE/ouid-go/scripts/accept.sh" --reporter=json --outputFile="$OUT" >/dev/null 2>&1 || true
node -e '
const r = require(process.argv[1]);
console.log(`passed ${r.numPassedTests} / ${r.numTotalTests} (failed ${r.numFailedTests}, skipped ${r.numPendingTests})`);
for (const f of r.testResults) {
  const p = f.assertionResults.filter((a) => a.status === "passed").length;
  console.log(`${p}/${f.assertionResults.length}  ${f.name.replace(/.*acceptance\//, "")}`);
}' "$OUT"
