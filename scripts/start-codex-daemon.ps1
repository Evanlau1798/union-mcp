param([Parameter(Mandatory = $true)][string]$HomePath, [Parameter(Mandatory = $true)][string]$Executable)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
foreach ($value in @($HomePath, $Executable)) {
    if ($value -notmatch '^(?:[A-Za-z]:[\\/]|\\\\[^\\/]+\\[^\\/]+\\)' -or ($value -replace '^[A-Za-z]:', '').Contains(':')) { throw 'Daemon paths must be native absolute paths without alternate streams.' }
}
$HomePath = [IO.Path]::GetFullPath($HomePath)
$Executable = [IO.Path]::GetFullPath($Executable)
if (-not [IO.Directory]::Exists($HomePath) -or -not [IO.File]::Exists($Executable)) { throw 'Configured daemon home and CLI must exist.' }
$info = New-Object Diagnostics.ProcessStartInfo
$info.FileName = $Executable
$info.Arguments = 'app-server daemon start'
$info.WorkingDirectory = $HomePath
$info.EnvironmentVariables['CODEX_HOME'] = $HomePath
$info.UseShellExecute = $false
$info.CreateNoWindow = $true
$info.WindowStyle = [Diagnostics.ProcessWindowStyle]::Hidden
$info.RedirectStandardOutput = $true
$info.RedirectStandardError = $true
$process = New-Object Diagnostics.Process
$process.StartInfo = $info
try {
    if (-not $process.Start()) { throw 'Managed daemon startup could not be dispatched.' }
    $output = $process.StandardOutput.ReadToEndAsync()
    $errorOutput = $process.StandardError.ReadToEndAsync()
    if (-not $process.WaitForExit(30000)) {
        $process.Kill()
        throw 'Managed daemon startup timed out; inspect its native identity before retrying.'
    }
    if ($process.ExitCode -ne 0) { throw 'Managed daemon startup failed; services were not started. Inspect the native daemon logs.' }
    $reply = $output.GetAwaiter().GetResult() | ConvertFrom-Json
    $null = $errorOutput.GetAwaiter().GetResult()
    $socket = Join-Path $HomePath 'app-server-control\app-server-control.sock'
    if ($reply.status -notin @('started', 'alreadyRunning') -or $reply.backend -ne 'pid' -or
        -not $reply.appServerVersion -or -not [StringComparer]::OrdinalIgnoreCase.Equals([string]$reply.socketPath, $socket)) {
        throw 'Managed daemon startup returned no valid local readiness receipt.'
    }
    $reply | ConvertTo-Json -Depth 5 -Compress
} finally { $process.Dispose() }
