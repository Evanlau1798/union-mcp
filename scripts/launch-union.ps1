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
    $cfgObj = [IO.File]::ReadAllText($svcConfig) | ConvertFrom-Json
    $names = @($cfgObj.services | ForEach-Object { $_.name })
    foreach ($svcName in @('union-dashboard', 'union-tray')) {
        if ($names -contains $svcName) {
            & 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe' `
                -NoProfile -NonInteractive -WindowStyle Hidden `
                -File $starter -ConfigPath $svcConfig -ServiceName $svcName | Out-Null
        }
    }
}

if (-not $NoBrowser) {
    Start-Process "http://127.0.0.1:$Port"
}
