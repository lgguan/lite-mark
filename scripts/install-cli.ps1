<#
.SYNOPSIS
    Install `lm` CLI shortcut for LiteMark without administrator privileges.
.DESCRIPTION
    1. Creates `lm.exe` as an NTFS hardlink to `litemark.exe` in the same directory (zero extra disk size, no console window flash).
    2. Adds that directory to the current user's PATH (HKCU\Environment), requiring zero UAC/admin privileges.
#>
param(
    [string]$BinDir = ""
)

$ErrorActionPreference = "Stop"

if (-not $BinDir) {
    $scriptRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
    $candidates = @(
        $scriptRoot,
        (Join-Path $scriptRoot "..\src-tauri\target\release"),
        (Join-Path $scriptRoot "..\dist-portable")
    )
    foreach ($c in $candidates) {
        if (Test-Path (Join-Path $c "litemark.exe")) {
            $BinDir = (Resolve-Path $c).Path
            break
        }
    }
}

if (-not $BinDir -or -not (Test-Path (Join-Path $BinDir "litemark.exe"))) {
    Write-Error "Could not locate litemark.exe. Pass -BinDir <directory> or build release first."
    exit 1
}

$mainExe = Join-Path $BinDir "litemark.exe"
$lmExe = Join-Path $BinDir "lm.exe"

if (Test-Path $lmExe) {
    Remove-Item -Force $lmExe
}

try {
    New-Item -ItemType HardLink -Path $lmExe -Target $mainExe | Out-Null
    Write-Host "Created hardlink: $lmExe -> $mainExe"
} catch {
    Copy-Item -Path $mainExe -Destination $lmExe -Force
    Write-Host "Copied: $lmExe"
}

$userPath = [Environment]::GetEnvironmentVariable("Path", "User")
$parts = @()
if ($userPath) {
    $parts = $userPath -split ";" | Where-Object { $_ -and $_.Trim() -ne "" }
}

$alreadyInPath = $false
foreach ($p in $parts) {
    if ($p.TrimEnd("\") -ieq $BinDir.TrimEnd("\")) {
        $alreadyInPath = $true
        break
    }
}

if (-not $alreadyInPath) {
    $newPath = (@($parts) + $BinDir) -join ";"
    [Environment]::SetEnvironmentVariable("Path", $newPath, "User")
    Write-Host "Added '$BinDir' to User PATH (no admin required)."
} else {
    Write-Host "'$BinDir' is already in User PATH."
}

Write-Host "Done! Open a new terminal and run: lm <file.md>"
