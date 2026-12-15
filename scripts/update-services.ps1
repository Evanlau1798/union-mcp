param(
    [Parameter(Mandatory=$true)][ValidateSet('Snapshot','Stop','Verify','Replace','Private')][string]$Mode,
    [Parameter(Mandatory=$true)][string]$ConfigPath,
    [string]$ExpectedEntry,
    [int]$UpdaterPid = 0,
    [string]$LauncherPath,
    [string]$ReplacementPath,
    [string]$DirectoryPath
)
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=New-Object Text.UTF8Encoding($false)
Import-Module (Join-Path $PSHOME 'Modules\CimCmdlets\CimCmdlets.psd1')
if (-not ('UnionServiceIdentity' -as [type])) { Add-Type -Path (Join-Path $PSScriptRoot 'ServiceIdentity.cs') }

function Plain([string]$Value) {
    if($Value -notmatch '^(?:[A-Za-z]:[\\/]|\\\\[^\\/]+\\[^\\/]+\\)'){throw 'Absolute paths are required.'}
    $full=[IO.Path]::GetFullPath($Value)
    if(($full -replace '^[A-Za-z]:','').Contains(':')){throw 'Alternate streams are not allowed.'}
    $part=$full
    while($part){
        if(Test-Path -LiteralPath $part){if(((Get-Item -LiteralPath $part -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0){throw 'Reparse points are not allowed.'}}
        $part=[IO.Path]::GetDirectoryName($part)
    }
    return $full
}
function Same([string]$Left,[string]$Right) {
    if($Left -match '^(?:[A-Za-z]:[\\/]|\\\\)' -and $Right -match '^(?:[A-Za-z]:[\\/]|\\\\)'){
        return [StringComparer]::OrdinalIgnoreCase.Equals([IO.Path]::GetFullPath($Left),[IO.Path]::GetFullPath($Right))
    }
    return [StringComparer]::Ordinal.Equals($Left,$Right)
}
function Has-Args([string[]]$Arguments,[string[]]$Identity){
    for($i=0;$i -le $Arguments.Count-$Identity.Count;$i++){
        $match=$true
        for($j=0;$j -lt $Identity.Count;$j++){if(!(Same $Arguments[$i+$j] $Identity[$j])){$match=$false;break}}
        if($match){return $true}
    }
    return $false
}
function Owner($Row){
    $owner = [UnionServiceIdentity]::Owner($Row.ProcessId, $Row.CreationDate)
    if($owner -ne $script:sid){throw 'Managed process belongs to another user.'}
}

try {
    $config=[IO.File]::ReadAllText((Plain $ConfigPath)) | ConvertFrom-Json
    $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    if($Mode -eq 'Private'){
        $directory=Plain $DirectoryPath
        $data = [IO.Path]::GetDirectoryName((Plain $ConfigPath))
        $versions = if ($config.portable_root) { Join-Path $config.portable_root 'versions' } else { Join-Path $data 'updates\portable\versions' }
        $parent = [IO.Path]::GetDirectoryName($directory)
        $id = [IO.Path]::GetFileName($directory)
        $portable = $id -cmatch '^[a-f0-9]{40}$' -and (Same $parent (Plain $versions))
        $source = $config.repository -and $id -cmatch '^[a-f0-9]{24}$' -and (Same $parent (Plain (Join-Path $config.repository '.artifacts\updates')))
        if (!$portable -and !$source) { throw 'Private release directory is outside the update root.' }
        $acl=New-Object Security.AccessControl.DirectorySecurity
        $acl.SetAccessRuleProtection($true,$false)
        foreach($identity in @($sid,'S-1-5-18')){
            $rule=New-Object Security.AccessControl.FileSystemAccessRule([Security.Principal.SecurityIdentifier]::new($identity),'FullControl','ContainerInherit,ObjectInherit','None','Allow')
            $acl.AddAccessRule($rule)
        }
        Set-Acl -LiteralPath $directory -AclObject $acl
        '{"status":"private"}';exit 0
    }
    if($Mode -eq 'Replace'){
        $launcher=Plain $LauncherPath;$replacement=Plain $ReplacementPath
        $allowedTarget = @($config.targets | Where-Object {Same $_.launcher $launcher}).Count -gt 0
        if(!$allowedTarget -and [IO.Path]::GetFileName($launcher) -eq 'start-dashboard.ps1'){
            $startup=[IO.File]::ReadAllText((Plain $config.startup_config)) | ConvertFrom-Json
            $dash=@($startup.services | Where-Object name -eq 'union-dashboard')
            $allowedTarget=($dash.Count -eq 1 -and $dash[0].identity_arguments.Count -eq 2 -and
                $dash[0].identity_arguments[0] -eq '-File' -and (Same $dash[0].identity_arguments[1] $launcher))
        }
        if(!$allowedTarget -or
           !$replacement.StartsWith($launcher+'.update-',[StringComparison]::OrdinalIgnoreCase) -or
           [IO.Path]::GetDirectoryName($launcher) -ne [IO.Path]::GetDirectoryName($replacement)){throw 'Replacement target is outside its configured launcher.'}
        Set-Acl -LiteralPath $replacement -AclObject (Get-Acl -LiteralPath $launcher)
        [IO.File]::Replace($replacement,$launcher,[System.Management.Automation.Language.NullString]::Value)
        '{"status":"replaced"}';exit 0
    }
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class UnionUpdateArguments {
    [DllImport("shell32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr CommandLineToArgvW(string command,out int count);
    [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr value);
    public static string[] Parse(string command){
        int count;var ptr=CommandLineToArgvW(command,out count);
        if(ptr==IntPtr.Zero)throw new InvalidOperationException("Cannot inspect process arguments.");
        try{var args=new string[count];for(int i=0;i<count;i++)args[i]=Marshal.PtrToStringUni(Marshal.ReadIntPtr(ptr,i*IntPtr.Size));return args;}
        finally{LocalFree(ptr);}
    }
}
'@
    $startup=[IO.File]::ReadAllText((Plain $config.startup_config)) | ConvertFrom-Json
    $all=@(Get-CimInstance Win32_Process)
    $roots=@();$trees=@();$results=@()
    foreach($target in $config.targets){
        $services=@($startup.services | Where-Object name -eq $target.service)
        if($services.Count -ne 1){throw 'Update target must select exactly one configured service.'}
        $service=$services[0]
        if(!$service.identity_arguments -or !$service.executable){throw 'Managed service identity is missing.'}
        $matches=@($all | Where-Object {
            $_.ExecutablePath -and (Same $_.ExecutablePath $service.executable) -and $_.CommandLine -and
            (Has-Args ([UnionUpdateArguments]::Parse($_.CommandLine) | Select-Object -Skip 1) $service.identity_arguments)
        })
        if($matches.Count -gt 1 -or ($Mode -ne 'Stop' -and $matches.Count -ne 1)){throw 'Expected one running managed service.'}
        if(!$matches.Count){continue}
        $root=$matches[0];Owner $root
        $members=@{};$members[[int]$root.ProcessId]=$root
        do{
            $added=0
            foreach($row in $all){
                $parent=$members[[int]$row.ParentProcessId]
                if($parent -and !$members.ContainsKey([int]$row.ProcessId) -and $row.CreationDate -ge $parent.CreationDate){$members[[int]$row.ProcessId]=$row;$added++}
            }
        }while($added)
        if($members.Count -gt 512 -or $members.ContainsKey($UpdaterPid)){throw 'Unsafe process tree or updater running inside its managed service.'}
        foreach($other in @($startup.services | Where-Object name -notin $config.targets.service)){
            $overlap=@($all | Where-Object {
                $members.ContainsKey([int]$_.ProcessId) -and $_.ExecutablePath -and (Same $_.ExecutablePath $other.executable) -and $_.CommandLine -and
                (Has-Args ([UnionUpdateArguments]::Parse($_.CommandLine) | Select-Object -Skip 1) $other.identity_arguments)
            })
            if($overlap.Count){throw 'Managed tree contains an unselected registered service.'}
        }
        foreach($row in $members.Values){Owner $row}
        if($Mode -ne 'Stop'){
            $nodes=@($members.Values | Where-Object {
                $_.ExecutablePath -and (Same $_.ExecutablePath $config.node_executable) -and $_.CommandLine -and
                (Has-Args ([UnionUpdateArguments]::Parse($_.CommandLine) | Select-Object -Skip 1) @($ExpectedEntry))
            })
            if($nodes.Count -ne 1){throw 'Managed service did not load the expected runtime.'}
            if($Mode -eq 'Verify'){
                if(!$service.ready_port -and !$target.health_url_file){throw 'A port or loopback health URL file is required.'}
                if($service.ready_port){
                    $listeners=@(Get-NetTCPConnection -LocalPort $service.ready_port -State Listen -ErrorAction SilentlyContinue)
                    if(!$listeners.Count -or @($listeners | Where-Object {!$members.ContainsKey([int]$_.OwningProcess)}).Count){throw 'Readiness port does not belong to this service tree.'}
                }
                if($target.health_url_file){
                    $url=[IO.File]::ReadAllText((Plain $target.health_url_file)).Trim().TrimEnd('/')
                    if($url -notmatch '^http://127\.0\.0\.1:(\d+)$'){throw 'Health probes must use a loopback HTTP URL.'}
                    $port=[int]$Matches[1]
                    $listeners=@(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)
                    if(!$listeners.Count -or @($listeners | Where-Object {!$members.ContainsKey([int]$_.OwningProcess)}).Count){throw 'Health listener belongs to another service.'}
                    if((Invoke-WebRequest -Uri ($url+'/readyz') -UseBasicParsing -TimeoutSec 2).StatusCode -ne 200){throw 'Service readiness failed.'}
                }
            }
            $results+=[pscustomobject]@{name=$target.service;root_pid=[int]$root.ProcessId;node_pid=[int]$nodes[0].ProcessId}
        }
        $roots+=$root;$trees+=@($members.Values)
    }
    if($Mode -eq 'Stop'){
        foreach($row in @($roots)+@($trees | Where-Object ProcessId -notin $roots.ProcessId)){
            $current=Get-CimInstance Win32_Process -Filter "ProcessId=$($row.ProcessId)"
            if(!$current){continue}
            if($current.CreationDate -ne $row.CreationDate -or $current.ExecutablePath -ne $row.ExecutablePath){throw 'Reused process identity; stop refused.'}
            Stop-Process -Id $row.ProcessId -Force
        }
    }
    [pscustomobject]@{services=@($results);status='ok'} | ConvertTo-Json -Depth 4 -Compress
}catch{[Console]::Error.WriteLine($_.Exception.Message);exit 1}
