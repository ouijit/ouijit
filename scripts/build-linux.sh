#!/bin/bash
#
# Build Ouijit for Linux x64 from macOS
#
# This script cross-compiles native modules (node-pty) and downloads the
# Linux nono binary into a staging directory, then packages the app. The forge
# afterCopy hook picks up staged binaries via OUIJIT_CROSS_STAGING so
# everything is bundled correctly in one pass.
#
# Flow:
#   1. Stage: cross-compile node-pty, download Linux nono
#   2. Package: electron-forge packages with staged binaries
#   3. Archive: zip the output
#
# Lima is the build toolchain here — a Linux VM to cross-compile in — not a
# shipped dependency.
#
# Prerequisites:
#   - Lima (brew install lima)
#   - Node.js 22.22+
#
# Usage:
#   npm run make:linux
#   # or
#   ./scripts/build-linux.sh
#

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
LIMA_VM="ouijit-linux-builder"
NONO_VERSION="0.82.0"
STAGING="${PROJECT_DIR}/out/linux-staging"

echo "==> Building Ouijit for Linux x64"

# Check prerequisites
if ! command -v limactl &> /dev/null; then
    echo "Error: Lima is not installed. Install with: brew install lima"
    exit 1
fi

# Clean staging directory
rm -rf "$STAGING"
mkdir -p "$STAGING"/{node_modules,bin}

# ─── Step 1: Stage Linux-specific binaries ───────────────────────────

# 1a. Download Linux nono
echo "==> Downloading Linux nono v${NONO_VERSION}..."
NONO_URL="https://github.com/nolabs-ai/nono/releases/download/v${NONO_VERSION}/nono-v${NONO_VERSION}-x86_64-unknown-linux-gnu.tar.gz"
NONO_TMP="$(mktemp -d)"
trap 'rm -rf "$NONO_TMP"' EXIT
curl -fSL "$NONO_URL" | tar xz -C "$NONO_TMP"
cp "$NONO_TMP/nono" "$STAGING/bin/nono"
chmod 755 "$STAGING/bin/nono"
rm -rf "$NONO_TMP"
trap - EXIT
echo "    Staged nono"

# 1b. Stage the vendored nono agent packs (platform-independent JSON the
# union profile inherits). download-nono.sh vendors them on the build host via
# postinstall; copy that tree so the packaged app ships it and first launch
# needs no network. cp -R preserves the hook scripts' exec bits.
if [ -d "$PROJECT_DIR/resources/share/nono" ]; then
    mkdir -p "$STAGING/share/nono"
    cp -R "$PROJECT_DIR/resources/share/nono/." "$STAGING/share/nono/"
    echo "    Staged nono agent packs"
else
    echo "    No vendored nono packs to stage (first launch will pull them)"
fi

# 1c. Ensure the Lima builder VM is running
if ! limactl list -q | grep -q "^${LIMA_VM}$"; then
    echo "==> Creating Lima VM '${LIMA_VM}'..."
    limactl create --name="${LIMA_VM}" --cpus=4 --memory=8 template:default
fi
if ! limactl list --json | grep -q "\"name\":\"${LIMA_VM}\".*\"status\":\"Running\""; then
    echo "==> Starting Lima VM..."
    limactl start "${LIMA_VM}"
fi

echo "==> Installing build dependencies in Lima VM..."
limactl shell "${LIMA_VM}" -- bash -c "
    if ! command -v node &> /dev/null; then
        curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
        sudo apt-get install -y nodejs build-essential
    fi
    if [ ! -e /proc/sys/fs/binfmt_misc/qemu-x86_64 ]; then
        sudo apt-get update
        sudo apt-get install -y qemu-user-binfmt
    fi
    sudo systemctl start containerd
"

# 1d. Cross-compile node-pty for Linux x64 in an emulated container. Rootful:
# a rootless container gets its own, empty binfmt_misc on current kernels, so
# it cannot see the VM's x86_64 emulator.
echo "==> Cross-compiling node-pty for Linux x64..."
limactl shell "${LIMA_VM}" -- bash -c "
    sudo rm -rf /tmp/node-pty-x64
    mkdir -p /tmp/node-pty-x64
    sudo nerdctl run --rm --platform linux/amd64 \
        -v /tmp/node-pty-x64:/workspace \
        -w /workspace \
        node:20 \
        bash -c 'npm init -y && npm install node-pty'
"

# 1d'. The terminal holder, compiled in the same emulated container.
echo "==> Cross-compiling ouijit-holder for Linux x64..."
limactl copy "$PROJECT_DIR/src/ouid/holder.c" "${LIMA_VM}":/tmp/node-pty-x64/holder.c
limactl shell "${LIMA_VM}" -- bash -c "
    sudo nerdctl run --rm --platform linux/amd64 -v /tmp/node-pty-x64:/workspace -w /workspace node:20 \\
        cc -O2 -Wall -o ouijit-holder holder.c -lutil
"
limactl copy "${LIMA_VM}":/tmp/node-pty-x64/ouijit-holder "$STAGING/bin/ouijit-holder"
chmod 755 "$STAGING/bin/ouijit-holder"

# Copy cross-compiled node-pty into staging
echo "==> Staging cross-compiled node-pty..."
limactl copy -r "${LIMA_VM}":/tmp/node-pty-x64/node_modules/node-pty "$STAGING/node_modules/node-pty"

# 1e. Stage koffi's Linux binary, an optional dependency npm skips on macOS
echo "==> Staging koffi for Linux x64..."
KOFFI_VERSION="$(node -p "require('${PROJECT_DIR}/node_modules/koffi/package.json').version")"
KOFFI_TMP="$(mktemp -d)"
trap 'rm -rf "$KOFFI_TMP"' EXIT
(cd "$KOFFI_TMP" && npm pack --silent "@koromix/koffi-linux-x64@${KOFFI_VERSION}" >/dev/null && tar xzf ./*.tgz)
mkdir -p "$STAGING/node_modules/@koromix"
mv "$KOFFI_TMP/package" "$STAGING/node_modules/@koromix/koffi-linux-x64"
rm -rf "$KOFFI_TMP"
trap - EXIT

# ─── Step 2: Package with staged binaries ────────────────────────────

echo "==> Packaging app for Linux x64..."
cd "$PROJECT_DIR"
OUIJIT_CROSS_STAGING="$STAGING" npm run package -- --platform=linux --arch=x64

# ─── Step 3: Archive ─────────────────────────────────────────────────

echo "==> Creating zip archive..."
cd "${PROJECT_DIR}/out"
rm -f ouijit-linux-x64.zip
zip -r ouijit-linux-x64.zip ouijit-linux-x64

echo ""
echo "==> Build complete!"
echo "    Output: out/ouijit-linux-x64.zip"
echo ""
echo "    To verify binaries:"
echo "    file out/ouijit-linux-x64/resources/app/node_modules/node-pty/build/Release/pty.node"
echo "    file out/ouijit-linux-x64/resources/bin/nono"
