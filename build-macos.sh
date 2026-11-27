#!/usr/bin/env bash
# =============================================================================
# All-In-One Finder — macOS full package (Tauri 2 + engine sidecar)
#
# Run on macOS (Apple Silicon or Intel) with:
#   - Node.js >= 22
#   - Xcode CLT / Clang, cmake, ninja
#   - Rust stable (rustup)
#
# Output:
#   release/All-In-One Finder <version>-macos-<arch>.dmg (.app)
#
# Optional env:
#   AIO_SKIP_FRONTEND=1  AIO_SKIP_ENGINE=1  AIO_SKIP_NPM_INSTALL=1
#   APPLE_SIGNING_IDENTITY / APPLE_ID / APPLE_TEAM_ID / APPLE_PASSWORD  (reserved)
# =============================================================================
set -euo pipefail

root="$(cd "$(dirname "$0")" && pwd)"
cd "${root}"

echo
echo "=== All-In-One Finder: macOS package ==="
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

echo "==> package-tauri-macos.sh"
bash "${root}/scripts/package-tauri-macos.sh"

echo
echo "=== macOS package complete. See release/ ==="
