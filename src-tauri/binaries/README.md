# Sidecar binaries

Tauri `externalBin` expects target-triple-suffixed names, for example:

- Windows: `aio-engine-x86_64-pc-windows-msvc.exe`
- macOS Intel: `aio-engine-x86_64-apple-darwin`
- macOS ARM: `aio-engine-aarch64-apple-darwin`
- Linux: `aio-engine-x86_64-unknown-linux-gnu`

Copy the built sidecar from `native/build-engine/` (after `npm run engine` / `engine:unix`) and rename accordingly.

Also place the matching shared library next to it under `src-tauri/resources/`:

- `allinone.dll` / `liballinone.so` / `liballinone.dylib`

Packaging scripts under `scripts/package-tauri-*` perform this copy.
