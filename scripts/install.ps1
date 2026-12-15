& {
    $ErrorActionPreference = 'Stop'
    $culture = [Globalization.CultureInfo]::CurrentUICulture.Name
    function InstallText($en, $tw, $cn, $ja) {
        if ($culture -match '^ja') { return $ja }
        if ($culture -match '^zh-(Hant|TW|HK|MO)') { return $tw }
        if ($culture -match '^zh') { return $cn }
        return $en
    }
    if ($env:OS -ne 'Windows_NT' -or -not [Environment]::Is64BitOperatingSystem -or $env:PROCESSOR_ARCHITECTURE -ne 'AMD64') {
        throw (InstallText 'Run this installer in 64-bit PowerShell on Windows x64.' '請在 Windows x64 的 64 位元 PowerShell 執行安裝。' '请在 Windows x64 的 64 位 PowerShell 运行安装程序。' 'Windows x64 の 64 ビット版 PowerShell で実行してください。')
    }
    $root = Join-Path $env:LOCALAPPDATA 'Union MCP'
    $product = Join-Path $root 'Union MCP.exe'
    Write-Host "`n  Union MCP   /   Windows x64" -ForegroundColor Cyan
    Write-Host "  $root"
    if (Test-Path -LiteralPath $root) {
        throw (InstallText 'This installation folder already exists. Use Dashboard > Settings to update or select another folder for manual ZIP extraction.' '安裝目錄已存在。請從控制台設定更新，或手動解壓縮至其他目錄。' '安装目录已存在。请从控制台设置更新，或手动解压到其他目录。' 'インストール先が既に存在します。ダッシュボードの設定から更新するか、別のフォルダーに ZIP を展開してください。')
    }
    if ((Read-Host (InstallText '  Download and install for this user? [Y/n]' '  為此使用者下載並安裝嗎？ [Y/n]' '  为此用户下载并安装吗？ [Y/n]' '  このユーザー向けにダウンロードしてインストールしますか？ [Y/n]')) -notin @('','Y','yes')) { return }
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    $ProgressPreference = 'SilentlyContinue'
    $api = 'https://api.github.com/repos/Evanlau1798/union-mcp'
    $release = Invoke-RestMethod "$api/releases/latest" -TimeoutSec 30
    $tag = $release.tag_name
    if ($tag -cnotmatch '^v\d+\.\d+\.\d+$' -or $release.prerelease -or $release.draft) { throw (InstallText 'Invalid stable release' '正式版本無效' '正式版本无效' '正式版の情報が無効です') }
    $ref = Invoke-RestMethod "$api/git/ref/tags/$tag" -TimeoutSec 30
    if ($ref.object.type -cne 'commit' -or $ref.object.sha -cnotmatch '^[a-f0-9]{40}$') { throw (InstallText 'Invalid release tag' '版本標籤無效' '版本标签无效' 'リリースタグが無効です') }
    $stage = Join-Path $env:LOCALAPPDATA ('UnionSetup-' + [guid]::NewGuid().ToString('N'))
    $null = New-Item -ItemType Directory -Path $stage
    $uri = "https://github.com/Evanlau1798/union-mcp/releases/download/$tag"
    try {
        Write-Host (InstallText '  [1/3] Verifying release' '  [1/3] 驗證版本' '  [1/3] 验证版本' '  [1/3] リリースを検証中') $tag
        foreach ($name in 'manifest.json','manifest.sig') {
            Invoke-WebRequest -UseBasicParsing "$uri/$name" -OutFile (Join-Path $stage $name) -TimeoutSec 30
        }
        $data = [IO.File]::ReadAllBytes((Join-Path $stage 'manifest.json'))
        $sig = [IO.File]::ReadAllBytes((Join-Path $stage 'manifest.sig'))
        $rsa = New-Object Security.Cryptography.RSACryptoServiceProvider
        $rsa.PersistKeyInCsp = $false
        try {
            $rsa.FromXmlString('<RSAKeyValue><Modulus>o+5IklAcBODAhIu/tKToQANBk5z4EcRa87NMDVe6mu/3xsL93e0ms75j8ht14xUchxE6+s2KBacpRwFeY2ISKXblVO+K6fRxcscEfDg9DDtykDlHs4psniIN7wSGEPsxfI8oRlC0jrEpyjGlf1DM9G1yRjK7pfytpVSDsvc5Fty6gkK2fAzVLt6inkkeLanpQ/3w5LyYFD9VnfbePz8J7/Xt5UErQItWvd0N6rFC+XtIyoRFn3gN5C/PpWAiXKDxHmMeaYblu4NjVKHuXgtVQ5J2T2//wyJCBH9e9ieayU2nLx/Liw50xM4xGn+iUsyvrvtFp8EifZ5LCQ3PY+JhTzotJUXhp8MtwtZaNp7reP2ApPfWw1Z2WkrCuSpu/QVaLdErBeL5yKFHDp9EZLYEj0TWxkdZAGQBKDJur8q+oUUeYLVlPPU7RTPy8v524jKCbJolOQxZkH3G+j2JFA7YEWKqXuFGCQL5I70mOQ02J9RFCc0iUVVrJOfXWYbg2DHR</Modulus><Exponent>AQAB</Exponent></RSAKeyValue>')
            if (-not $rsa.VerifyData($data, 'SHA256', $sig)) { throw (InstallText 'Invalid package signature' '套件簽章無效' '软件包签名无效' 'パッケージの署名が無効です') }
        } finally { $rsa.Dispose() }
        $manifest = [Text.Encoding]::UTF8.GetString($data) | ConvertFrom-Json
        $file = 'Union-MCP-win-x64.zip'
        if ($manifest.tag -cne $tag -or $manifest.commit -cne $ref.object.sha -or $manifest.file -cne $file -or
            $manifest.sha256 -cnotmatch '^[0-9a-f]{64}$' -or $manifest.size -gt 157286400) { throw (InstallText 'Release identity mismatch' '版本不符' '版本不匹配' 'リリース情報が一致しません') }
        Write-Host (InstallText '  [2/3] Downloading Windows package' '  [2/3] 下載 Windows 套件' '  [2/3] 下载 Windows 软件包' '  [2/3] Windows パッケージをダウンロード中')
        $zip = Join-Path $stage $file
        Invoke-WebRequest -UseBasicParsing "$uri/$file" -OutFile $zip -TimeoutSec 180
        if ((Get-Item -LiteralPath $zip).Length -ne $manifest.size -or (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $manifest.sha256) { throw (InstallText 'Invalid ZIP digest' 'ZIP 完整性檢查失敗' 'ZIP 完整性检查失败' 'ZIP の整合性を確認できません') }
        Write-Host (InstallText '  [3/3] Extracting and starting the local dashboard' '  [3/3] 解壓縮並啟動本機控制台' '  [3/3] 解压并启动本地控制台' '  [3/3] 展開してローカルダッシュボードを起動中')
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
