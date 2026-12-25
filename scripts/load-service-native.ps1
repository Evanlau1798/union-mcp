function Get-UnionBytesSha256([byte[]]$Bytes) {
    $sha = [Security.Cryptography.SHA256]::Create()
    try { return ([BitConverter]::ToString($sha.ComputeHash($Bytes))).Replace('-', '').ToLowerInvariant() }
    finally { $sha.Dispose() }
}

function Test-UnionLocalPlainFile([string]$Path) {
    if ($Path -notmatch '^[A-Za-z]:[\\/]') { return $false }
    $full = [IO.Path]::GetFullPath($Path)
    if (($full -replace '^[A-Za-z]:', '').Contains(':')) { return $false }
    if (-not [IO.File]::Exists($full)) { return $false }
    if ([IO.DriveInfo]::new([IO.Path]::GetPathRoot($full)).DriveType -eq [IO.DriveType]::Network) { return $false }
    $part = $full
    while ($part) {
        if ([IO.File]::Exists($part) -or [IO.Directory]::Exists($part)) {
            if (([IO.File]::GetAttributes($part) -band [IO.FileAttributes]::ReparsePoint) -ne 0) { return $false }
        }
        $part = [IO.Path]::GetDirectoryName($part)
    }
    return $true
}

function Import-UnionNativeLibrary([string]$TypeName, [string]$DllName, [string]$HashName, [string]$SourceName) {
    if ($TypeName -as [type]) { return }
    $sourcePath = Join-Path $PSScriptRoot $SourceName
    $distDir = Join-Path (Split-Path $PSScriptRoot -Parent) 'dist'
    $dllPath = Join-Path $distDir $DllName
    $hashPath = Join-Path $distDir $HashName
    try {
        if ((Test-UnionLocalPlainFile $sourcePath) -and (Test-UnionLocalPlainFile $dllPath) -and (Test-UnionLocalPlainFile $hashPath)) {
            $expected = [IO.File]::ReadAllText($hashPath).Trim()
            $sourceBytes = [IO.File]::ReadAllBytes($sourcePath)
            $dllBytes = [IO.File]::ReadAllBytes($dllPath)
            $actual = (Get-UnionBytesSha256 $sourceBytes) + ' ' + (Get-UnionBytesSha256 $dllBytes)
            if ([StringComparer]::OrdinalIgnoreCase.Equals($expected, $actual)) {
                [void][Reflection.Assembly]::Load($dllBytes)
                if ($TypeName -as [type]) { return }
            }
        }
    } catch {
        # Fall back to runtime compilation from verified source below.
    }
    Add-Type -Path $sourcePath
}

function Use-UnionServiceIdentity {
    Import-UnionNativeLibrary -TypeName 'UnionServiceIdentity' -DllName 'UnionServiceIdentity.dll' -HashName 'UnionServiceIdentity.sha256' -SourceName 'ServiceIdentity.cs'
}

function Use-UnionServiceNative {
    Import-UnionNativeLibrary -TypeName 'UnionServiceNative' -DllName 'UnionServiceNative.dll' -HashName 'UnionServiceNative.sha256' -SourceName 'ServiceNative.cs'
}
