param(
    [string]$ArtifactsRoot = '',
    [int]$Port = 28330,
    [switch]$NoBrowser
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)

$repoRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
if (-not $ArtifactsRoot) { $ArtifactsRoot = Join-Path $repoRoot '.artifacts' }
$ArtifactsRoot = [IO.Path]::GetFullPath($ArtifactsRoot)
$dashDir = Join-Path $ArtifactsRoot 'dashboard'
$configFile = Join-Path $dashDir 'config.json'
if ([IO.File]::Exists($configFile)) {
    try {
        $parsed = [IO.File]::ReadAllText($configFile) | ConvertFrom-Json
        if ($parsed.port -and $parsed.port -ge 1024 -and $parsed.port -le 65535) { $Port = [int]$parsed.port }
    } catch { }
}

$managedPath = Join-Path $dashDir 'managed-services.json'
$autostartPath = Join-Path $ArtifactsRoot 'union-autostart.json'
$svcConfig = if ([IO.File]::Exists($managedPath)) { $managedPath } elseif ([IO.File]::Exists($autostartPath)) { $autostartPath } else { '' }
$starter = Join-Path $PSScriptRoot 'start-services.ps1'

if ($svcConfig -and [IO.File]::Exists($starter)) {
    $powershell = 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe'
    $quoteArg = {
        param([string]$v)
        '"' + [regex]::Replace($v, '(\\*)("|$)', {
            param($m)
            $slashes = $m.Groups[1].Value
            if ($m.Groups[2].Value -eq '"') { return $slashes + $slashes + '\"' }
            return $slashes + $slashes
        }) + '"'
    }
    if ([IO.File]::Exists($autostartPath)) {
        $argLine = @('-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-File', (& $quoteArg $starter), '-ConfigPath', (& $quoteArg $autostartPath)) -join ' '
        $null = Start-Process -FilePath $powershell -ArgumentList $argLine -WindowStyle Hidden -Wait -PassThru
    } else {
        $cfgObj = [IO.File]::ReadAllText($svcConfig) | ConvertFrom-Json
        $names = @($cfgObj.services | ForEach-Object { $_.name })
        foreach ($svcName in @('union-dashboard', 'union-tray')) {
            if ($names -contains $svcName) {
                $argLine = @('-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-File', (& $quoteArg $starter), '-ConfigPath', (& $quoteArg $svcConfig), '-ServiceName', (& $quoteArg $svcName)) -join ' '
                $null = Start-Process -FilePath $powershell -ArgumentList $argLine -WindowStyle Hidden -Wait -PassThru
            }
        }
    }
}

if (-not $NoBrowser) {
    Start-Process "http://127.0.0.1:$Port"
}
