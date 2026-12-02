param([Parameter(Mandatory = $true)][string]$ConfigPath, [string]$TaskName = 'Union MCP')
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
Import-Module (Join-Path $PSHOME 'Modules\ScheduledTasks\ScheduledTasks.psd1')
function User-Sid([string]$UserId) {
    if ($UserId -match '^S-1-') { return $UserId }
    return (New-Object Security.Principal.NTAccount($UserId)).Translate([Security.Principal.SecurityIdentifier]).Value
}
try {
    if ($ConfigPath -notmatch '^(?:[A-Za-z]:[\\/]|\\\\[^\\/]+\\[^\\/]+\\)') { throw 'ConfigPath must be an absolute path.' }
    $ConfigPath = (Get-Item -LiteralPath $ConfigPath -ErrorAction Stop).FullName
    if ($TaskName -notmatch '^Union MCP(?: [A-Za-z0-9-]+)?$') { throw 'Use a Union MCP task name.' }
    $starter = (Get-Item -LiteralPath (Join-Path $PSScriptRoot 'start-services.ps1')).FullName
    $powershell = 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe'
    $arguments = '-NoProfile -WindowStyle Hidden -File "' + $starter + '" -ConfigPath "' + $ConfigPath + '"'
    $description = 'Union MCP: current-user services and private tunnels.'
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $action = New-ScheduledTaskAction -Execute $powershell -Argument $arguments -WorkingDirectory ([IO.Path]::GetDirectoryName($starter))
    $trigger = New-ScheduledTaskTrigger -AtLogOn -User $sid
    $principal = New-ScheduledTaskPrincipal -UserId $sid -LogonType Interactive -RunLevel Limited
    $settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
    $existing = Get-ScheduledTask -TaskName $TaskName -TaskPath '\' -ErrorAction SilentlyContinue
    if ($existing) {
        $same = $existing.Description -eq $description -and $existing.Actions.Count -eq 1 -and
            $existing.Actions[0].Execute -eq $powershell -and $existing.Actions[0].Arguments -ceq $arguments -and
            $existing.Actions[0].WorkingDirectory -eq $action.WorkingDirectory -and
            (User-Sid $existing.Principal.UserId) -eq $sid -and
            $existing.Principal.LogonType -eq $principal.LogonType -and $existing.Principal.RunLevel -eq $principal.RunLevel -and
            $existing.Triggers.Count -eq 1 -and $existing.Triggers[0].CimClass.CimClassName -eq 'MSFT_TaskLogonTrigger' -and
            (User-Sid $existing.Triggers[0].UserId) -eq $sid -and $existing.Triggers[0].Enabled
        foreach ($field in @('StartBoundary', 'EndBoundary', 'Delay', 'ExecutionTimeLimit')) {
            if ([string]$existing.Triggers[0].$field -ne [string]$trigger.$field) { $same = $false }
        }
        if ($existing.Triggers[0].Repetition.Interval -or $existing.Triggers[0].Repetition.Duration -or $existing.Triggers[0].Repetition.StopAtDurationEnd) { $same = $false }
        foreach ($field in @('Enabled', 'MultipleInstances', 'StartWhenAvailable', 'DisallowStartIfOnBatteries', 'StopIfGoingOnBatteries', 'ExecutionTimeLimit', 'RestartCount', 'RestartInterval', 'AllowDemandStart', 'AllowHardTerminate', 'RunOnlyIfIdle', 'RunOnlyIfNetworkAvailable', 'WakeToRun', 'Hidden', 'Volatile', 'DeleteExpiredTaskAfter', 'Priority', 'Compatibility')) {
            if ([string]$existing.Settings.$field -ne [string]$settings.$field) { $same = $false }
        }
        if (-not $same) { throw 'Refusing to overwrite an unrelated or differently configured task.' }
    } else {
        Register-ScheduledTask -TaskName $TaskName -TaskPath '\' -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description $description | Out-Null
    }
    [pscustomobject]@{ task_name = $TaskName; logon_user = $sid; duplicate_policy = 'IgnoreNew'; config = $ConfigPath } | ConvertTo-Json -Compress
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
}
