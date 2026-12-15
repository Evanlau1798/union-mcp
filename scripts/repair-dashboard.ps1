param(
    [Parameter(Mandatory)][ValidateRange(1024,65535)][int]$Port,
    [Parameter(Mandatory)][ValidateRange(0,2147483647)][int]$ExpectedPid,
    [ValidatePattern('^\d{15,20}$')][string]$Created
)
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSHOME 'Modules\CimCmdlets\CimCmdlets.psd1')
Import-Module (Join-Path $PSHOME 'Modules\NetTCPIP\NetTCPIP.psd1')
# Enumerate before filtering so a failed owner query cannot masquerade as an unused port.
$listeners = @(Get-NetTCPConnection -State Listen | Where-Object { $_.LocalPort -eq $Port })
$owners = @($listeners | Select-Object -ExpandProperty OwningProcess -Unique)
if ($owners.Count -gt 1) { throw 'Ambiguous port owner.' }
$owner = if ($owners.Count) { [int]$owners[0] } else { $null }
$stamp = $null
if ($ExpectedPid) {
    $handle = Get-Process -Id $ExpectedPid
    try {
        # Keep the process handle alive across the identity check and stop only that process.
        $null = $handle.Handle
        $stamp = $handle.StartTime.ToFileTimeUtc().ToString()
        if ($Created) {
            if ($stamp -ne $Created -or ($owner -and $owner -ne $ExpectedPid)) { throw 'Dashboard identity changed.' }
            Add-Type -Path (Join-Path $PSScriptRoot 'ServiceIdentity.cs')
            $account = [UnionServiceIdentity]::Owner($ExpectedPid,$handle.StartTime)
            if ($account -ne [Security.Principal.WindowsIdentity]::GetCurrent().User.Value) { throw 'Wrong owner.' }
            $runtime = Split-Path $PSScriptRoot -Parent
            $row = Get-CimInstance Win32_Process -Filter "ProcessId=$ExpectedPid"
            $entry = Join-Path $runtime 'dist\dashboard.js'
            $profile = Join-Path $PSScriptRoot 'profile.mjs'
            if ($handle.Path -ne (Join-Path $runtime 'node.exe') -or
                $row.CommandLine -notmatch ('^"?' + [regex]::Escape($handle.Path) + '"?\s+"?' + [regex]::Escape($profile) +
                   '"?\s+"?[^"]+\.ps1"?\s+"?' + [regex]::Escape($entry) + '"?\s*$')) { throw 'Unexpected process.' }
            $handle.Kill()
            if (-not $handle.WaitForExit(8000)) { throw 'Dashboard did not stop.' }
        }
    } finally { $handle.Dispose() }
}
[pscustomobject]@{ owner = $owner; created = $stamp } | ConvertTo-Json -Compress
