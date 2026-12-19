#!/bin/sh
# Install Ouijit for this user on Linux, no root needed:
#
#   curl -fsSL https://ouijit.com/install.sh | sh
#
# Run it again to move to the latest release. Install a particular one, later
# than 1.13.0, with OUIJIT_VERSION=X.Y.Z; the app still updates itself from there
# unless updates are turned off. Remove Ouijit with `sh -s -- --uninstall`.

# sh runs a piped script as it arrives. Inside braces nothing runs until the
# closing one does, so a dropped download installs nothing.
{
set -eu

releases=${OUIJIT_RELEASES_URL:-https://github.com/ouijit/ouijit/releases}
data_home=${XDG_DATA_HOME:-$HOME/.local/share}
root=$data_home/ouijit
bin_dir=${XDG_BIN_HOME:-$HOME/.local/bin}
launcher=$bin_dir/ouijit
desktop_file=$data_home/applications/ouijit.desktop
icon_file=$data_home/icons/hicolor/512x512/apps/ouijit.png
apparmor_profile=/etc/apparmor.d/ouijit
launcher_mark='# Ouijit launcher, written by https://ouijit.com/install.sh'

say() { printf '%s\n' "$*"; }
fail() {
  printf 'ouijit install: %s\n' "$*" >&2
  exit 1
}

uninstall() {
  rm -rf "$root"
  rm -f "$desktop_file" "$icon_file"
  if [ -f "$launcher" ] && grep -qxF "$launcher_mark" "$launcher"; then rm -f "$launcher"; fi
  say "Removed Ouijit from $root."
  say "Your settings in ${XDG_CONFIG_HOME:-$HOME/.config}/ouijit and task worktrees in ~/Ouijit are kept; delete them to remove everything."
  if [ -f "$apparmor_profile" ]; then
    say "Remove its AppArmor profile with: sudo apparmor_parser -R $apparmor_profile && sudo rm $apparmor_profile"
  fi
}

# Interrupted installs and updates leave staging directories named for their process.
remove_abandoned_staging() {
  for staged in "$root"/.update-* "$root"/versions/.install-*; do
    [ -d "$staged" ] || continue
    pid=${staged##*/.}
    pid=${pid#*-}
    pid=${pid%%-*}
    case $pid in '' | *[!0-9]*) continue ;; esac
    [ -d "/proc/$pid" ] || rm -rf "$staged"
  done
}

# Keeps what prune in src/selfUpdate.ts keeps: the new version, the one it
# replaced, and any a running app still loads files from.
prune() {
  versions=$(cd "$root/versions" && pwd -P)
  in_use=$(for exe in /proc/[0-9]*/exe; do readlink "$exe" 2>/dev/null || :; done)
  for dir in "$versions"/*; do
    case ${dir##*/} in "$version" | "$previous") continue ;; esac
    case $in_use in *"$dir/"*) continue ;; esac
    rm -rf "$dir"
  done
}

sh_quote() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"; }

if [ "${1:-}" = "--uninstall" ]; then
  uninstall
  exit 0
fi
[ $# -eq 0 ] || fail "unknown argument $1 (the only one is --uninstall)"

[ "$(uname -s)" = Linux ] || fail "this script installs the Linux build. On macOS, download Ouijit from https://ouijit.com"
case $(uname -m) in
  x86_64 | amd64) arch=x64 ;;
  *) fail "there is no Linux build for $(uname -m) yet, only x86_64" ;;
esac
for tool in curl tar gzip sha256sum; do
  command -v "$tool" >/dev/null 2>&1 || fail "$tool is needed and was not found"
done

version=${OUIJIT_VERSION:-}
version=${version#v}
if [ -z "$version" ]; then
  # github.com/<repo>/releases/latest redirects to the newest release's tag,
  # without the API's rate limit.
  latest=$(curl -fsSLI -o /dev/null -w '%{url_effective}' "$releases/latest") || fail "could not reach $releases"
  version=${latest##*/tag/v}
  case $version in '' | */* | *:*) fail "could not find the latest release at $releases" ;; esac
fi

asset=ouijit-linux-$arch.tar.gz
base=$releases/download/v$version
dest=$root/versions/$version
previous=$(readlink "$root/current" 2>/dev/null || :)
previous=${previous##*/}
remove_abandoned_staging

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
trap 'exit 1' HUP INT TERM

if [ -x "$dest/ouijit" ] && [ -f "$dest/resources/app/cli/ouijit.js" ]; then
  say "Ouijit $version is already installed."
else
  curl -fsSL -o "$tmp/SHA256SUMS" "$base/SHA256SUMS" \
    || fail "Ouijit $version has no Linux install archive. Check the version, or install the .deb or .zip from $releases"
  expected=$(awk -v f="$asset" '$2 == f || $2 == "*" f { print $1 }' "$tmp/SHA256SUMS")
  [ -n "$expected" ] || fail "Ouijit $version publishes no $asset"

  say "Downloading Ouijit $version..."
  curl -fL --progress-bar -o "$tmp/$asset" "$base/$asset" || fail "could not download $base/$asset"
  actual=$(sha256sum "$tmp/$asset" | cut -d' ' -f1)
  [ "$actual" = "$expected" ] || fail "$asset does not match its published checksum; nothing was installed"

  mkdir -p "$root/versions"
  staging=$(mktemp -d "$root/versions/.install-$$-XXXXXX")
  trap 'rm -rf "$tmp" "$staging"' EXIT
  tar -xzf "$tmp/$asset" -C "$staging"
  unpacked=$staging/ouijit-linux-$arch
  [ -x "$unpacked/ouijit" ] && [ -f "$unpacked/resources/app/cli/ouijit.js" ] || fail "$asset is not laid out as expected"
  if [ -e "$dest" ]; then mv "$dest" "$staging/previous"; fi
  mv "$unpacked" "$dest"
fi

ln -sfn "versions/$version" "$root/current.tmp-$$"
mv -T "$root/current.tmp-$$" "$root/current"
if [ "$previous" != "$version" ]; then prune; fi

app=$root/current
mkdir -p "$bin_dir"
cat >"$launcher.tmp-$$" <<EOF
#!/bin/sh
$launcher_mark
# Opens the app. A login shell inside Ouijit can put this ahead of Ouijit's own
# ouijit command, so there, or given arguments, it does what that one does.
app=$(sh_quote "$app")

if [ -n "\${OUIJIT_CLI_PATH:-}" ] && [ -f "\$OUIJIT_CLI_PATH" ]; then
  exec node "\$OUIJIT_CLI_PATH" "\$@"
fi
if [ \$# -gt 0 ]; then
  echo "ouijit: CLI not available (run from an Ouijit terminal)" >&2
  exit 1
fi

if [ ! -x "\$app/ouijit" ]; then
  echo "ouijit: nothing installed at \$app; reinstall with: curl -fsSL https://ouijit.com/install.sh | sh" >&2
  exit 1
fi

# Chromium sandboxes its renderers in a user namespace, or with chrome-sandbox
# when that is setuid root. Where neither is allowed (Ubuntu's AppArmor
# restriction without a profile for Ouijit, or a container) it refuses to start.
sandbox() {
  helper="\$app/chrome-sandbox"
  [ -u "\$helper" ] && [ "\$(stat -c %u "\$helper")" = 0 ] && return 0
  [ -f $apparmor_profile ] && return 0
  # unshare can have an AppArmor profile of its own that allows it what Ouijit is denied.
  [ "\$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null)" = 1 ] && return 1
  command -v unshare >/dev/null 2>&1 || return 0
  unshare -Ur true >/dev/null 2>&1
}
if sandbox; then set --; else set -- --no-sandbox; fi
nohup "\$app/ouijit" "\$@" >/dev/null 2>&1 &
EOF
chmod 755 "$launcher.tmp-$$"
if [ -e "$launcher" ] || [ -L "$launcher" ]; then
  if ! grep -qxF "$launcher_mark" "$launcher" 2>/dev/null; then
    mv "$launcher" "$launcher.bak"
    say "Kept the ouijit already at $launcher as $launcher.bak."
  fi
fi
mv "$launcher.tmp-$$" "$launcher"

mkdir -p "$(dirname "$icon_file")" "$(dirname "$desktop_file")"
cp "$app/resources/app/icon.png" "$icon_file"
cat >"$desktop_file" <<EOF
[Desktop Entry]
Type=Application
Name=Ouijit
GenericName=Coding agent manager
Comment=Run coding agents in parallel, each task in its own git worktree
Exec="$launcher"
Icon=ouijit
Terminal=false
StartupNotify=true
StartupWMClass=ouijit
Categories=Development;
EOF

say "Installed Ouijit $version. Open it from your app menu, or run: ouijit"

case ":$PATH:" in
  *":$bin_dir:"*) ;;
  *)
    say ""
    say "$bin_dir is not on your PATH. Add it in your shell's startup file, e.g. ~/.profile:"
    say "  export PATH=\"$bin_dir:\$PATH\""
    ;;
esac

if [ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null)" = 1 ] && [ ! -f "$apparmor_profile" ]; then
  profile_path=$(printf '%s' "$root/versions/*/ouijit" | sed 's/"/\\"/g')
  say ""
  say "This system's AppArmor keeps Chromium's sandbox from starting, so Ouijit will open without it."
  say "To let Ouijit use it, allow it once (it covers future updates too):"
  say "  printf 'abi <abi/4.0>,\\ninclude <tunables/global>\\nprofile ouijit \"$profile_path\" flags=(unconfined) {\\n  userns,\\n}\\n' | sudo tee $apparmor_profile >/dev/null && sudo apparmor_parser -r $apparmor_profile"
fi
}
