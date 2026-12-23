#!/bin/sh
# Builds the Blood ouid, the holder and the TypeScript CLI if missing, runs the acceptance suite
# (or the files given) against it, and prints passed/total.
set -eu
repo=$(cd "$(dirname "$0")/.." && pwd)
cd "$repo"
sh scripts/build-ouid-blood.sh
[ -x resources/bin/ouijit-holder ] || node -e "import('./scripts/build-holder.mjs').then((m) => m.buildHolder('resources/bin/ouijit-holder'))"
[ -x resources/bin/ouijit ] || node -e "import('./scripts/build-ouid-payload.mjs').then((m) => m.buildCliExecutable('resources/bin'))"
report=${OUID_BLOOD_REPORT:-/tmp/ouid-blood-acceptance-$$.json}
OUID_BIN="$repo/dist-ouid-blood/ouid" OUIJIT_CLI="$repo/resources/bin/ouijit" \
  npx vitest run --project acceptance --reporter=json --outputFile="$report" "$@" >/dev/null 2>&1 || true
node -e '
const r = require(process.argv[1]);
const tests = r.testResults.flatMap((f) => f.assertionResults.map((t) => ({ file: f.name, ...t })));
for (const t of tests) if (t.status === "passed") console.log("pass  " + t.fullName);
console.log(`${r.numPassedTests}/${r.numTotalTests} passed (${r.numFailedTests} failed, ${r.numPendingTests + r.numTodoTests} skipped)`);
' "$report"
