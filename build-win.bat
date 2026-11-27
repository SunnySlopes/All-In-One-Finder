@echo off
setlocal EnableExtensions
REM =============================================================================
REM All-In-One Finder — Windows full package (Tauri 2 + engine sidecar)
REM
REM Run on a Windows x64 machine with:
REM   - Node.js >= 22
REM   - MSYS2 UCRT64 (gcc/g++/cmake/ninja) at C:\msys64\ucrt64
REM   - Rust stable + MSVC toolchain (for tauri build)
REM
REM Output:
REM   release\All-In-One Finder <version>-windows-x64.msi / .exe
REM
REM Optional env:
REM   AIO_SKIP_FRONTEND=1  AIO_SKIP_ENGINE=1  AIO_SKIP_NPM_INSTALL=1
REM =============================================================================
cd /d "%~dp0"

echo.
echo === All-In-One Finder: Windows package ===
echo.

where git >nul 2>nul
if errorlevel 1 (
  echo ERROR: git not found on PATH.
  exit /b 1
)
where npm >nul 2>nul
if errorlevel 1 (
  echo ERROR: npm / Node.js not found on PATH.
  exit /b 1
)
where cargo >nul 2>nul
if errorlevel 1 (
  echo ERROR: cargo / Rust not found on PATH. Install https://rustup.rs and the MSVC toolchain.
  exit /b 1
)

echo ==^> git submodule update --init
git submodule update --init
if errorlevel 1 (
  echo ERROR: git submodule update failed
  exit /b 1
)

if not defined AIO_SKIP_NPM_INSTALL (
  echo ==^> npm install
  call npm install
  if errorlevel 1 (
    echo ERROR: npm install failed
    exit /b 1
  )
) else (
  echo ==^> npm install skipped ^(AIO_SKIP_NPM_INSTALL=1^)
)

echo ==^> package-tauri-windows.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\package-tauri-windows.ps1"
if errorlevel 1 (
  echo ERROR: Windows Tauri packaging failed
  exit /b 1
)

echo.
echo === Windows package complete. See release\ ===
exit /b 0
