#!/usr/bin/env bash
#
# Run a command in one of linux.Dockerfile's images, as the calling user, with
# the repo mounted at its own path.
#
# Usage:
#   scripts/linux-container.sh build npm ci
#   scripts/linux-container.sh build npm run make -- --arch=x64
#   scripts/linux-container.sh smoke xvfb-run -a node scripts/smoke-packaged.mjs out/make/zip/linux/x64/ouijit-linux-x64.zip

set -euo pipefail

target="$1"
shift
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
image="ouijit-linux-${target}"
npm_cache="${npm_config_cache:-$HOME/.npm}"

docker build --quiet --target "$target" --tag "$image" - < "$repo/scripts/linux.Dockerfile" >/dev/null
# Created here, so docker does not create it owned by root.
mkdir -p "$npm_cache"

exec docker run --rm --init \
    --user "$(id -u):$(id -g)" \
    --env HOME=/tmp/home \
    --env npm_config_cache=/npm-cache \
    --env CI \
    --volume "$npm_cache:/npm-cache" \
    --volume "$repo:$repo" \
    --workdir "$repo" \
    "$image" "$@"
