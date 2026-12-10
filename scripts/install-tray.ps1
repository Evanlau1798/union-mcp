param(
    [string]$ArtifactsRoot = '',
    [int]$Port = 28330,
    [string]$NodeExecutable = '',
    [string]$ShortcutPath = '',
    [string]$TaskName = 'Union MCP',
    [switch]$SkipAuth,
    [switch]$SkipAutostart,
    [switch]$SkipShortcut,
    [switch]$NoStart
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)

$repoRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
if (-not $ArtifactsRoot) { $ArtifactsRoot = Join-Path $repoRoot '.artifacts' }
$ArtifactsRoot = [IO.Path]::GetFullPath($ArtifactsRoot)

if (-not $NodeExecutable) {
    $cmd = Get-Command node.exe -ErrorAction SilentlyContinue
    if ($cmd) { $NodeExecutable = $cmd.Source }
    elseif ([IO.File]::Exists('C:\Program Files\nodejs\node.exe')) { $NodeExecutable = 'C:\Program Files\nodejs\node.exe' }
    else { throw 'node.exe was not found; pass -NodeExecutable explicitly.' }
}
$NodeExecutable = [IO.Path]::GetFullPath($NodeExecutable)

$dashEntry = Join-Path $repoRoot 'dist\dashboard.js'
$trayExe = Join-Path $repoRoot 'dist\union-tray.exe'
if (-not [IO.File]::Exists($dashEntry) -or -not [IO.File]::Exists($trayExe)) {
    throw 'Build artifacts missing (dist\dashboard.js or dist\union-tray.exe). Run "npm.cmd run build" and "npm.cmd run dashboard:build" first.'
}

$dashDir = Join-Path $ArtifactsRoot 'dashboard'
$logsDir = Join-Path $ArtifactsRoot 'logs'
[void][IO.Directory]::CreateDirectory($dashDir)
[void][IO.Directory]::CreateDirectory($logsDir)

$authPath = Join-Path $dashDir 'auth.json'
$dbPath = Join-Path $dashDir 'telemetry.sqlite'
$statusPath = Join-Path $dashDir 'tray-status.json'
$dashConfigPath = Join-Path $dashDir 'config.json'
$autostartPath = Join-Path $ArtifactsRoot 'union-autostart.json'
$managedPath = Join-Path $dashDir 'managed-services.json'
$dashboardUrl = "http://127.0.0.1:$Port"

if (-not [IO.File]::Exists($dashConfigPath)) {
    $dashCfg = [ordered]@{
        port = $Port
        db_path = $dbPath
        auth_path = $authPath
        autostart_path = $autostartPath
        managed_services_path = $managedPath
        artifacts_root = $ArtifactsRoot
    }
    [IO.File]::WriteAllText($dashConfigPath, ($dashCfg | ConvertTo-Json -Depth 4) + "`r`n", (New-Object Text.UTF8Encoding($false)))
}

if (-not $SkipAuth -and -not [IO.File]::Exists($authPath)) {
    $env:UNION_MCP_DASHBOARD_CONFIG = $dashConfigPath
    & $NodeExecutable $dashEntry 'init-auth'
    if ($LASTEXITCODE -ne 0) { throw 'Dashboard credential initialization failed.' }
}

function Upsert-ServiceConfig([string]$FilePath, [object[]]$Entries) {
    $existing = @{ services = @() }
    if ([IO.File]::Exists($FilePath)) {
        $parsed = [IO.File]::ReadAllText($FilePath) | ConvertFrom-Json
        if ($parsed.PSObject.Properties['codex_daemon'] -and $null -ne $parsed.codex_daemon) {
            $existing['codex_daemon'] = $parsed.codex_daemon
        }
        if ($parsed.PSObject.Properties['services'] -and $parsed.services) {
            $existing['services'] = @($parsed.services)
        }
    }
    $entryNames = @($Entries | ForEach-Object { $_.name })
    $kept = @($existing['services'] | Where-Object { $entryNames -notcontains $_.name })
    $existing['services'] = @($kept) + @($Entries)
    $temp = "$FilePath.$([Guid]::NewGuid().ToString('N')).tmp"
    try {
        [IO.File]::WriteAllText($temp, ($existing | ConvertTo-Json -Depth 8) + "`r`n", (New-Object Text.UTF8Encoding($false)))
        if ([IO.File]::Exists($FilePath)) {
            [IO.File]::Replace($temp, $FilePath, [System.Management.Automation.Language.NullString]::Value)
        } else {
            [IO.File]::Move($temp, $FilePath)
        }
        $temp = $null
    } finally {
        if ($temp -and [IO.File]::Exists($temp)) { try { [IO.File]::Delete($temp) } catch { } }
    }
}

$dashLauncher = Join-Path $dashDir 'start-dashboard.ps1'
$psQuote = { param([string]$s) "'" + $s.Replace("'", "''") + "'" }
$launcherBody = @(
    "`$ErrorActionPreference = 'Stop'"
    "`$env:UNION_MCP_DASHBOARD_CONFIG = $(& $psQuote $dashConfigPath)"
    "& $(& $psQuote $NodeExecutable) $(& $psQuote $dashEntry)"
) -join "`r`n"
[IO.File]::WriteAllText($dashLauncher, $launcherBody + "`r`n", (New-Object Text.UTF8Encoding($false)))

$powershell = 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe'
$dashService = [ordered]@{
    name = 'union-dashboard'
    executable = $powershell
    arguments = @('-NoProfile', '-ExecutionPolicy', 'RemoteSigned', '-File', $dashLauncher)
    identity_arguments = @('-File', $dashLauncher)
    working_directory = $repoRoot
    stdout = (Join-Path $logsDir 'dashboard.out.log')
    stderr = (Join-Path $logsDir 'dashboard.err.log')
    ready_port = $Port
}

$trayArgs = @(
    '--status-file', $statusPath,
    '--config-path', $managedPath,
    '--dashboard-url', $dashboardUrl,
    '--scripts-dir', $PSScriptRoot,
    '--service-name', 'union-dashboard'
)
$trayService = [ordered]@{
    name = 'union-tray'
    executable = $trayExe
    arguments = $trayArgs
    identity_arguments = @('--status-file', $statusPath)
    working_directory = $repoRoot
    stdout = (Join-Path $logsDir 'tray.out.log')
    stderr = (Join-Path $logsDir 'tray.err.log')
}

Upsert-ServiceConfig -FilePath $managedPath -Entries @($dashService, $trayService)
Upsert-ServiceConfig -FilePath $autostartPath -Entries @($dashService, $trayService)

$taskResult = $null
if (-not $SkipAutostart) {
    $autostartInstaller = Join-Path $PSScriptRoot 'install-autostart.ps1'
    $taskRaw = & $powershell -NoProfile -NonInteractive -File $autostartInstaller -ConfigPath $autostartPath -TaskName $TaskName
    if ($LASTEXITCODE -ne 0) { throw 'Failed to register Windows logon autostart task.' }
    $taskResult = $taskRaw | ConvertFrom-Json
}

$createdShortcut = $null
if (-not $SkipShortcut) {
    if (-not $ShortcutPath) {
        $startMenu = [Environment]::GetFolderPath('Programs')
        $ShortcutPath = Join-Path $startMenu 'Union MCP.lnk'
    }
    $ShortcutPath = [IO.Path]::GetFullPath($ShortcutPath)
    [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($ShortcutPath))
    $launchScript = Join-Path $PSScriptRoot 'launch-union.ps1'
    $wsh = New-Object -ComObject WScript.Shell
    $lnk = $wsh.CreateShortcut($ShortcutPath)
    $lnk.TargetPath = $powershell
    $lnk.Arguments = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$launchScript`" -ArtifactsRoot `"$ArtifactsRoot`""
    $lnk.WorkingDirectory = $repoRoot
    $lnk.IconLocation = "$trayExe,0"
    $lnk.Description = 'Union MCP Dashboard and System Tray'
    $lnk.Save()
    $createdShortcut = $ShortcutPath
}

function Invoke-DetachedStarter([string]$PowerShellExe, [string]$StarterScript, [string]$ConfigFile, [string]$SvcName) {
    $tmpOut = Join-Path ([IO.Path]::GetTempPath()) ("union-tray-start-" + [Guid]::NewGuid().ToString('N') + ".out.log")
    $tmpErr = Join-Path ([IO.Path]::GetTempPath()) ("union-tray-start-" + [Guid]::NewGuid().ToString('N') + ".err.log")
    $quoteArg = {
        param([string]$v)
        '"' + [regex]::Replace($v, '(\\*)("|$)', {
            param($m)
            $slashes = $m.Groups[1].Value
            if ($m.Groups[2].Value -eq '"') { return $slashes + $slashes + '\"' }
            return $slashes + $slashes
        }) + '"'
    }
    $argLine = @(
        '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden',
        '-File', (& $quoteArg $StarterScript),
        '-ConfigPath', (& $quoteArg $ConfigFile),
        '-ServiceName', (& $quoteArg $SvcName)
    ) -join ' '
    try {
        $proc = Start-Process -FilePath $PowerShellExe -ArgumentList $argLine -WindowStyle Hidden -Wait -PassThru -RedirectStandardOutput $tmpOut -RedirectStandardError $tmpErr
        $readShared = {
            param([string]$p)
            if (-not [IO.File]::Exists($p)) { return '' }
            $fs = [IO.File]::Open($p, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite)
            try {
                $sr = New-Object IO.StreamReader($fs, [Text.Encoding]::UTF8)
                try { return $sr.ReadToEnd() } finally { $sr.Dispose() }
            } finally { $fs.Dispose() }
        }
        $outText = & $readShared $tmpOut
        $errText = & $readShared $tmpErr
        if ($proc.ExitCode -ne 0) {
            $detail = if ($errText.Trim()) { $errText.Trim() } else { "exit code $($proc.ExitCode)" }
            throw "Failed to start ${SvcName}: $detail"
        }
        return $outText
    } finally {
        foreach ($tmp in @($tmpOut, $tmpErr)) {
            if ([IO.File]::Exists($tmp)) { try { [IO.File]::Delete($tmp) } catch { } }
        }
    }
}

$started = @()
if (-not $NoStart) {
    $starter = Join-Path $PSScriptRoot 'start-services.ps1'
    foreach ($svcName in @('union-dashboard', 'union-tray')) {
        $raw = Invoke-DetachedStarter -PowerShellExe $powershell -StarterScript $starter -ConfigFile $managedPath -SvcName $svcName
        $started += ($raw | ConvertFrom-Json)
    }
}

[pscustomobject]@{
    dashboard_url = $dashboardUrl
    dashboard_config = $dashConfigPath
    autostart_config = $autostartPath
    managed_services = $managedPath
    shortcut_path = $createdShortcut
    autostart_task = $taskResult
    started = $started
} | ConvertTo-Json -Depth 6 -Compress
