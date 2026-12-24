<#
.SYNOPSIS
    Install or uninstall LiteMark (`litemark.exe` + `lm.exe`) for the current user without an NSIS installer or admin privileges.
.DESCRIPTION
    1. Copies `litemark.exe` to `%LOCALAPPDATA%\Programs\LiteMark` and creates `lm.exe` hardlink.
    2. Updates User PATH to include `%LOCALAPPDATA%\Programs\LiteMark` (removing `src-tauri\target\release` if previously added).
    3. Creates a Start Menu shortcut (`LiteMark.lnk`).
    4. Registers per-user Markdown file associations (.md, .markdown, .mdown), Open With entries,
       Default Apps registration, and right-click context menu ("使用 LiteMark 打开").
    5. Registers an Uninstall entry in HKCU so LiteMark appears in Windows Installed Apps.
#>
param(
    [string]$SourceExe = "",
    [string]$InstallDir = "$env:LOCALAPPDATA\Programs\LiteMark",
    [switch]$Uninstall
)

$ErrorActionPreference = "Stop"

Add-Type -Namespace Win32 -Name NativeNotify -MemberDefinition @"
[System.Runtime.InteropServices.DllImport("shell32.dll")]
public static extern void SHChangeNotify(int wEventId, int uFlags, System.IntPtr dwItem1, System.IntPtr dwItem2);
"@

function Update-UserPath {
    param(
        [string]$AddDir,
        [string[]]$RemoveDirs = @()
    )
    $current = [Environment]::GetEnvironmentVariable("Path", "User")
    $parts = @()
    if ($current) {
        $parts = $current -split ";" | Where-Object { $_ -and $_.Trim() -ne "" }
    }
    $removeSet = @()
    foreach ($r in $RemoveDirs) {
        if ($r) { $removeSet += $r.TrimEnd("\").ToLowerInvariant() }
    }

    $filtered = @()
    $hasAdd = $false
    $addNorm = if ($AddDir) { $AddDir.TrimEnd("\").ToLowerInvariant() } else { "" }

    foreach ($p in $parts) {
        $norm = $p.Trim().TrimEnd("\").ToLowerInvariant()
        if ($removeSet -contains $norm) {
            continue
        }
        if ($addNorm -and $norm -eq $addNorm) {
            if (-not $hasAdd) {
                $filtered += $AddDir
                $hasAdd = $true
            }
            continue
        }
        $filtered += $p
    }
    if ($AddDir -and -not $hasAdd) {
        $filtered += $AddDir
    }
    [Environment]::SetEnvironmentVariable("Path", ($filtered -join ";"), "User")
}

$extensions = @('.md', '.markdown', '.mdown')
$progId = 'LiteMark.Markdown'
$startMenuShortcut = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\LiteMark.lnk'
$uninstallRegKey = 'Registry::HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Uninstall\LiteMark'

if ($Uninstall) {
    foreach ($ext in $extensions) {
        Remove-Item -Path "Registry::HKEY_CURRENT_USER\Software\Classes\SystemFileAssociations\$ext\shell\LiteMark" -Recurse -Force -ErrorAction SilentlyContinue
        $owp = "Registry::HKEY_CURRENT_USER\Software\Classes\$ext\OpenWithProgids"
        if (Test-Path $owp) {
            Remove-ItemProperty -Path $owp -Name $progId -ErrorAction SilentlyContinue
        }
    }
    Remove-Item -Path "Registry::HKEY_CURRENT_USER\Software\Classes\$progId" -Recurse -Force -ErrorAction SilentlyContinue
    Remove-Item -Path 'Registry::HKEY_CURRENT_USER\Software\Classes\Applications\lm.exe' -Recurse -Force -ErrorAction SilentlyContinue
    Remove-Item -Path 'Registry::HKEY_CURRENT_USER\Software\Classes\Applications\litemark.exe' -Recurse -Force -ErrorAction SilentlyContinue
    Remove-Item -Path 'Registry::HKEY_CURRENT_USER\Software\LiteMark' -Recurse -Force -ErrorAction SilentlyContinue
    Remove-ItemProperty -Path 'Registry::HKEY_CURRENT_USER\Software\RegisteredApplications' -Name 'LiteMark' -ErrorAction SilentlyContinue
    Remove-Item -Path $uninstallRegKey -Recurse -Force -ErrorAction SilentlyContinue
    Remove-Item -Path $startMenuShortcut -Force -ErrorAction SilentlyContinue
    Update-UserPath -AddDir '' -RemoveDirs @($InstallDir)
    if (Test-Path $InstallDir) {
        Remove-Item -Path $InstallDir -Recurse -Force -ErrorAction SilentlyContinue
    }
    [Win32.NativeNotify]::SHChangeNotify(0x08000000, 0x0000, [IntPtr]::Zero, [IntPtr]::Zero)
    Write-Host "LiteMark uninstalled from $InstallDir"
    exit 0
}

$scriptRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $SourceExe) {
    $candidates = @(
        (Join-Path $scriptRoot '..\src-tauri\target\release\litemark.exe'),
        (Join-Path $scriptRoot 'litemark.exe')
    )
    foreach ($c in $candidates) {
        if (Test-Path $c) {
            $SourceExe = (Resolve-Path $c).Path
            break
        }
    }
}

if (-not $SourceExe -or -not (Test-Path $SourceExe)) {
    Write-Error "Could not locate litemark.exe. Run 'npx tauri build --no-bundle' first or pass -SourceExe."
    exit 1
}

New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
$installedMain = Join-Path $InstallDir 'litemark.exe'
$installedLm = Join-Path $InstallDir 'lm.exe'
$installedScript = Join-Path $InstallDir 'install-user.ps1'

Copy-Item -Path $SourceExe -Destination $installedMain -Force
if (Test-Path $installedLm) {
    Remove-Item -Force $installedLm
}
try {
    New-Item -ItemType HardLink -Path $installedLm -Target $installedMain | Out-Null
} catch {
    Copy-Item -Path $installedMain -Destination $installedLm -Force
}
Copy-Item -Path $MyInvocation.MyCommand.Path -Destination $installedScript -Force

$devReleaseDir = (Resolve-Path (Split-Path -Parent $SourceExe)).Path
$removeFromPath = @()
if ($devReleaseDir.TrimEnd('\') -ine $InstallDir.TrimEnd('\')) {
    $removeFromPath += $devReleaseDir
}
Update-UserPath -AddDir $InstallDir -RemoveDirs $removeFromPath

# Start Menu shortcut
$wsh = New-Object -ComObject WScript.Shell
$shortcut = $wsh.CreateShortcut($startMenuShortcut)
$shortcut.TargetPath = $installedMain
$shortcut.WorkingDirectory = $InstallDir
$shortcut.IconLocation = "$installedMain,0"
$shortcut.Description = 'LiteMark Markdown Editor'
$shortcut.Save()

# File associations & Open With
$progKey = "Registry::HKEY_CURRENT_USER\Software\Classes\$progId"
New-Item -Path "$progKey\DefaultIcon" -Force | Out-Null
New-Item -Path "$progKey\shell\open\command" -Force | Out-Null
Set-ItemProperty -Path $progKey -Name '(default)' -Value 'Markdown Document (LiteMark)'
Set-ItemProperty -Path $progKey -Name 'FriendlyTypeName' -Value 'Markdown Document'
Set-ItemProperty -Path "$progKey\DefaultIcon" -Name '(default)' -Value "$installedMain,0"
Set-ItemProperty -Path "$progKey\shell\open" -Name 'FriendlyAppName' -Value 'LiteMark'
Set-ItemProperty -Path "$progKey\shell\open\command" -Name '(default)' -Value "`"$installedMain`" `"%1`""

foreach ($appExeName in @('lm.exe', 'litemark.exe')) {
    $appKey = "Registry::HKEY_CURRENT_USER\Software\Classes\Applications\$appExeName"
    New-Item -Path "$appKey\DefaultIcon" -Force | Out-Null
    New-Item -Path "$appKey\SupportedTypes" -Force | Out-Null
    New-Item -Path "$appKey\shell\open\command" -Force | Out-Null
    $friendly = if ($appExeName -eq 'lm.exe') { 'LiteMark (lm)' } else { 'LiteMark' }
    $targetExe = if ($appExeName -eq 'lm.exe') { $installedLm } else { $installedMain }
    Set-ItemProperty -Path $appKey -Name 'FriendlyAppName' -Value $friendly
    Set-ItemProperty -Path "$appKey\DefaultIcon" -Name '(default)' -Value "$targetExe,0"
    Set-ItemProperty -Path "$appKey\shell\open\command" -Name '(default)' -Value "`"$targetExe`" `"%1`""
    foreach ($ext in $extensions) {
        Set-ItemProperty -Path "$appKey\SupportedTypes" -Name $ext -Value '' -Type String
    }
}

foreach ($ext in $extensions) {
    $owp = "Registry::HKEY_CURRENT_USER\Software\Classes\$ext\OpenWithProgids"
    New-Item -Path $owp -Force | Out-Null
    Set-ItemProperty -Path $owp -Name $progId -Value '' -Type String

    $verbKey = "Registry::HKEY_CURRENT_USER\Software\Classes\SystemFileAssociations\$ext\shell\LiteMark"
    New-Item -Path "$verbKey\command" -Force | Out-Null
    Set-ItemProperty -Path $verbKey -Name '(default)' -Value '使用 LiteMark 打开'
    Set-ItemProperty -Path $verbKey -Name 'Icon' -Value "$installedMain,0"
    Set-ItemProperty -Path "$verbKey\command" -Name '(default)' -Value "`"$installedMain`" `"%1`""
}

$capKey = 'Registry::HKEY_CURRENT_USER\Software\LiteMark\Capabilities'
New-Item -Path "$capKey\FileAssociations" -Force | Out-Null
Set-ItemProperty -Path $capKey -Name 'ApplicationName' -Value 'LiteMark'
Set-ItemProperty -Path $capKey -Name 'ApplicationDescription' -Value 'Lightweight Windows Markdown Editor, Previewer & Exporter'
foreach ($ext in $extensions) {
    Set-ItemProperty -Path "$capKey\FileAssociations" -Name $ext -Value $progId -Type String
}
Set-ItemProperty -Path 'Registry::HKEY_CURRENT_USER\Software\RegisteredApplications' -Name 'LiteMark' -Value 'Software\LiteMark\Capabilities' -Type String

# Installed Apps (Uninstall) entry
New-Item -Path $uninstallRegKey -Force | Out-Null
Set-ItemProperty -Path $uninstallRegKey -Name 'DisplayName' -Value 'LiteMark'
Set-ItemProperty -Path $uninstallRegKey -Name 'DisplayVersion' -Value '0.1.0'
Set-ItemProperty -Path $uninstallRegKey -Name 'Publisher' -Value 'LiteMark Contributors'
Set-ItemProperty -Path $uninstallRegKey -Name 'DisplayIcon' -Value "$installedMain,0"
Set-ItemProperty -Path $uninstallRegKey -Name 'InstallLocation' -Value $InstallDir
Set-ItemProperty -Path $uninstallRegKey -Name 'NoModify' -Value 1 -Type DWord
Set-ItemProperty -Path $uninstallRegKey -Name 'NoRepair' -Value 1 -Type DWord
Set-ItemProperty -Path $uninstallRegKey -Name 'UninstallString' -Value "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$installedScript`" -Uninstall"

[Win32.NativeNotify]::SHChangeNotify(0x08000000, 0x0000, [IntPtr]::Zero, [IntPtr]::Zero)

Write-Host "Installed LiteMark to: $InstallDir"
Write-Host "CLI available at: $installedLm (and in User PATH)"
Write-Host "Start Menu shortcut: $startMenuShortcut"
