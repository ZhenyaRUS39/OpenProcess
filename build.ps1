[CmdletBinding()]
param([string]$Output = (Join-Path $PSScriptRoot 'OpenProcess.exe'))
$ErrorActionPreference = 'Stop'
$manifest = Join-Path $PSScriptRoot 'server/Cargo.toml'
$buildTarget = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { Join-Path ([IO.Path]::GetTempPath()) 'OpenProcess-build' }
if (-not (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'web/index.html') -PathType Leaf)) { throw 'Missing web/index.html' }
$oldPath = $env:PATH
try {
    $targetLib = & rustc --print target-libdir
    if ($LASTEXITCODE -ne 0) { throw 'rustc was unable to locate its target libraries' }
    $gnuTools = Join-Path (Split-Path $targetLib -Parent) 'bin/self-contained'
    if (Test-Path -LiteralPath (Join-Path $gnuTools 'dlltool.exe')) { $env:PATH = "$oldPath;$gnuTools" }
    & cargo build --release --locked --manifest-path (Join-Path $PSScriptRoot 'geometry/Cargo.toml') --target wasm32-unknown-unknown --target-dir $buildTarget
    if ($LASTEXITCODE -ne 0) { throw "Geometry build failed ($LASTEXITCODE)" }
    Copy-Item -LiteralPath (Join-Path $buildTarget 'wasm32-unknown-unknown/release/openprocess_geometry.wasm') -Destination (Join-Path $PSScriptRoot 'web/geometry.wasm') -Force
    & cargo build --release --locked --manifest-path $manifest --target-dir $buildTarget
    if ($LASTEXITCODE -ne 0) { throw "Cargo build failed ($LASTEXITCODE)" }
} finally { $env:PATH = $oldPath }
Copy-Item -LiteralPath (Join-Path $buildTarget 'release/openprocess.exe') -Destination $Output -Force
Get-Item -LiteralPath $Output | Select-Object FullName, Length
