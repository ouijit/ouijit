# The Linux release is built and smoke tested on the oldest glibc it supports.
# A native module compiled here links against no newer glibc than this one's,
# whatever the CI runner ships.
#
# 2.34 (RHEL 9) is the floor because of the prebuilt binaries shipped as-is:
# nono and better-sqlite3's linux-x64 prebuild both need GLIBC_2.34. Electron
# 45 itself needs only 2.25. The check-glibc.sh step in release.yml checks against it.

FROM almalinux:9 AS base
RUN dnf install -y --setopt=install_weak_deps=False git tar xz gzip unzip zip findutils \
 && NODE_TARBALL="$(curl -fsSL https://nodejs.org/dist/latest-v22.x/SHASUMS256.txt | grep -o 'node-v[0-9.]*-linux-x64.tar.xz')" \
 && curl -fsSL "https://nodejs.org/dist/latest-v22.x/$NODE_TARBALL" | tar xJ -C /usr/local --strip-components=1 \
 && dnf clean all

FROM base AS build
# dpkg and fakeroot, for the .deb, come from EPEL.
RUN dnf install -y epel-release \
 && dnf install -y --setopt=install_weak_deps=False gcc-c++ make python3 dpkg fakeroot \
 && dnf clean all

# A stock RHEL 9 desktop's libraries, and no compiler: what the app finds on a user's machine.
FROM base AS smoke
RUN dnf install -y --setopt=install_weak_deps=False \
      xorg-x11-server-Xvfb xorg-x11-xauth gtk3 nss alsa-lib mesa-libgbm libdrm libxkbcommon \
      libXcomposite libXdamage libXrandr libXScrnSaver libxshmfence at-spi2-atk cups-libs \
 && dnf clean all
