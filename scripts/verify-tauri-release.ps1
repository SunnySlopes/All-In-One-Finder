# Lightweight gate for Tauri release artifacts (Windows).
#
#   powershell -ExecutionPolicy Bypass -File scripts/verify-tauri-release.ps1
#
# Checks that release/ contains expected Windows Tauri packages and that a
# staged sidecar + shared library pair exists under src-tauri/binaries.
$ErrorActionPreference = 'Stop'

$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$version = (Get-Content (Join-Path $root 'package.json') -Raw | ConvertFrom-Json).version
$release = Join-Path $root 'release'
$binaries = Join-Path $root 'src-tauri\binaries'

$expected = @(
    "All-In-One Finder $version-windows-x64.msi",
    "All-In-One Finder $version-windows-x64.exe"
)

$found = @()
foreach ($name in $expected) {
    $path = Join-Path $release $name
    if (Test-Path $path) {
        $found += Get-Item $path
    }
}
if ($found.Count -eq 0) {
    throw "no Tauri Windows packages found in $release (looked for .msi / .exe with version $version)"
}

$sidecar = Get-ChildItem $binaries -Filter 'aio-engine-*.exe' -ErrorAction SilentlyContinue
if (-not $sidecar) {
    Write-Warning "src-tauri/binaries has no aio-engine-*.exe (ok if you only copied final bundles)"
}

$dll = Join-Path $binaries 'allinone.dll'
if (-not (Test-Path $dll)) {
    $dll = Join-Path $root 'src-tauri\resources\allinone.dll'
}
if (-not (Test-Path $dll)) {
    Write-Warning 'allinone.dll not found next to Tauri sidecar/resources'
}

$found | Select-Object FullName, @{n = 'MB'; e = { [math]::Round($_.Length / 1MB, 2) } }
Write-Host 'verify-tauri-release OK'
