function Get-UnionFileSha256([string]$Path) {
    $stream = [IO.File]::OpenRead($Path)
    $sha = [Security.Cryptography.SHA256]::Create()
    try { return ([BitConverter]::ToString($sha.ComputeHash($stream))).Replace('-', '').ToLowerInvariant() }
    finally { $sha.Dispose(); $stream.Dispose() }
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
    if ((Test-UnionLocalPlainFile $sourcePath) -and (Test-UnionLocalPlainFile $dllPath) -and (Test-UnionLocalPlainFile $hashPath)) {
        $expected = [IO.File]::ReadAllText($hashPath).Trim()
        $actual = (Get-UnionFileSha256 $sourcePath) + ' ' + (Get-UnionFileSha256 $dllPath)
        if ([StringComparer]::OrdinalIgnoreCase.Equals($expected, $actual)) {
            [void][Reflection.Assembly]::LoadFrom($dllPath)
            if ($TypeName -as [type]) { return }
        }
    }
    Add-Type -Path $sourcePath
}

function Use-UnionServiceIdentity {
    Import-UnionNativeLibrary -TypeName 'UnionServiceIdentity' -DllName 'UnionServiceIdentity.dll' -HashName 'UnionServiceIdentity.sha256' -SourceName 'ServiceIdentity.cs'
}

function Use-UnionServiceNative {
    Import-UnionNativeLibrary -TypeName 'UnionServiceNative' -DllName 'UnionServiceNative.dll' -HashName 'UnionServiceNative.sha256' -SourceName 'ServiceNative.cs'
}
