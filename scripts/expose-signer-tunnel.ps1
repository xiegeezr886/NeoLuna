# Exposes the signer tunnel endpoint on the LAN: Windows OpenSSH Server, keys
# only, listening on 22 for the local subnet, with the tunnel key authorized.
#
# Run it from an elevated PowerShell:
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\expose-signer-tunnel.ps1
#
# It is idempotent: every step checks first, and the sshd_config change keeps a
# timestamped backup. Nothing here touches the signer itself, which stays on the
# WSL loopback.
param(
    [int]$ListenPort = 2222,
    [string]$PublicKeyPath = (Join-Path $env:USERPROFILE '.ssh\neoluna_signer.pub'),
    [string]$LogPath = (Join-Path $PSScriptRoot '..\_zcode\sshd-setup.log')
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

Say "host: $env:COMPUTERNAME, user: $env:USERNAME, log: $LogPath"

# 1. The server capability (the client tools alone do not include sshd.exe).
$capability = Get-WindowsCapability -Online -Name 'OpenSSH.Server*' | Select-Object -First 1
if (!$capability) { throw 'This Windows build does not offer OpenSSH.Server.' }
if ($capability.State -ne 'Installed') {
    Say "installing $($capability.Name) (this downloads from Windows Update)"
    $result = Add-WindowsCapability -Online -Name $capability.Name
    Say "install result: $($result.RestartNeeded) restart needed"
} else {
    Say 'OpenSSH.Server already installed'
}

# 2. Run it at boot.
Set-Service -Name sshd -StartupType Automatic
if ((Get-Service sshd).Status -ne 'Running') { Start-Service sshd }
Say "sshd: $((Get-Service sshd).Status), start type $((Get-Service sshd).StartType)"

# 3. Keys only. The default configuration accepts passwords, which this endpoint
#    must not: it exists so one machine can forward a port.
$config = Join-Path $env:ProgramData 'ssh\sshd_config'
if (Test-Path $config) {
    $backup = "$config.bak-neoluna-$(Get-Date -Format 'yyyyMMdd-HHmmss')"
    Copy-Item $config $backup
    Say "sshd_config backed up to $backup"
    $text = Get-Content $config -Raw
    $wanted = [ordered]@{
        'Port' = "$ListenPort"
        'PasswordAuthentication' = 'no'
        'KbdInteractiveAuthentication' = 'no'
        'PubkeyAuthentication' = 'yes'
        'PermitRootLogin' = 'no'
        'AllowTcpForwarding' = 'yes'
    }
    foreach ($key in $wanted.Keys) {
        $value = $wanted[$key]
        if ($text -match "(?im)^\s*#?\s*$key\s+\S+") {
            $text = [regex]::Replace($text, "(?im)^\s*#?\s*$key\s+\S+", "$key $value")
        } else {
            $text = $text.TrimEnd() + "`r`n$key $value`r`n"
        }
    }
    Set-Content -Path $config -Value $text -Encoding ascii
    Say 'sshd_config: password off, keys on, root off, forwarding on'
} else {
    Say "no sshd_config at $config — the capability install should have created it"
}

# 4. The key. An administrator's key lives in administrators_authorized_keys, and
#    sshd refuses it unless only SYSTEM and Administrators can read it.
$adminKeys = Join-Path $env:ProgramData 'ssh\administrators_authorized_keys'
if (Test-Path $PublicKeyPath) {
    $public = (Get-Content $PublicKeyPath -Raw).Trim()
    $existing = if (Test-Path $adminKeys) { Get-Content $adminKeys -Raw } else { '' }
    if ($existing -notmatch [regex]::Escape($public.Split(' ')[1])) {
        Add-Content -Path $adminKeys -Value $public -Encoding ascii
        Say "authorized $PublicKeyPath"
    } else {
        Say 'that key is already authorized'
    }
} else {
    Say "no public key at $PublicKeyPath — the tunnel will not authenticate until one is added"
}
if (Test-Path $adminKeys) {
    icacls $adminKeys /inheritance:r /grant 'Administrators:F' /grant 'SYSTEM:F' | Out-Null
    Say 'administrators_authorized_keys: ACL set to Administrators + SYSTEM'
}

# 5. The LAN, not the world: the tunnel port open to the local subnet only. 2222
#    rather than 22, because WSL already answers on loopback 22 through wslrelay.
$ruleName = 'ssh-tunnel-signer'
$rule = Get-NetFirewallRule -Name $ruleName -ErrorAction SilentlyContinue
if (!$rule) {
    New-NetFirewallRule -Name $ruleName -DisplayName "NeoLuna signer tunnel ($ListenPort)" `
        -Direction Inbound -Protocol TCP -LocalPort $ListenPort -Action Allow -RemoteAddress LocalSubnet -Profile Private, Domain | Out-Null
    Say "firewall rule added: TCP $ListenPort from the local subnet"
} else {
    Say 'firewall rule already present'
}

Restart-Service sshd
Say "sshd restarted: $((Get-Service sshd).Status)"

# 6. What the other device needs.
$addresses = Get-NetIPAddress -AddressFamily IPv4 |
    Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' } |
    Select-Object -ExpandProperty IPAddress
Say "LAN addresses: $($addresses -join ', ')"
Say 'from another device:'
Say "  ssh -p $ListenPort -N -L 18081:127.0.0.1:8080 <user>@<address above>"
Say '  acidify.signer.url = "http://127.0.0.1:18081/"'
Say 'verify: curl -H "Authorization: Bearer <token>" http://127.0.0.1:18081/health'
Say 'done'
