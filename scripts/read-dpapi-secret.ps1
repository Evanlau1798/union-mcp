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

$secure = $null
$pointer = [IntPtr]::Zero
try {
    $resolved = Plain-Path $TargetPath
    if (-not [IO.File]::Exists($resolved)) { throw 'Secret file not found.' }
    $encrypted = [IO.File]::ReadAllText($resolved).Trim()
    if ([string]::IsNullOrWhiteSpace($encrypted)) { throw 'Secret file is empty.' }
    $secure = ConvertTo-SecureString -String $encrypted
    $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    $plain = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)
    [Console]::Out.Write($plain)
    $plain = $null
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
} finally {
    if ($pointer -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }
    if ($secure) { $secure.Dispose() }
}
