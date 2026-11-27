#!/usr/bin/env bash
# Build the C engine shared library + aio-engine sidecar (macOS / Linux).
#
#   bash scripts/build-engine.sh
#
# Requires: cmake, ninja (or make), a C11/C++20 Clang or GCC toolchain, and:
#   git submodule update --init
# Do not use --recursive (nested cubiomes checkouts must stay empty).
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
build="${root}/native/build-engine"

echo "configuring ${build}"
cmake -S "${root}/native" -B "${build}" -G Ninja -DCMAKE_BUILD_TYPE=Release
echo "building allinone + aio-engine"
cmake --build "${build}" --target allinone aio-engine

if [[ "$(uname -s)" == "Darwin" ]]; then
  lib="${build}/liballinone.dylib"
else
  lib="${build}/liballinone.so"
fi
ls -lh "${lib}" "${build}/aio-engine"
echo "engine build OK"
