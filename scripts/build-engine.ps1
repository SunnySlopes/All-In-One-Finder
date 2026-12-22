# Build the C engine DLL (allinone.dll) with CMake + Ninja.
#
#   powershell -ExecutionPolicy Bypass -File scripts/build-engine.ps1
#
# Requires MSYS2 UCRT64 (gcc/g++/cmake/ninja) and the map/loot submodules:
#   git submodule update --init tools/cubiomes tools/loots
# The host engine links the shared tools/cubiomes; tools/loots reuses that copy.
$ErrorActionPreference = 'Stop'

$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$toolchain = 'C:\msys64\ucrt64\bin'
$build = Join-Path $root 'native\build-engine'
$env:PATH = "$toolchain;$env:PATH"

if (-not (Test-Path (Join-Path $toolchain 'g++.exe'))) { throw "g++ not found in $toolchain" }

# A copied CMake tree still points at another checkout (for example All-In-One
# Finder). Reusing it would pack searcher submodules that this product dropped.
$nativeSrc = (Resolve-Path (Join-Path $root 'native')).Path
$cache = Join-Path $build 'CMakeCache.txt'
if (Test-Path $cache) {
    $homeLine = Select-String -Path $cache -Pattern '^CMAKE_HOME_DIRECTORY:' | Select-Object -First 1
    $homeDir = if ($homeLine) { ($homeLine.Line -split '=', 2)[1] } else { '' }
    $homeNorm = ($homeDir -replace '/', '\').TrimEnd('\')
    $wantNorm = $nativeSrc.TrimEnd('\')
    if ($homeNorm -and -not [string]::Equals($homeNorm, $wantNorm, [System.StringComparison]::OrdinalIgnoreCase)) {
        Write-Host "stale CMake cache from $homeDir; wiping $build"
        Remove-Item $build -Recurse -Force
    }
}

Write-Host "configuring $build"
& cmake -S (Join-Path $root 'native') -B $build -G Ninja `
    -DCMAKE_BUILD_TYPE=Release `
    -DCMAKE_C_COMPILER=C:/msys64/ucrt64/bin/gcc.exe `
    -DCMAKE_CXX_COMPILER=C:/msys64/ucrt64/bin/g++.exe
if ($LASTEXITCODE -ne 0) { throw 'cmake configure failed' }

Write-Host 'building allinone.dll'
& cmake --build $build
if ($LASTEXITCODE -ne 0) { throw 'cmake build failed' }

Get-Item (Join-Path $build 'allinone.dll') | Select-Object FullName, @{n = 'MB'; e = { [math]::Round($_.Length / 1MB, 2) } }
Write-Host 'engine build OK'
