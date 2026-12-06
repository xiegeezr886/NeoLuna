# Keeps the WSL distro up.
#
# WSL asks the distro to power off when its last client exits, and that stops
# every NeoLuna unit 鈥?gateway, signer, mirror, console 鈥?in the middle of
# whatever it was doing; the next `wsl` command boots the distro again and
# `Restart=always` brings the units back. The journal recorded four such
# requests in one afternoon on 2026-12-06, each one a stop and a restart of the
# gateway, and a restarted gateway asks the login service for a new QR.
#
# One attached client is enough to keep the distro alive, so this holds one and
# re-attaches when it goes away (a `wsl --shutdown`, a WSL update, a reboot).
# Start it once per logon: scripts\windows\start-wsl-hold.cmd, or a Task
# Scheduler entry that runs that file at logon.
param(
    [string]$Distro = 'Ubuntu',
    [string]$Root = 'C:\Users\OMEN\Documents\NeoLuna'
)

$log = Join-Path $Root '_zcode\wsl-hold.log'
function Note([string]$message) {
    Add-Content -Path $log -Value ('{0} {1}' -f (Get-Date -Format 'HH:mm:ss'), $message) -Encoding UTF8
}

while ($true) {
    Note "attaching to $Distro"
    # `sleep` in the distro: no output, no CPU, and the client stays a client
    # until the distro stops or this process is killed.
    & wsl.exe -d $Distro -- bash -lc 'exec sleep 86400' 2>&1 | ForEach-Object { Note $_ }
    Note "the client exited (code $LASTEXITCODE); re-attaching in 10s"
    Start-Sleep -Seconds 10
}
