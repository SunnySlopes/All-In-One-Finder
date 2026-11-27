#!/usr/bin/env bash
# =============================================================================
# All-In-One Finder — Linux full package (Tauri 2 + engine sidecar)
#
# Run on Linux (x86_64 or aarch64) with:
#   - Node.js >= 22
#   - GCC/Clang, cmake, ninja
#   - Rust stable (rustup)
#   - WebKitGTK / GTK build deps, e.g. on Ubuntu/Debian:
#       sudo apt install build-essential curl wget file libssl-dev \
#         libgtk-3-dev libwebkit2gtk-4.1-dev libayatana-appindicator3-dev \
#         librsvg2-dev cmake ninja-build
#
# Output:
#   release/All-In-One Finder <version>-linux-<arch>.AppImage (.deb)
#
# Optional env:
#   AIO_SKIP_FRONTEND=1  AIO_SKIP_ENGINE=1  AIO_SKIP_NPM_INSTALL=1
# =============================================================================
set -euo pipefail

root="$(cd "$(dirname "$0")" && pwd)"
cd "${root}"

echo
echo "=== All-In-One Finder: Linux package ==="
echo

need_cmd() {
  command -v "$1" >/dev/null 2>&1 || { echo "ERROR: $1 not found on PATH" >&2; exit 1; }
}
need_cmd git
need_cmd npm
need_cmd cargo
need_cmd rustc
need_cmd cmake

echo "==> git submodule update --init"
git submodule update --init

if [[ -z "${AIO_SKIP_NPM_INSTALL:-}" ]]; then
  echo "==> npm install"
  npm install
else
  echo "==> npm install skipped (AIO_SKIP_NPM_INSTALL=1)"
fi

echo "==> package-tauri-linux.sh"
bash "${root}/scripts/package-tauri-linux.sh"

echo
echo "=== Linux package complete. See release/ ==="
