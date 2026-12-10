param(
    [Parameter(Mandatory = $true)][string]$TargetPath
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding($false)
Import-Module (Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Security\Microsoft.PowerShell.Security.psd1')

function Plain-Path([string]$Value) {
    if ($Value -notmatch '^(?:[A-Za-z]:[\\/]|\\\\[^\\/]+\\[^\\/]+\\)') { throw 'Target path must be a native absolute path.' }
    $full = [IO.Path]::GetFullPath($Value)
    if (($full -replace '^[A-Za-z]:', '').Contains(':')) { throw 'Alternate data streams are not allowed.' }
    $part = $full
    while ($part) {
        if (Test-Path -LiteralPath $part) {
            if (((Get-Item -LiteralPath $part -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
                throw 'Reparse points are not allowed in secret paths.'
            }
        }
        $part = [IO.Path]::GetDirectoryName($part)
    }
    return $full
}

function Set-PrivateAcl([string]$Path, [string]$Sid) {
    $acl = [IO.File]::GetAccessControl($Path, [Security.AccessControl.AccessControlSections]::Access)
    $acl.SetAccessRuleProtection($true, $false)
    foreach ($existing in @($acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))) {
        [void]$acl.RemoveAccessRuleSpecific($existing)
    }
    foreach ($identity in @($Sid, 'S-1-5-18')) {
        $rule = New-Object Security.AccessControl.FileSystemAccessRule(
            [Security.Principal.SecurityIdentifier]::new($identity),
            'FullControl',
            'None',
            'None',
            'Allow'
        )
        $acl.AddAccessRule($rule)
    }
    [IO.File]::SetAccessControl($Path, $acl)
}

$secure = $null
$temp = $null
try {
    $resolved = Plain-Path $TargetPath
    $secret = [Console]::In.ReadToEnd()
    $secret = $secret -replace "`r?`n$", ''
    if ([string]::IsNullOrWhiteSpace($secret)) { throw 'Secret input cannot be empty.' }
    $parent = [IO.Path]::GetDirectoryName($resolved)
    if (-not [IO.Directory]::Exists($parent)) {
        [void][IO.Directory]::CreateDirectory($parent)
    }
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $secure = ConvertTo-SecureString -String $secret -AsPlainText -Force
    $encrypted = ConvertFrom-SecureString -SecureString $secure
    $secret = $null
    $temp = "$resolved.$([Guid]::NewGuid().ToString('N')).tmp"
    [IO.File]::WriteAllText($temp, $encrypted, (New-Object Text.UTF8Encoding($false)))
    Set-PrivateAcl -Path $temp -Sid $sid
    if ([IO.File]::Exists($resolved)) {
        [IO.File]::Replace($temp, $resolved, [System.Management.Automation.Language.NullString]::Value)
    } else {
        [IO.File]::Move($temp, $resolved)
    }
    $temp = $null
    Set-PrivateAcl -Path $resolved -Sid $sid
    [pscustomobject]@{ written = $true; bytes = $encrypted.Length } | ConvertTo-Json -Compress
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
} finally {
    if ($secure) { $secure.Dispose() }
    if ($temp -and [IO.File]::Exists($temp)) { try { [IO.File]::Delete($temp) } catch { } }
}
