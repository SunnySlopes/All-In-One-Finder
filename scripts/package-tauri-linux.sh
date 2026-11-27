#!/usr/bin/env bash
# Core Linux Tauri packaging pipeline (called by build-linux.sh).
#
#   bash scripts/package-tauri-linux.sh
#
# Ubuntu/Debian deps example:
#   sudo apt install build-essential curl wget file libssl-dev \
#     libgtk-3-dev libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev \
#     cmake ninja-build
#
# Env:
#   AIO_SKIP_FRONTEND=1  skip npm run build
#   AIO_SKIP_ENGINE=1    skip engine rebuild
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
version="$(node -p "require('${root}/package.json').version")"
release="${root}/release"
arch="$(uname -m)"
case "${arch}" in
  x86_64|amd64) triple="x86_64-unknown-linux-gnu"; arch_label="x64" ;;
  aarch64|arm64) triple="aarch64-unknown-linux-gnu"; arch_label="arm64" ;;
  *) echo "unsupported Linux arch: ${arch}" >&2; exit 1 ;;
esac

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
so="${engine_dir}/liballinone.so"
test -f "${engine_bin}" || { echo "missing ${engine_bin}"; exit 1; }
test -f "${so}" || { echo "missing ${so}"; exit 1; }

echo "==> stage sidecar + .so for Tauri externalBin"
mkdir -p "${root}/src-tauri/binaries" "${root}/src-tauri/resources"
cp -f "${engine_bin}" "${root}/src-tauri/binaries/aio-engine-${triple}"
chmod +x "${root}/src-tauri/binaries/aio-engine-${triple}"
cp -f "${so}" "${root}/src-tauri/resources/liballinone.so"
cp -f "${so}" "${root}/src-tauri/binaries/liballinone.so"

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
for f in "${bundle}"/appimage/*.AppImage "${bundle}"/deb/*.deb; do
  ext="${f##*.}"
  dest="${release}/All-In-One Finder ${version}-linux-${arch_label}.${ext}"
  cp -f "${f}" "${dest}"
  echo "wrote ${dest}"
  copied=1
done
[[ "${copied}" -eq 1 ]] || { echo "no AppImage/deb found under ${bundle}"; exit 1; }

echo "package-tauri-linux OK (v${version}, ${arch_label})"
