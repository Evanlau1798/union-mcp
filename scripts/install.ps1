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
    $fromMenu = $PSCommandPath -and [IO.Path]::GetFileName($PSCommandPath) -eq 'Union-Maintenance.ps1'
    if ($fromMenu) { $root = [IO.Path]::GetDirectoryName($PSCommandPath) }
    $product = Join-Path $root 'Union MCP.exe'
    $dataDir = Join-Path $root 'data'
    $settings = Join-Path $dataDir 'union-update.json'
    $startup = Join-Path $dataDir 'union-autostart.json'
    $pointer = Join-Path $root 'current.txt'
    $cache = Join-Path $root 'repair-cache'
    $plain = $true; $readonlyInput = $true
    try { $readonlyInput = [Console]::IsInputRedirected } catch {}
    try { $plain = $env:TERM -eq 'dumb' -or [Console]::IsInputRedirected -or [Console]::IsOutputRedirected -or $Host.Name -ne 'ConsoleHost' -or [Environment]::GetCommandLineArgs() -contains '-NonInteractive' } catch {}
    function ConfirmInstall($text) { return ((Read-Host ($text + ' [y/N]')) -in @('y','yes')) }
    function AssertLocal($path) {
        if ($path -notmatch '^[A-Za-z]:\\' -or $path.Substring(2).Contains(':')) { throw 'path' }
        for ($item = [IO.Path]::GetFullPath($path); $item; $item = [IO.Path]::GetDirectoryName($item)) {
            if ((Test-Path -LiteralPath $item) -and ((Get-Item -LiteralPath $item -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'link' }
        }
    }
    function LoadJson($path) {
        AssertLocal $path
        return ([IO.File]::ReadAllText($path) | ConvertFrom-Json)
    }
    function GetInstall {
        AssertLocal $root
        if (!(Test-Path -LiteralPath $root)) { return @{kind='new'} }
        if (![IO.Directory]::GetFileSystemEntries($root).Length) { return @{kind='empty'} }
        foreach ($part in '.git','package.json','data\isolated-preview','data\onboarding-preview','data\automation-preview') {
            if (Test-Path -LiteralPath (Join-Path $root $part)) { throw 'unmanaged' }
        }
        if (Test-Path -LiteralPath ($startup+'.update.lock')) { return @{kind='busy'} }
        $config = LoadJson $settings
        if ($config.portable_root -isnot [string] -or ![string]::Equals($root,$config.portable_root.TrimEnd('\/'.ToCharArray()),[StringComparison]::OrdinalIgnoreCase) -or
            $config.startup_config -ne $startup) { throw 'ownership' }
        $app = Join-Path $root 'runtime'
        $versionRoot = Join-Path $root 'versions'
        $node = [string]$config.node_executable
        AssertLocal $pointer
        if (Test-Path -LiteralPath $pointer) {
            $version = [IO.File]::ReadAllText($pointer).Trim()
            if ($version -cnotmatch '^[a-f0-9]{40}$') { throw 'pointer' }
            $app = Join-Path $versionRoot "$version\runtime"
        } elseif ($node -match ('^' + [regex]::Escape($versionRoot) + '\\[a-f0-9]{40}\\runtime\\node\.exe$')) {
            $app = [IO.Path]::GetDirectoryName($node)
        }
        if ($node -ne (Join-Path $app 'node.exe')) { throw 'runtime' }
        AssertLocal $app
        AssertLocal $product
        $dash = @((LoadJson $startup).services | Where-Object { $_.name -eq 'union-dashboard' })
        if ($dash.Count -ne 1 -or $dash[0].executable -ne $node) { throw 'service' }
        if (!(Test-Path -LiteralPath $product) -and !(Test-Path -LiteralPath (Join-Path $root 'runtime')) -and
            !(Test-Path -LiteralPath $versionRoot) -and !(Test-Path -LiteralPath $pointer)) {
            return @{kind='retained';app=$app}
        }
        $missing = @()
        foreach ($name in 'node.exe','scripts\bootstrap.mjs','scripts\maintenance.mjs','dist\dashboard.js','dist\server.js','dist\build-info.json','package.json') {
            $file = Join-Path $app $name
            AssertLocal $file
            if (![IO.File]::Exists($file)) { $missing += $name }
        }
        if (![IO.File]::Exists($product)) { $missing += 'Union MCP.exe' }
        if ($app -ne (Join-Path $root 'runtime') -and ![IO.File]::Exists($pointer)) { $missing += 'current.txt' }
        $ver = '?'
        if ('package.json' -notin $missing) {
            $pkg = LoadJson (Join-Path $app 'package.json')
            if ($pkg.name -ne 'union-mcp' -or $pkg.version -cnotmatch '^\d+\.\d+\.\d+$') { throw 'version' }
            $ver = $pkg.version
        }
        $legacy = $missing.Count -eq 1 -and $missing[0] -eq 'scripts\maintenance.mjs' -and ![IO.File]::Exists((Join-Path $app 'scripts\start-menu.ps1'))
        return @{kind='installed';legacy=$legacy;app=$app;version=$ver;missing=$missing;node=$node}
    }
    $vt,$esc = (!$plain -and $Host.UI.SupportsVirtualTerminal),[char]27
    $accent,$dim,$highlight,$reset = if ($vt -and !$env:NO_COLOR) { "$esc[1m","$esc[2m","$esc[7m","$esc[0m" } else { '','','','' }
    function Banner($title,$version) {
        if ($plain -or [Console]::WindowWidth -lt 56 -or [Console]::WindowHeight -lt 18) { return "  U   Union MCP  $version  $title`n  $root" }
        # Two-by-two cell quadrants trace the split left stem in union.svg.
        $mark = if ([Console]::WindowHeight -ge 28 -and [Console]::WindowWidth -ge 84) { '▄███▙          ▟███▄|█████▌        ▐█████|█████▌        ▐█████|██▛▀▘         ▐█████|▀  ▄▟▌        ▐█████|▄████▌        ▐█████|▜█████▖      ▗█████▛| ▜██████▄▄▄▄██████▛ |  ▀██████████████▀  |    ▝▀▜██████▛▀▘    ' }
            elseif ([Console]::WindowHeight -ge 24 -and [Console]::WindowWidth -ge 68) { '▟██▖      ▗██▙|████      ████|█▛▀▘      ████|▗▄▟█      ████|▜███▖    ▗███▛| ▜██████████▛ |  ▝▀▜████▛▀▘  ' }
            else { '▟█▌    ▐█▙|█▀     ▐██|▄██    ▐██|▜██▄▄▄▄██▛| ▝▜████▛▘ ' }
        $lines = $mark.Split('|'); $offset = [int][Math]::Floor(($lines.Length-3)/2)
        $lines[$offset] += "    ${accent}Union MCP${reset}   $version"
        $lines[$offset+1] += "    $title  ${dim}/${reset}  Windows x64"
        $lines[$offset+2] += "    $root"
        foreach ($line in $lines) { "   $line" }
    }
    function ShowMenu($info,$state) {
        if ($plain -or $readonlyInput) { return MenuLoop $info $state }
        try { $cursor = [Console]::CursorVisible } catch { return MenuLoop $info $state }
        try { [Console]::CursorVisible = $false; MenuLoop $info $state } finally { [Console]::CursorVisible = $cursor }
    }
    function MenuLoop($info,$state) {
        $labels = (InstallText 'Open dashboard|Check for updates|Check and repair|Uninstall|Exit' '開啟控制台|檢查與更新|檢查與修復|解除安裝|離開' '打开控制台|检查与更新|检查与修复|卸载|退出' 'ダッシュボードを開く|更新を確認|点検と修復|アンインストール|終了').Split('|')
        $tips = @(
            (InstallText 'Open on this PC. Keep stopped channels off.' '開啟本機控制台。停用的通道維持關閉。' '打开本机控制台。已停用的通道保持关闭。' '停止中のチャンネルは起動しません。')
            (InstallText 'Update keeps chats and settings. Services restart.' '更新會保留設定與對話，確認後才重啟服務。' '更新会保留设置和对话，确认后才重启服务。' '設定と会話を残し、確認後に再起動します。')
            (InstallText 'Check files first. Keep your settings and chats.' '先檢查檔案。修復會保留設定和對話。' '先检查文件。修复会保留设置和对话。' 'ファイルを確認し、設定と会話を保持します。')
            (InstallText 'Keep settings and chats for reinstall by default.' '預設保留設定與對話供重裝，清除需另行確認。' '默认保留设置和对话供重装，清除需另行确认。' '再インストール用に設定と会話を残します。')
            (InstallText 'Leave this window without further changes.' '離開維護，不再變更。' '退出维护，不再更改。' '変更せずに終了します。')
        )
        $title,$actions,$impact = (InstallText 'Maintenance|Actions|Before you continue' '維護中心|選擇操作|操作說明' '维护中心|选择操作|操作说明' 'メンテナンス|操作を選択|操作の説明').Split('|')
        $update = InstallText 'Update required' '須先更新' '需先更新' '更新が必要'
        $keys,$select = (InstallText 'Move|Select' '移動|確認' '移动|确认' '移動|決定').Split('|')
        $pos,$ids = [int]$menuResult.Position,'12340'; if (!$plain) { Clear-Host }
        while ($true) {
            $w,$h = if ($plain) { 0,0 } else { [Console]::WindowWidth,[Console]::WindowHeight }
            $wide,$room = ($w -ge 96 -and $h -ge 18),($h -ge 25 -and $w -ge 64)
            $small = !$plain -and ($h -lt 16 -or $w -lt 56)
            $rule = "   $dim" + ('─' * [Math]::Max(1,[Math]::Min(108,$w-7))) + $reset
            $tip = if ($info.legacy -and $pos -in 2,3) { "$accent!  $update$reset" } else { $tips[$pos] }
            $detail = @("$accent$($labels[$pos])$reset",'','','',''); $detail[2-[int]$room]=$tip
            $frame = @(
                if ($small) { "  ${accent}Union MCP${reset}  v$($info.version)" } else { Banner $title "v$($info.version)" }
                if ($room) { '' }
                "   $state"
                if ($menuResult.Note) { "   $accent$($menuResult.Note)$reset" }
                if (!$plain -and !$small) { $rule }
                if ($wide) { "   $actions" + (' ' * (33-($actions -replace '[^ -~]','  ').Length)) + $impact }
                if ($room) { '' }
                for ($i=0; $i -lt $labels.Count; $i++) {
                    $label = $labels[$i]; $pad = ' ' * [Math]::Max(1,23-($label -replace '[^ -~]','  ').Length)
                    $item = "$($ids[$i])   $label$pad"
                    $line = if (!$plain -and $pos -eq $i) { "   $highlight > $item$reset" } else { "      $item" }
                    if ($wide) { $line += $dim + '│' + "$reset  $($detail[$i])" }
                    $line
                    if ($room -and $i -lt 4) { if ($wide) { "                                 $dim" + '│' + $reset } else { '' } }
                }
                if (!$wide -and !$plain) { "   $tip" }
                if ($small) { '  ↑↓  1-4   Enter   Esc' }
                elseif (!$plain) { $rule; "   $accent" + '↑↓' + "  1-4${reset} $keys    ${accent}Enter${reset} $select    ${accent}Esc${reset} $($labels[4])" }
            )
            if ($vt) { Write-Host ("$esc[H" + ($frame -join "$esc[K`n") + "$esc[J") }
            else { if (!$plain) { Clear-Host }; Write-Host ($frame -join "`n") }
            if ($readonlyInput) { return '0' }
            if ($plain) {
                $choice = Read-Host (InstallText 'Choose 1-4 or 0 to exit' '選擇 1-4，或輸入 0 離開' '选择 1-4，或输入 0 退出' '1-4 を選択、0 で終了')
                if (!$choice -or $choice -notmatch '^[0-4]$') { return '0' }
                Write-Host $tips[$ids.IndexOf($choice)]
                return $choice
            }
            while (![Console]::KeyAvailable -and $w -eq [Console]::WindowWidth -and $h -eq [Console]::WindowHeight) { Start-Sleep -Milliseconds 65 }
            if (![Console]::KeyAvailable) { continue }
            switch (($key = [Console]::ReadKey($true)).Key.ToString()) {
                UpArrow { $pos=($pos+4)%5 }
                DownArrow { $pos=($pos+1)%5 }
                Escape { return '0' }
                Enter { $menuResult.Position=$pos; return [string]$ids[$pos] }
                default {
                    if ($key.KeyChar -eq '0') { return '0' }
                    if ($key.KeyChar -match '^[1-4]$') { $pos = $ids.IndexOf($key.KeyChar) }
                }
            }
        }
    }
    function ReadRelease($tag) {
        $api = 'https://api.github.com/repos/Evanlau1798/union-mcp'
        if (!$tag) {
            $release = Invoke-RestMethod "$api/releases/latest" -TimeoutSec 30
            if ($release.prerelease -or $release.draft) { throw 'release' }
            $tag = $release.tag_name
        }
        if ($tag -cnotmatch '^v\d+\.\d+\.\d+$') { throw 'tag' }
        $ref = Invoke-RestMethod "$api/git/ref/tags/$tag" -TimeoutSec 30
        if ($ref.object.type -cne 'commit' -or $ref.object.sha -cnotmatch '^[a-f0-9]{40}$') { throw 'commit' }
        return @{tag=$tag;commit=$ref.object.sha}
    }
    function SignedManifest($stage) {
        if ((Get-Item -LiteralPath (Join-Path $stage 'manifest.json')).Length -gt 4096 -or (Get-Item -LiteralPath (Join-Path $stage 'manifest.sig')).Length -gt 512) { throw 'size' }
        $data = [IO.File]::ReadAllBytes((Join-Path $stage 'manifest.json'))
        $sig = [IO.File]::ReadAllBytes((Join-Path $stage 'manifest.sig'))
        $rsa = New-Object Security.Cryptography.RSACryptoServiceProvider
        $rsa.PersistKeyInCsp = $false
        try {
            $rsa.FromXmlString('<RSAKeyValue><Modulus>o+5IklAcBODAhIu/tKToQANBk5z4EcRa87NMDVe6mu/3xsL93e0ms75j8ht14xUchxE6+s2KBacpRwFeY2ISKXblVO+K6fRxcscEfDg9DDtykDlHs4psniIN7wSGEPsxfI8oRlC0jrEpyjGlf1DM9G1yRjK7pfytpVSDsvc5Fty6gkK2fAzVLt6inkkeLanpQ/3w5LyYFD9VnfbePz8J7/Xt5UErQItWvd0N6rFC+XtIyoRFn3gN5C/PpWAiXKDxHmMeaYblu4NjVKHuXgtVQ5J2T2//wyJCBH9e9ieayU2nLx/Liw50xM4xGn+iUsyvrvtFp8EifZ5LCQ3PY+JhTzotJUXhp8MtwtZaNp7reP2ApPfWw1Z2WkrCuSpu/QVaLdErBeL5yKFHDp9EZLYEj0TWxkdZAGQBKDJur8q+oUUeYLVlPPU7RTPy8v524jKCbJolOQxZkH3G+j2JFA7YEWKqXuFGCQL5I70mOQ02J9RFCc0iUVVrJOfXWYbg2DHR</Modulus><Exponent>AQAB</Exponent></RSAKeyValue>')
            if (-not $rsa.VerifyData($data, 'SHA256', $sig)) { throw (InstallText 'Invalid package signature' '套件簽章無效' '软件包签名无效' 'パッケージの署名が無効です') }
        } finally { $rsa.Dispose() }
        return ([Text.Encoding]::UTF8.GetString($data) | ConvertFrom-Json)
    }
    function AssertCache($cache) {
        $manifest = SignedManifest $cache
        $zip = Join-Path $cache 'Union-MCP-win-x64.zip'
        if ($manifest.file -cne 'Union-MCP-win-x64.zip' -or $manifest.size -gt 157286400 -or (Get-Item -LiteralPath $zip).Length -ne $manifest.size -or
            (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $manifest.sha256) { throw 'cache' }
    }
    function GetBundle($stage,$release,$local) {
        $tag = $release.tag
        $uri = "https://github.com/Evanlau1798/union-mcp/releases/download/$tag"
        function FetchPart($name,$max) {
            $target = Join-Path $stage $name
            if ($local) {
                $source = Join-Path $cache $name
                AssertLocal $source
                [IO.File]::Copy($source,$target)
            } else {
                Invoke-WebRequest -UseBasicParsing "$uri/$name" -OutFile $target -TimeoutSec 180
            }
            if ((Get-Item -LiteralPath $target).Length -gt $max) { throw 'size' }
        }
        Write-Host (InstallText '  [1/3] Verifying release' '  [1/3] 驗證版本' '  [1/3] 验证版本' '  [1/3] リリースを検証中') $tag
        FetchPart 'manifest.json' 4096
        FetchPart 'manifest.sig' 512
        $manifest = SignedManifest $stage
        $file = 'Union-MCP-win-x64.zip'
        if ($manifest.tag -cne $tag -or $manifest.commit -cne $release.commit -or $manifest.file -cne $file -or
            $manifest.sha256 -cnotmatch '^[0-9a-f]{64}$' -or $manifest.size -gt 157286400) { throw (InstallText 'Release identity mismatch' '版本不符' '版本不匹配' 'リリース情報が一致しません') }
        Write-Host (InstallText '  [2/3] Checking Windows package' '  [2/3] 取得並檢查 Windows 套件' '  [2/3] 获取并检查 Windows 软件包' '  [2/3] Windows パッケージを確認中')
        FetchPart $file 157286400
        $zip = Join-Path $stage $file
        if ((Get-Item -LiteralPath $zip).Length -ne $manifest.size -or (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $manifest.sha256) { throw 'digest' }
        Write-Host (InstallText '  [3/3] Testing package' '  [3/3] 測試套件' '  [3/3] 测试软件包' '  [3/3] パッケージをテスト中')
        $out = Join-Path $stage 'portable'
        if (Test-Path -LiteralPath 'C:\Windows\System32\tar.exe') {
            [void][IO.Directory]::CreateDirectory($out)
            & 'C:\Windows\System32\tar.exe' -xf $zip -C $out
            if ($LASTEXITCODE -ne 0) { throw 'archive' }
        } else { Expand-Archive -LiteralPath $zip -DestinationPath $out }
        $runtime = Join-Path $out 'runtime'
        $stamp = LoadJson (Join-Path $runtime 'dist\build-info.json')
        $pkg = LoadJson (Join-Path $runtime 'package.json')
        if ($stamp.dirty -ne $false -or $stamp.commit -cne $release.commit -or ('v'+$pkg.version) -cne $tag -or $pkg.name -ne 'union-mcp') { throw 'stamp' }
        $boot = Join-Path $runtime 'scripts\bootstrap.mjs'
        & (Join-Path $runtime 'node.exe') --disable-warning=ExperimentalWarning $boot --check
        if ($LASTEXITCODE -ne 0) { throw 'check' }
        return $out
    }
    function InstallBundle($info,$release,$stage,$out) {
        $current = GetInstall
        if ($current.kind -ne $info.kind -or $current.app -ne $info.app) { throw 'changed' }
        $app = Join-Path $out 'runtime'
        if ($info.kind -eq 'new') {
            [IO.Directory]::Move($out,$root)
        } elseif ($info.kind -in @('retained','empty')) {
            $dest = if ($info.kind -eq 'empty') { Join-Path $root 'runtime' } else { $info.app }
            $folder = [IO.Path]::GetDirectoryName($dest)
            $versioned = $folder -ne $root
            if ($versioned) { [void][IO.Directory]::CreateDirectory($folder) }
            $exe = Join-Path $out 'Union MCP.exe'
            $moved,$movedExe = $false,$false
            try {
                [IO.Directory]::Move($app,$dest)
                $moved = $true
                [IO.File]::Move($exe,$product)
                $movedExe = $true
                if ($versioned) {
                    $temp = Join-Path $stage 'current.txt'
                    [IO.File]::WriteAllText($temp,[IO.Path]::GetFileName($folder))
                    [IO.File]::Move($temp,$pointer)
                }
            } catch {
                if ($movedExe) { [IO.File]::Move($product,$exe) }
                if ($moved) { [IO.Directory]::Move($dest,$app) }
                throw
            }
        } else { throw 'invalid' }
    }
    function SaveCache($stage) {
        AssertLocal $cache
        [void][IO.Directory]::CreateDirectory($cache)
        $names = 'Union-MCP-win-x64.zip','manifest.sig','manifest.json'
        foreach ($name in $names) { AssertLocal (Join-Path $cache $name) }
        if ([IO.Directory]::GetFileSystemEntries($cache).Length) { AssertCache $cache }
        foreach ($name in $names) {
            $source = Join-Path $stage $name
            $dest = Join-Path $cache $name
            AssertLocal $dest
            if ([IO.File]::Exists($dest)) { [IO.File]::Replace($source,$dest,($source+'.old')) }
            else { [IO.File]::Move($source,$dest) }
        }
    }
    function InvokeBundle($info,$release,$local,$action) {
        $stage = Join-Path $env:LOCALAPPDATA ('UnionSetup-' + [guid]::NewGuid().ToString('N'))
        [void](New-Item -ItemType Directory -Path $stage)
        try {
            $out = GetBundle $stage $release $local
            if ($info.kind -eq 'installed') {
                $engine = Join-Path $out 'runtime\scripts\maintenance.mjs'
                if (![IO.File]::Exists($engine)) { throw 'engine' }
                & (Join-Path $out 'runtime\node.exe') --disable-warning=ExperimentalWarning $engine $root $action $release.commit
                if ($LASTEXITCODE -ne 0) { throw 'transaction' }
            } else {
                InstallBundle $info $release $stage $out
                if ($info.kind -eq 'retained') {
                    $menu = Join-Path $info.app 'scripts\start-menu.ps1'
                    if ([IO.File]::Exists($menu)) { RepairMenu $menu }
                }
            }
            if (!$local) {
                try { SaveCache $stage } catch {
                    Write-Warning (InstallText 'Repair cache unavailable. Repair may need a download.' '未能保留修復套件。修復時可能需要下載。' '无法保留修复包。修复时可能需要下载。' '修復用パッケージを保存できませんでした。')
                }
            }
        } finally {
            if ([IO.Path]::GetDirectoryName($stage) -eq $env:LOCALAPPDATA -and [IO.Path]::GetFileName($stage) -match '^UnionSetup-[a-f0-9]{32}$') {
                Remove-Item -LiteralPath $stage -Force -Recurse
            }
        }
    }
    function RepairMenu($menu) {
        & 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe' -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $menu -InstallRoot $root
        if ($LASTEXITCODE -ne 0) { throw 'shortcut' }
    }
    function Maintain($info) {
        $runner = Join-Path $info.app 'scripts\maintenance.mjs'
        $status = InstallText 'Check and repair recommended' '建議檢查與修復' '建议检查与修复' '点検と修復をお勧めします'
        if ($info.legacy) {
            $status = InstallText 'Update first for maintenance. Open this dashboard to uninstall.' '舊版請先更新以使用維護功能。亦可從控制台移除。' '旧版请先更新以使用维护功能。也可从控制台卸载。' '保守機能には更新が必要です。削除はダッシュボードから行えます。'
        } elseif (!$info.missing.Count) {
            $summary = & $info.node --disable-warning=ExperimentalWarning $runner $root status
            if ($LASTEXITCODE -eq 0) { $status = $summary }
        }
        while ($true) {
            $menuResult.Show = $false
            $choice = ShowMenu $info $status
            $menuResult.Note = InstallText 'Cancelled. No changes made.' '已取消，未變更安裝及資料。' '已取消，未更改安装和数据。' 'キャンセルしました。変更はありません。'
            if ($info.legacy -and $choice -in @('3','4')) { $menuResult.Note=$null; continue }
            if ($choice -eq '0') { return }
            $menuResult.Show = $true
            if (Test-Path -LiteralPath ($startup+'.update.lock')) {
                Write-Warning (InstallText 'Maintenance in progress. Try again later.' '已有維護作業，請稍後重試。' '维护中，请稍后重试。' 'メンテナンス中です。後で再試行してください。')
                return
            }
            if ($choice -eq '1') {
                if ($info.legacy) {
                    Start-Process -FilePath $product -WorkingDirectory $root -ArgumentList 'union-mcp://dashboard'
                    return
                }
                if ($info.missing.Count) { Write-Warning ($status + '  ' + ($info.missing -join ', ')); return }
                $menuResult.Show = $false
                Start-Process -FilePath $product -WorkingDirectory $root -ArgumentList 'control'
                return
            }
            if ($choice -eq '4') {
                if ($info.missing.Count) { $menuResult.Note=$status; continue }
                Write-Host $root
                $inspect = Join-Path $info.app 'scripts\uninstall.ps1'
                $canErase = $false
                AssertLocal $inspect
                if ([IO.File]::Exists($inspect) -and [IO.File]::ReadAllText($inspect).Contains('[switch]$InspectData')) {
                    $report = & 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe' -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $inspect -InstallRoot $root -ArtifactsRoot $dataDir -InspectData
                    if ($LASTEXITCODE -ne 0) { throw 'inventory' }
                    $inventory = $report | ConvertFrom-Json
                    $canErase = $inventory.known -eq $true
                    Write-Host ("{0}   {1:N2} MiB" -f $dataDir,($inventory.bytes / 1MB))
                }
                Write-Host (InstallText '1 Remove program, keep accounts, channels and chats (default)' '1 移除程式，保留帳號、通道和對話（預設）' '1 移除程序，保留帐号、通道和对话（默认）' '1 アカウント、接続、会話を残す（既定）')
                if ($canErase) { Write-Host (InstallText '2 Also erase local data, including attachments and history' '2 一併永久清除本機資料，包含附件與歷史紀錄' '2 同时永久清除本机数据，包括附件和历史记录' '2 添付ファイルと履歴を含むローカルデータも完全に消去') }
                else { Write-Warning (InstallText 'Other or unverified data found. Only keep-data removal is available.' '含未識別或共用資料，只能保留資料移除。' '含未识别或共用数据，只能保留数据卸载。' '未確認のデータがあるため、データは保持されます。') }
                Write-Host (InstallText '0 Cancel and return. Both options require confirmation.' '0 取消並返回。選擇 1 或 2 後仍須確認。' '0 取消并返回。选择 1 或 2 后仍需确认。' '0 戻る。どちらも選択後に確認があります。')
                $opt = if ($canErase) { Read-Host '1 / 2 / 0' } else { Read-Host '1 / 0' }
                if (!$canErase -and $opt -eq '2') { continue }
                if ($opt -notin @('','1','2')) { continue }
                $action = 'uninstall'
                if ($opt -eq '2') {
                    Write-Host "$accent!  $dataDir$reset"
                    if ((Read-Host (InstallText 'Cannot be undone. Type DELETE to erase' '不可復原。輸入 DELETE 才會清除' '无法恢复。输入 DELETE 确认清除' '元に戻せません。消去するには DELETE と入力')) -cne 'DELETE') { continue }
                    $action = 'erase'
                }
                $question = if ($action -eq 'erase') {
                    InstallText 'Stop and remove Union MCP and permanently erase local data?' '停止並移除 Union MCP，永久清除本機資料？' '停止并移除 Union MCP，永久清除本机数据？' 'Union MCP を停止、削除し、ローカルのデータも消去しますか？'
                } else {
                    InstallText 'Stop and remove Union MCP but keep accounts, channels and chats?' '停止並移除 Union MCP，保留帳號、通道和對話？' '停止并卸载 Union MCP，保留帐号、通道和对话？' 'アカウント、接続、会話を残して Union MCP を停止し、削除しますか？'
                }
                if (!(ConfirmInstall $question)) { continue }
                $id = [guid]::NewGuid().ToString('N')
                $helper = Join-Path ([IO.Path]::GetTempPath()) ('union-uninstall-'+$id+'.ps1')
                $cleanupHash = (Get-FileHash -LiteralPath (Join-Path $info.app 'scripts\uninstall.ps1') -Algorithm SHA256).Hash
                & $info.node --disable-warning=ExperimentalWarning $runner $root $action $id
                if ($LASTEXITCODE -ne 0) { return }
                AssertLocal $helper
                if ((Get-FileHash -LiteralPath $helper -Algorithm SHA256).Hash -ne $cleanupHash) { throw 'unconfirmed' }
                $arguments = @('-ArtifactsRoot',$dataDir,'-InstallRoot',$root,'-AutostartPath',$startup,'-MaintenanceId',$id,'-SelfDelete')
                if ($action -eq 'erase') { $arguments += '-RemoveData' }
                $result = & 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe' -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $helper @arguments
                if ($LASTEXITCODE -ne 0 -or !($result | ConvertFrom-Json).ok -or [IO.File]::Exists($product) -or
                    [IO.Directory]::Exists($info.app) -or (($action -eq 'erase') -eq [IO.Directory]::Exists($dataDir))) { throw 'unconfirmed' }
                Write-Host (InstallText 'Program removed.' '程式已移除。' '程序已移除。' 'プログラムを削除しました。')
                if ($action -eq 'uninstall') { Write-Host $dataDir }
                return
            }
            $local,$release = $false,$null
            if ($choice -eq '3') {
                $action = 'repair'
                Write-Host (InstallText 'Checking startup files…' '正在檢查啟動檔案…' '正在检查启动文件…' '起動ファイルを確認中…')
                if ($info.missing.Count) {
                    Write-Host (InstallText 'Missing files' '缺少檔案' '缺少文件' '不足しているファイル') ($info.missing -join ', ')
                } else {
                    & $info.node --disable-warning=ExperimentalWarning $runner $root check
                    if ($LASTEXITCODE -eq 0) {
                        Write-Host (InstallText 'Startup files passed. Try opening the dashboard before reinstalling.' '啟動檔案正常。建議先開啟控制台，仍無法啟動再重裝。' '启动文件正常。建议先打开控制台，仍无法启动再重装。' '起動ファイルは正常です。再インストールする前にダッシュボードを開いてみてください。')
                    } else { Write-Warning $status }
                }
                $menu = Join-Path $info.app 'scripts\start-menu.ps1'
                if ([IO.File]::Exists($menu) -and $info.missing.Count -eq 0) {
                    & 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe' -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $menu -InstallRoot $root -CheckOnly
                    if ($LASTEXITCODE -eq 3 -and (ConfirmInstall (InstallText 'Restore Start menu shortcuts only?' '只修復開始選單捷徑？' '仅修复开始菜单快捷方式？' 'スタートメニューだけを修復しますか？'))) {
                        RepairMenu $menu
                        Write-Host (InstallText 'Shortcuts restored.' '捷徑已修復。' '快捷方式已修复。' 'ショートカットを修復しました。')
                        return
                    }
                }
                if ($info.version -eq '?') { throw 'version' }
                $tag = 'v' + $info.version
                $manifestFile = Join-Path $cache 'manifest.json'
                if ([IO.File]::Exists($manifestFile)) {
                    $cached = LoadJson $manifestFile
                    if ($cached.tag -ceq $tag -and $cached.commit -cmatch '^[a-f0-9]{40}$') {
                        $local = $true
                        $release = @{tag=$tag;commit=$cached.commit}
                    }
                }
                $source = if ($local) { $cache } else { 'GitHub' }
                Write-Host "$tag  /  $source"
            } else {
                $action = 'update'
                Write-Host (InstallText 'Checking for updates…' '正在檢查更新…' '正在检查更新…' '更新を確認中…')
                $release = ReadRelease ''
                Write-Host ("v"+$info.version+"  ->  "+$release.tag)
                if ($info.version -eq '?') { throw 'version' }
                if ([version]$release.tag.Substring(1) -le [version]$info.version) {
                    $menuResult.Note = (InstallText 'No newer version available.' '沒有較新的版本。' '没有较新版本。' '新しいバージョンはありません。')
                    continue
                }
            }
            Write-Host (InstallText 'Active channels will reconnect. Data will be kept.' '使用中的通道會重新連線。資料將保留。' '使用中的通道将重新连接。保留数据。' '使用中の接続は再起動し、データは保持します。')
            $confirm = if ($action -eq 'repair') {
                InstallText 'Reinstall this version?' '重新安裝相同版本？' '重新安装相同版本？' '同じバージョンを再インストールしますか？'
            } else { InstallText 'Update now?' '現在更新？' '现在更新？' '今すぐ更新しますか？' }
            if (!(ConfirmInstall $confirm)) { continue }
            if (!$release) { $release = ReadRelease $tag }
            InvokeBundle $info $release $local $action
            Write-Host (InstallText 'Maintenance completed.' '維護完成。' '维护完成。' 'メンテナンス完了。')
            return
        }
    }
    $menuResult = @{Show=$false}
    $oldTls = [Net.ServicePointManager]::SecurityProtocol
    $savedOptions,$savedPath,$savedLanguage = $env:NODE_OPTIONS,$env:NODE_PATH,$env:UNION_SETUP_LANGUAGE
    try {
        $env:NODE_OPTIONS = $env:NODE_PATH = $null
        try {
            $lang = Join-Path $dataDir 'dashboard\language.json'
            if ([IO.File]::Exists($lang)) {
                $pref = (LoadJson $lang).language
                if ($pref -is [string] -and $pref -in @('en','zh-TW','zh-CN','ja')) { $culture = $pref }
            }
        } catch {}
        $env:UNION_SETUP_LANGUAGE = InstallText 'en' 'zh-TW' 'zh-CN' 'ja'
        [Net.ServicePointManager]::SecurityProtocol = $oldTls -bor [Net.SecurityProtocolType]::Tls12
        $ProgressPreference = 'SilentlyContinue'
        try { $info = GetInstall } catch {
            Write-Warning (InstallText 'Cannot verify this installation. Check the folder and version pointer. No changes made.' '無法確認安裝來源，請檢查目錄和版本指標。未變更任何檔案。' '无法确认安装来源，请检查目录和版本指针。未更改文件。' 'インストールを確認できません。フォルダーとバージョンを確認してください。変更はありません。')
            Write-Host $root
            return
        }
        if ($info.kind -eq 'busy') {
            Write-Warning (InstallText 'Maintenance in progress. Try later.' '已有維護作業，請稍後重試。' '维护中，请稍后重试。' 'メンテナンス中です。')
            return
        }
        if ($readonlyInput) { Write-Host (InstallText 'Use an interactive PowerShell window to make changes.' '請在互動式 PowerShell 視窗操作。' '请在交互式 PowerShell 窗口操作。' '操作には対話式 PowerShell が必要です。') }
        if ($info.kind -eq 'installed') { Maintain $info; return }
        Banner (InstallText 'Setup' '安裝精靈' '安装向导' 'セットアップ') '' | ForEach-Object { Write-Host $_ }
        if ($info.kind -ne 'retained') { Write-Host (InstallText '  Install for this account, then create a local dashboard login.' '  安裝在目前的 Windows 帳戶下，再設定本機控制台帳號。' '  安装到当前 Windows 帐户，然后设置本机控制台帐号。' '  このユーザー用にインストールし、ローカルのログインを設定します。') }
        if ($readonlyInput) { return }
        $prompt = if ($info.kind -eq 'retained') {
            InstallText 'Reinstall with your existing data?' '沿用現有資料重新安裝？' '使用现有数据重新安装？' '既存データを残して再インストールしますか？'
        } else {
            InstallText 'Download and install for this user?' '為此使用者下載並安裝？' '为此用户下载并安装？' 'このユーザー向けにインストールしますか？'
        }
        if (!(ConfirmInstall $prompt)) { return }
        $release = ReadRelease ''
        InvokeBundle $info $release $false 'install'
        if ($info.kind -in @('new','empty')) { Start-Process -FilePath $product -WorkingDirectory $root }
        else { Start-Process -FilePath $product -WorkingDirectory $root -ArgumentList 'control' }
    } catch {
        if ($_.Exception.Message -eq 'unconfirmed') {
            Write-Warning (InstallText 'Removal not confirmed. Check the folder before reinstalling.' '尚未確認完整移除。重新安裝前請檢查目錄。' '尚未确认移除完成，重新安装前请检查目录。' '削除を確認できません。フォルダーを確認してください。')
        } else {
            Write-Warning (InstallText 'Setup interrupted. Check the network, signed package and installation folder before retrying.' '作業中斷。請檢查網路、套件簽章與安裝目錄後重試。' '操作中断，请检查网络、软件包签名与安装目录后重试。' '処理が中断されました。ネットワーク、署名、保存先を確認してください。')
        }
    } finally {
        $env:NODE_OPTIONS = $savedOptions
        $env:NODE_PATH = $savedPath
        $env:UNION_SETUP_LANGUAGE = $savedLanguage
        [Net.ServicePointManager]::SecurityProtocol = $oldTls
        if ($fromMenu -and !$plain -and $menuResult.Show) {
            [void](Read-Host (InstallText 'Press Enter to close' '按 Enter 關閉' '按 Enter 关闭' 'Enter で閉じる'))
        }
    }
}
