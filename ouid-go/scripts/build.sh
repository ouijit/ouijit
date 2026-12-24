#!/bin/sh
# Builds ouid for this computer as bin/ouid, and beside it ouid-<os>-<arch>
# for every system it installs itself on over SSH: scripts/build.sh [version]
set -e
cd "$(dirname "$0")/.."
export PATH="$HOME/.local/go/bin:$PATH" CGO_ENABLED=0
go test ./internal/machines -run TestNodeIsTheOneTheAppPins
flags="-s -w -X main.version=${1:-dev}"
go build -ldflags "$flags" -o bin/ouid ./cmd/ouid
for target in darwin/arm64 darwin/amd64 linux/arm64 linux/amd64; do
  GOOS=${target%/*} GOARCH=${target#*/} go build -ldflags "$flags" -o "bin/ouid-${target%/*}-${target#*/}" ./cmd/ouid
done
