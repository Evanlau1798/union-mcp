param(
    [Parameter(Mandatory)][string]$InstallRoot,
    [string]$Programs = [Environment]::GetFolderPath('Programs'),
    [switch]$CheckOnly
)
$ErrorActionPreference = 'Stop'
function PlainLocation([string]$Path) {
    if ($Path -notmatch '^[A-Za-z]:[\\/]' -or $Path.Substring(2).Contains(':')) { throw 'Invalid installation path.' }
    $full = [IO.Path]::GetFullPath($Path)
    for ($dir=$full; $dir; $dir=[IO.Path]::GetDirectoryName($dir)) {
        if ((Test-Path -LiteralPath $dir) -and ((Get-Item -LiteralPath $dir -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw 'Linked path.'
        }
    }
    return $full
}
$root = (PlainLocation $InstallRoot).TrimEnd('\')
$data = Join-Path $root 'data'
foreach ($name in 'isolated-preview','automation-preview','onboarding-preview') {
    if (Test-Path -LiteralPath (Join-Path $data $name)) { return }
}
$meta = [IO.File]::ReadAllText((PlainLocation (Join-Path $data 'union-update.json'))) | ConvertFrom-Json
$runtime = Split-Path $PSScriptRoot -Parent
$expected = Join-Path $root 'runtime'
$pointer = PlainLocation (Join-Path $root 'current.txt')
if ([IO.File]::Exists($pointer)) {
    $id = [IO.File]::ReadAllText($pointer).Trim()
    if ($id -cnotmatch '^[a-f0-9]{40}$') { throw 'Invalid version.' }
    $expected = Join-Path $root "versions\$id\runtime"
}
if ($meta.portable_root -isnot [string] -or ![string]::Equals($root,$meta.portable_root.TrimEnd('\/'.ToCharArray()),[StringComparison]::OrdinalIgnoreCase) -or
    $meta.startup_config -ne (Join-Path $data 'union-autostart.json') -or
    $runtime -ne $expected -or $meta.node_executable -ne (Join-Path $runtime 'node.exe')) { throw 'Unverified install.' }
$exe = PlainLocation (Join-Path $root 'Union MCP.exe')
if (![IO.File]::Exists($exe)) { throw 'Launcher missing.' }
$Programs = PlainLocation $Programs
$source = PlainLocation (Join-Path $PSScriptRoot 'install.ps1')
$script = PlainLocation (Join-Path $root 'Union-Maintenance.ps1')
$marker = '# Union MCP managed maintenance v1'
$content = $marker + [Environment]::NewLine + [IO.File]::ReadAllText($source)
$shell = New-Object -ComObject WScript.Shell
$ps = 'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe'
$arguments = '-NoProfile -ExecutionPolicy Bypass -File "' + $script + '"'
$culture = [Globalization.CultureInfo]::CurrentUICulture.Name
$label = if ($culture -match '^zh-(Hant|TW|HK|MO)') { -join [char[]](0x7dad,0x8b77) }
    elseif ($culture -match '^zh') { -join [char[]](0x7ef4,0x62a4) }
    elseif ($culture -match '^ja') { -join [char[]](0x30e1,0x30f3,0x30c6,0x30ca,0x30f3,0x30b9) }
    else { 'Maintenance' }
$entries = @(
    @{ Name = 'Union MCP'; Target = $exe; Args = 'control' },
    @{ Name = ('Union MCP ' + $label); Target = $ps; Args = $arguments }
)
$pending = @()
foreach ($item in $entries) {
    $link = PlainLocation (Join-Path $Programs ($item.Name + '.lnk'))
    if ([IO.File]::Exists($link)) {
        $existing = $shell.CreateShortcut($link)
        if ($existing.TargetPath -eq $item.Target -and $existing.Arguments -eq $item.Args) { continue }
        if ($existing.TargetPath -ne $exe -or $item.Target -ne $exe -or $existing.Arguments) { throw 'Another shortcut already owns this name.' }
    }
    $item.Link = $link
    $pending += $item
}
$old = if ([IO.File]::Exists($script)) { [IO.File]::ReadAllText($script) }
if ($null -ne $old -and !$old.StartsWith($marker+[Environment]::NewLine)) { throw 'Unmanaged maintenance file.' }
if ($CheckOnly) {
    if ($old -cne $content -or $pending.Count) { exit 3 }
    return
}
if ($old -cne $content) {
    $temp = $script + '.' + [guid]::NewGuid().ToString('N')
    try {
        [IO.File]::WriteAllText($temp,$content,(New-Object Text.UTF8Encoding($true)))
        if ($null -eq $old) { [IO.File]::Move($temp,$script) }
        else { [IO.File]::Replace($temp,$script,$temp+'.old'); [IO.File]::Delete($temp+'.old') }
    } finally { if ([IO.File]::Exists($temp)) { [IO.File]::Delete($temp) } }
}
[void][IO.Directory]::CreateDirectory($Programs)
foreach ($item in $pending) {
    $shortcut = $shell.CreateShortcut($item.Link)
    $shortcut.TargetPath = $item.Target
    $shortcut.Arguments = $item.Args
    $shortcut.WorkingDirectory = $root
    $shortcut.IconLocation = "$exe,0"
    $shortcut.Description = $item.Name
    $shortcut.Save()
}
