#!/bin/sh
# Settings › Machines against real sshd containers unlike the machines it was
# built on: another user under /srv/users, sudo that wants a password, no
# Docker, systemd's user manager without a passwordless sudo to linger with, x86_64 under emulation beside the host's own architecture, zsh, fish
# and dash as login shells with chatty dotfiles, a host only reached through a
# jump host on another port, one without procps, and two whose glibc is older
# than Ouijit runs on. The app side is ouid from this checkout, in a container of its own,
# using the system ssh; src/__tests__/integration/ouid/machineContainers.test.ts
# is what it runs.
#
# Run on Linux with docker or nerdctl, binfmt for the other architecture
# (tonistiigi/binfmt), network access, and this checkout's node_modules
# installed for the host:
#
#   scripts/smoke-machines-containers.sh [--keep]
#
# --keep leaves the machines running and prints how to run the flow again
# against them, and how to remove them.
#
# CTR names the container CLI (default: docker, else `sudo -n nerdctl`).
# Every container and network it makes is named ouijit-beta-machines-* and
# removed at the end.

set -eu

repo=$(cd "$(dirname "$0")/.." && pwd)
keep=
[ "${1:-}" != --keep ] || keep=1
if [ -z "${CTR:-}" ]; then
  if command -v docker >/dev/null 2>&1; then CTR=docker; else CTR="sudo -n nerdctl"; fi
fi
p=ouijit-beta-machines
work=$(mktemp -d "${TMPDIR:-/tmp}/$p-XXXXXX")
case "$(uname -m)" in
  aarch64 | arm64) native=arm64 other=amd64 native_arch=arm64 other_arch=x64 cross=x86_64-linux-gnu-gcc cross_pkgs='gcc-x86-64-linux-gnu libc6-dev-amd64-cross' ;;
  *) native=amd64 other=arm64 native_arch=x64 other_arch=arm64 cross=aarch64-linux-gnu-gcc cross_pkgs='gcc-aarch64-linux-gnu libc6-dev-arm64-cross' ;;
esac
SETUP_ONLY=
targets="zsh fish dash focal bionic jump hidden systemd"

ctr() { $CTR "$@"; }
# Ubuntu's AppArmor profile for containers refuses signals between their own processes, which ouid and its holders send.
unconfined="--security-opt apparmor=unconfined"

cleanup() {
  status=$?
  if [ -n "$keep" ]; then
    echo "Kept. Again: $CTR run --rm --name $p-app --network $p-net $unconfined -v $repo:/repo -v $work/home:/work/home -v $work/app.sh:/work/app.sh:ro -v $work/run.sh:/work/run.sh:ro -e MACHINE_CONTAINERS=$p node:22-bookworm sh /work/app.sh"
    echo "Remove: $CTR rm -f $(for name in $targets; do printf '%s ' "$p-$name"; done); $CTR network rm $p-net $p-inner; $CTR rmi $p-hidden; rm -rf $work"
    exit $status
  fi
  for name in app $targets; do ctr rm -f "$p-$name" >/dev/null 2>&1 || true; done
  ctr network rm "$p-net" "$p-inner" >/dev/null 2>&1 || true
  ctr rmi -f "$p-hidden" >/dev/null 2>&1 || true
  rm -rf "$work"
  exit $status
}
trap cleanup EXIT INT TERM

mkdir -p "$work/keys" "$work/home/.ssh"
ssh-keygen -q -t ed25519 -N '' -f "$work/keys/id" -C "$p"
cp "$work/keys/id.pub" "$work/keys/authorized_keys"
cp "$work/keys/id" "$work/home/.ssh/id_ed25519"

# A machine as a stranger's might be: the account's own shell and home, no
# sudo it can use without a password, no Docker, and dotfiles that print as
# the shell starts.
cat > "$work/target.sh" <<'EOF'
set -e
export DEBIAN_FRONTEND=noninteractive
[ -x /usr/sbin/sshd ] || { apt-get update -qq && apt-get install -y -qq --no-install-recommends openssh-server git ca-certificates $PKGS >/dev/null; }
[ -z "${SETUP_ONLY:-}" ] || exit 0
mkdir -p /run/sshd "$(dirname "$HOMEDIR")"
id "$TARGET_USER" >/dev/null 2>&1 || useradd -m -d "$HOMEDIR" -s "$LOGIN_SHELL" "$TARGET_USER"
usermod -p '*' "$TARGET_USER"
if command -v sudo >/dev/null; then usermod -aG sudo "$TARGET_USER"; fi
mkdir -p "$HOMEDIR/.config/fish" "$HOMEDIR/.ssh"
echo 'echo "zshenv says hello"' > "$HOMEDIR/.zshenv"
printf 'echo "fish says hello"\nprintf "\\033]0;fish\\007"\n' > "$HOMEDIR/.config/fish/config.fish"
echo 'echo "bashrc says hello"' >> "$HOMEDIR/.bashrc"
cp /keys/authorized_keys "$HOMEDIR/.ssh/authorized_keys"
chmod 700 "$HOMEDIR/.ssh"
chown -R "$TARGET_USER" "$HOMEDIR"
exec /usr/sbin/sshd -D -e -p "${PORT:-22}"
EOF

ctr network create "$p-net" >/dev/null
ctr network create --internal "$p-inner" >/dev/null

target() { # name platform image shell user home port packages networks…
  name=$1 platform=$2 image=$3 shell=$4 user=$5 home=$6 port=$7 pkgs=$8
  shift 8
  nets=
  for net in "$@"; do nets="$nets --network $net"; done
  # shellcheck disable=SC2086
  ctr run -d --name "$p-$name" --hostname "$name" --platform "linux/$platform" $nets ${SETUP_ONLY:+-e SETUP_ONLY=1} $unconfined \
    -e "LOGIN_SHELL=$shell" -e "TARGET_USER=$user" -e "HOMEDIR=$home" -e "PORT=$port" -e "PKGS=$pkgs" \
    -v "$work/keys/authorized_keys:/keys/authorized_keys:ro" -v "$work/target.sh:/target.sh:ro" \
    "$image" sh /target.sh >/dev/null
}

echo "Pulling images…"
for image in debian:bookworm ubuntu:24.04 ubuntu:22.04 ubuntu:18.04 node:22-bookworm; do
  ctr pull -q --platform "linux/$native" "$image" >/dev/null 2>&1
done
for image in debian:bookworm ubuntu:20.04; do ctr pull -q --platform "linux/$other" "$image" >/dev/null 2>&1; done

echo "Starting machines…"
# The host behind the jump host has no way out, so it is set up first and kept as an image.
SETUP_ONLY=1
target hidden "$native" debian:bookworm /bin/bash bob /home/bob 2222 "procps" "$p-net"
SETUP_ONLY=
ctr wait "$p-hidden" >/dev/null
ctr commit "$p-hidden" "$p-hidden" >/dev/null
ctr rm -f "$p-hidden" >/dev/null
target hidden "$native" "$p-hidden" /bin/bash bob /home/bob 2222 "procps" "$p-inner"
target zsh "$native" debian:bookworm /usr/bin/zsh alice /srv/users/alice 22 "zsh sudo procps" "$p-net"
target fish "$other" debian:bookworm /usr/bin/fish fred /home/fred 22 "fish" "$p-net"
target dash "$native" ubuntu:22.04 /bin/sh dana /home/dana 2222 "procps" "$p-net"
target focal "$other" ubuntu:20.04 /bin/bash fay /home/fay 22 "procps" "$p-net"
target bionic "$native" ubuntu:18.04 /bin/bash bea /home/bea 22 "procps" "$p-net"
target jump "$native" debian:bookworm /bin/bash bob /home/bob 22 "procps" "$p-net" "$p-inner"

# A machine booted with systemd, whose user signs in over SSH with a user manager of their own.
cat > "$work/systemd.sh" <<'EOF'
set -e
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq && apt-get install -y -qq --no-install-recommends systemd systemd-sysv dbus dbus-user-session \
  libpam-systemd polkitd openssh-server git ca-certificates procps sudo >/dev/null
useradd -m -s /bin/bash sam && usermod -p '*' sam && usermod -aG sudo sam
install -d -m 700 -o sam /home/sam/.ssh && install -m 600 -o sam /keys/authorized_keys /home/sam/.ssh/authorized_keys
exec /sbin/init
EOF
ctr run -d --name "$p-systemd" --hostname systemd --network "$p-net" --privileged $unconfined \
  -v "$work/keys/authorized_keys:/keys/authorized_keys:ro" -v "$work/systemd.sh:/systemd.sh:ro" \
  ubuntu:24.04 sh /systemd.sh >/dev/null

cat > "$work/home/.ssh/config" <<EOF
Host zsh-box
  HostName $p-zsh
  User alice
Host fish-box
  HostName $p-fish
  User fred
Host focal-box
  HostName $p-focal
  User fay
Host bionic-box
  HostName $p-bionic
  User bea
Host hidden-box
  HostName $p-hidden
  Port 2222
  User bob
  ProxyJump bob@$p-jump
Host systemd-box
  HostName $p-systemd
  User sam
Host zsh-rekeyed
  HostName $p-zsh
  User alice
  HostKeyAlias zsh-rekeyed
EOF

# The app's side: the system ssh, a static holder for each Linux architecture
# as the release workflow builds, and the account that owns the checkout.
cat > "$work/app.sh" <<EOF
set -e
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq && apt-get install -y -qq --no-install-recommends openssh-client procps $cross_pkgs >/dev/null
useradd -o -u $(id -u) -g $(id -g) -M -d /work/home app 2>/dev/null || true
cd /repo
mkdir -p resources/bin/remote/linux-$native_arch resources/bin/remote/linux-$other_arch
gcc -O2 -static -o resources/bin/remote/linux-$native_arch/ouijit-holder src/ouid/holder.c -lutil 2>/dev/null
$cross -O2 -static -o resources/bin/remote/linux-$other_arch/ouijit-holder src/ouid/holder.c -lutil 2>/dev/null
chown -R $(id -u):$(id -g) resources/bin/remote
exec setpriv --reuid=$(id -u) --regid=$(id -g) --clear-groups env HOME=/work/home sh /work/run.sh
EOF
cat > "$work/run.sh" <<EOF
set -e
chmod 700 ~/.ssh; chmod 600 ~/.ssh/id_ed25519 ~/.ssh/config
# Each machine is up once it answers with its host key, which is trusted as a login in Terminal would.
# Written once ssh is done: it may replace known_hosts with a copy holding keys it learned.
known() {
  tries=0
  until key=\$("\$@" 2>/dev/null | grep " ssh-ed25519 "); do
    tries=\$((tries + 1)); [ \$tries -lt 150 ] || { echo "never answered: \$*" >&2; exit 1; }
    sleep 2
  done
  echo "\$key" >> ~/.ssh/known_hosts
}
for host in $p-zsh $p-fish $p-focal $p-bionic $p-jump $p-systemd; do known ssh-keyscan -t ed25519 "\$host"; done
known ssh-keyscan -t ed25519 -p 2222 $p-dash
known ssh -o BatchMode=yes bob@$p-jump ssh-keyscan -t ed25519 -p 2222 $p-hidden
# A key that is not zsh-box's, kept for it as though its key had changed.
ssh-keyscan -t ed25519 $p-fish | sed 's/^[^ ]*/zsh-rekeyed/' >> ~/.ssh/known_hosts
npx vitest run --project integration src/__tests__/integration/ouid/machineContainers.test.ts
EOF

echo "Running the add-machine flow…"
ctr run --rm --name "$p-app" --network "$p-net" $unconfined \
  -v "$repo:/repo" -v "$work/home:/work/home" -v "$work/app.sh:/work/app.sh:ro" -v "$work/run.sh:/work/run.sh:ro" \
  -e MACHINE_CONTAINERS="$p" node:22-bookworm sh /work/app.sh
