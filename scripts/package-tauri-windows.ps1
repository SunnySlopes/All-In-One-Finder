# Core Windows Tauri packaging pipeline (called by build-win.bat).
#
#   powershell -ExecutionPolicy Bypass -File scripts/package-tauri-windows.ps1
#
# Steps: frontend → engine (MSYS2) → stage sidecar/DLL → tauri build → release/
#
# Env:
#   AIO_SKIP_FRONTEND=1  skip npm run build
#   AIO_SKIP_ENGINE=1    skip engine rebuild (reuse native/build-engine)
$ErrorActionPreference = 'Stop'

$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$version = (Get-Content (Join-Path $root 'package.json') -Raw | ConvertFrom-Json).version
$release = Join-Path $root 'release'
$triple = 'x86_64-pc-windows-msvc'
$binaries = Join-Path $root 'src-tauri\binaries'
$resources = Join-Path $root 'src-tauri\resources'
$engineDir = Join-Path $root 'native\build-engine'

function Need($path, $hint) {
    if (-not (Test-Path $path)) { throw "missing $path`n  -> $hint" }
}

function Need-Cmd($name) {
    if (-not (Get-Command $name -ErrorAction SilentlyContinue)) {
        throw "required command not found on PATH: $name"
    }
}

Need-Cmd 'npm'
Need-Cmd 'cargo'
Need-Cmd 'rustc'

if (-not $env:AIO_SKIP_FRONTEND) {
    Write-Host '==> frontend (vite build)'
    Push-Location $root
    try {
        & npm run build
        if ($LASTEXITCODE -ne 0) { throw 'vite build failed' }
    } finally { Pop-Location }
} else {
    Write-Host '==> frontend skipped (AIO_SKIP_FRONTEND=1)'
}

Need (Join-Path $root 'dist\index.html') 'run npm run build first'

if (-not $env:AIO_SKIP_ENGINE) {
    Write-Host '==> engine (MSYS2 UCRT64)'
    & powershell -ExecutionPolicy Bypass -File (Join-Path $root 'scripts\build-engine.ps1')
    if ($LASTEXITCODE -ne 0) { throw 'engine build failed' }
} else {
    Write-Host '==> engine skipped (AIO_SKIP_ENGINE=1)'
}

$engineExe = Join-Path $engineDir 'aio-engine.exe'
$dll = Join-Path $engineDir 'allinone.dll'
Need $engineExe 'run scripts/build-engine.ps1 (CMake target aio-engine)'
Need $dll 'run scripts/build-engine.ps1 (shared library allinone.dll)'

Write-Host '==> stage sidecar + DLL for Tauri externalBin'
New-Item -ItemType Directory -Force -Path $binaries, $resources | Out-Null
Copy-Item $engineExe (Join-Path $binaries "aio-engine-$triple.exe") -Force
Copy-Item $dll (Join-Path $resources 'allinone.dll') -Force
Copy-Item $dll (Join-Path $binaries 'allinone.dll') -Force

Write-Host "==> tauri build (--target $triple)"
Push-Location $root
try {
    & npm exec -- tauri build --target $triple
    if ($LASTEXITCODE -ne 0) { throw 'tauri build failed' }
} finally { Pop-Location }

Write-Host '==> copy bundles to release/'
New-Item -ItemType Directory -Force -Path $release | Out-Null
$bundle = Join-Path $root "src-tauri\target\$triple\release\bundle"
if (-not (Test-Path $bundle)) {
    $bundle = Join-Path $root 'src-tauri\target\release\bundle'
}
if (-not (Test-Path $bundle)) {
    throw "tauri bundle directory not found under src-tauri/target"
}

$copied = @()
Get-ChildItem $bundle -Recurse -File -Include *.msi, *.exe |
    ForEach-Object {
        $destName = "All-In-One Finder $version-windows-x64$($_.Extension)"
        $dest = Join-Path $release $destName
        if ((Test-Path $dest) -and $_.Extension -ieq '.exe') {
            $leaf = $_.BaseName -replace '[^\w\-]+', '-'
            $destName = "All-In-One Finder $version-windows-x64-$leaf.exe"
            $dest = Join-Path $release $destName
        }
        Copy-Item $_.FullName $dest -Force
        $copied += Get-Item $dest
    }

if ($copied.Count -eq 0) {
    throw "no .msi/.exe found under $bundle"
}

$copied | Select-Object FullName, @{n = 'MB'; e = { [math]::Round($_.Length / 1MB, 2) } }
Write-Host "package-tauri-windows OK (v$version)"
