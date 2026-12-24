#!/bin/sh
# Builds the Blood ouid into dist-ouid-blood/ouid with the compiler ~/.local/t697/env.sh puts on PATH.
set -eu
repo=$(cd "$(dirname "$0")/.." && pwd)
. "$HOME/.local/t697/env.sh"
store=${OUID_BLOOD_STORE:-/tmp/t697/store-$(basename "$repo")}
mkdir -p "$repo/dist-ouid-blood"
cd "$repo/ouid-blood"
blood --db "$store" build -o "$repo/dist-ouid-blood/ouid"
touch "$repo/dist-ouid-blood/dev-temp-home-only"
cd "$repo" && npx esbuild ouid-blood/helper/claude.ts --bundle --platform=node --format=esm --main-fields=module,main --target=node20 --log-level=warning --outfile=dist-ouid-blood/claude-helper.mjs --banner:js="import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);"
cp "$repo/src/ouid/nodeRuntime.json" "$repo/dist-ouid-blood/nodeRuntime.json"
