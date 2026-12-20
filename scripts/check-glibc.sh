#!/usr/bin/env bash
#
# Fail if any ELF file under the given paths needs a GLIBC symbol version newer
# than <max>, so a build can't drop support for older distros unnoticed.
#
# Usage: scripts/check-glibc.sh <max> <path>...
#   scripts/check-glibc.sh 2.34 out/ouijit-linux-x64

set -euo pipefail

max="$1"
shift
checked=0
too_new=0

while IFS= read -r -d '' file; do
    [ "$(head -c4 "$file" | od -An -tx1 | tr -d ' \n')" = 7f454c46 ] || continue
    checked=$((checked + 1))
    # A static binary has no dynamic symbols, and objdump says so on stderr.
    needs="$(objdump -T "$file" 2>/dev/null | grep -o 'GLIBC_[0-9][0-9.]*' | sed 's/^GLIBC_//' | sort -uV | tail -1 || true)"
    [ -n "$needs" ] || continue
    if [ "$(printf '%s\n%s\n' "$needs" "$max" | sort -V | tail -1)" = "$max" ]; then
        echo "ok   GLIBC_${needs}  ${file}"
    else
        echo "::error file=${file}::needs GLIBC_${needs}, newer than the GLIBC_${max} target"
        too_new=$((too_new + 1))
    fi
done < <(find "$@" -type f -print0)

if [ "$checked" -eq 0 ]; then
    echo "::error::no ELF files found under $*"
    exit 1
fi
echo "Checked ${checked} ELF files against GLIBC_${max}: ${too_new} too new."
[ "$too_new" -eq 0 ]
