#!/usr/bin/env bash
# Bootstrap the build environment inside WSL2 Ubuntu 22.04 (x86_64).
# Installs: build deps, Bun 1.4.5 from the npm registry, acdev 1.2.3.
set -euo pipefail

BUN_VERSION=${BUN_VERSION:-1.4.5}
ACDEV_VERSION=${ACDEV_VERSION:-1.2.3}

export DEBIAN_FRONTEND=noninteractive

need_apt=
for pkg in cmake ffmpeg patchelf zstd unzip xz-utils python3-pip; do
  dpkg -s "$pkg" >/dev/null 2>&1 || need_apt="$need_apt $pkg"
done
if [ -n "$need_apt" ]; then
  apt-get update -qq
  apt-get install -y -qq $need_apt
fi

if ! command -v bun >/dev/null 2>&1; then
  arch=$(uname -m)
  case "$arch" in
    x86_64) bun_pkg=bun-linux-x64 ;;
    aarch64) bun_pkg=bun-linux-aarch64 ;;
    *) echo "unsupported arch: $arch" >&2; exit 1 ;;
  esac
  curl -fsSL --connect-timeout 20 --retry 3 \
    "https://registry.npmjs.org/@oven/${bun_pkg}/-/${bun_pkg}-${BUN_VERSION}.tgz" -o /tmp/bun.tgz
  mkdir -p "/opt/bun-${BUN_VERSION}"
  tar -xzf /tmp/bun.tgz -C "/opt/bun-${BUN_VERSION}"
  chmod +x "/opt/bun-${BUN_VERSION}/package/bin/bun"
  ln -sf "/opt/bun-${BUN_VERSION}/package/bin/bun" /usr/local/bin/bun
fi

if [ ! -x "$HOME/.acdev/bin/acdev" ]; then
  curl -fsSL --connect-timeout 20 "https://pkgs.dopame.ai/acdev/install.sh" -o /tmp/acdev-install.sh
  sh /tmp/acdev-install.sh --version "$ACDEV_VERSION" --no-modify-path
fi

echo "bun: $(bun --version)"
echo "acdev: $("$HOME/.acdev/bin/acdev" --version)"
