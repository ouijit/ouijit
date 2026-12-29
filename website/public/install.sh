#!/bin/sh
# Installs Ouijit on x64 Linux into your home folder:
#
#   curl -fsSL https://ouijit.com/install.sh | sh
#
# Run it again to update or repair. To remove Ouijit and keep your work:
#
#   curl -fsSL https://ouijit.com/install.sh | sh -s -- --uninstall
#
# Source: https://github.com/ouijit/ouijit/blob/main/website/public/install.sh

set -eu

# The same names as src/appIdentities.mjs, which a test compares.
PRODUCT_NAME='Ouijit'
SLUG='ouijit'
TAG_PREFIX='v'
ASSET_PREFIX='ouijit'

GITHUB='https://github.com/ouijit/ouijit'
# Tests point these at a local server, and at a folder that stands in for / outside the home folder.
BASE=${OUIJIT_INSTALL_BASE:-$GITHUB}
SYSROOT=${OUIJIT_INSTALL_SYSROOT:-}

NEWLINE='
'
STAGING=''
REPLACEMENT=''
REMOVAL=''
BOLD='' DIM='' RED='' RESET=''

say() { printf '%s\n' "$*"; }
step() { printf '%s\n' "$DIM$*$RESET"; }
die() {
  printf '%s\n' "${RED}Error:$RESET $*" >&2
  exit 1
}

# ── Asking ────────────────────────────────────────────────────────────

# stdin is the script itself under `curl | sh`, so questions go through the terminal.
has_terminal() { (: </dev/tty >/dev/tty) 2>/dev/null; }

# ask <question> <y|n, what Enter means>
ask() {
  if [ "$2" = y ]; then hint='[Y/n]'; else hint='[y/N]'; fi
  printf '%s %s ' "$BOLD$1$RESET" "$hint" >/dev/tty
  read -r answer </dev/tty || answer=n
  [ -n "$answer" ] || answer=$2
  case $answer in [Yy] | [Yy][Ee][Ss]) return 0 ;; *) return 1 ;; esac
}

# ── This system ───────────────────────────────────────────────────────

is_glibc() {
  if command -v getconf >/dev/null 2>&1; then
    getconf GNU_LIBC_VERSION >/dev/null 2>&1
  else
    ldd --version 2>&1 | grep -Eqi 'glibc|gnu libc'
  fi
}

check_system() {
  system=$(uname -s)
  case $system in
    Linux) ;;
    Darwin) die "this script is for Linux. For macOS, download $PRODUCT_NAME from https://ouijit.com." ;;
    *) die "$PRODUCT_NAME does not run on $system." ;;
  esac
  [ "$(id -u)" != 0 ] || die "run this as your own user, not as root. $PRODUCT_NAME installs into your home folder."
  machine=$(uname -m)
  case $machine in
    x86_64 | amd64) ;;
    *) die "$PRODUCT_NAME for Linux needs an x64 processor, and this one is $machine." ;;
  esac
  is_glibc || die "$PRODUCT_NAME needs a distribution built on glibc, and this one uses another C library, such as musl."
}

check_tools() {
  missing=''
  for tool in "$@"; do
    command -v "$tool" >/dev/null 2>&1 || missing="$missing $tool"
  done
  [ -z "$missing" ] || die "this needs$missing. Install what is missing with your package manager, then run it again."
}

# ── Where things go ───────────────────────────────────────────────────

# These paths are written into a menu entry, JSON and an AppArmor profile.
check_path() {
  case $1 in
    *[\"\\\$\`%*?{}^]* | *'['* | *']'* | *[[:cntrl:]]*)
      die "the path $1 has a character $PRODUCT_NAME can't be installed under."
      ;;
    /*) ;;
    *) die "$1 is not an absolute path." ;;
  esac
}

# The path with symlinks resolved, though its last parts may not exist yet.
resolved() {
  existing=$1 rest=''
  while [ ! -d "$existing" ]; do
    rest="/$(basename "$existing")$rest"
    existing=$(dirname "$existing")
  done
  printf '%s%s\n' "$(cd "$existing" && pwd -P)" "$rest"
}

set_paths() {
  [ -n "${HOME:-}" ] && [ -d "$HOME" ] || die "HOME is not set to a folder."
  data=${XDG_DATA_HOME:-}
  case $data in /*) ;; *) data="$HOME/.local/share" ;; esac
  config=${XDG_CONFIG_HOME:-}
  case $config in /*) ;; *) config="$HOME/.config" ;; esac
  check_path "$HOME"
  check_path "$data"
  check_path "$config"

  # Not under XDG_DATA_HOME: the AppArmor profile has to name it.
  ROOT="$HOME/.local/share/$SLUG"
  REAL_ROOT=$(resolved "$ROOT")
  check_path "$REAL_ROOT"
  VERSIONS="$ROOT/versions"
  CURRENT="$ROOT/current"
  RECORD="$ROOT/install.json"
  COMMAND_DIR="$HOME/.local/bin"
  COMMAND="$COMMAND_DIR/$SLUG"
  COMMAND_TARGET="$CURRENT/$SLUG"
  MENU_ENTRY="$data/applications/$SLUG.desktop"
  ICON_THEME="$data/icons/hicolor"
  ICON="$ICON_THEME/512x512/apps/$SLUG.png"
  USER_DATA="$config/$SLUG"
  REAL_USER_DATA=$(resolved "$USER_DATA")
  SERVER_INSTALL="$REAL_USER_DATA/ouid/install"
  # src/ouid/owner.ts writes it.
  SERVER_OWNER="$REAL_USER_DATA/ouid/owner"
  FISH_FILE="$config/fish/conf.d/$SLUG.fish"
  set_profile
}

# One for each install path: a profile that covered several would outlive, or go with, another user's install.
set_profile() {
  PROFILE_NAME="$SLUG-$(printf '%s' "$REAL_ROOT" | sha256sum | cut -c1-12)"
  PROFILE="$SYSROOT/etc/apparmor.d/$PROFILE_NAME"
}

# ── What is installed ─────────────────────────────────────────────────

# recorded <files|startupFiles|icons>: what install.json lists there, one per line.
recorded() {
  [ -f "$RECORD" ] || return 0
  sed -n '/^  "'"$1"'": \[$/,/^  \]/s/^    "\(.*\)",\{0,1\}$/\1/p' "$RECORD"
}

is_recorded() { recorded "$1" | grep -qxF -- "$2"; }

is_ours() { [ -f "$RECORD" ] && grep -q '^  "schema": 1,$' "$RECORD" && grep -q "^  \"app\": \"$SLUG\",\$" "$RECORD"; }

json_list() {
  say "$1" | sed '/^$/d; s/.*/    "&",/; $s/,$//'
}

# record <files> <startup files> <icons, as sha256sum prints them>, one per line each
record() {
  {
    printf '{\n  "schema": 1,\n  "app": "%s",\n  "files": [\n' "$SLUG"
    json_list "$1"
    printf '  ],\n  "startupFiles": [\n'
    json_list "$2"
    printf '  ],\n  "icons": [\n'
    json_list "$3"
    printf '  ]\n}\n'
  } >"$STAGING/install.json"
  mv -f "$STAGING/install.json" "$RECORD"
}

is_checked() { [ -f "$VERSIONS/$1/.checked" ]; }

installed_version() {
  target=$(readlink "$CURRENT" 2>/dev/null) || return 0
  version=${target#versions/}
  ! is_checked "$version" || say "$version"
}

# Whether version $1 comes after $2. sort -V puts 1.0.0-beta after 1.0.0, but 1.0.0~beta before it.
is_newer() {
  a=$(say "$1" | sed 's/-/~/') b=$(say "$2" | sed 's/-/~/')
  [ "$a" != "$b" ] && [ "$(printf '%s\n%s\n' "$a" "$b" | sort -V | tail -n 1)" = "$a" ]
}

lock() {
  exec 9>"$ROOT/.lock"
  flock -n 9 || die "another install or update of $PRODUCT_NAME is running. Try again once it is done."
}

# Pids of running programs whose executable matches a pattern.
running() {
  find "$SYSROOT"/proc/[0-9]*/exe -maxdepth 0 -lname "$1" 2>/dev/null | sed 's|.*/proc/\([0-9]*\)/exe$|\1|'
}

# app_is_open [pattern its executable matches, this install's by default]
app_is_open() {
  for pid in $(running "${1:-$REAL_ROOT/versions/*/$SLUG*}"); do
    case $(readlink "$SYSROOT/proc/$pid/exe" 2>/dev/null) in '' | */resources/* | */ouid/*) continue ;; esac
    # Chromium's helpers run the same executable, each with a --type, and most write their arguments with spaces between.
    arguments=$(tr '\0 ' '[\n*]' 2>/dev/null <"$SYSROOT/proc/$pid/cmdline") || continue
    case $NEWLINE$arguments in "$NEWLINE" | *"$NEWLINE--type="*) ;; *) return 0 ;; esac
  done
  return 1
}

is_app() { [ -x "$1/$SLUG" ] && [ -f "$1/resources/app/package.json" ]; }

# The command that removes the AUR package, if it is installed.
package_removal() {
  if command -v pacman >/dev/null 2>&1 && pacman -Q "$SLUG-bin" >/dev/null 2>&1; then
    say "sudo pacman -R $SLUG-bin"
  fi
}

# One line for each copy this script did not install, other than a package.
other_copies() {
  {
    for dir in "$HOME/.local/share" "$HOME" "$HOME/Downloads" "$HOME/Applications" "$HOME/.local/opt" "$SYSROOT/opt"; do
      say "$dir/$SLUG"
      say "$dir/$ASSET_PREFIX-linux-x64"
    done
    on_path=$(command -v "$SLUG" 2>/dev/null) && dirname "$(readlink -f "$on_path")"
    for pid in $(running "*/$SLUG"); do
      dirname "$(readlink "$SYSROOT/proc/$pid/exe" 2>/dev/null)" 2>/dev/null
    done
  } | sort -u | while read -r dir; do
    case $dir in
      "$ROOT" | "$REAL_ROOT"/* | [!/]*) continue ;;
      /opt/* | /usr/*) [ -z "$REMOVAL" ] || continue ;;
    esac
    ! is_app "$dir" || say "a copy at $dir"
  done
}

check_other_installs() {
  REMOVAL=$(package_removal)
  # Someone who already installed beside another copy has answered this.
  [ -z "$(installed_version)" ] || return 0
  others=$(other_copies)
  [ -n "$REMOVAL$others" ] || return 0
  if [ -n "$REMOVAL" ]; then
    say "$PRODUCT_NAME is installed from the AUR package, which is no longer maintained."
    say "This installs the version that updates itself. It opens the same projects, settings and data, and you can then remove the package."
  fi
  if [ -n "$others" ]; then
    say "$PRODUCT_NAME is already on this computer:"
    say "$others" | sed 's/^/  - /'
    say "This script leaves that as it is. Both would open the same projects, settings and data."
  fi
  has_terminal || die "$PRODUCT_NAME is already installed another way, and there is no terminal to ask in whether to install beside it."
  if [ -z "$others" ]; then
    ask "Move to it?" y || die "nothing was changed."
  else
    ask "Install another copy beside it?" n || die "nothing was changed."
  fi
}

# Uninstalling deletes the one and keeps the other.
check_data_folder() {
  case "$REAL_USER_DATA/" in "$REAL_ROOT"/*) ;; *) case "$REAL_ROOT/" in "$REAL_USER_DATA"/*) ;; *) return 0 ;; esac ;; esac
  die "$PRODUCT_NAME would keep its data in $USER_DATA, and the app itself goes in $ROOT. Set XDG_CONFIG_HOME to another folder, then run this again."
}

check_root_folder() {
  [ -d "$ROOT" ] || return 0
  is_ours && return 0
  [ -z "$(find "$REAL_ROOT" -mindepth 1 -maxdepth 1 ! -name .lock ! -name '.staging-*' 2>/dev/null)" ] ||
    die "$ROOT already exists and this script did not make it. Move it away, then run this again."
}

# ── Chromium's sandbox ────────────────────────────────────────────────

kernel_setting() { cat "$SYSROOT/proc/sys/$1" 2>/dev/null; }

profile() {
  cat <<EOF
abi <abi/4.0>,
include <tunables/global>
profile $PROFILE_NAME "$REAL_ROOT/versions/*/$SLUG" flags=(unconfined) {
  userns,
  include if exists <local/$PROFILE_NAME>
}
EOF
}

profile_by_hand() {
  say "To add it yourself, run this, then the install command again:"
  say ""
  say "sudo tee /etc/apparmor.d/$PROFILE_NAME >/dev/null <<'EOF'"
  profile
  say "EOF"
  say "sudo apparmor_parser -r /etc/apparmor.d/$PROFILE_NAME"
  say ""
}

# A profile's file can be there with the profile unloaded or disabled. aa-exec comes with AppArmor's parser.
is_unloaded() { aa-exec -p "$PROFILE_NAME" -- true 2>&1 | grep -q 'does not exist'; }

check_sandbox() {
  for setting in kernel.unprivileged_userns_clone user.max_user_namespaces; do
    [ "$(kernel_setting "$(say "$setting" | tr . /)")" = 0 ] || continue
    die "user namespaces are turned off on this system, and $PRODUCT_NAME needs them to keep the web pages it opens in a sandbox. Turn them on, by setting $setting above 0, then run this again."
  done
  [ "$(kernel_setting kernel/apparmor_restrict_unprivileged_userns)" = 1 ] || return 0
  replaces=''
  if [ "$(cat "$PROFILE" 2>/dev/null)" = "$(profile)" ]; then
    is_unloaded || return 0
    replaces="Its file is there, but it is not loaded. This loads it again."
  elif [ -e "$PROFILE" ]; then
    replaces="It replaces a different profile that is there now."
  fi

  say "This system lets only programs with an AppArmor profile set up the sandbox that $PRODUCT_NAME opens web pages in."
  say "$PRODUCT_NAME needs this one, once, at /etc/apparmor.d/$PROFILE_NAME:"
  say ""
  profile | sed 's/^/  /'
  say ""
  say "It covers later versions too. Any program placed at that path is exempt from the restriction as well."
  [ -z "$replaces" ] || say "$replaces"
  if ! has_terminal; then
    profile_by_hand
    die "there is no terminal to ask in. $PRODUCT_NAME was not downloaded."
  fi
  if ! ask "Add it with sudo?" y; then
    profile_by_hand
    die "$PRODUCT_NAME was not downloaded."
  fi
  # Loaded before it is put there, where one that does not load would pass for one already added.
  if ! profile | sudo sh -c '
    new=$(mktemp) && cat >"$new" && apparmor_parser -r "$new" && install -m 644 "$new" "$1"
    status=$?
    rm -f "$new"
    exit "$status"' sh "$PROFILE"; then
    profile_by_hand
    die "the profile could not be added. $PRODUCT_NAME was not downloaded."
  fi
}

# ── The release ───────────────────────────────────────────────────────

fetch() {
  case $BASE in
    https://*) curl --proto '=https' --tlsv1.2 -L --retry 3 --connect-timeout 30 "$@" ;;
    *) curl -L "$@" ;;
  esac
}

# manifest_value <key> <pattern>
manifest_value() {
  value=$(say "$manifest" | sed -n "s/^$1=//p")
  say "$value" | grep -Eqx -- "$2" && [ "$(say "$value" | wc -l)" -eq 1 ] || die "the release's manifest can't be read."
  say "$value"
}

read_release() {
  name="$ASSET_PREFIX-linux-x64"
  response=$(fetch -sS -w '\n%{http_code}' "$BASE/releases/latest/download/$name.manifest") ||
    die "could not reach $BASE."
  status=$(say "$response" | tail -n 1)
  manifest=$(say "$response" | sed '$d')
  case $status in
    200) ;;
    404) die "there is no release of $PRODUCT_NAME this script can install yet. Downloads are at $GITHUB/releases/latest." ;;
    *) die "could not read the latest release: $BASE answered $status." ;;
  esac
  VERSION=$(manifest_value version '[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?')
  ARCHIVE=$(manifest_value archive "$name\\.tar\\.xz")
  SIZE=$(manifest_value size '[1-9][0-9]{0,11}')
  SHA256=$(manifest_value sha256 '[0-9a-f]{64}')
}

check_space() {
  # The archive, and what it unpacks to at a bit over three times its size.
  need=$((SIZE * 5 / 1024))
  folder=$ROOT
  while [ ! -d "$folder" ]; do folder=$(dirname "$folder"); done
  free=$(df -Pk "$folder" | awk 'NR == 2 { print $4 }')
  [ "$free" -ge "$need" ] ||
    die "$PRODUCT_NAME needs $((need / 1024)) MB free in $folder to install, and there is $((free / 1024)) MB."
}

download() {
  step "Downloading $PRODUCT_NAME $VERSION ($((SIZE / 1000000)) MB)"
  if [ -t 2 ]; then progress=--progress-bar; else progress=-sS; fi
  fetch -f "$progress" -o "$STAGING/$ARCHIVE" "$BASE/releases/download/$TAG_PREFIX$VERSION/$ARCHIVE" ||
    die "the download failed."
  [ "$(wc -c <"$STAGING/$ARCHIVE")" -eq "$SIZE" ] &&
    [ "$(sha256sum "$STAGING/$ARCHIVE" | cut -d' ' -f1)" = "$SHA256" ] ||
    die "the download is damaged: it does not match the release's checksum. Run this again to retry."
}

# start_check <version>, saying why on stderr if it fails
start_check() {
  executable="$VERSIONS/$1/$SLUG"
  rm -rf "$STAGING/check"
  mkdir "$STAGING/check"
  if answer=$(TMPDIR="$STAGING/check" timeout --foreground -k 5 30 "$executable" --ozone-platform=headless --check-install \
    2>"$STAGING/check.log" 9>&-) && [ "$(say "$answer" | tail -n 1)" = "$1" ]; then
    return 0
  fi
  libraries=$(ldd "$executable" 2>/dev/null | sed -n 's/^[[:space:]]*\([^ ]*\) => not found.*/\1/p' | sort -u)
  if [ -n "$libraries" ]; then
    say "$PRODUCT_NAME $1 can't start: this system is missing these libraries. Install them with your package manager:" >&2
    say "$libraries" | sed 's/^/  /' >&2
  else
    say "$PRODUCT_NAME $1 can't start here:" >&2
    tail -n 5 "$STAGING/check.log" | sed 's/^/  /' >&2
  fi
  return 1
}

unpack() {
  step "Unpacking"
  mkdir "$STAGING/app"
  tar -xJpf "$STAGING/$ARCHIVE" -C "$STAGING/app" --strip-components=1 || die "the download could not be unpacked."
  rm -f "$STAGING/$ARCHIVE" "$STAGING/app/.checked"
}

# Puts a version in versions/ once it is known to start from there, which is all the AppArmor profile covers.
add_version() {
  if is_checked "$VERSION"; then
    step "Checking that $PRODUCT_NAME $VERSION starts"
    if start_check "$VERSION"; then return 0; fi
    ! app_is_open || die "$PRODUCT_NAME is open and needs repairing. Quit it first, then run this again."
    check_space
    say "Downloading it again."
  fi
  download
  unpack
  if [ "$(readlink "$CURRENT" 2>/dev/null)" = "versions/$VERSION" ]; then
    ! app_is_open || die "$PRODUCT_NAME was opened meanwhile, and it needs repairing. Quit it first, then run this again."
    # `current` has to name a whole version at every moment, so it names a copy while this one is replaced.
    cp -al "$VERSIONS/$VERSION" "$STAGING/old" || die "$PRODUCT_NAME $VERSION could not be replaced."
    mv "$STAGING/old" "$VERSIONS/old-$VERSION"
    point_current_at "old-$VERSION"
  fi
  [ ! -e "$VERSIONS/$VERSION" ] || mv "$VERSIONS/$VERSION" "$STAGING/broken"
  mv "$STAGING/app" "$VERSIONS/$VERSION"
  step "Checking that it starts"
  if ! start_check "$VERSION"; then
    if [ -n "$had" ]; then die "$PRODUCT_NAME $had is still installed."; fi
    die "$PRODUCT_NAME was not installed."
  fi
  : >"$VERSIONS/$VERSION/.checked"
}

# point_current_at <folder in versions/>
point_current_at() {
  rm -f "$STAGING/current"
  ln -s "versions/$1" "$STAGING/current"
  mv -fT "$STAGING/current" "$CURRENT"
}

switch_version() {
  [ "$(readlink "$CURRENT" 2>/dev/null)" = "versions/$VERSION" ] || point_current_at "$VERSION"
}

# Finishes what an install cut off part way left, or takes it back.
settle() {
  replaced=$(readlink "$CURRENT" 2>/dev/null) || replaced=''
  case $replaced in
    versions/old-*)
      replaced=${replaced#versions/old-}
      if ! is_checked "$replaced"; then
        rm -rf "${VERSIONS:?}/$replaced" "$STAGING/old"
        cp -al "$VERSIONS/old-$replaced" "$STAGING/old"
        mv "$STAGING/old" "$VERSIONS/$replaced"
      fi
      point_current_at "$replaced"
      ;;
  esac
  for dir in "$VERSIONS"/*/; do
    case $dir in "$VERSIONS"/old-*) app_is_open "$REAL_ROOT/versions/old-*" || rm -rf "$dir" ;; esac
    # A version with no stamp was never finished.
    [ ! -d "$dir" ] || [ -f "$dir.checked" ] || rm -rf "$dir"
  done
}

# ── Menu entry, icon and command ──────────────────────────────────────

# Not even a symlink to nothing.
is_free() { [ ! -e "$1" ] && [ ! -L "$1" ]; }

# Whether a file is still what this script put there, and not something the user has put in its place.
is_own() {
  case $1 in
    "$COMMAND") [ "$(readlink "$1" 2>/dev/null)" = "$COMMAND_TARGET" ] ;;
    *.desktop) grep -qsxF -- "Exec=\"$COMMAND_TARGET\" %U" "$1" ;;
    *) [ -f "$1" ] && is_recorded icons "$(sha256sum "$1")" ;;
  esac
}

is_claimable() { is_free "$1" || is_own "$1"; }

add_to_desktop() {
  startup=$(recorded startupFiles)
  new_icon="$CURRENT/resources/app/icon.png"
  icons=$(printf '%s\n%s  %s\n' "$(recorded icons)" "$(sha256sum <"$new_icon" | cut -d' ' -f1)" "$ICON" | sort -u)
  # One run under another XDG_DATA_HOME added files elsewhere, which are still this install's to remove.
  files=$(recorded files | while read -r file; do ! is_own "$file" || say "$file"; done)
  ! is_claimable "$COMMAND" || files="$files$NEWLINE$COMMAND"
  for file in "$MENU_ENTRY" "$ICON"; do
    if is_claimable "$file"; then files="$files$NEWLINE$file"; else say "Left $file as it is: this script did not make it."; fi
  done
  files=$(say "$files" | sort -u)
  # Before the files themselves, so that an interrupted install still knows them for its own.
  record "$files" "$startup" "$icons"

  if is_recorded files "$MENU_ENTRY"; then
    cat >"$STAGING/entry" <<EOF
[Desktop Entry]
Type=Application
Name=$PRODUCT_NAME
Comment=Kanban terminal manager for CLI agent workflows
Exec="$COMMAND_TARGET" %U
Icon=$SLUG
Terminal=false
StartupNotify=true
StartupWMClass=$SLUG
Categories=Development;Utility;
EOF
    mkdir -p "$(dirname "$MENU_ENTRY")"
    mv -f "$STAGING/entry" "$MENU_ENTRY"
  fi
  if is_recorded files "$ICON"; then
    cp "$new_icon" "$STAGING/icon"
    mkdir -p "$(dirname "$ICON")"
    mv -f "$STAGING/icon" "$ICON"
    # GTK reads a theme's cache unless the theme's folder is newer.
    touch "$ICON_THEME"
  fi
  if is_recorded files "$COMMAND"; then
    mkdir -p "$COMMAND_DIR"
    [ -L "$COMMAND" ] || ln -s "$COMMAND_TARGET" "$COMMAND"
  else
    say "Left $COMMAND as it is, since it is not this install's. $PRODUCT_NAME is in your applications menu."
  fi
}

# shellcheck disable=SC2016
SH_LINE='export PATH="$HOME/.local/bin:$PATH" # added by the '"$PRODUCT_NAME"' installer'
# shellcheck disable=SC2016
FISH_LINE='fish_add_path --global "$HOME/.local/bin" # added by the '"$PRODUCT_NAME"' installer'

offer_path() {
  is_recorded files "$COMMAND" || return 0
  case ":$PATH:" in *":$COMMAND_DIR:"* | *":$COMMAND_DIR/:"*) return 0 ;; esac
  line=$SH_LINE startup_file=''
  case $(basename "${SHELL:-sh}") in
    bash) startup_file="$HOME/.bashrc" ;;
    zsh) startup_file="${ZDOTDIR:-$HOME}/.zshrc" ;;
    fish) startup_file=$FISH_FILE line=$FISH_LINE ;;
  esac
  if [ -n "$startup_file" ] && grep -qsxF -- "$line" "$startup_file"; then
    say "The $SLUG command works in new terminals."
    return 0
  fi
  if [ -n "$startup_file" ] && has_terminal && ask "$COMMAND_DIR is not on your PATH. Add it in $startup_file?" y; then
    check_path "$startup_file"
    record "$files" "$startup$NEWLINE$startup_file" "$icons"
    mkdir -p "$(dirname "$startup_file")"
    [ ! -s "$startup_file" ] || [ -z "$(tail -c 1 "$startup_file")" ] || say "" >>"$startup_file"
    say "$line" >>"$startup_file"
    say "The $SLUG command works in new terminals."
    return 0
  fi
  say "To use the $SLUG command, add this to your shell's startup file:"
  say "  ${line% # added by*}"
}

# Takes offer_path's line out again. The file is replaced in one step, once the rest of it is written beside it.
take_line_out() {
  [ -f "$1" ] || return 0
  # Through a symlink into a dotfiles folder, say, which stays.
  target=$(readlink -f "$1") || return 1
  # Left by a run that was killed.
  rm -f "$target.$SLUG-"??????
  REPLACEMENT=$(mktemp "$target.$SLUG-XXXXXX") && cp -p "$target" "$REPLACEMENT" || return 1
  # 1 is a file with no other line in it, and more is a failure that may have cut the copy short.
  grep -vxF -e "$SH_LINE" -e "$FISH_LINE" "$target" >"$REPLACEMENT" || [ $? -eq 1 ] || return 1
  if [ "$1" = "$FISH_FILE" ] && [ ! -s "$REPLACEMENT" ]; then rm -f "$REPLACEMENT" "$1"; else mv -f "$REPLACEMENT" "$target"; fi || return 1
  REPLACEMENT=''
}

offer_start() {
  has_terminal && [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ] || return 0
  ask "Start $PRODUCT_NAME now?" y || return 0
  # A terminal that closes with this script would end the app before setsid has detached it.
  trap '' HUP
  setsid "$COMMAND_TARGET" </dev/null >/dev/null 2>&1 9>&- &
}

say_removal() {
  [ -n "$REMOVAL" ] || return 0
  say "Once this one has opened, remove the package with the command below. If this terminal is inside $PRODUCT_NAME, copy it now, since the terminal can close when the new $PRODUCT_NAME opens."
  say "  $REMOVAL"
}

# ── Install and uninstall ─────────────────────────────────────────────

# Only what an install puts there. A symlink of the user's own to a folder elsewhere stays.
remove_root() {
  rm -rf "$VERSIONS" "$CURRENT" "$ROOT"/.staging-*
  rm -f "$RECORD" "$ROOT/.lock"
  [ -L "$ROOT" ] || rmdir "$ROOT" 2>/dev/null || true
}

clean_up() {
  [ -z "$REPLACEMENT" ] || rm -f "$REPLACEMENT"
  [ -n "$STAGING" ] || return 0
  settle
  rm -rf "$STAGING"
  # A first install that did not get as far as a version.
  [ -L "$CURRENT" ] || remove_root
}

# Takes the lock, and clears what an install that was cut off left.
claim_root() {
  [ -z "$STAGING" ] || return 0
  mkdir -p "$ROOT"
  lock
  find "$REAL_ROOT" -mindepth 1 -maxdepth 1 -name '.staging-*' -exec rm -rf {} +
  STAGING=$(mktemp -d "$ROOT/.staging-XXXXXX")
  settle
}

install() {
  check_system
  check_tools awk cat cp curl cut df find flock grep ldd mktemp mv readlink sed setsid sha256sum sort tail tar timeout tr xz
  set_paths
  check_data_folder
  check_root_folder
  read_release
  # Before the free space is counted, which an install that was cut off may have used up.
  [ ! -d "$ROOT" ] || claim_root
  installed=$(installed_version)
  is_checked "$VERSION" || { [ -n "$installed" ] && is_newer "$installed" "$VERSION"; } || check_space
  check_other_installs
  check_sandbox

  claim_root
  is_ours || record '' '' ''
  mkdir -p "$VERSIONS"

  had=$(installed_version)
  if [ -n "$had" ] && is_newer "$had" "$VERSION"; then
    say "$PRODUCT_NAME $had is installed, which is newer than the latest release, $VERSION. Keeping it."
    VERSION=$had
  else
    add_version
    switch_version
  fi
  add_to_desktop

  if [ -z "$had" ]; then say "${BOLD}Installed $PRODUCT_NAME $VERSION.$RESET"
  elif [ "$had" = "$VERSION" ]; then say "${BOLD}$PRODUCT_NAME $VERSION is installed.$RESET"
  else say "${BOLD}Updated $PRODUCT_NAME from $had to $VERSION.$RESET"; fi
  offer_path
  if app_is_open; then
    [ "$had" = "$VERSION" ] || say "$PRODUCT_NAME is open. Restart it to use $VERSION."
    say_removal
  elif app_is_open "*/$SLUG"; then
    say "Another copy of $PRODUCT_NAME is open. Quit it, then start this one from your applications menu."
    say_removal
  else
    say_removal
    offer_start
  fi
}

refuse_while_open() {
  ! app_is_open || die "$PRODUCT_NAME $1. Quit it first, then run this again. Nothing was removed."
  ! app_is_open "*/$SLUG" ||
    die "another copy of $PRODUCT_NAME $1, and both use the same background server. Quit it first, then run this again. Nothing was removed."
}

# Whether the background server is another copy's: the one that last used it, if that is still there.
is_server_shared() {
  [ -d "$SERVER_INSTALL" ] || return 1
  owner=$(cat "$SERVER_OWNER" 2>/dev/null) || owner=''
  if [ -z "$owner" ]; then
    # One from before it wrote that down, which only another copy can have started.
    for pid in $(running "$SERVER_INSTALL/*/node/bin/node"); do
      owner=$(tr '\0' '\n' 2>/dev/null <"$SYSROOT/proc/$pid/cmdline" | sed -n 's/^--app-resources=//p')
    done
  fi
  case $owner in
    "$REAL_ROOT"/*) return 1 ;;
    '') [ -n "$REMOVAL$(other_copies)" ] ;;
    *) [ -d "$owner/ouid" ] ;;
  esac
}

# For an app that no longer starts and so can't do it, as it does in src/ouid/localInstall.ts.
remove_background_server() {
  for signal in TERM KILL; do
    for pid in $(running "$SERVER_INSTALL/*"); do kill -s "$signal" "$pid" 2>/dev/null || true; done
    for _ in 1 2 3 4 5 6 7 8 9 10; do
      [ -n "$(running "$SERVER_INSTALL/*")" ] || break 2
      sleep 1
    done
  done
  rm -rf "$SERVER_INSTALL" "$SERVER_OWNER"
}

uninstall() {
  check_system
  check_tools cat cp cut find flock grep mktemp mv readlink sed sha256sum sleep sort tr timeout
  set_paths
  is_ours || die "there is no $PRODUCT_NAME installed by this script in $ROOT."
  refuse_while_open "is open"
  has_terminal || die "there is no terminal to confirm in. Nothing was removed."
  lock
  REMOVAL=$(package_removal)
  if is_server_shared; then shared=1; else shared=''; fi

  say "This removes $PRODUCT_NAME, its menu entry and its command. Your projects and $PRODUCT_NAME's data are kept."
  if [ -n "$shared" ]; then
    say "The background server stays, with its terminals and chats: another copy of $PRODUCT_NAME uses it."
  elif [ -n "$(running "$SERVER_INSTALL/*")" ]; then
    terminals=$(running "$SERVER_INSTALL/*/ouijit-holder*" | grep -c .) || true
    case $terminals in
      0) say "Its background server is still running. Any chat still working will end." ;;
      1) say "1 terminal is still running in the background. It will end, and so will any chat still working." ;;
      *) say "$terminals terminals are still running in the background. They will end, and so will any chat still working." ;;
    esac
  fi
  ask "Uninstall $PRODUCT_NAME?" n || die "nothing was removed."
  refuse_while_open "was opened meanwhile"
  STAGING=$(mktemp -d "$ROOT/.staging-XXXXXX")

  if [ -z "$shared" ]; then
    mkdir "$STAGING/check"
    TMPDIR="$STAGING/check" timeout --foreground -k 5 60 "$COMMAND_TARGET" --ozone-platform=headless --remove-background-item \
      >/dev/null 2>&1 9>&- || remove_background_server
  fi

  recorded startupFiles >"$STAGING/startup"
  while read -r file; do
    take_line_out "$file" || {
      rm -f "$REPLACEMENT"
      say "Left $file as it is: it could not be changed. Remove the line that ends in '# added by the $PRODUCT_NAME installer' yourself."
    }
  done <"$STAGING/startup"
  recorded files >"$STAGING/files"
  while read -r file; do
    if is_free "$file"; then continue; fi
    if ! is_own "$file"; then
      say "Left $file as it is: it is not what this script put there."
      continue
    fi
    rm -f "$file"
    case $file in
      */icons/*) rmdir -p "$(dirname "$file")" 2>/dev/null || true ;;
      *) rmdir "$(dirname "$file")" 2>/dev/null || true ;;
    esac
  done <"$STAGING/files"
  remove_root
  STAGING=''
  [ -z "$(ls -A "$ROOT" 2>/dev/null)" ] || say "Left $ROOT, which has files this script did not put there."

  say "${BOLD}Uninstalled $PRODUCT_NAME.$RESET"
  say "Its data is still in $USER_DATA, and the worktrees of your tasks in $HOME/$PRODUCT_NAME."
  if [ -f "$PROFILE" ]; then
    say "To remove its AppArmor profile too:"
    say "  sudo apparmor_parser -R /etc/apparmor.d/$PROFILE_NAME; sudo rm /etc/apparmor.d/$PROFILE_NAME"
  fi
}

main() {
  if [ -t 1 ] && [ -z "${NO_COLOR:-}" ]; then
    BOLD=$(printf '\033[1m') DIM=$(printf '\033[2m') RED=$(printf '\033[31m') RESET=$(printf '\033[0m')
  fi
  trap clean_up EXIT
  trap 'exit 129' HUP
  trap 'exit 130' INT
  trap 'exit 143' TERM
  case ${1:-} in
    '') install ;;
    --uninstall) uninstall ;;
    *)
      say "usage: install.sh [--uninstall]" >&2
      exit 2
      ;;
  esac
}

# In braces, so that a download cut off anywhere is a syntax error and does nothing.
{ main "$@"; }
