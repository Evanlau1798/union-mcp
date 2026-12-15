& {
    $ErrorActionPreference = 'Stop'
    if ($env:OS -ne 'Windows_NT' -or -not [Environment]::Is64BitOperatingSystem -or $env:PROCESSOR_ARCHITECTURE -ne 'AMD64') {
        throw 'Run this installer in 64-bit PowerShell on Windows x64.'
    }
    $root = Join-Path $env:LOCALAPPDATA 'Union MCP'
    $product = Join-Path $root 'Union MCP.exe'
    Write-Host "`n  Union MCP   /   Windows x64" -ForegroundColor Cyan
    Write-Host "  $root"
    if (Test-Path -LiteralPath $root) {
        throw 'This installation folder already exists. Use Dashboard > Settings to update or select another folder for manual ZIP extraction.'
    }
    if ((Read-Host '  Download and install for this user? [Y/n]') -notin @('','Y','yes')) { return }
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    $ProgressPreference = 'SilentlyContinue'
    $api = 'https://api.github.com/repos/Evanlau1798/union-mcp'
    $release = Invoke-RestMethod "$api/releases/latest" -TimeoutSec 30
    $tag = $release.tag_name
    if ($tag -cnotmatch '^v\d+\.\d+\.\d+$' -or $release.prerelease -or $release.draft) { throw 'Invalid stable release' }
    $ref = Invoke-RestMethod "$api/git/ref/tags/$tag" -TimeoutSec 30
    if ($ref.object.type -cne 'commit' -or $ref.object.sha -cnotmatch '^[a-f0-9]{40}$') { throw 'Invalid release tag' }
    $stage = Join-Path $env:LOCALAPPDATA ('UnionSetup-' + [guid]::NewGuid().ToString('N'))
    $null = New-Item -ItemType Directory -Path $stage
    $uri = "https://github.com/Evanlau1798/union-mcp/releases/download/$tag"
    try {
        Write-Host "  [1/3] Verifying release $tag"
        foreach ($name in 'manifest.json','manifest.sig') {
            Invoke-WebRequest -UseBasicParsing "$uri/$name" -OutFile (Join-Path $stage $name) -TimeoutSec 30
        }
        $data = [IO.File]::ReadAllBytes((Join-Path $stage 'manifest.json'))
        $sig = [IO.File]::ReadAllBytes((Join-Path $stage 'manifest.sig'))
        $rsa = New-Object Security.Cryptography.RSACryptoServiceProvider
        $rsa.PersistKeyInCsp = $false
        try {
            $rsa.FromXmlString('<RSAKeyValue><Modulus>o+5IklAcBODAhIu/tKToQANBk5z4EcRa87NMDVe6mu/3xsL93e0ms75j8ht14xUchxE6+s2KBacpRwFeY2ISKXblVO+K6fRxcscEfDg9DDtykDlHs4psniIN7wSGEPsxfI8oRlC0jrEpyjGlf1DM9G1yRjK7pfytpVSDsvc5Fty6gkK2fAzVLt6inkkeLanpQ/3w5LyYFD9VnfbePz8J7/Xt5UErQItWvd0N6rFC+XtIyoRFn3gN5C/PpWAiXKDxHmMeaYblu4NjVKHuXgtVQ5J2T2//wyJCBH9e9ieayU2nLx/Liw50xM4xGn+iUsyvrvtFp8EifZ5LCQ3PY+JhTzotJUXhp8MtwtZaNp7reP2ApPfWw1Z2WkrCuSpu/QVaLdErBeL5yKFHDp9EZLYEj0TWxkdZAGQBKDJur8q+oUUeYLVlPPU7RTPy8v524jKCbJolOQxZkH3G+j2JFA7YEWKqXuFGCQL5I70mOQ02J9RFCc0iUVVrJOfXWYbg2DHR</Modulus><Exponent>AQAB</Exponent></RSAKeyValue>')
            if (-not $rsa.VerifyData($data, 'SHA256', $sig)) { throw 'Invalid package signature' }
        } finally { $rsa.Dispose() }
        $manifest = [Text.Encoding]::UTF8.GetString($data) | ConvertFrom-Json
        $file = 'Union-MCP-win-x64.zip'
        if ($manifest.tag -cne $tag -or $manifest.commit -cne $ref.object.sha -or $manifest.file -cne $file -or
            $manifest.sha256 -cnotmatch '^[0-9a-f]{64}$' -or $manifest.size -gt 157286400) { throw 'Release identity mismatch' }
        Write-Host '  [2/3] Downloading Windows package'
        $zip = Join-Path $stage $file
        Invoke-WebRequest -UseBasicParsing "$uri/$file" -OutFile $zip -TimeoutSec 180
        if ((Get-Item -LiteralPath $zip).Length -ne $manifest.size -or (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $manifest.sha256) { throw 'Invalid ZIP digest' }
        Write-Host '  [3/3] Extracting and starting the local dashboard'
        $out = Join-Path $stage 'portable'
        Expand-Archive -LiteralPath $zip -DestinationPath $out
        [IO.Directory]::Move($out,$root)
    } finally {
        if ([IO.Path]::GetDirectoryName($stage) -eq $env:LOCALAPPDATA -and [IO.Path]::GetFileName($stage) -match '^UnionSetup-[a-f0-9]{32}$') {
            Remove-Item -LiteralPath $stage -Force -Recurse
        }
    }
    Start-Process -FilePath $product -WorkingDirectory $root
}
