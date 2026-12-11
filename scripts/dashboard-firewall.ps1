# Run from an elevated PowerShell terminal only if Windows Firewall blocks the dashboard.
[CmdletBinding(SupportsShouldProcess)]
param(
    [Parameter(Mandatory)]
    [ValidatePattern('^(10\.|172\.(1[6-9]|2[0-9]|3[01])\.|192\.168\.)')]
    [string]$Address,
    [ValidateRange(1, 65535)]
    [int]$Port = 28330,
    [switch]$Remove
)
$ErrorActionPreference = 'Stop'
if ([ipaddress]::Parse($Address).ToString() -cne $Address) { throw 'Use a numeric private IPv4 address.' }
$name = "UnionMCP-Dashboard-$Address-$Port"
$label = "Union MCP Dashboard HTTPS ($Address port $Port)"
$rule = Get-NetFirewallRule -Name $name -ErrorAction SilentlyContinue
if ($rule -and $rule.DisplayName -ne $label) { throw 'A different rule already uses this name.' }

if ($Remove) {
    if ($rule -and $PSCmdlet.ShouldProcess($label, 'Remove firewall rule')) {
        Remove-NetFirewallRule -Name $name
    }
    return
}

$nic = Get-NetIPAddress -IPAddress $Address -AddressFamily IPv4 -AddressState Preferred
if (@($nic).Count -ne 1 -or (Get-NetConnectionProfile -InterfaceIndex $nic.InterfaceIndex).NetworkCategory -ne 'Private') {
    throw 'Select one connected Windows Private network.'
}
$listener = Get-NetTCPConnection -LocalAddress $Address -LocalPort $Port -State Listen
if (@($listener).Count -ne 1) { throw 'Enable dashboard LAN access before adding a rule.' }
$program = (Get-Process -Id $listener.OwningProcess).Path
if (!$program -or [IO.Path]::GetFileName($program) -ne 'node.exe') { throw 'Expected a Node.js listener.' }
if ($rule) { throw 'Rule exists. Inspect it or use -Remove before replacing it.' }

if ($PSCmdlet.ShouldProcess($label, "Allow inbound TCP from LocalSubnet on Private networks for $program")) {
    New-NetFirewallRule -Name $name -DisplayName $label -Direction Inbound -Action Allow -Profile Private -Protocol TCP `
        -Program $program -LocalAddress $Address -LocalPort $Port -RemoteAddress LocalSubnet
}
