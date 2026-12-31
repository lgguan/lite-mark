<#
.SYNOPSIS
    Install or uninstall LiteMark (`litemark.exe` + `lm.exe`) for the current user without an NSIS installer or admin privileges.
.DESCRIPTION
    1. Copies `litemark.exe` to `%LOCALAPPDATA%\LiteMark` (same directory as NSIS installer) and creates `lm.exe` hardlink.
    2. Updates User PATH to include `%LOCALAPPDATA%\LiteMark` (removing legacy `Programs\LiteMark` or `src-tauri\target\release`).
    3. Creates a Start Menu shortcut (`LiteMark.lnk`).
    4. Registers per-user Markdown file associations (.md, .markdown, .mdown), Open With entries,
       Default Apps registration, and right-click context menu ("使用 LiteMark 打开" / "用 LiteMark 打开工作区").
    5. Registers an Uninstall entry in HKCU and cleans any stale NSIS/legacy install so only one entry exists.
#>
param(
    [string]$SourceExe = "",
    [string]$InstallDir = "$env:LOCALAPPDATA\LiteMark",
    [switch]$CloseRunning,
    [switch]$Uninstall,
    [switch]$PurgeData
)

$ErrorActionPreference = "Stop"

# Normalize trailing slash so UninstallString quoting (`-InstallDir "$InstallDir"`) never escapes the closing quote.
if ($InstallDir -and $InstallDir -notmatch '^[a-zA-Z]:\\?$') {
    $InstallDir = $InstallDir.TrimEnd('\', '/')
}

if (-not ("Win32.NativeNotify" -as [type])) {
    Add-Type -Namespace Win32 -Name NativeNotify -MemberDefinition @"
[System.Runtime.InteropServices.DllImport("shell32.dll")]
public static extern void SHChangeNotify(int wEventId, int uFlags, System.IntPtr dwItem1, System.IntPtr dwItem2);
[System.Runtime.InteropServices.DllImport("user32.dll", SetLastError = true, CharSet = System.Runtime.InteropServices.CharSet.Auto)]
public static extern System.IntPtr SendMessageTimeout(System.IntPtr hWnd, uint Msg, System.UIntPtr wParam, string lParam, uint fuFlags, uint uTimeout, out System.UIntPtr lpdwResult);
"@
}

function Update-UserPath {
    param(
        [string]$AddDir,
        [string[]]$RemoveDirs = @()
    )
    $envKey = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
    if ($null -eq $envKey) {
        throw "无法打开 HKCU\Environment 注册表键"
    }
    try {
        # Preserve REG_EXPAND_SZ tokens such as %USERPROFILE% and %JAVA_HOME% without expanding them.
        $current = $envKey.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
        $parts = @()
        if ($current) {
            $parts = $current -split ";" | Where-Object { $_ -and $_.Trim() -ne "" }
        }
        $removeSet = @()
        foreach ($r in $RemoveDirs) {
            if ($r) { $removeSet += $r.Trim().TrimEnd("\").ToLowerInvariant() }
        }

        $filtered = @()
        $hasAdd = $false
        $addNorm = if ($AddDir) { $AddDir.Trim().TrimEnd("\").ToLowerInvariant() } else { "" }

        foreach ($p in $parts) {
            $trimmed = $p.Trim()
            $norm = $trimmed.TrimEnd("\").ToLowerInvariant()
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
            $filtered += $trimmed
        }
        if ($AddDir -and -not $hasAdd) {
            $filtered += $AddDir
        }
        $envKey.SetValue('Path', ($filtered -join ";"), [Microsoft.Win32.RegistryValueKind]::ExpandString)
    } finally {
        $envKey.Dispose()
    }
    try {
        $result = [System.UIntPtr]::Zero
        [void][Win32.NativeNotify]::SendMessageTimeout(
            [System.IntPtr]0xffff,
            0x001A,
            [System.UIntPtr]::Zero,
            "Environment",
            0x0002,
            2000,
            [ref]$result
        )
    } catch {
        # Best-effort broadcast so new shells pick up updated User PATH immediately
    }
}

function Get-LiteMarkProcesses {
    $allowedDirs = @($InstallDir, $legacyScriptDir) | Where-Object { $_ } | ForEach-Object {
        $_.TrimEnd('\').ToLowerInvariant()
    }
    if ($SourceExe) {
        $srcDir = Split-Path -Parent $SourceExe
        if ($srcDir) { $allowedDirs += $srcDir.TrimEnd('\').ToLowerInvariant() }
    }
    @(Get-Process -Name litemark, lm -ErrorAction SilentlyContinue | Where-Object {
        $exePath = $null
        try { $exePath = $_.Path } catch {}
        if (-not $exePath) { return $_.ProcessName -ieq 'litemark' }
        $dir = (Split-Path -Parent $exePath).TrimEnd('\').ToLowerInvariant()
        return ($_.ProcessName -ieq 'litemark') -or ($allowedDirs -contains $dir)
    })
}

function Stop-RunningLiteMarkIfNeeded {
    param(
        [string]$ActionLabel = "安装"
    )
    $procs = Get-LiteMarkProcesses
    if ($procs.Count -eq 0) {
        return
    }

    $shouldClose = $CloseRunning.IsPresent
    if (-not $shouldClose) {
        if ([Console]::IsInputRedirected) {
            Write-Error "检测到 LiteMark 正在运行（$($procs.Count) 个进程）。请先关闭软件，或传入 -CloseRunning 自动退出后继续$ActionLabel。"
            exit 1
        }
        $reply = Read-Host "检测到 LiteMark 正在运行（$($procs.Count) 个进程），是否退出 LiteMark 并继续$ActionLabel？[Y/n]"
        $trimmed = if ($null -ne $reply) { $reply.Trim() } else { "n" }
        $shouldClose = ($trimmed -eq "" -or $trimmed -match '^(y|yes)$')
    }

    if (-not $shouldClose) {
        Write-Host "已取消$ActionLabel：请先保存并关闭正在运行的 LiteMark。"
        exit 1
    }

    Write-Host "正在请求 LiteMark 优雅退出..."
    foreach ($p in $procs) {
        try {
            if ($p.MainWindowHandle -ne [IntPtr]::Zero) {
                $null = $p.CloseMainWindow()
            }
        } catch {}
    }

    $deadline = (Get-Date).AddSeconds(3)
    while ((Get-Date) -lt $deadline) {
        $alive = Get-LiteMarkProcesses
        if ($alive.Count -eq 0) {
            break
        }
        Start-Sleep -Milliseconds 150
    }

    $remaining = Get-LiteMarkProcesses
    if ($remaining.Count -gt 0) {
        Write-Host "正在强制结束残留的 LiteMark 进程..."
        $remaining | Stop-Process -Force -ErrorAction SilentlyContinue
        $forceDeadline = (Get-Date).AddSeconds(3)
        while ((Get-Date) -lt $forceDeadline) {
            if ((Get-LiteMarkProcesses).Count -eq 0) {
                break
            }
            Start-Sleep -Milliseconds 150
        }
    }

    if ((Get-LiteMarkProcesses).Count -gt 0) {
        Write-Error "无法退出正在运行的 LiteMark 进程，请手动关闭后重试。"
        exit 1
    }
    Start-Sleep -Milliseconds 200
}

$extensions = @('.md', '.markdown', '.mdown')
$progId = 'LiteMark.Markdown'
$startMenuShortcut = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\LiteMark.lnk'
$legacyScriptDir = Join-Path $env:LOCALAPPDATA 'Programs\LiteMark'
$nsisUninstKey = 'Registry::HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Uninstall\LiteMark'
$uninstallRegKey = 'Registry::HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Uninstall\LiteMark.UserScript'

function Remove-CompetingInstallEntries {
    # Keep Installed Apps single-entry and prevent NSIS from misparsing powershell.exe as InstallLocation
    Remove-Item -Path $nsisUninstKey -Recurse -Force -ErrorAction SilentlyContinue
    Remove-Item -Path 'Registry::HKEY_CURRENT_USER\Software\litemark' -Recurse -Force -ErrorAction SilentlyContinue
    $nsisUninstaller = Join-Path $InstallDir 'uninstall.exe'
    if (Test-Path $nsisUninstaller) {
        Remove-Item -Path $nsisUninstaller -Force -ErrorAction SilentlyContinue
    }
    if (($legacyScriptDir.TrimEnd('\') -ine $InstallDir.TrimEnd('\')) -and (Test-Path $legacyScriptDir)) {
        # Only remove LiteMark binaries/scripts so any portable user data in the legacy folder is preserved.
        foreach ($binName in @('litemark.exe', 'lm.exe', 'install-user.ps1', 'uninstall.exe')) {
            $f = Join-Path $legacyScriptDir $binName
            if (Test-Path $f) {
                Remove-Item -Path $f -Force -ErrorAction SilentlyContinue
            }
        }
        if (@(Get-ChildItem -Path $legacyScriptDir -Force -ErrorAction SilentlyContinue).Count -eq 0) {
            Remove-Item -Path $legacyScriptDir -Force -ErrorAction SilentlyContinue
        }
    }
}

if ($Uninstall) {
    Stop-RunningLiteMarkIfNeeded -ActionLabel "卸载"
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
    Remove-Item -Path 'Registry::HKEY_CURRENT_USER\Software\Classes\Directory\shell\LiteMark' -Recurse -Force -ErrorAction SilentlyContinue
    Remove-Item -Path 'Registry::HKEY_CURRENT_USER\Software\Classes\Directory\Background\shell\LiteMark' -Recurse -Force -ErrorAction SilentlyContinue
    Remove-Item -Path 'Registry::HKEY_CURRENT_USER\Software\LiteMark' -Recurse -Force -ErrorAction SilentlyContinue
    Remove-ItemProperty -Path 'Registry::HKEY_CURRENT_USER\Software\RegisteredApplications' -Name 'LiteMark' -ErrorAction SilentlyContinue
    Remove-Item -Path $uninstallRegKey -Recurse -Force -ErrorAction SilentlyContinue
    Remove-CompetingInstallEntries
    Remove-Item -Path $startMenuShortcut -Force -ErrorAction SilentlyContinue
    Update-UserPath -AddDir '' -RemoveDirs @($InstallDir, $legacyScriptDir)
    if (Test-Path $InstallDir) {
        if ($PurgeData) {
            Remove-Item -Path $InstallDir -Recurse -Force -ErrorAction SilentlyContinue
        } else {
            # Preserve user drafts/, temp_assets/, and window-state.json unless -PurgeData is passed.
            foreach ($binName in @('litemark.exe', 'lm.exe', 'install-user.ps1', 'uninstall.exe')) {
                $f = Join-Path $InstallDir $binName
                if (Test-Path $f) {
                    Remove-Item -Path $f -Force -ErrorAction SilentlyContinue
                }
            }
            if (@(Get-ChildItem -Path $InstallDir -Force -ErrorAction SilentlyContinue).Count -eq 0) {
                Remove-Item -Path $InstallDir -Force -ErrorAction SilentlyContinue
            }
        }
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

Stop-RunningLiteMarkIfNeeded -ActionLabel "安装"
Remove-CompetingInstallEntries

New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
$installedMain = Join-Path $InstallDir 'litemark.exe'
$installedLm = Join-Path $InstallDir 'lm.exe'
$installedScript = Join-Path $InstallDir 'install-user.ps1'

if ((Resolve-Path $SourceExe).Path -ine $installedMain) {
    Copy-Item -Path $SourceExe -Destination $installedMain -Force
}
if (Test-Path $installedLm) {
    Remove-Item -Force $installedLm
}
try {
    New-Item -ItemType HardLink -Path $installedLm -Target $installedMain | Out-Null
} catch {
    Copy-Item -Path $installedMain -Destination $installedLm -Force
}
if ((Resolve-Path $MyInvocation.MyCommand.Path).Path -ine $installedScript) {
    Copy-Item -Path $MyInvocation.MyCommand.Path -Destination $installedScript -Force
}

$devReleaseDir = (Resolve-Path (Split-Path -Parent $SourceExe)).Path
$removeFromPath = @()
if (
    ($devReleaseDir.TrimEnd('\') -ine $InstallDir.TrimEnd('\')) -and
    ($devReleaseDir -match '(?i)\\src-tauri\\target\\release\\?$')
) {
    $removeFromPath += $devReleaseDir
}
if ($legacyScriptDir.TrimEnd('\') -ine $InstallDir.TrimEnd('\')) {
    $removeFromPath += $legacyScriptDir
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

# Folder & Folder Background right-click context menu
foreach ($dirScope in @(
    @{ Reg = 'Registry::HKEY_CURRENT_USER\Software\Classes\Directory\shell\LiteMark'; Arg = '%1' },
    @{ Reg = 'Registry::HKEY_CURRENT_USER\Software\Classes\Directory\Background\shell\LiteMark'; Arg = '%V' }
)) {
    New-Item -Path "$($dirScope.Reg)\command" -Force | Out-Null
    Set-ItemProperty -Path $dirScope.Reg -Name '(default)' -Value '用 LiteMark 打开工作区'
    Set-ItemProperty -Path $dirScope.Reg -Name 'Icon' -Value "$installedMain,0"
    Set-ItemProperty -Path "$($dirScope.Reg)\command" -Name '(default)' -Value "`"$installedMain`" `"$($dirScope.Arg)`""
}

$capKey = 'Registry::HKEY_CURRENT_USER\Software\LiteMark\Capabilities'
New-Item -Path "$capKey\FileAssociations" -Force | Out-Null
Set-ItemProperty -Path $capKey -Name 'ApplicationName' -Value 'LiteMark'
Set-ItemProperty -Path $capKey -Name 'ApplicationDescription' -Value 'Lightweight Windows Markdown Editor, Previewer & Exporter'
foreach ($ext in $extensions) {
    Set-ItemProperty -Path "$capKey\FileAssociations" -Name $ext -Value $progId -Type String
}
Set-ItemProperty -Path 'Registry::HKEY_CURRENT_USER\Software\RegisteredApplications' -Name 'LiteMark' -Value 'Software\LiteMark\Capabilities' -Type String

# Installed Apps (Uninstall) entry (kept separate from NSIS Uninstall\LiteMark; Remove-CompetingInstallEntries above ensures single-entry)
New-Item -Path $uninstallRegKey -Force | Out-Null
$appVersion = (Get-Item $installedMain).VersionInfo.ProductVersion
if ([string]::IsNullOrWhiteSpace($appVersion)) { $appVersion = '1.5.0' }
Set-ItemProperty -Path $uninstallRegKey -Name 'DisplayName' -Value 'LiteMark'
Set-ItemProperty -Path $uninstallRegKey -Name 'DisplayVersion' -Value $appVersion
Set-ItemProperty -Path $uninstallRegKey -Name 'Publisher' -Value 'LiteMark Contributors'
Set-ItemProperty -Path $uninstallRegKey -Name 'DisplayIcon' -Value "$installedMain,0"
Set-ItemProperty -Path $uninstallRegKey -Name 'InstallLocation' -Value $InstallDir
Set-ItemProperty -Path $uninstallRegKey -Name 'NoModify' -Value 1 -Type DWord
Set-ItemProperty -Path $uninstallRegKey -Name 'NoRepair' -Value 1 -Type DWord
Set-ItemProperty -Path $uninstallRegKey -Name 'UninstallString' -Value "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$installedScript`" -Uninstall -CloseRunning -InstallDir `"$InstallDir`""

[Win32.NativeNotify]::SHChangeNotify(0x08000000, 0x0000, [IntPtr]::Zero, [IntPtr]::Zero)

Write-Host "Installed LiteMark to: $InstallDir"
Write-Host "CLI available at: $installedLm (and in User PATH)"
Write-Host "Start Menu shortcut: $startMenuShortcut"
