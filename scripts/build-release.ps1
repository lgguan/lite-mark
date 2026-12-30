<#
.SYNOPSIS
    Build LiteMark release binaries, NSIS installer, and Portable ZIP bundle.
.DESCRIPTION
    1. Runs TypeScript typecheck, Vite production build, Vitest unit tests, and Rust cargo tests.
    2. Builds the Tauri release binary and NSIS installer (`LiteMark_<ver>_x64-setup.exe`).
    3. Assembles a self-contained portable package (`LiteMark_<ver>_x64-portable.zip`) with
       `litemark.exe`, `lm.exe`, `portable.marker`, and quick instructions (no installer required).
#>
param(
    [switch]$SkipTests
)

$ErrorActionPreference = "Stop"

$repoRoot = Split-Path -Parent $PSScriptRoot
Push-Location $repoRoot

try {
    $pkg = Get-Content -Path "package.json" -Raw | ConvertFrom-Json
    $version = $pkg.version

    if (-not $SkipTests) {
        Write-Host "==> Running frontend typecheck, build, and Vitest..."
        & node ./node_modules/typescript/bin/tsc --noEmit
        if ($LASTEXITCODE -ne 0) { throw "TypeScript check failed." }

        & node ./node_modules/vite/bin/vite.js build
        if ($LASTEXITCODE -ne 0) { throw "Vite build failed." }

        & node ./node_modules/vitest/vitest.mjs run
        if ($LASTEXITCODE -ne 0) { throw "Vitest suite failed." }

        Write-Host "==> Running Rust cargo tests..."
        & cargo test --manifest-path src-tauri/Cargo.toml
        if ($LASTEXITCODE -ne 0) { throw "Cargo tests failed." }
    }

    Write-Host "==> Building Tauri release & NSIS installer (v$version)..."
    & node ./node_modules/@tauri-apps/cli/tauri.js build --bundles nsis
    if ($LASTEXITCODE -ne 0) { throw "Tauri release build failed." }

    $releaseExe = Join-Path $repoRoot "src-tauri\target\release\litemark.exe"
    if (-not (Test-Path $releaseExe)) {
        throw "Release executable not found at $releaseExe"
    }

    Write-Host "==> Assembling Portable ZIP (v$version)..."
    $portableDir = Join-Path $repoRoot "src-tauri\target\release\bundle\portable"
    $stageDir = Join-Path $portableDir "LiteMark_${version}_x64-portable"
    $zipPath = Join-Path $portableDir "LiteMark_${version}_x64-portable.zip"

    if (Test-Path $stageDir) { Remove-Item -Path $stageDir -Recurse -Force }
    if (Test-Path $zipPath) { Remove-Item -Path $zipPath -Force }
    New-Item -ItemType Directory -Path $stageDir -Force | Out-Null

    Copy-Item -Path $releaseExe -Destination (Join-Path $stageDir "litemark.exe") -Force
    Copy-Item -Path $releaseExe -Destination (Join-Path $stageDir "lm.exe") -Force
    Set-Content -Path (Join-Path $stageDir "portable.marker") -Value "LiteMark Portable Mode" -Encoding UTF8

    $portableNote = @"
LiteMark v$version (Portable Edition)
====================================
1. Double-click litemark.exe to launch without installation or admin privileges.
2. Because portable.marker is present, drafts and window state stay inside the local .\data\ folder.
3. Optional CLI usage: add this folder to User PATH, then run ``lm README.md`` or ``lm .``.
"@
    Set-Content -Path (Join-Path $stageDir "README-PORTABLE.txt") -Value $portableNote -Encoding UTF8

    Compress-Archive -Path "$stageDir\*" -DestinationPath $zipPath -CompressionLevel Optimal
    Remove-Item -Path $stageDir -Recurse -Force

    $nsisExe = Join-Path $repoRoot "src-tauri\target\release\bundle\nsis\LiteMark_${version}_x64-setup.exe"
    Write-Host ""
    Write-Host "Build complete (v$version):"
    if (Test-Path $nsisExe) {
        Write-Host "  NSIS Installer : $nsisExe"
    }
    Write-Host "  Portable ZIP   : $zipPath"
} finally {
    Pop-Location
}
