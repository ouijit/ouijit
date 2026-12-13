#!/usr/bin/env bash
# Commits files to origin's pr-assets branch under <pr>/ and prints a link to
# each by that commit's SHA. Builds the commit in a temporary index, so the
# worktree, its index and its branch are never touched.
set -euo pipefail

if [ $# -lt 2 ]; then
  echo "usage: scripts/pr-assets.sh <pr-number> <file>..." >&2
  exit 1
fi
pr=$1
shift

GIT_INDEX_FILE=$(mktemp -u)
export GIT_INDEX_FILE
trap 'rm -f "$GIT_INDEX_FILE"' EXIT

for attempt in 1 2 3; do
  git fetch -q origin pr-assets
  parent=$(git rev-parse FETCH_HEAD)
  git read-tree "$parent"
  for f in "$@"; do
    git update-index --add --cacheinfo "100644,$(git hash-object -w "$f"),$pr/$(basename "$f")"
  done
  commit=$(git commit-tree "$(git write-tree)" -p "$parent" -m "Media for #$pr")
  # A push rejected as non-fast-forward means another PR's media landed first.
  if git push -q origin "$commit:refs/heads/pr-assets"; then
    for f in "$@"; do
      echo "https://github.com/ouijit/ouijit/blob/$commit/$pr/$(basename "$f")?raw=true"
    done
    exit 0
  fi
done
exit 1
