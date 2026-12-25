param(
    [Parameter(Mandatory = $true)][string]$ArtifactsRoot,
    [string]$InstallRoot = '',
    [string]$AutostartPath = '',
    [int]$WaitPid = 0,
    [string]$TaskName = 'Union MCP',
    [string]$ShortcutPath = '',
    [string]$ProtocolKey = 'HKCU:\Software\Classes\union-mcp',
    [switch]$RemoveData,
    [switch]$SelfDelete,
    [switch]$SkipTask,
    [switch]$SkipShortcut,
    [switch]$SkipProtocol
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)

function Assert-PlainPath([string]$Value) {
    if ($Value -notmatch '^[A-Za-z]:[\\/]') { throw 'Absolute drive path is required.' }
    $full = [IO.Path]::GetFullPath($Value).TrimEnd('\', '/')
    if ($full.Length -le 2 -or $full -eq [IO.Path]::GetPathRoot($full).TrimEnd('\', '/')) {
        throw 'Refusing to operate on a drive root.'
    }
    if (($full -replace '^[A-Za-z]:', '').Contains(':')) { throw 'Alternate data streams are not allowed.' }
    $part = $full
    while ($part) {
        if (Test-Path -LiteralPath $part) {
            if (((Get-Item -LiteralPath $part -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
                throw "Reparse points are not allowed: $part"
            }
        }
        $parent = [IO.Path]::GetDirectoryName($part)
        if ($parent -eq $part) { break }
        $part = $parent
    }
    $protected = @(
        $env:USERPROFILE, $env:LOCALAPPDATA, $env:APPDATA, $env:SystemRoot,
        $env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:ProgramData, 'C:\Users'
    ) | Where-Object { $_ } | ForEach-Object { [IO.Path]::GetFullPath($_).TrimEnd('\', '/') }
    foreach ($p in $protected) {
        if ([StringComparer]::OrdinalIgnoreCase.Equals($full, $p)) {
            throw "Refusing to delete protected system directory: $full"
        }
    }
    return $full
}

function Assert-NotSourceRepo([string]$Dir) {
    if (Test-Path -LiteralPath (Join-Path $Dir '.git')) {
        throw 'Refusing to delete a git repository.'
    }
    if ((Test-Path -LiteralPath (Join-Path $Dir 'package.json')) -or (Test-Path -LiteralPath (Join-Path $Dir 'src'))) {
        throw 'Refusing to delete a source directory.'
    }
}

function Assert-NoSourceAncestor([string]$Dir) {
    $current = $Dir
    while ($current) {
        if ((Test-Path -LiteralPath (Join-Path $current '.git')) -or
            ((Test-Path -LiteralPath (Join-Path $current 'package.json')) -and (Test-Path -LiteralPath (Join-Path $current 'src')))) {
            throw 'Legacy data under a source checkout is not eligible for uninstall.'
        }
        $parent = [IO.Path]::GetDirectoryName($current)
        if (-not $parent -or $parent -eq $current) { break }
        $current = $parent
    }
}

function Test-SamePath([string]$A, [string]$B) {
    if ($A -notmatch '^[A-Za-z]:[\\/]' -or $B -notmatch '^[A-Za-z]:[\\/]') { return $false }
    try {
        return [StringComparer]::OrdinalIgnoreCase.Equals([IO.Path]::GetFullPath($A).TrimEnd('\', '/'), [IO.Path]::GetFullPath($B).TrimEnd('\', '/'))
    } catch { return $false }
}

function Test-OwnedStarter([string]$Starter, [string]$Install, [string]$Name) {
    if ($Starter -notmatch '^[A-Za-z]:[\\/]' -or $Install -notmatch '^[A-Za-z]:[\\/]') { return $false }
    try {
        $full = [IO.Path]::GetFullPath($Starter)
        $prefix = $Install.TrimEnd('\', '/') + '\'
        if (-not $full.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) { return $false }
        return $full.Substring($prefix.Length) -match ('^(?:runtime|versions\\[a-f0-9]{40}\\runtime)\\scripts\\' + [regex]::Escape($Name) + '$')
    } catch { return $false }
}

function Test-OwnedTaskAction($Action, [string]$Install, [string]$Startup) {
    if (-not $Install -or -not $Startup -or -not $Action) { return $false }
    if (-not (Test-SamePath ([string]$Action.Execute) (Join-Path $PSHOME 'powershell.exe'))) { return $false }
    $match = [regex]::Match([string]$Action.Arguments, '^-NoProfile -WindowStyle Hidden -File "([^"]+)" -ConfigPath "([^"]+)"$', 'IgnoreCase')
    if (-not $match.Success) { return $false }
    $starter = $match.Groups[1].Value
    return (Test-OwnedStarter $starter $Install 'start-services.ps1') -and
        (Test-SamePath $match.Groups[2].Value $Startup) -and
        (Test-SamePath ([string]$Action.WorkingDirectory) ([IO.Path]::GetDirectoryName($starter)))
}

function Test-OwnedProtocolCommand([string]$Command, [string]$Install) {
    if (-not $Install) { return $false }
    $match = [regex]::Match($Command, '^"([^"]+)" "%1"$')
    return $match.Success -and (Test-SamePath $match.Groups[1].Value (Join-Path $Install 'Union MCP.exe'))
}

function Test-OwnedShortcut($Shortcut, [string]$Install, [string]$Artifacts) {
    if (-not $Install -or -not $Shortcut) { return $false }
    if ((Test-SamePath ([string]$Shortcut.TargetPath) (Join-Path $Install 'Union MCP.exe')) -and -not $Shortcut.Arguments) { return $true }
    if (-not (Test-SamePath ([string]$Shortcut.TargetPath) (Join-Path $PSHOME 'powershell.exe'))) { return $false }
    $match = [regex]::Match([string]$Shortcut.Arguments, '^-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "([^"]+)" -ArtifactsRoot "([^"]+)"$', 'IgnoreCase')
    return $match.Success -and (Test-OwnedStarter $match.Groups[1].Value $Install 'launch-union.ps1') -and
        (Test-SamePath $match.Groups[2].Value $Artifacts)
}

function Remove-TreeSafely([string]$Target) {
    if (-not (Test-Path -LiteralPath $Target)) { return $false }
    $item = Get-Item -LiteralPath $Target -Force
    if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
        if ($item.PSIsContainer) { [IO.Directory]::Delete($Target, $false) }
        else { [IO.File]::Delete($Target) }
        return $true
    }
    if (-not $item.PSIsContainer) {
        [IO.File]::SetAttributes($Target, [IO.FileAttributes]::Normal)
        [IO.File]::Delete($Target)
        return $true
    }
    foreach ($child in Get-ChildItem -LiteralPath $Target -Force) {
        $null = Remove-TreeSafely $child.FullName
    }
    [IO.Directory]::Delete($Target, $false)
    return $true
}

function Remove-WithRetry([string]$Target) {
    if (-not (Test-Path -LiteralPath $Target)) { return $false }
    for ($attempt = 1; $attempt -le 8; $attempt++) {
        try {
            return Remove-TreeSafely $Target
        } catch {
            if ($attempt -eq 8) { throw }
            Start-Sleep -Milliseconds 400
        }
    }
    return $false
}

$removedTask = $false
$removedShortcut = $false
$removedProtocol = $false
$removedData = $false
$removedInstall = $false
$errors = @()

try {
    $resolvedArtifacts = Assert-PlainPath $ArtifactsRoot
    if (-not $InstallRoot) { throw 'A verified portable install is required; source checkout cleanup is refused.' }
    $resolvedInstall = ''
    if ($InstallRoot) {
        $resolvedInstall = Assert-PlainPath $InstallRoot
        Assert-NotSourceRepo $resolvedInstall
        $exe = Join-Path $resolvedInstall 'Union MCP.exe'
        $hasRuntime = (Test-Path -LiteralPath (Join-Path $resolvedInstall 'runtime')) -or
            (Test-Path -LiteralPath (Join-Path $resolvedInstall 'versions')) -or
            (Test-Path -LiteralPath (Join-Path $resolvedInstall 'current.txt'))
        if (-not (Test-Path -LiteralPath $exe) -or -not $hasRuntime) {
            throw 'InstallRoot does not match a verified portable Union MCP installation.'
        }
    }
    Assert-NotSourceRepo $resolvedArtifacts
    $standardData = Test-SamePath $resolvedArtifacts (Join-Path $resolvedInstall 'data')
    $legacyData = Test-SamePath $resolvedInstall (Join-Path $resolvedArtifacts 'updates\portable')
    if ($legacyData) { Assert-NoSourceAncestor $resolvedArtifacts }
    $expectedStartup = Join-Path $resolvedArtifacts 'union-autostart.json'
    $updateFile = Join-Path $resolvedArtifacts 'union-update.json'
    if ((-not $standardData -and -not $legacyData) -or -not (Test-Path -LiteralPath $updateFile -PathType Leaf)) {
        throw 'ArtifactsRoot does not belong to the verified portable installation.'
    }
    $null = Assert-PlainPath $updateFile
    $update = Get-Content -LiteralPath $updateFile -Raw -Encoding UTF8 | ConvertFrom-Json
    if (-not (Test-SamePath ([string]$update.portable_root) $resolvedInstall) -or
        -not (Test-SamePath ([string]$update.startup_config) $expectedStartup) -or
        ($AutostartPath -and -not (Test-SamePath $AutostartPath $expectedStartup))) {
        throw 'Portable installation metadata does not match its data or startup configuration.'
    }

    if ($WaitPid -gt 0 -and $WaitPid -ne $PID) {
        $deadline = [DateTime]::UtcNow.AddSeconds(15)
        while ([DateTime]::UtcNow -lt $deadline) {
            if (-not (Get-Process -Id $WaitPid -ErrorAction SilentlyContinue)) { break }
            Start-Sleep -Milliseconds 200
        }
        if (Get-Process -Id $WaitPid -ErrorAction SilentlyContinue) { throw 'Dashboard shutdown could not be confirmed; cleanup was not started.' }
        Start-Sleep -Milliseconds 350
    }

    if (-not $SkipTask) {
        if ($TaskName -notmatch '^Union MCP(?: [A-Za-z0-9-]+)?$') { throw 'Invalid scheduled task name.' }
        try {
            Import-Module (Join-Path $PSHOME 'Modules\ScheduledTasks\ScheduledTasks.psd1')
            $existing = Get-ScheduledTask -TaskName $TaskName -TaskPath '\' -ErrorAction SilentlyContinue
            if ($existing -and $existing.Description -eq 'Union MCP: current-user services and private tunnels.' -and $existing.Actions.Count -eq 1) {
                if (Test-OwnedTaskAction $existing.Actions[0] $resolvedInstall $expectedStartup) {
                    Unregister-ScheduledTask -TaskName $TaskName -TaskPath '\' -Confirm:$false
                    $removedTask = $true
                }
            }
        } catch {
            $errors += "task: $($_.Exception.Message)"
        }
    }

    if (-not $SkipShortcut) {
        try {
            $lnkPath = if ($ShortcutPath) { Assert-PlainPath $ShortcutPath } else {
                Join-Path ([Environment]::GetFolderPath('Programs')) 'Union MCP.lnk'
            }
            if ((Test-Path -LiteralPath $lnkPath) -and ([IO.Path]::GetFileName($lnkPath) -ieq 'Union MCP.lnk')) {
                $item = Get-Item -LiteralPath $lnkPath -Force
                if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0) {
                    $wsh = New-Object -ComObject WScript.Shell
                    $lnk = $wsh.CreateShortcut($lnkPath)
                    if (Test-OwnedShortcut $lnk $resolvedInstall $resolvedArtifacts) {
                        [IO.File]::Delete($lnkPath)
                        $removedShortcut = $true
                    }
                }
            }
        } catch {
            $errors += "shortcut: $($_.Exception.Message)"
        }
    }

    if (-not $SkipProtocol) {
        if ($ProtocolKey -notmatch '^HKCU:\\Software\\Classes\\union-mcp(?:-[A-Za-z0-9-]+)?$') {
            throw 'Invalid protocol registry path.'
        }
        try {
            if (Test-Path -LiteralPath $ProtocolKey) {
                $cmdKey = Join-Path $ProtocolKey 'shell\open\command'
                $cmdVal = if (Test-Path -LiteralPath $cmdKey) { [string](Get-ItemProperty -LiteralPath $cmdKey -ErrorAction SilentlyContinue).'(default)' } else { '' }
                if (Test-OwnedProtocolCommand $cmdVal $resolvedInstall) {
                    Remove-Item -LiteralPath $ProtocolKey -Recurse -Force
                    $removedProtocol = $true
                }
            }
        } catch {
            $errors += "protocol: $($_.Exception.Message)"
        }
    }

    foreach ($part in @('Union MCP.exe', 'current.txt', 'runtime', 'versions')) {
        $target = Join-Path $resolvedInstall $part
        if (Test-Path -LiteralPath $target) {
            if (Remove-WithRetry $target) { $removedInstall = $true }
        }
    }
    if ($RemoveData -and (Test-Path -LiteralPath $resolvedArtifacts)) {
        if (Remove-WithRetry $resolvedArtifacts) { $removedData = $true }
    }
    # Preserve unexpected siblings; remove the owned installation directory only if empty.
    if ((Test-Path -LiteralPath $resolvedInstall -PathType Container) -and
        -not (Get-ChildItem -LiteralPath $resolvedInstall -Force | Select-Object -First 1)) {
        [IO.Directory]::Delete($resolvedInstall, $false)
    }

    [pscustomobject]@{
        ok = ($errors.Count -eq 0)
        removed_task = $removedTask
        removed_shortcut = $removedShortcut
        removed_protocol = $removedProtocol
        removed_data = $removedData
        removed_install = $removedInstall
        errors = $errors
    } | ConvertTo-Json -Depth 4 -Compress
    if ($errors.Count -gt 0) { exit 1 }
    exit 0
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
} finally {
    if ($SelfDelete -and $PSCommandPath) {
        try {
            $tempDir = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\', '/')
            $scriptDir = [IO.Path]::GetFullPath([IO.Path]::GetDirectoryName($PSCommandPath)).TrimEnd('\', '/')
            $scriptName = [IO.Path]::GetFileName($PSCommandPath)
            if ([StringComparer]::OrdinalIgnoreCase.Equals($tempDir, $scriptDir) -and $scriptName -match '^union-uninstall-[a-f0-9]{32}\.ps1$') {
                [IO.File]::Delete($PSCommandPath)
            }
        } catch { }
    }
}
