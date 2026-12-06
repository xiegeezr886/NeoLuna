# Exposes the WSL sshd to the local subnet without waiting for a reboot:
# a port proxy on 2222 that lands on Windows' loopback 22, which WSL already
# forwards to the distro's sshd. The signer itself stays on the WSL loopback.
#
# Run from an elevated PowerShell:
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\expose-signer-portproxy.ps1
param(
    [int]$ListenPort = 2222,
    [string]$LogPath = (Join-Path $PSScriptRoot '..\_zcode\portproxy-setup.log')
)

$ErrorActionPreference = 'Stop'

function Say([string]$message) {
    $line = '{0} {1}' -f (Get-Date -Format 'HH:mm:ss'), $message
    Write-Host $line
    if ($LogPath) {
        $folder = Split-Path -Parent $LogPath
        if ($folder -and !(Test-Path $folder)) { New-Item -ItemType Directory -Force -Path $folder | Out-Null }
        Add-Content -Path $LogPath -Value $line -Encoding UTF8
    }
}

$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (!$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'This script needs an elevated PowerShell (Run as administrator).'
}

Say "host: $env:COMPUTERNAME, forwarding 0.0.0.0:$ListenPort -> 127.0.0.1:22 (WSL sshd via wslrelay)"

Set-Service -Name iphlpsvc -StartupType Automatic
if ((Get-Service iphlpsvc).Status -ne 'Running') { Start-Service iphlpsvc }
Say "iphlpsvc: $((Get-Service iphlpsvc).Status)"

$existing = netsh interface portproxy show v4tov4 | Select-String -Pattern ":$ListenPort\b"
if ($existing) {
    Say "a v4tov4 rule for $ListenPort already exists: $($existing.Line.Trim())"
    netsh interface portproxy delete v4tov4 listenport=$ListenPort listenaddress=0.0.0.0 | Out-Null
    Say 'removed it to rewrite the same rule'
}
netsh interface portproxy add v4tov4 listenport=$ListenPort listenaddress=0.0.0.0 connectport=22 connectaddress=127.0.0.1 | Out-Null
Say "rule added: 0.0.0.0:$ListenPort -> 127.0.0.1:22"

$ruleName = 'ssh-tunnel-signer'
if (!(Get-NetFirewallRule -Name $ruleName -ErrorAction SilentlyContinue)) {
    New-NetFirewallRule -Name $ruleName -DisplayName "NeoLuna signer tunnel ($ListenPort)" `
        -Direction Inbound -Protocol TCP -LocalPort $ListenPort -Action Allow `
        -RemoteAddress LocalSubnet -Profile Private, Domain | Out-Null
    Say "firewall rule added: TCP $ListenPort from the local subnet"
} else {
    Say 'firewall rule already present'
}

Start-Sleep -Seconds 1
Say '--- portproxy table ---'
netsh interface portproxy show v4tov4 | ForEach-Object { Say $_ }

$addresses = Get-NetIPAddress -AddressFamily IPv4 |
    Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' } |
    Select-Object -ExpandProperty IPAddress
Say "LAN addresses: $($addresses -join ', ')"
Say 'from another device:'
Say "  ssh -p $ListenPort -N -L 18081:127.0.0.1:8080 Neoluna@<address above>"
Say '  acidify.signer.url = "http://127.0.0.1:18081/"'
Say 'done'
