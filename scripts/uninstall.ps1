param(
    [Parameter(Mandatory = $true)][string]$ArtifactsRoot,
    [string]$InstallRoot = '',
    [string]$AutostartPath = '',
    [int]$WaitPid = 0,
    [string]$TaskName = 'Union MCP',
    [string]$ShortcutPath = '',
    [string]$ProtocolKey = 'HKCU:\Software\Classes\union-mcp',
    [switch]$RemoveData,
    [switch]$InspectData,
    [ValidatePattern('^[a-f0-9]{32}$')][string]$MaintenanceId,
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
    if ((Test-SamePath ([string]$Shortcut.TargetPath) (Join-Path $Install 'Union MCP.exe')) -and (!$Shortcut.Arguments -or $Shortcut.Arguments -eq 'control')) { return $true }
    if (-not (Test-SamePath ([string]$Shortcut.TargetPath) (Join-Path $PSHOME 'powershell.exe'))) { return $false }
    $match = [regex]::Match([string]$Shortcut.Arguments, '^-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "([^"]+)" -ArtifactsRoot "([^"]+)"$', 'IgnoreCase')
    return $match.Success -and (Test-OwnedStarter $match.Groups[1].Value $Install 'launch-union.ps1') -and
        (Test-SamePath $match.Groups[2].Value $Artifacts)
}

# Only application-owned files are eligible for irreversible removal.
function Measure-OwnedData($Dir) {
    $folders = '^(dashboard|logs|clients(?:/[0-9.]+)?|channels(?:/[a-z0-9_-]+(?:/(?:logs|state))?)?)$'
    $files = @(
        '^union-(?:update|autostart)\.json$','^union-autostart\.json\.update\.lock$',
        '^dashboard/(?:auth|config|managed-services|language|site-theme|tray-status|update-job|update-notes|lan-update|google-desktop)\.json$',
        '^dashboard/(?:start-dashboard\.ps1|cloudflare-api-key\.dpapi|(?:work|telemetry)\.sqlite(?:-wal|-shm|-journal)?)$',
        '^logs/(?:union-)?(?:dashboard|tray)\.(?:out|err)\.log$',
        '^clients/[0-9.]+/(?:cloudflared|openai-tunnel-client|tunnel-client)\.exe$',
        '^channels/[a-z0-9_-]+/(?:start-(?:http|stdio)\.ps1|(?:cloudflare-tunnel|openai-api-key)\.dpapi|openai-tunnel\.yaml|union-http\.json)$',
        '^channels/[a-z0-9_-]+/(?:logs/)?(?:http|cloudflared|openai-tunnel)\.(?:out|err)\.log$',
        '^channels/[a-z0-9_-]+/state/(?:state\.json|maintenance\.sqlite(?:-wal|-shm|-journal)?)$'
    ) -join '|'
    $todo = [Collections.Generic.Stack[string]]::new()
    $todo.Push($Dir)
    $total = 0L
    $known = $true
    while ($todo.Count) {
        foreach ($entry in (Get-ChildItem -LiteralPath $todo.Pop() -Force)) {
            $relative = $entry.FullName.Substring($Dir.Length + 1).Replace('\','/')
            if ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) { $known = $false; continue }
            if ($legacyData -and $relative -match '^updates/portable/(?:runtime|versions|Union MCP\.exe|current\.txt)$') { continue }
            if ($entry.PSIsContainer) {
                if ($legacyData -and $relative -in @('updates','updates/portable')) { $todo.Push($entry.FullName); continue }
                if ($relative -notmatch $folders) { $known = $false; continue }
                $todo.Push($entry.FullName)
            } elseif ($relative -match $files) { $total += $entry.Length }
            else { $known = $false }
        }
    }
    return @{known=$known; bytes=$total}
}

function SignedManifest($stage) {
    if ((Get-Item -LiteralPath (Join-Path $stage 'manifest.json')).Length -gt 4096 -or (Get-Item -LiteralPath (Join-Path $stage 'manifest.sig')).Length -gt 512) { throw 'size' }
    $data = [IO.File]::ReadAllBytes((Join-Path $stage 'manifest.json'))
    $sig = [IO.File]::ReadAllBytes((Join-Path $stage 'manifest.sig'))
    $rsa = New-Object Security.Cryptography.RSACryptoServiceProvider
    $rsa.PersistKeyInCsp = $false
    try {
        $rsa.FromXmlString('<RSAKeyValue><Modulus>o+5IklAcBODAhIu/tKToQANBk5z4EcRa87NMDVe6mu/3xsL93e0ms75j8ht14xUchxE6+s2KBacpRwFeY2ISKXblVO+K6fRxcscEfDg9DDtykDlHs4psniIN7wSGEPsxfI8oRlC0jrEpyjGlf1DM9G1yRjK7pfytpVSDsvc5Fty6gkK2fAzVLt6inkkeLanpQ/3w5LyYFD9VnfbePz8J7/Xt5UErQItWvd0N6rFC+XtIyoRFn3gN5C/PpWAiXKDxHmMeaYblu4NjVKHuXgtVQ5J2T2//wyJCBH9e9ieayU2nLx/Liw50xM4xGn+iUsyvrvtFp8EifZ5LCQ3PY+JhTzotJUXhp8MtwtZaNp7reP2ApPfWw1Z2WkrCuSpu/QVaLdErBeL5yKFHDp9EZLYEj0TWxkdZAGQBKDJur8q+oUUeYLVlPPU7RTPy8v524jKCbJolOQxZkH3G+j2JFA7YEWKqXuFGCQL5I70mOQ02J9RFCc0iUVVrJOfXWYbg2DHR</Modulus><Exponent>AQAB</Exponent></RSAKeyValue>')
        if (-not $rsa.VerifyData($data, 'SHA256', $sig)) { throw 'Invalid signature' }
    } finally { $rsa.Dispose() }
    $manifest = [Text.Encoding]::UTF8.GetString($data) | ConvertFrom-Json
    return $manifest
}
function AssertCache($cache) {
    $manifest = SignedManifest $cache
    $zip = Join-Path $cache 'Union-MCP-win-x64.zip'
    if ($manifest.file -cne 'Union-MCP-win-x64.zip' -or $manifest.size -gt 157286400 -or (Get-Item -LiteralPath $zip).Length -ne $manifest.size -or
        (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $manifest.sha256) { throw 'cache' }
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

    $ownedLock = $expectedStartup + '.update.lock'
    if ($MaintenanceId -and [IO.File]::ReadAllText($ownedLock) -cne $MaintenanceId) { throw 'Maintenance lock changed.' }
    if ($WaitPid -gt 0 -and $WaitPid -ne $PID) {
        $deadline = [DateTime]::UtcNow.AddSeconds(15)
        while ([DateTime]::UtcNow -lt $deadline) {
            if (-not (Get-Process -Id $WaitPid -ErrorAction SilentlyContinue)) { break }
            Start-Sleep -Milliseconds 200
        }
        if (Get-Process -Id $WaitPid -ErrorAction SilentlyContinue) { throw 'Dashboard shutdown could not be confirmed; cleanup was not started.' }
        Start-Sleep -Milliseconds 350
    }

    if ($RemoveData -or $InspectData) {
        $inventory = Measure-OwnedData $resolvedArtifacts
        if ($InspectData) { $inventory | ConvertTo-Json -Compress; return }
        if (!$inventory.known) { throw 'Unrecognized or shared data. Keep the data and check the folder.' }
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
            if ([IO.Path]::GetFileName($lnkPath) -ieq 'Union MCP.lnk') {
                $folder = [IO.Path]::GetDirectoryName($lnkPath)
                $maintenance = Join-Path $resolvedInstall 'Union-Maintenance.ps1'
                $expectedArgs = '-NoProfile -ExecutionPolicy Bypass -File "' + $maintenance + '"'
                if ([IO.Directory]::Exists($folder)) {
                    foreach ($link in [IO.Directory]::GetFiles($folder,'Union MCP *.lnk')) {
                        $null = Assert-PlainPath $link
                        $wsh = New-Object -ComObject WScript.Shell
                        $entry = $wsh.CreateShortcut($link)
                        if ($entry.TargetPath -eq 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe' -and
                            $entry.Arguments -eq $expectedArgs -and $entry.Description -eq [IO.Path]::GetFileNameWithoutExtension($link)) {
                            [IO.File]::Delete($link)
                            $removedShortcut = $true
                        }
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

    if ($MaintenanceId -and [IO.File]::ReadAllText($ownedLock) -cne $MaintenanceId) { throw 'Maintenance lock changed.' }
    foreach ($part in @('Union MCP.exe', 'current.txt', 'runtime', 'versions')) {
        $target = Join-Path $resolvedInstall $part
        if (Test-Path -LiteralPath $target) {
            if (Remove-WithRetry $target) { $removedInstall = $true }
        }
    }
    $maintenance = Join-Path $resolvedInstall 'Union-Maintenance.ps1'
    if ([IO.File]::Exists($maintenance)) {
        $null = Assert-PlainPath $maintenance
        if ([IO.File]::ReadAllText($maintenance).StartsWith('# Union MCP managed maintenance v1'+[Environment]::NewLine)) { [IO.File]::Delete($maintenance) }
    }
    $cache = Join-Path $resolvedInstall 'repair-cache'
    if ([IO.Directory]::Exists($cache)) {
        $null = Assert-PlainPath $cache
        $parts = 'manifest.json','manifest.sig','Union-MCP-win-x64.zip'
        $owned = $false
        try {
            foreach ($part in $parts) { $null = Assert-PlainPath (Join-Path $cache $part) }
            AssertCache $cache
            $owned = $true
        } catch { $owned = $false }
        if ($owned) {
            foreach ($part in $parts) { [IO.File]::Delete((Join-Path $cache $part)) }
            if (![IO.Directory]::GetFileSystemEntries($cache).Length) { [IO.Directory]::Delete($cache,$false) }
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
    if ($MaintenanceId) {
        if ($ownedLock -and [IO.File]::Exists($ownedLock) -and [IO.File]::ReadAllText($ownedLock) -ceq $MaintenanceId) { [IO.File]::Delete($ownedLock) }
    }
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
