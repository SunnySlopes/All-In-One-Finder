@echo off
setlocal EnableExtensions
REM =============================================================================
REM All-In-One Finder — legacy Windows WebView2 + NSIS portable package
REM
REM Prefer build-win.bat (Tauri) for new releases. This script keeps the old
REM Win32 host path available during the transition.
REM
REM Requires: Node.js, MSYS2 UCRT64, NSIS (makensis), WebView2 Evergreen.
REM Output:   release\All-In-One Finder <version>.exe
REM =============================================================================
cd /d "%~dp0"

echo.
echo === All-In-One Finder: legacy WebView2 package ===
echo.

where git >nul 2>nul || (echo ERROR: git not found & exit /b 1)
where npm >nul 2>nul || (echo ERROR: npm not found & exit /b 1)

echo ==^> git submodule update --init
git submodule update --init
if errorlevel 1 exit /b 1

echo ==^> npm install
call npm install
if errorlevel 1 exit /b 1

echo ==^> frontend
call npm run build
if errorlevel 1 exit /b 1

echo ==^> engine
call npm run engine
if errorlevel 1 exit /b 1

echo ==^> host
call npm run host
if errorlevel 1 exit /b 1

echo ==^> NSIS package
call npm run package:webview2
if errorlevel 1 exit /b 1

echo.
echo === WebView2 package complete. See release\ ===
exit /b 0
