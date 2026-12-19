param(
    [Parameter(Mandatory = $true)][ValidateSet('Status', 'Start', 'Stop', 'Restart')][string]$Mode,
    [Parameter(Mandatory = $true)][string]$ConfigPath,
    [string]$ServiceName = '',
    [int]$CallerPid = 0
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
Import-Module (Join-Path $PSHOME 'Modules\CimCmdlets\CimCmdlets.psd1')
if (-not ('UnionServiceIdentity' -as [type])) { Add-Type -Path (Join-Path $PSScriptRoot 'ServiceIdentity.cs') }

function Plain-Path([string]$Value) {
    if ($Value -notmatch '^(?:[A-Za-z]:[\\/]|\\\\[^\\/]+\\[^\\/]+\\)') { throw 'Absolute paths are required.' }
    $full = [IO.Path]::GetFullPath($Value)
    if (($full -replace '^[A-Za-z]:', '').Contains(':')) { throw 'Alternate data streams are not allowed.' }
    $part = $full
    while ($part) {
        if (Test-Path -LiteralPath $part) {
            if (((Get-Item -LiteralPath $part -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
                throw 'Reparse points are not allowed.'
            }
        }
        $part = [IO.Path]::GetDirectoryName($part)
    }
    return $full
}

function Same-Arg([string]$Left, [string]$Right) {
    if ($Left -match '^(?:[A-Za-z]:[\\/]|\\\\)' -and $Right -match '^(?:[A-Za-z]:[\\/]|\\\\)') {
        return [StringComparer]::OrdinalIgnoreCase.Equals([IO.Path]::GetFullPath($Left), [IO.Path]::GetFullPath($Right))
    }
    return [StringComparer]::Ordinal.Equals($Left, $Right)
}

function Has-Args([string[]]$Arguments, [string[]]$Identity) {
    for ($i = 0; $i -le $Arguments.Count - $Identity.Count; $i++) {
        $match = $true
        for ($j = 0; $j -lt $Identity.Count; $j++) {
            if (-not (Same-Arg $Arguments[$i + $j] $Identity[$j])) { $match = $false; break }
        }
        if ($match) { return $true }
    }
    return $false
}

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class UnionManageArguments {
    [DllImport("shell32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern IntPtr CommandLineToArgvW(string command, out int count);
    [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr value);
    public static string[] Parse(string command) {
        int count; var ptr = CommandLineToArgvW(command, out count);
        if (ptr == IntPtr.Zero) throw new InvalidOperationException("Cannot inspect process arguments.");
        try {
            var args = new string[count];
            for (int i = 0; i < count; i++) args[i] = Marshal.PtrToStringUni(Marshal.ReadIntPtr(ptr, i * IntPtr.Size));
            return args;
        } finally { LocalFree(ptr); }
    }
}
'@

function Find-MatchingProcesses($AllProcesses, $Service) {
    return @($AllProcesses | Where-Object {
        $_.ExecutablePath -and (Same-Arg $_.ExecutablePath $Service.executable) -and $_.CommandLine -and
        (Has-Args ([UnionManageArguments]::Parse($_.CommandLine) | Select-Object -Skip 1) $Service.identity_arguments)
    })
}

function Assert-Owner($Row, [string]$Sid, [switch]$AllowExited) {
    try {
        $owner = [UnionServiceIdentity]::Owner($Row.ProcessId, $Row.CreationDate)
    } catch {
        if ($AllowExited -and -not (Get-Process -Id ([int]$Row.ProcessId) -ErrorAction SilentlyContinue)) {
            return $false
        }
        throw
    }
    if ($owner -ne $Sid) {
        throw 'Managed process belongs to another user.'
    }
    return $true
}

function Collect-Tree($AllProcesses, $Root) {
    $members = @{}
    $members[[int]$Root.ProcessId] = $Root
    do {
        $added = 0
        foreach ($row in $AllProcesses) {
            $parent = $members[[int]$row.ParentProcessId]
            if ($parent -and -not $members.ContainsKey([int]$row.ProcessId) -and $row.CreationDate -ge $parent.CreationDate) {
                $members[[int]$row.ProcessId] = $row
                $added++
            }
        }
    } while ($added)
    return $members
}

function Stop-OneService($Config, $Service, [string]$Sid, [int]$CallerPid) {
    $all = @(Get-CimInstance Win32_Process)
    $found = @(Find-MatchingProcesses $all $Service)
    if ($found.Count -gt 1) { throw "Multiple processes match service $($Service.name); refusing to stop blindly." }
    if ($found.Count -eq 0) {
        return [pscustomobject]@{ name = $Service.name; stopped = $true; was_running = $false; previous_pid = $null }
    }
    $root = $found[0]
    $null = Assert-Owner $root $Sid
    $members = Collect-Tree $all $root
    if ($members.Count -gt 512) { throw 'Process tree exceeds safe bound.' }
    if ($CallerPid -gt 0 -and $members.ContainsKey($CallerPid)) { throw 'Refusing to stop a process tree containing the dashboard caller.' }
    if ($members.ContainsKey($PID)) { throw 'Refusing to stop the service controller itself.' }
    foreach ($other in @($Config.services | Where-Object { $_.name -ne $Service.name })) {
        $overlap = @($all | Where-Object {
            $members.ContainsKey([int]$_.ProcessId) -and $_.ExecutablePath -and (Same-Arg $_.ExecutablePath $other.executable) -and $_.CommandLine -and
            (Has-Args ([UnionManageArguments]::Parse($_.CommandLine) | Select-Object -Skip 1) $other.identity_arguments)
        })
        if ($overlap.Count -gt 0) { throw "Managed tree overlaps another registered service: $($other.name)." }
    }
    $alivePids = @()
    foreach ($row in $members.Values) {
        $isRoot = ([int]$row.ProcessId -eq [int]$root.ProcessId)
        if ($isRoot) { continue }
        if (Assert-Owner $row $Sid -AllowExited) {
            $alivePids += [int]$row.ProcessId
        }
    }

    # Stop children first, then root
    $pids = @($alivePids) + @([int]$root.ProcessId)
    foreach ($targetPid in $pids) {
        Stop-Process -Id $targetPid -Force -ErrorAction SilentlyContinue
    }
    $deadline = [DateTime]::UtcNow.AddSeconds(8)
    while ([DateTime]::UtcNow -lt $deadline) {
        $stillAlive = @($pids | Where-Object { Get-Process -Id $_ -ErrorAction SilentlyContinue })
        if ($stillAlive.Count -eq 0) { break }
        Start-Sleep -Milliseconds 150
    }
    $remaining = @($pids | Where-Object { Get-Process -Id $_ -ErrorAction SilentlyContinue })
    if ($remaining.Count -gt 0) { throw "Service $($Service.name) did not exit cleanly." }
    return [pscustomobject]@{ name = $Service.name; stopped = $true; was_running = $true; previous_pid = [int]$root.ProcessId }
}

try {
    $resolvedConfig = Plain-Path $ConfigPath
    $config = [IO.File]::ReadAllText($resolvedConfig) | ConvertFrom-Json
    if (-not $config.services -or $config.services -isnot [array]) { throw 'A nonempty services array is required.' }
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $starter = Join-Path $PSScriptRoot 'start-services.ps1'

    if ($Mode -eq 'Status') {
        $all = @(Get-CimInstance Win32_Process)
        $targets = if ($ServiceName) { @($config.services | Where-Object { $_.name -eq $ServiceName }) } else { @($config.services) }
        $rows = @()
        foreach ($service in $targets) {
            $found = @(Find-MatchingProcesses $all $service)
            $running = $false
            $foundPid = $null
            $ambiguous = $false
            if ($found.Count -eq 1) {
                $owner = [UnionServiceIdentity]::Owner($found[0].ProcessId, $found[0].CreationDate)
                if ($owner -eq $sid) {
                    $running = $true
                    $foundPid = [int]$found[0].ProcessId
                }
            } elseif ($found.Count -gt 1) {
                $ambiguous = $true
            }
            $rows += [pscustomobject]@{
                name = $service.name
                running = $running
                pid = $foundPid
                ambiguous = $ambiguous
                ready_port = if ($service.PSObject.Properties['ready_port']) { $service.ready_port } else { $null }
            }
        }
        [pscustomobject]@{ services = $rows } | ConvertTo-Json -Depth 5 -Compress
        exit 0
    }

    if (-not $ServiceName) { throw 'ServiceName is required for Start, Stop, and Restart.' }
    $selected = @($config.services | Where-Object { $_.name -eq $ServiceName })
    if ($selected.Count -ne 1) { throw "Service not found in configuration: $ServiceName" }
    $service = $selected[0]

    if ($Mode -eq 'Stop') {
        $stopped = Stop-OneService $config $service $sid $CallerPid
        $stopped | ConvertTo-Json -Depth 5 -Compress
        exit 0
    }

    if ($Mode -eq 'Restart') {
        $null = Stop-OneService $config $service $sid $CallerPid
    }

    # Start (detached sibling via hardened start-services.ps1)
    $startOutput = & $starter -ConfigPath $resolvedConfig -ServiceName $ServiceName
    if ($LASTEXITCODE -ne 0) { throw "Failed to start service $ServiceName." }
    $parsed = $startOutput | ConvertFrom-Json
    if ($parsed.status -eq 'already_starting') { throw 'Another service startup is in progress.' }
    if (@($parsed.services).Count -ne 1 -or $parsed.services[0].name -ne $ServiceName) { throw 'Missing service startup receipt.' }
    [pscustomobject]@{
        name = $ServiceName
        started = $true
        result = $parsed
    } | ConvertTo-Json -Depth 6 -Compress
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
}
