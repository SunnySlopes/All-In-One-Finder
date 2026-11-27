#!/usr/bin/env bash
# Core macOS Tauri packaging pipeline (called by build-macos.sh).
#
#   bash scripts/package-tauri-macos.sh
#
# Env:
#   AIO_SKIP_FRONTEND=1  skip npm run build
#   AIO_SKIP_ENGINE=1    skip engine rebuild
# Optional notarization (not run here; reserved for the caller / CI):
#   APPLE_SIGNING_IDENTITY / APPLE_ID / APPLE_TEAM_ID / APPLE_PASSWORD
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
version="$(node -p "require('${root}/package.json').version")"
release="${root}/release"
arch="$(uname -m)"
if [[ "${arch}" == "arm64" ]]; then
  triple="aarch64-apple-darwin"
  arch_label="arm64"
else
  triple="x86_64-apple-darwin"
  arch_label="x64"
fi

need_cmd() {
  command -v "$1" >/dev/null 2>&1 || { echo "required command not found: $1" >&2; exit 1; }
}
need_cmd npm
need_cmd cargo
need_cmd rustc
need_cmd cmake

if [[ -z "${AIO_SKIP_FRONTEND:-}" ]]; then
  echo "==> frontend (vite build)"
  (cd "${root}" && npm run build)
else
  echo "==> frontend skipped (AIO_SKIP_FRONTEND=1)"
fi
test -f "${root}/dist/index.html" || { echo "missing dist/index.html"; exit 1; }

if [[ -z "${AIO_SKIP_ENGINE:-}" ]]; then
  echo "==> engine"
  bash "${root}/scripts/build-engine.sh"
else
  echo "==> engine skipped (AIO_SKIP_ENGINE=1)"
fi

engine_dir="${root}/native/build-engine"
engine_bin="${engine_dir}/aio-engine"
dylib="${engine_dir}/liballinone.dylib"
test -f "${engine_bin}" || { echo "missing ${engine_bin}"; exit 1; }
test -f "${dylib}" || { echo "missing ${dylib}"; exit 1; }

echo "==> stage sidecar + dylib for Tauri externalBin"
mkdir -p "${root}/src-tauri/binaries" "${root}/src-tauri/resources"
cp -f "${engine_bin}" "${root}/src-tauri/binaries/aio-engine-${triple}"
chmod +x "${root}/src-tauri/binaries/aio-engine-${triple}"
cp -f "${dylib}" "${root}/src-tauri/resources/liballinone.dylib"
cp -f "${dylib}" "${root}/src-tauri/binaries/liballinone.dylib"

echo "==> tauri build (${triple})"
(cd "${root}" && npm exec -- tauri build --target "${triple}")

echo "==> copy bundles to release/"
mkdir -p "${release}"
bundle="${root}/src-tauri/target/${triple}/release/bundle"
if [[ ! -d "${bundle}" ]]; then
  bundle="${root}/src-tauri/target/release/bundle"
fi
test -d "${bundle}" || { echo "tauri bundle directory not found"; exit 1; }

copied=0
shopt -s nullglob
for f in "${bundle}"/dmg/*.dmg "${bundle}"/macos/*.app; do
  if [[ "${f}" == *.dmg ]]; then
    dest="${release}/All-In-One Finder ${version}-macos-${arch_label}.dmg"
  else
    dest="${release}/All-In-One Finder ${version}-macos-${arch_label}.app"
  fi
  rm -rf "${dest}"
  cp -R "${f}" "${dest}"
  echo "wrote ${dest}"
  copied=1
done
[[ "${copied}" -eq 1 ]] || { echo "no .dmg/.app found under ${bundle}"; exit 1; }

echo "package-tauri-macos OK (v${version}, ${arch_label})"
