# What keeps 127.0.0.1:6712 pointed at the console server running in WSL.
#
# The desktop shell starts its own console server when the port is silent, and
# that server reads a Windows data directory, which is not where the gateway
# writes. WSL's own localhost forwarding drops the forward often enough that the
# shell would take the port for itself; this relay is a plain SSH forward, which
# stays up, and it runs from the task scheduler so it is not tied to a session.
param(
    [int]$Port = 6712,
    [string]$Distro = 'Ubuntu',
    [string]$KeyPath = (Join-Path $env:USERPROFILE '.ssh\neoluna_signer'),
    [string]$LogPath = (Join-Path $PSScriptRoot '..\..\data\desktop\logs\console-relay.log')
)

$ErrorActionPreference = 'Stop'

# Started from the registry's Run key, where PATH is not the interactive one:
# name the binaries outright.
$Windows = if ($env:SystemRoot) { $env:SystemRoot } else { 'C:\Windows' }
$Wsl = Join-Path $Windows 'System32\wsl.exe'
$Ssh = Join-Path $Windows 'System32\OpenSSH\ssh.exe'

function Note([string]$message) {
    $line = '{0} {1}' -f (Get-Date -Format 'HH:mm:ss'), $message
    if ($LogPath) {
        $folder = Split-Path -Parent $LogPath
        if ($folder -and !(Test-Path $folder)) { New-Item -ItemType Directory -Force -Path $folder | Out-Null }
        Add-Content -Path $LogPath -Value $line -Encoding UTF8
    }
}

Note "relay starting; wsl=$Wsl ssh=$Ssh"

# `hostname -I` arrives with a trailing space and is UTF-16; take the address
# with a regex rather than splitting the text.
function Get-WslAddress {
    $text = ((& $Wsl -d $Distro -- hostname -I 2>$null) -join ' ').Trim()
    if ($text -match '(\d{1,3}(?:\.\d{1,3}){3})') { return $Matches[1] }
    return $null
}

# The address changes when WSL restarts, so it is asked for every time.
$ip = Get-WslAddress
if (-not $ip) { Note 'no WSL address; nothing to forward'; exit 1 }
Note "forwarding 127.0.0.1:$Port to $ip (WSL $Distro)"

while ($true) {
    & $Ssh -N -o ExitOnForwardFailure=yes -o ServerAliveInterval=20 -o ServerAliveCountMax=3 `
        -o StrictHostKeyChecking=accept-new -i $KeyPath `
        -L "127.0.0.1:${Port}:127.0.0.1:${Port}" "Neoluna@$ip"
    $code = $LASTEXITCODE
    Note "the relay exited ($code); starting it again in 5 s"
    Start-Sleep -Seconds 5
    $next = Get-WslAddress
    if ($next) { $ip = $next }
}
