param(
    [Parameter(Mandatory = $true)][string]$ConfigPath,
    [string]$ServiceName = ''
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
Import-Module (Join-Path $PSHOME 'Modules\CimCmdlets\CimCmdlets.psd1')
if (-not ('UnionServiceIdentity' -as [type])) { Add-Type -Path (Join-Path $PSScriptRoot 'ServiceIdentity.cs') }

function Absolute-Path([string]$Value) {
    if ($Value -notmatch '^(?:[A-Za-z]:[\\/]|\\\\[^\\/]+\\[^\\/]+\\)') { throw 'All paths must be native absolute paths.' }
    return [IO.Path]::GetFullPath($Value)
}

function Local-Executable([string]$Value) {
    if ($Value -notmatch '^[A-Za-z]:[\\/]') { throw 'Service executables must use local drive paths.' }
    $full = [IO.Path]::GetFullPath($Value)
    if (($full -replace '^[A-Za-z]:', '').Contains(':')) { throw 'Executable alternate streams are not allowed.' }
    if ([IO.DriveInfo]::new([IO.Path]::GetPathRoot($full)).DriveType -eq [IO.DriveType]::Network) { throw 'Service executables cannot use mapped network drives.' }
    $part = $full
    while ($part) {
        if ([IO.File]::Exists($part) -or [IO.Directory]::Exists($part)) {
            if (([IO.File]::GetAttributes($part) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'Reparse points are not allowed in executable paths.' }
        }
        $part = [IO.Path]::GetDirectoryName($part)
    }
    return $full
}

function Assert-ExecutableDigest($Service) {
    if (-not $Service.PSObject.Properties['executable_sha256']) { return }
    $expected = [string]$Service.executable_sha256
    if ($expected -notmatch '^[0-9a-fA-F]{64}$') { throw 'Executable SHA-256 must contain 64 hexadecimal characters.' }
    $stream = [IO.File]::OpenRead($Service.executable)
    $sha = [Security.Cryptography.SHA256]::Create()
    try { $actual = ([BitConverter]::ToString($sha.ComputeHash($stream))).Replace('-', '') }
    finally { $sha.Dispose(); $stream.Dispose() }
    if (-not [StringComparer]::OrdinalIgnoreCase.Equals($actual, $expected)) { throw "Executable digest does not match the approved SHA-256: $($Service.name)." }
}

function Same-Argument([string]$Left, [string]$Right) {
    if ($Left -match '^(?:[A-Za-z]:[\\/]|\\\\)' -and $Right -match '^(?:[A-Za-z]:[\\/]|\\\\)') {
        return [StringComparer]::OrdinalIgnoreCase.Equals((Absolute-Path $Left), (Absolute-Path $Right))
    }
    return [StringComparer]::Ordinal.Equals($Left, $Right)
}

function Contains-Arguments([string[]]$Arguments, [string[]]$Identity) {
    for ($i = 0; $i -le $Arguments.Count - $Identity.Count; $i++) {
        $match = $true
        for ($j = 0; $j -lt $Identity.Count; $j++) {
            if (-not (Same-Argument $Arguments[$i + $j] $Identity[$j])) { $match = $false; break }
        }
        if ($match) { return $true }
    }
    return $false
}

function Quote-Argument([string]$Value) {
    return '"' + [regex]::Replace($Value, '(\\*)("|$)', {
        param($m)
        $slashes = $m.Groups[1].Value
        if ($m.Groups[2].Value -eq '"') { return $slashes + $slashes + '\"' }
        return $slashes + $slashes
    }) + '"'
}

function Plain-LogPath([string]$Value) {
    if (($Value -replace '^[A-Za-z]:', '').Contains(':')) { throw 'Log path overlaps an alternate stream; streams are not allowed.' }
    $part = $Value
    while ($part) {
        try {
            if (([IO.File]::GetAttributes($part) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'Reparse points are not allowed in log paths.' }
        } catch [IO.FileNotFoundException] { } catch [IO.DirectoryNotFoundException] { }
        $part = [IO.Path]::GetDirectoryName($part)
    }
}

function Target-Key([string]$Value) {
    $parent = [IO.Path]::GetDirectoryName($Value)
    if ($parent -and [IO.Directory]::Exists($parent)) {
        return [UnionStartupArguments]::FileIdentity($parent) + ':' + [IO.Path]::GetFileName($Value)
    }
}

$mutex = $null
$held = $false
try {
    Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class UnionStartupArguments {
    [DllImport("shell32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern IntPtr CommandLineToArgvW(string command, out int count);
    [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr value);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern SafeFileHandle CreateFile(string path, uint access, uint share, IntPtr attributes, uint mode, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError=true)]
    static extern bool GetFileInformationByHandle(SafeFileHandle handle, out FileInfo info);
    [StructLayout(LayoutKind.Sequential)] struct FileInfo {
        public uint attributes;
        public System.Runtime.InteropServices.ComTypes.FILETIME created, accessed, written;
        public uint volume, sizeHigh, sizeLow, links, indexHigh, indexLow;
    }
    public static string FileIdentity(string path) {
        using(var handle=CreateFile(path,0,7,IntPtr.Zero,3,0x02000000,IntPtr.Zero)) {
            FileInfo info;
            if(handle.IsInvalid || !GetFileInformationByHandle(handle,out info)) throw new IOException("Cannot verify filesystem identity.");
            return String.Format("{0:X8}:{1:X8}{2:X8}",info.volume,info.indexHigh,info.indexLow);
        }
    }
    public static string[] Parse(string command) {
        int count; var pointer=CommandLineToArgvW(command, out count);
        if(pointer==IntPtr.Zero) throw new InvalidOperationException("Cannot inspect process arguments.");
        try { var values=new string[count];
            for(int i=0;i<count;i++) values[i]=Marshal.PtrToStringUni(Marshal.ReadIntPtr(pointer,i*IntPtr.Size));
            return values;
        } finally { LocalFree(pointer); }
    }
}
'@
    $ConfigPath = Absolute-Path $ConfigPath
    $config = [IO.File]::ReadAllText($ConfigPath) | ConvertFrom-Json
    if (-not $config.services -or $config.services -isnot [array]) { throw 'A nonempty services array is required.' }
    $names = @{}
    $protected = @{}
    $protected[$ConfigPath] = $true
    $daemon = $null
    $daemonStarter = Join-Path $PSScriptRoot 'start-codex-daemon.ps1'
    if ($config.PSObject.Properties['codex_daemon']) {
        $daemon = $config.codex_daemon
        if ($null -eq $daemon -or @($daemon.PSObject.Properties).Count -ne 2 -or
            @($daemon.PSObject.Properties.Name | Where-Object { $_ -notin @('home', 'executable') }).Count) { throw 'codex_daemon requires only home and executable.' }
        foreach ($key in @('home', 'executable')) { $daemon.$key = Absolute-Path $daemon.$key }
        if (-not [IO.Directory]::Exists($daemon.home) -or -not [IO.File]::Exists($daemon.executable)) { throw 'Configured daemon home and CLI must exist.' }
        $protected[$daemon.executable] = $true
        $protected[$daemonStarter] = $true
    }
    foreach ($service in $config.services) {
        if ($service.name -notmatch '^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$' -or $names.ContainsKey($service.name)) { throw 'Service names must be unique identifiers.' }
        $names[$service.name] = $true
        $service.executable = Local-Executable $service.executable
        foreach ($key in @('working_directory', 'stdout', 'stderr')) { $service.$key = Absolute-Path $service.$key }
        if (-not [IO.File]::Exists($service.executable) -or -not [IO.Directory]::Exists($service.working_directory)) { throw 'Executable and working directory must exist.' }
        Assert-ExecutableDigest $service
        $protected[$service.executable] = $true
        foreach ($key in @('stdout', 'stderr')) {
            if (-not [IO.Directory]::Exists([IO.Path]::GetDirectoryName($service.$key))) { throw 'Log parent directories must exist.' }
        }
        foreach ($key in @('arguments', 'identity_arguments')) {
            if ($service.$key -isnot [array] -or $service.$key.Count -eq 0) { throw 'Argument arrays must be nonempty.' }
            foreach ($value in $service.$key) { if ($value -isnot [string]) { throw 'Arguments must be strings.' } }
        }
        if (-not (Contains-Arguments $service.arguments $service.identity_arguments)) { throw 'Service identity must be present in its launch arguments.' }
        foreach ($argument in $service.arguments) {
            if ($argument -match '^(?:[A-Za-z]:[\\/]|\\\\)') { $protected[(Absolute-Path $argument)] = $true }
        }
        if ($null -ne $service.ready_port -and ($service.ready_port -isnot [int] -or $service.ready_port -lt 1 -or $service.ready_port -gt 65535)) { throw 'Invalid readiness port.' }
        if ($service.dpapi_token_file) {
            $service.dpapi_token_file = Absolute-Path $service.dpapi_token_file
            if (-not [IO.File]::Exists($service.dpapi_token_file)) { throw 'Protected token file is missing.' }
            $protected[$service.dpapi_token_file] = $true
        }
        if ($service.PSObject.Properties['dpapi_env_var'] -and $null -ne $service.dpapi_env_var -and $service.dpapi_env_var -ne '') {
            if ($service.dpapi_env_var -notin @('TUNNEL_TOKEN', 'CONTROL_PLANE_API_KEY')) {
                throw 'dpapi_env_var must be TUNNEL_TOKEN or CONTROL_PLANE_API_KEY.'
            }
        }
    }
    $outputs = @{}
    $fileIds = @{}
    $targetKeys = @{}
    foreach ($inputPath in $protected.Keys) {
        if ([IO.File]::Exists($inputPath)) { $fileIds[[UnionStartupArguments]::FileIdentity($inputPath)] = $true }
        $key = Target-Key $inputPath
        if ($key) { $targetKeys[$key] = $true }
    }
    foreach ($service in $config.services) {
        foreach ($key in @('stdout', 'stderr')) {
            $output = $service.$key
            Plain-LogPath $output
            if ($daemon -and $output.StartsWith($daemon.home.TrimEnd('\', '/') + '\', [StringComparison]::OrdinalIgnoreCase)) { throw 'Service logs cannot overwrite the configured Codex home.' }
            if ($protected.ContainsKey($output) -or $outputs.ContainsKey($output)) { throw 'Log path overlaps a protected input or another log.' }
            $targetKey = Target-Key $output
            if ($targetKeys.ContainsKey($targetKey)) { throw 'Log path overlaps a protected filesystem target.' }
            $targetKeys[$targetKey] = $true
            if ([IO.File]::Exists($output)) {
                $fileId = [UnionStartupArguments]::FileIdentity($output)
                if ($fileIds.ContainsKey($fileId)) { throw 'Log path overlaps a protected file identity.' }
                $fileIds[$fileId] = $true
            }
            $outputs[$output] = $true
        }
        foreach ($other in $config.services) {
            if ($service.name -ne $other.name -and $service.executable -eq $other.executable -and
                (Contains-Arguments $service.arguments $other.identity_arguments)) { throw 'Service identities overlap.' }
        }
    }
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $mutex = New-Object Threading.Mutex($false, "Global\UnionMcp.Autostart.$sid")
    $waitMs = if ($ServiceName) { 20000 } else { 0 }
    try { $held = $mutex.WaitOne($waitMs) } catch [Threading.AbandonedMutexException] { $held = $true }
    if (-not $held) { '{"status":"already_starting"}'; exit 0 }

    $selectedServices = @($config.services)
    if ($ServiceName) {
        $selectedServices = @($config.services | Where-Object { $_.name -eq $ServiceName })
        if ($selectedServices.Count -ne 1) { throw "Service not found in startup configuration: $ServiceName" }
    }
    $daemonResult = $null
    if ($daemon -and -not $ServiceName) { $daemonResult = & $daemonStarter -HomePath $daemon.home -Executable $daemon.executable | ConvertFrom-Json }
    $results = @()
    foreach ($service in $selectedServices) {
        $processes = @(Get-CimInstance Win32_Process)
        $matches = @($processes | Where-Object {
            $_.ExecutablePath -and [StringComparer]::OrdinalIgnoreCase.Equals($_.ExecutablePath, $service.executable) -and
            $_.CommandLine -and (Contains-Arguments ([UnionStartupArguments]::Parse($_.CommandLine) | Select-Object -Skip 1) $service.identity_arguments)
        })
        if ($matches.Count -gt 1) { throw "Multiple processes already match service $($service.name)." }
        if ($matches.Count -eq 1) {
            $owner = [UnionServiceIdentity]::Owner($matches[0].ProcessId, $matches[0].CreationDate)
            if ($owner -ne $sid) { throw "Service process owner does not match the current user: $($service.name)." }
        }
        $listeners = @()
        if ($service.ready_port) { $listeners = @(Get-NetTCPConnection -State Listen -LocalPort $service.ready_port -ErrorAction SilentlyContinue) }
        $state = 'already_running'
        if ($matches.Count -eq 0) {
            if ($listeners.Count) { throw "Port is already occupied for service $($service.name)." }
            $service.executable = Local-Executable $service.executable
            Assert-ExecutableDigest $service
            $dpapiVar = if ($service.PSObject.Properties['dpapi_env_var'] -and $service.dpapi_env_var) { [string]$service.dpapi_env_var } else { 'TUNNEL_TOKEN' }
            $previous = [Environment]::GetEnvironmentVariable($dpapiVar, 'Process')
            $secure = $null
            $pointer = [IntPtr]::Zero
            try {
                if ($service.dpapi_token_file) {
                    Import-Module (Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Security\Microsoft.PowerShell.Security.psd1')
                    $secure = ConvertTo-SecureString -String ([IO.File]::ReadAllText($service.dpapi_token_file))
                    $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
                    [Environment]::SetEnvironmentVariable($dpapiVar, [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer), 'Process')
                }
                $arguments = ($service.arguments | ForEach-Object { Quote-Argument $_ }) -join ' '
                $worker = Start-Process -FilePath $service.executable -ArgumentList $arguments -WorkingDirectory $service.working_directory -WindowStyle Hidden -PassThru -RedirectStandardOutput $service.stdout -RedirectStandardError $service.stderr
            } finally {
                [Environment]::SetEnvironmentVariable($dpapiVar, $previous, 'Process')
                if ($pointer -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }
                if ($secure) { $secure.Dispose() }
            }
            $servicePid = $worker.Id
            $state = 'started'
        } else { $servicePid = [int]$matches[0].ProcessId }
        $deadline = [DateTime]::UtcNow.AddSeconds(20)
        do {
            Start-Sleep -Milliseconds 250
            if (-not (Get-Process -Id $servicePid -ErrorAction SilentlyContinue)) { throw "Service $($service.name) exited during startup." }
            if (-not $service.ready_port) { break }
            $listeners = @(Get-NetTCPConnection -State Listen -LocalPort $service.ready_port -ErrorAction SilentlyContinue)
            if ($listeners.Count) {
                $ancestry = @{}
                Get-CimInstance Win32_Process | ForEach-Object { $ancestry[[int]$_.ProcessId] = [int]$_.ParentProcessId }
                foreach ($listener in $listeners) {
                    $ancestor = [int]$listener.OwningProcess
                    for ($depth = 0; $depth -lt 32 -and $ancestor -ne $servicePid -and $ancestry.ContainsKey($ancestor); $depth++) { $ancestor = $ancestry[$ancestor] }
                    if ($ancestor -ne $servicePid) { throw "Readiness port belongs to another service: $($service.name)." }
                }
                break
            }
            if ([DateTime]::UtcNow -ge $deadline) { throw "Service $($service.name) did not open its readiness port." }
        } while ($true)
        $results += [pscustomobject]@{ name = $service.name; status = $state; process_id = $servicePid }
    }
    $receipt = @{ services = $results }
    if ($daemon) { $receipt.codex_daemon = $daemonResult }
    [pscustomobject]$receipt | ConvertTo-Json -Depth 6 -Compress
    exit 0
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
} finally {
    if ($held) { $mutex.ReleaseMutex() }
    if ($mutex) { $mutex.Dispose() }
}
