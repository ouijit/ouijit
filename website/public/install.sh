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
LOCKED=''
FRESH=''
RECORD_PROBLEM=''
LEFT_SERVER=''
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
  # ROOT can be a symlink, which is followed once, here. src/updates/ works on the same files.
  VERSIONS="$REAL_ROOT/versions"
  CURRENT="$REAL_ROOT/current"
  RECORD="$REAL_ROOT/install.json"
  COMMAND_DIR="$HOME/.local/bin"
  COMMAND="$COMMAND_DIR/$SLUG"
  COMMAND_TARGET="$ROOT/current/$SLUG"
  MENU_ENTRY="$data/applications/$SLUG.desktop"
  ICON_THEME="$data/icons/hicolor"
  ICON="$ICON_THEME/512x512/apps/$SLUG.png"
  USER_DATA="$config/$SLUG"
  REAL_USER_DATA=$(resolved "$USER_DATA")
  SERVER_INSTALL="$REAL_USER_DATA/ouid/install"
  # The resources of each app that has used the server. src/ouid/owner.ts writes it.
  SERVER_OWNERS="$REAL_USER_DATA/ouid/owner"
  FISH_FILE="$config/fish/conf.d/$SLUG.fish"
  set_profile
}

# One for each install path: a profile that covered several would outlive, or go with, another user's install.
set_profile() {
  PROFILE_NAME="$SLUG-$(printf '%s' "$REAL_ROOT" | sha256sum | cut -c1-12)"
  PROFILE="$SYSROOT/etc/apparmor.d/$PROFILE_NAME"
  # From before each install had its own.
  SHARED_PROFILE="$SYSROOT/etc/apparmor.d/$SLUG"
}

# ── The record ────────────────────────────────────────────────────────

# install.json lists everything an install makes, each entry before the thing itself exists, and nothing that is not
# on it is ever replaced or deleted. Beside it in ROOT, which has to be empty or absent at first, are only the fixed
# names in remove_everything.
#
#   versions      folders in versions/. One with no .checked in it was never finished.
#   staging       "<marker>  <name>", folders in ROOT for the time of one install or update. One without its marker in it
#                 is another's.
#   temporary     files that are about to replace one outside ROOT
#   folders       folders this made, deleted once they are empty
#   files         "<fingerprint>  <path>", which is no longer this script's once its contents have another fingerprint
#   startupFiles  shell startup files with a line added
LISTS='versions staging temporary folders files startupFiles'

# entry_pattern <list>: what an entry of it can be. src/updates/record.ts has the same.
entry_pattern() {
  # What check_path lets through.
  path='/[^]["\$`%*?{}^[:cntrl:]]*'
  startup="/(\\.bashrc|\\.zshrc|$SLUG\\.fish)"
  case $1 in
    versions) say '[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?(\+[0-9]+)?' ;;
    staging) say '[0-9a-f]{32}  \.staging-[0-9A-Za-z]+' ;;
    temporary) say "$path\\.$SLUG-[0-9A-Za-z]{6}" ;;
    folders) say "$path" ;;
    files) say "[0-9a-f]{64}  ($path)?(/applications/$SLUG\\.desktop|/icons/hicolor/512x512/apps/$SLUG\\.png|/\\.local/bin/$SLUG|$startup)" ;;
    startupFiles) say "($path)?$startup" ;;
  esac
}

# recorded <list>: its entries, one per line, without any that can't be one
recorded() {
  [ -f "$RECORD" ] || return 0
  LC_ALL=C sed -nE '/^  "'"$1"'": \[$/,/^  \]/s#^    "('"$(entry_pattern "$1")"')",?$#\1#p' "$RECORD"
}

is_recorded() { recorded "$1" | grep -qxF -- "$2"; }

# record_with <list> <entries>: the record, with that list replaced
record_with() {
  printf '{\n  "schema": 1,\n  "app": "%s"' "$SLUG"
  for list in $LISTS; do
    if [ "$list" = "$1" ]; then entries=$2; else entries=$(recorded "$list"); fi
    printf ',\n  "%s": [\n' "$list"
    say "$entries" | sed '/^$/d; s/.*/    "&",/; $s/,$//'
    printf '  ]'
  done
  printf '\n}\n'
}

# is_other <folder, file or link> <path>: whether something other than that is there. A symlink is never followed, as it can
# lead out of ROOT.
is_other() {
  if [ -L "$2" ]; then [ "$1" != link ]
  elif [ -d "$2" ]; then [ "$1" != folder ]
  elif [ -f "$2" ]; then [ "$1" != file ]
  else [ -e "$2" ]; fi
}

# The first thing in ROOT that is not what this script or the app put at its name.
find_replaced() {
  for file in install.json install.json.new .lock .starting .open; do
    ! is_other file "$REAL_ROOT/$file" || { say "$file" && return 0; }
  done
  ! is_other link "$CURRENT" || { say current && return 0; }
  ! is_other folder "$VERSIONS" || { say versions && return 0; }
  recorded staging | while read -r _ name; do ! is_other folder "$REAL_ROOT/$name" || say "$name"; done
  recorded versions | while read -r name; do ! is_other folder "$VERSIONS/$name" || say "versions/$name"; done
}

# Whether there is a record, which is no ground to replace or delete anything unless all of it is as it was written and
# what it lists in ROOT is where it was made. Says why it is not, and fails, if so.
has_record() {
  RECORD_PROBLEM=''
  replaced=$(find_replaced)
  if [ ! -L "$RECORD" ] && ! grep -qsxF "  \"app\": \"$SLUG\"," "$RECORD"; then return 1; fi
  if [ -n "$replaced" ]; then
    RECORD_PROBLEM="$(say "$replaced" | sed "1!d; s|^|$REAL_ROOT/|") has been replaced by something this script did not put there. Move that away, then run this again."
  elif ! grep -qxE '  "versions": \[(\],)?' "$RECORD"; then
    RECORD_PROBLEM="$ROOT was made by an earlier version of this script, which did not write down all it installed. Move that folder away, then run this again to install $PRODUCT_NAME anew. Your projects and data are elsewhere, in $USER_DATA."
  # The app writes an empty list on one line.
  elif [ "$(sed 's/^\(  "[A-Za-z]*": \[\)\]/\1\n  ]/' "$RECORD")" != "$(record_with '' '')" ]; then
    RECORD_PROBLEM="$RECORD is damaged or has been changed, so there is no telling what this script installed. Move $ROOT away, then run this again to install $PRODUCT_NAME anew. Your projects and data are elsewhere, in $USER_DATA."
  fi
}

# has_record, ending the script over one that is no good.
is_ours() {
  has_record || return 1
  [ -z "$RECORD_PROBLEM" ] || die "$RECORD_PROBLEM Nothing was changed."
}

# Once changes are under way.
still_ours() { has_record && [ -z "$RECORD_PROBLEM" ]; }

# Ends the script over an install.json.new that a run which was cut off did not leave: .lock has the fingerprint of the
# last one that was going to be written.
check_leftover() {
  if is_free "$RECORD.new"; then return 0; fi
  is_own_leftover || die_over_leftover
}

# One that can't be read or hashed is not.
is_own_leftover() {
  ! is_other file "$RECORD.new" || return 1
  digest=$(sha256sum <"$RECORD.new") && expected=$(cat "$REAL_ROOT/.lock") || return 1
  digest=${digest%% *}
  [ "${#digest}" -eq 64 ] && [ "$digest" = "$expected" ]
} 2>/dev/null

die_over_leftover() {
  die "$RECORD.new is in the way, and this script can't tell that it wrote it. Move it away, then run this again."
}

# write_record <record_with's arguments>, in one step and through no symlink
write_record() {
  # Whole before the file is there, so that a run cut off leaves all of it or none.
  written=$(record_with "$@") || return 1
  if [ -n "$LOCKED" ]; then
    check_leftover
    digest=$(say "$written" | sha256sum) || return 1
    rm -f "$RECORD.new"
    say "${digest%% *}" >"$REAL_ROOT/.lock" || return 1
  fi
  (set -C && : >"$RECORD.new") || return 1
  if ! say "$written" >"$RECORD.new"; then
    rm -f "$RECORD.new"
    return 1
  fi
  mv -fT "$RECORD.new" "$RECORD"
}

set_list() {
  still_ours || die "${RECORD_PROBLEM:-$RECORD is gone.}"
  write_record "$1" "$2" || die "$RECORD could not be written."
}

remember() { is_recorded "$1" "$2" || set_list "$1" "$(recorded "$1")$NEWLINE$2"; }

forget() { set_list "$1" "$(recorded "$1" | grep -vxF -- "$2")"; }

delete_version() {
  # Again, right before it.
  still_ours || die "${RECORD_PROBLEM:-$RECORD is gone.}"
  rm -rf "${VERSIONS:?}/$1"
}

# delete_staging <marker> <name>
delete_staging() {
  still_ours || die "${RECORD_PROBLEM:-$RECORD is gone.}"
  folder="${REAL_ROOT:?}/$2"
  if is_free "$folder"; then return 0; fi
  if [ -L "$folder/.marker" ] || [ ! -f "$folder/.marker" ] || [ "$(cat "$folder/.marker")" != "$1" ]; then
    say "Left $folder as it is: it may not be this script's."
    return 0
  fi
  # The marker last, for the next run to know the rest by if this one is cut off.
  find "$folder" -mindepth 1 -maxdepth 1 ! -name .marker -exec rm -rf {} +
  rm -rf "$folder"
}

# ── What is installed ─────────────────────────────────────────────────

is_checked() {
  is_recorded versions "$1" && [ -f "$VERSIONS/$1/.checked" ] && [ -f "$VERSIONS/$1/$SLUG" ] && [ -x "$VERSIONS/$1/$SLUG" ]
}

# The folder `current` names.
current_folder() {
  target=$(readlink "$CURRENT" 2>/dev/null) || return 0
  [ ! -d "$CURRENT/" ] || say "${target#versions/}"
}

# A version installed again beside itself is in a folder with +2, +3 and so on after it.
installed_version() {
  folder=$(current_folder)
  say "${folder%+*}"
}

# The folder of a version, if one is installed: the one in use, or else any that was finished.
folder_of() {
  folder=$(current_folder)
  if [ "${folder%+*}" = "$1" ]; then
    say "$folder"
    return 0
  fi
  recorded versions | while read -r folder; do
    if [ "${folder%+*}" = "$1" ] && is_checked "$folder"; then say "$folder"; fi
  done | tail -n 1
}

# Whether version $1 comes after $2. sort -V puts 1.0.0-beta after 1.0.0, but 1.0.0~beta before it.
is_newer() {
  a=$(say "$1" | sed 's/-/~/') b=$(say "$2" | sed 's/-/~/')
  [ "$a" != "$b" ] && [ "$(printf '%s\n%s\n' "$a" "$b" | sort -V | tail -n 1)" = "$a" ]
}

lock() {
  exec 9>>"$REAL_ROOT/.lock"
  flock -n 9 || die "another install or update of $PRODUCT_NAME is running. Try again once it is done."
  LOCKED=1
}

# ── What is running ───────────────────────────────────────────────────

# programs <pattern>: "<pid> <path>" for each running program whose path matches.
programs() {
  # The kernel adds "(deleted)" to the path of one that has been deleted or replaced.
  find "$SYSROOT"/proc/[0-9]*/exe -maxdepth 0 \( -lname "$1" -o -lname "$1 (deleted)" \) -printf '%h %l\n' 2>/dev/null |
    while read -r process program; do say "${process##*/} ${program% (deleted)}"; done
}

# Whether a process is an app's own, and not one of Chromium's helpers, which run the same executable with a --type.
is_main() {
  # Most helpers write their arguments with spaces between, not NULs.
  arguments=$(tr '\0 ' '[\n*]' 2>/dev/null <"$SYSROOT/proc/$1/cmdline") || return 1
  case $NEWLINE$arguments in "$NEWLINE" | *"$NEWLINE--type="*) return 1 ;; esac
}

# The windows open from this install, by pid.
windows() {
  programs "$REAL_ROOT/versions/*/$SLUG" | while read -r pid program; do
    in_versions=${program#"$REAL_ROOT/versions/"}
    if [ "${in_versions#*/}" = "$SLUG" ] && is_main "$pid"; then say "$pid"; fi
  done
}

is_open() { [ -n "$(windows)" ]; }

is_in_use() { [ -n "$(programs "$REAL_ROOT/versions/$1/*")" ]; }

# "<pid> <path in its version's folder>" for each program of the background server.
server_programs() {
  programs "$SERVER_INSTALL/*" | while read -r pid program; do
    in_install=${program#"$SERVER_INSTALL/"}
    case ${in_install#*/} in
      node/bin/node | bin/ouijit-holder | bin/ouijit | bin/nono) say "$pid ${in_install#*/}" ;;
    esac
  done
}

# What of it a user would miss: the server, with its chats, and a holder for each terminal.
server_sessions() { server_programs | grep -e ' node/bin/node$' -e ' bin/ouijit-holder$' || true; }

is_app() { [ -x "$1/$SLUG" ] && [ -f "$1/resources/app/package.json" ]; }

is_in_root() { case $1/ in "$ROOT"/* | "$REAL_ROOT"/*) return 0 ;; *) return 1 ;; esac; }

# The folder of each app that is open from elsewhere, deleted since or not.
other_windows() {
  programs "*/$SLUG" | while read -r pid program; do
    dir=${program%/*}
    # The server's own CLI has the same name.
    case $dir in "$SERVER_INSTALL"/*) continue ;; esac
    if ! is_in_root "$dir" && is_main "$pid" && { is_app "$dir" || [ ! -e "$program" ]; }; then say "$dir"; fi
  done
}

# The folder of each copy of the app on this computer that this script did not install.
other_copies() {
  {
    for dir in "$HOME/.local/share" "$HOME" "$HOME/Downloads" "$HOME/Applications" "$HOME/.local/opt" "$SYSROOT/opt"; do
      say "$dir/$SLUG"
      say "$dir/$ASSET_PREFIX-linux-x64"
    done
    on_path=$(command -v "$SLUG" 2>/dev/null) && dirname "$(readlink -f "$on_path")"
    ! command -v pacman >/dev/null 2>&1 ||
      pacman -Qlq "$SLUG-bin" 2>/dev/null | sed -n 's|/resources/app/package\.json$||p'
    # Those the background server has been used by.
    ! [ -f "$SERVER_OWNERS" ] || sed 's|/resources$||' "$SERVER_OWNERS"
    server_programs | while read -r pid _; do
      tr '\0' '\n' 2>/dev/null <"$SYSROOT/proc/$pid/cmdline" | sed -n 's|^--app-resources=\(.*\)/resources$|\1|p'
    done
  } | sort -u | while read -r dir; do
    case $dir in /*) if ! is_in_root "$dir" && is_app "$dir"; then say "$dir"; fi ;; esac
  done
  other_windows
}

# The command that removes the AUR package, if it is installed.
package_removal() {
  if command -v pacman >/dev/null 2>&1 && pacman -Q "$SLUG-bin" >/dev/null 2>&1; then
    say "sudo pacman -R $SLUG-bin"
  fi
}

# What else would lose the background server with this install.
copies_elsewhere() {
  {
    other_copies
    [ -z "$(package_removal)" ] || say "the AUR package, $SLUG-bin"
  } | sort -u
}

check_other_installs() {
  REMOVAL=$(package_removal)
  # Someone who already installed beside another copy has answered this.
  [ -z "$(installed_version)" ] || return 0
  others=$(other_copies | sort -u)
  # The package's own.
  [ -z "$REMOVAL" ] || others=$(say "$others" | grep -v -e '^/opt/' -e '^/usr/') || true
  [ -n "$REMOVAL$others" ] || return 0
  if [ -n "$REMOVAL" ]; then
    say "$PRODUCT_NAME is installed from the AUR package, which is no longer maintained."
    say "This installs the version that updates itself. It opens the same projects, settings and data, and you can then remove the package."
  fi
  if [ -n "$others" ]; then
    say "$PRODUCT_NAME is already on this computer:"
    say "$others" | sed 's/^/  - a copy at /'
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

# Whether install.json.new is, byte for byte, a first record for this folder, from a run that was cut off before it was
# put in place. With one for each number of folders above it that could have been made.
is_first_record() {
  ! is_other file "$RECORD.new" || return 1
  check_tools cmp
  folders='' dir=$REAL_ROOT
  until record_with folders "$folders" | cmp -s - "$RECORD.new"; do
    [ "$dir" != / ] || return 1
    folders="$folders$NEWLINE$dir"
    dir=$(dirname "$dir")
  done
}

check_root_folder() {
  if is_ours; then return 0; fi
  if is_free "$ROOT"; then return 0; fi
  if inside=$(ls -A "$REAL_ROOT/" 2>/dev/null) && [ -d "$REAL_ROOT" ]; then
    case $inside in
      '') return 0 ;;
      install.json.new)
        is_first_record || die_over_leftover
        return 0
        ;;
    esac
  fi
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

# A profile's file can be there with the profile unloaded or disabled.
is_loaded() { aa-exec -p "$PROFILE_NAME" -- true >/dev/null 2>&1; }

say_shared_profile() {
  grep -qsF "/.local/share/$SLUG/versions/" "$SHARED_PROFILE" || return 0
  say "There is also an AppArmor profile from an earlier version of this script, /etc/apparmor.d/$SLUG. It covers every user of this computer, and $PRODUCT_NAME no longer needs it. Once nobody here runs an $PRODUCT_NAME installed with that version, an administrator can remove it:"
  say "  sudo apparmor_parser -R /etc/apparmor.d/$SLUG; sudo rm /etc/apparmor.d/$SLUG"
}

check_sandbox() {
  for setting in kernel.unprivileged_userns_clone user.max_user_namespaces; do
    [ "$(kernel_setting "$(say "$setting" | tr . /)")" = 0 ] || continue
    die "user namespaces are turned off on this system, and $PRODUCT_NAME needs them to keep the web pages it opens in a sandbox. Turn them on, by setting $setting above 0, then run this again."
  done
  [ "$(kernel_setting kernel/apparmor_restrict_unprivileged_userns)" = 1 ] || return 0
  replaces=''
  if [ "$(cat "$PROFILE" 2>/dev/null)" = "$(profile)" ]; then
    ! is_loaded || return 0
    replaces="Its file is there, but it does not seem to be loaded. This loads it again."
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

# start_check <folder in versions/>, saying why on stderr if it fails
start_check() {
  executable="$VERSIONS/$1/$SLUG"
  rm -rf "$STAGING/check"
  mkdir "$STAGING/check"
  if answer=$(TMPDIR="$STAGING/check" timeout --foreground -k 5 30 "$executable" --ozone-platform=headless --check-install \
    2>"$STAGING/check.log" 9>&-) && [ "$(say "$answer" | tail -n 1)" = "${1%+*}" ]; then
    return 0
  fi
  libraries=$(ldd "$executable" 2>/dev/null | sed -n 's/^[[:space:]]*\([^ ]*\) => not found.*/\1/p' | sort -u)
  if [ -n "$libraries" ]; then
    say "$PRODUCT_NAME ${1%+*} can't start: this system is missing these libraries. Install them with your package manager:" >&2
    say "$libraries" | sed 's/^/  /' >&2
  else
    say "$PRODUCT_NAME ${1%+*} can't start here:" >&2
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

# A name in versions/ that nothing has yet.
free_folder() {
  name=$1 n=2
  while ! is_free "$VERSIONS/$name"; do
    name="$1+$n"
    n=$((n + 1))
  done
  say "$name"
}

# Puts VERSION in versions/, as FOLDER, once it is known to start from there, which is all the AppArmor profile covers.
add_version() {
  broken=''
  FOLDER=$(folder_of "$VERSION")
  if [ -n "$FOLDER" ]; then
    step "Checking that $PRODUCT_NAME $VERSION starts"
    if start_check "$FOLDER"; then
      is_recorded versions "$FOLDER" || return 0
      : >"$VERSIONS/$FOLDER/.checked"
      return 0
    fi
    check_space
    say "Downloading it again."
    broken=$FOLDER
  fi
  download
  unpack
  FOLDER=$(free_folder "$VERSION")
  remember versions "$FOLDER"
  mv -T "$STAGING/app" "$VERSIONS/$FOLDER"
  step "Checking that it starts"
  if ! start_check "$FOLDER"; then
    if [ -n "$had" ]; then die "$PRODUCT_NAME $had is still installed."; fi
    die "$PRODUCT_NAME was not installed."
  fi
  : >"$VERSIONS/$FOLDER/.checked"
}

# The lock a window holds while it picks the version to run, in src/updates/window.ts. No other can open under it.
hold_windows() {
  exec 8>>"$REAL_ROOT/.starting"
  flock -w 30 8 || die "$PRODUCT_NAME is starting or quitting. Run this again once it has."
}

# Points `current` at FOLDER, unless a window has switched to a newer version by now.
switch_version() {
  if [ "$(readlink "$CURRENT" 2>/dev/null)" != "versions/$FOLDER" ]; then
    hold_windows
    in_current=$(current_folder)
    if [ -n "$in_current" ] && is_checked "$in_current" && is_newer "$in_current" "$FOLDER"; then
      VERSION=${in_current%+*}
    else
      rm -f "$CURRENT.new"
      ln -s "versions/$FOLDER" "$CURRENT.new"
      mv -fT "$CURRENT.new" "$CURRENT"
    fi
    exec 8>&-
  fi
  if [ -n "$broken" ] && is_recorded versions "$broken"; then
    rm -f "$VERSIONS/$broken/.checked"
    clear_leftovers
  fi
}

# Deletes what an install or update that was cut off left, going by the record.
clear_leftovers() {
  in_current=$(current_folder)
  recorded staging | while read -r marker name; do
    [ "$REAL_ROOT/$name" != "$STAGING" ] || continue
    delete_staging "$marker" "$name"
    forget staging "$marker  $name"
  done
  recorded temporary | while read -r file; do
    if is_own_temporary "$file"; then rm -f "$file"
    elif ! is_free "$file"; then say "Left $file as it is: it may not be this script's."; fi
    forget temporary "$file"
  done
  recorded versions | while read -r name; do
    if [ "$name" = "$in_current" ] || is_checked "$name" || is_in_use "$name"; then continue; fi
    delete_version "$name"
    forget versions "$name"
  done
}

make_staging() {
  STAGING=$(mktemp -u "$REAL_ROOT/.staging-XXXXXX")
  marker=$(head -c 32 /dev/urandom | sha256sum | cut -c1-32)
  remember staging "$marker  ${STAGING##*/}"
  mkdir "$STAGING"
  say "$marker" >"$STAGING/.marker"
}

# Makes a folder, and those above it, that uninstalling deletes again once they are empty.
make_folder() {
  [ ! -d "$1" ] || return 0
  make_folder "$(dirname "$1")" && remember folders "$1" && mkdir "$1"
}

# ── Menu entry, icon and command ──────────────────────────────────────

# Not even a symlink to nothing.
is_free() { [ ! -e "$1" ] && [ ! -L "$1" ]; }

fingerprint() {
  if [ -L "$1" ]; then say "a link to $(readlink "$1")" | sha256sum; else sha256sum <"$1"; fi | cut -d' ' -f1
}

# Whether a file is still what this script put there, and not something the user has put in its place or changed.
is_own() { { [ -L "$1" ] || [ -f "$1" ]; } && is_recorded files "$(fingerprint "$1")  $1"; }

# Whether a recorded temporary file is still what this script makes: beside a file of its own, and with nothing in it that
# is not from here. One whose writing was cut short is not told from another's.
is_own_temporary() {
  beside=${1%".$SLUG-"*}
  if [ ! -L "$1" ] && [ ! -f "$1" ]; then return 1; fi
  print=$(fingerprint "$1")
  if is_recorded files "$print  $beside"; then return 0; fi
  [ ! -L "$1" ] || return 1
  recorded startupFiles | while read -r file; do
    [ "$(readlink -f "$file")" != "$beside" ] || say "$file"
  done | grep -q . || recorded_files | grep -qxF -- "$beside" || return 1
  [ -s "$1" ] || return 0
  [ -f "$beside" ] && { [ "$print" = "$(fingerprint "$beside")" ] || [ "$print" = "$(without_line "$beside" | sha256sum | cut -d' ' -f1)" ]; }
}

recorded_files() { recorded files | cut -c67- | sort -u; }

# new_beside <file>: records and makes an empty file in the same folder, as NEW.
new_beside() {
  NEW=$(mktemp -u "$1.$SLUG-XXXXXX") && remember temporary "$NEW" && (set -C && : >"$NEW")
}

# With no help from set -e, which is off in what a caller tests.
replace() {
  # Before NEW, which is known by it. Until the file is replaced, the one that is there is this script's too.
  make_folder "$(dirname "$2")" && remember files "$print  $2" && new_beside "$2" || return 1
  if [ -L "$1" ]; then ln -sf "$(readlink "$1")" "$NEW"; else cat "$1" >"$NEW"; fi && mv -fT "$NEW" "$2"
}

# put <file in STAGING> <where it goes>: fails if something else is there.
put() {
  if ! is_free "$2" && ! is_own "$2"; then return 1; fi
  print=$(fingerprint "$1")
  if ! is_free "$2" && [ "$(fingerprint "$2")" = "$print" ]; then return 0; fi
  replace "$1" "$2" || die "$2 could not be written."
  forget temporary "$NEW"
  set_list files "$(recorded files | while read -r entry; do
    if [ "${entry#*  }" != "$2" ] || [ "$entry" = "$print  $2" ]; then say "$entry"; fi
  done)"
}

add_to_desktop() {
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
  put "$STAGING/entry" "$MENU_ENTRY" || say "Left $MENU_ENTRY as it is: it is not what this script put there."
  if put "$CURRENT/resources/app/icon.png" "$ICON"; then
    # GTK reads a theme's cache unless the theme's folder is newer.
    touch "$ICON_THEME"
  else
    say "Left $ICON as it is: it is not what this script put there."
  fi
  ln -s "$COMMAND_TARGET" "$STAGING/command"
  put "$STAGING/command" "$COMMAND" ||
    say "Left $COMMAND as it is, since it is not this install's. $PRODUCT_NAME is in your applications menu."
}

# shellcheck disable=SC2016
SH_LINE='export PATH="$HOME/.local/bin:$PATH" # added by the '"$PRODUCT_NAME"' installer'
# shellcheck disable=SC2016
FISH_LINE='fish_add_path --global "$HOME/.local/bin" # added by the '"$PRODUCT_NAME"' installer'

offer_path() {
  is_own "$COMMAND" || return 0
  case ":$PATH:" in *":$COMMAND_DIR:"* | *":$COMMAND_DIR/:"*) return 0 ;; esac
  line=$SH_LINE startup_file=''
  case $(basename "${SHELL:-sh}") in
    bash) startup_file="$HOME/.bashrc" ;;
    zsh) startup_file="${ZDOTDIR:-$HOME}/.zshrc" ;;
    fish) startup_file=$FISH_FILE line=$FISH_LINE ;;
  esac
  (check_path "$startup_file") 2>/dev/null || startup_file=''
  if [ -n "$startup_file" ] && grep -qsxF -- "$line" "$startup_file"; then
    say "The $SLUG command works in new terminals."
    return 0
  fi
  if [ -n "$startup_file" ] && has_terminal && ask "$COMMAND_DIR is not on your PATH. Add it in $startup_file?" y; then
    remember startupFiles "$startup_file"
    if is_free "$startup_file"; then
      say "$line" >"$STAGING/startup"
      put "$STAGING/startup" "$startup_file"
    else
      [ ! -s "$startup_file" ] || [ -z "$(tail -c 1 "$startup_file")" ] || say "" >>"$startup_file"
      say "$line" >>"$startup_file"
    fi
    say "The $SLUG command works in new terminals."
    return 0
  fi
  say "To use the $SLUG command, add this to your shell's startup file:"
  say "  ${line% # added by*}"
}

without_line() { grep -vxF -e "$SH_LINE" -e "$FISH_LINE" "$1"; }

# Takes offer_path's line out again. The file is replaced in one step, once the rest of it is written beside it.
take_line_out() {
  if [ ! -f "$1" ] || ! grep -qxF -e "$SH_LINE" -e "$FISH_LINE" "$1"; then return 0; fi
  # Through a symlink into a dotfiles folder, say, which stays.
  target=$(readlink -f "$1") && (check_path "$target") 2>/dev/null || return 1
  new_beside "$target" && cp -p "$target" "$NEW" || return 1
  # 1 is a file with no other line in it, and more is a failure that may have cut the copy short.
  if without_line "$target" >"$NEW" || [ $? -eq 1 ]; then mv -f "$NEW" "$target"
  else
    rm -f "$NEW"
    return 1
  fi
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

# The recorded folders that hold, or would, something this script puts there, those inside others first.
own_folders() {
  inside=$(
    printf '%s\n' "$ROOT/versions/" "$VERSIONS/" "$MENU_ENTRY" "$ICON" "$COMMAND" "$FISH_FILE"
    recorded_files
    recorded startupFiles
  )
  recorded folders | while read -r dir; do
    [ -d "$dir" ] && [ ! -L "$dir" ] || continue
    case $NEWLINE$inside in *"$NEWLINE$dir/"*) (cd "$dir" && pwd -P) ;; esac
  done | sort -ru
}

# Deletes the install, going by the record, which goes last but for the folders.
remove_everything() {
  recorded_files | while read -r file; do
    if is_free "$file"; then continue; fi
    if is_own "$file"; then rm -f "$file"
    # Its line is taken out below.
    elif ! is_recorded startupFiles "$file"; then say "Left $file as it is: it is not what this script put there."; fi
  done
  recorded startupFiles | while read -r file; do
    take_line_out "$file" ||
      say "Left $file as it is: it could not be changed. Remove the line that ends in '# added by the $PRODUCT_NAME installer' yourself."
  done
  STAGING=''
  clear_leftovers
  target=$(readlink "$CURRENT" 2>/dev/null) || target=''
  recorded versions | while read -r name; do
    delete_version "$name"
    [ "$target" != "versions/$name" ] || rm -f "$CURRENT"
  done
  still_ours || die "${RECORD_PROBLEM:-$RECORD is gone.}"
  folders=$(own_folders)
  rm -f "$CURRENT.new" "$REAL_ROOT/.starting" "$REAL_ROOT/.open" "$REAL_ROOT/.lock" "$RECORD"
  LOCKED=''
  say "$folders" | while read -r dir; do
    [ -z "$dir" ] || rmdir "$dir" 2>/dev/null || true
  done
}

clean_up() {
  [ -n "$LOCKED" ] && still_ours || return 0
  STAGING=''
  # A first install that did not get as far as a version.
  if [ -n "$FRESH" ] && [ ! -L "$CURRENT" ]; then remove_everything; else clear_leftovers; fi
}

# Makes the record if there is none yet, takes the lock, and clears what an install that was cut off left.
claim_root() {
  if ! is_ours; then
    folders='' dir=$REAL_ROOT
    while [ ! -d "$dir" ]; do
      folders="$folders$NEWLINE$dir"
      dir=$(dirname "$dir")
    done
    mkdir -p "$REAL_ROOT"
    # On the folder itself, as a file to lock can't be made in it before it is known to be this script's.
    exec 7<"$REAL_ROOT"
    flock -n 7 || die "another install of $PRODUCT_NAME is running. Try again once it is done."
    # Again, since questions have been asked meanwhile.
    check_root_folder
    if ! is_ours; then
      # check_root_folder has looked at it.
      if is_free "$RECORD.new"; then write_record folders "$folders"; else mv -T "$RECORD.new" "$RECORD"; fi ||
        die "$ROOT could not be used."
      FRESH=1
    fi
    exec 7<&-
  fi
  [ -n "$LOCKED" ] || lock
  check_leftover
  clear_leftovers
}

install() {
  check_system
  check_tools awk cat cp curl cut df find flock grep head ldd ls mktemp mv readlink sed setsid sha256sum sort tail tar timeout tr xz
  set_paths
  check_data_folder
  check_root_folder
  read_release
  # Before the free space is counted, which an install that was cut off may have used up.
  ! is_ours || claim_root
  had=$(installed_version)
  [ -n "$(folder_of "$VERSION")" ] || { [ -n "$had" ] && is_newer "$had" "$VERSION"; } || check_space
  check_other_installs
  check_sandbox

  claim_root
  make_folder "$VERSIONS"
  make_staging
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
  say_shared_profile
  offer_path
  if is_open; then
    [ "$had" = "$VERSION" ] || say "$PRODUCT_NAME is open. Quit all its windows and open it again to use $VERSION."
    say_removal
  elif [ -n "$(other_windows)" ]; then
    say "Another copy of $PRODUCT_NAME is open. Quit it, then start this one from your applications menu."
    say_removal
  else
    say_removal
    offer_start
  fi
}

refuse_while_open() { ! is_open || die "$PRODUCT_NAME $1. Quit it first, then run this again. Nothing was removed."; }

# For the server to go on after this install, whose app may be the only one it knows of.
hand_over_server() {
  other_copies | sort -u | while read -r dir; do
    grep -qsxF -- "$dir/resources" "$SERVER_OWNERS" || say "$dir/resources" >>"$SERVER_OWNERS"
  done
}

uninstall() {
  check_system
  check_tools cat cp cut find flock grep head ls mktemp mv readlink sed sha256sum sort tr timeout
  set_paths
  is_ours || die "there is no $PRODUCT_NAME installed by this script in $ROOT."
  refuse_while_open "is open"
  has_terminal || die "there is no terminal to confirm in. Nothing was removed."
  lock
  check_leftover
  copies=$(copies_elsewhere)
  sessions=$(server_sessions)

  say "This removes $PRODUCT_NAME, its menu entry and its command. Your projects and $PRODUCT_NAME's data are kept."
  if [ -d "$SERVER_INSTALL" ] && [ -n "$copies" ]; then
    say "The background server stays, with its terminals and chats, since another copy of $PRODUCT_NAME is on this computer:"
    say "$copies" | sed 's/^/  - /'
  elif [ -n "$sessions" ]; then
    terminals=$(say "$sessions" | grep -c 'holder$') || true
    case $terminals in
      0) say "Its background server is still running. Any chat still working will end." ;;
      1) say "1 terminal is still running in the background. It will end, and so will any chat still working." ;;
      *) say "$terminals terminals are still running in the background. They will end, and so will any chat still working." ;;
    esac
  fi
  ask "Uninstall $PRODUCT_NAME?" n || die "nothing was removed."
  hold_windows
  refuse_while_open "was opened meanwhile"

  # Nothing is ended that the question did not say would be.
  copies_now=$(copies_elsewhere)
  if [ -n "$copies$copies_now" ]; then
    if [ -d "$SERVER_INSTALL" ]; then
      [ -n "$copies" ] || say "The background server stays: another copy of $PRODUCT_NAME is on this computer now, at $copies_now."
      hand_over_server
    fi
  elif server_sessions | grep -qvxF -e "$sessions"; then
    die "a terminal or chat was started meanwhile, and uninstalling would end it. Nothing was removed. Run this again."
  else
    make_staging
    # Asks the server itself, which knows whether another copy has come to use it. An app that can't start can't ask.
    if ! TMPDIR="$STAGING" timeout --foreground -k 5 60 "$COMMAND_TARGET" --ozone-platform=headless --remove-background-item \
      >/dev/null 2>&1 8>&- 9>&- && [ -d "$SERVER_INSTALL" ]; then
      hand_over_server
      LEFT_SERVER=1
    fi
  fi

  remove_everything
  [ -z "$(ls -A "$ROOT" 2>/dev/null)" ] || say "Left $ROOT, which has files this script did not put there."

  say "${BOLD}Uninstalled $PRODUCT_NAME.$RESET"
  if [ -n "$LEFT_SERVER" ] && server_programs | grep -q ' node/bin/node$'; then
    say "Its background server was left running, with its terminals and chats, since it could not be made sure that nothing else uses it. It ends by itself ten minutes after the last copy of $PRODUCT_NAME is gone."
  elif [ -n "$LEFT_SERVER" ] && [ -n "$(server_programs)" ]; then
    say "Terminals are still running from $SERVER_INSTALL. They were left, since the background server they belong to is not running and could not be asked whether they are in use."
  elif [ -n "$LEFT_SERVER" ]; then
    say "Left the background server's own files in $SERVER_INSTALL, since it is not running and could not say that nothing else uses them. If you have no other copy of $PRODUCT_NAME, you can delete that folder."
  fi
  say "Its data is still in $USER_DATA, and the worktrees of your tasks in $HOME/$PRODUCT_NAME."
  if [ -f "$PROFILE" ]; then
    say "To remove its AppArmor profile too:"
    say "  sudo apparmor_parser -R /etc/apparmor.d/$PROFILE_NAME; sudo rm /etc/apparmor.d/$PROFILE_NAME"
  fi
  say_shared_profile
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
