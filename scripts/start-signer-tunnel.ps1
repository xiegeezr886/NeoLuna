param([ValidateRange(5,300)][int]$StartupTimeoutSeconds = 180)
$ErrorActionPreference = 'Stop'
$runtimeRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../data/signer-env'))
$vm = Join-Path $runtimeRoot 'vm'
$ssh = (Get-Command ssh.exe).Source
$listener = Get-NetTCPConnection -State Listen -LocalPort 18081 -ErrorAction SilentlyContinue
if ($listener) {
    $pidFile = Join-Path $vm 'tunnel.pid'
    if (-not (Test-Path $pidFile)) { throw 'Local signer port is occupied by another process' }
    $savedId = [int](Get-Content $pidFile -Raw)
    $existing = Get-Process -Id $savedId -ErrorAction SilentlyContinue
    if ($existing -and $existing.Path -eq $ssh -and $listener.OwningProcess -eq $savedId) {
        Write-Output 'Existing signer tunnel is listening on 127.0.0.1:18081'
        return
    }
    throw 'Local signer port does not belong to this tunnel'
}
$probeArguments = @('-p','22222','-i','id_ed25519','-o','BatchMode=yes','-o','ConnectTimeout=5',
    '-o','StrictHostKeyChecking=yes','-o','UserKnownHostsFile=known_hosts','neoluna@127.0.0.1','true')
$ready = $false
$deadline = [DateTime]::UtcNow.AddSeconds($StartupTimeoutSeconds)
Write-Output 'Waiting for the independent VM SSH service with the saved host key...'
do {
    $probe = Start-Process -FilePath $ssh -ArgumentList $probeArguments -WorkingDirectory $vm -WindowStyle Hidden -PassThru `
        -RedirectStandardOutput (Join-Path $vm 'ssh-ready.stdout.log') -RedirectStandardError (Join-Path $vm 'ssh-ready.stderr.log')
    if (-not $probe.WaitForExit(7000)) { Stop-Process -Id $probe.Id; $probe.WaitForExit() }
    # Accessing HasExited refreshes the process handle for Windows PowerShell.
    if ($probe.HasExited -and $probe.ExitCode -eq 0) { $ready = $true; break }
    if ([DateTime]::UtcNow -lt $deadline) { Start-Sleep -Seconds 2 }
} while ([DateTime]::UtcNow -lt $deadline)
if (-not $ready) { throw 'Signer VM SSH did not become ready; inspect vm/ssh-ready.stderr.log' }
$arguments = @('-N','-p','22222','-i','id_ed25519','-o','BatchMode=yes','-o','ConnectTimeout=10',
    '-o','StrictHostKeyChecking=yes','-o','UserKnownHostsFile=known_hosts','-o','ExitOnForwardFailure=yes',
    '-o','ServerAliveInterval=15','-o','ServerAliveCountMax=2',
    '-L','127.0.0.1:18081:127.0.0.1:8080','neoluna@127.0.0.1')
$process = Start-Process -FilePath $ssh -ArgumentList $arguments -WorkingDirectory $vm -WindowStyle Hidden -PassThru `
    -RedirectStandardOutput (Join-Path $vm 'tunnel.stdout.log') -RedirectStandardError (Join-Path $vm 'tunnel.stderr.log')
[IO.File]::WriteAllText((Join-Path $vm 'tunnel.pid'), [string]$process.Id)
$deadline = [DateTime]::UtcNow.AddSeconds(15)
do {
    $process.Refresh()
    if ($process.HasExited) { throw 'SSH tunnel failed; inspect vm/tunnel.stderr.log' }
    $listener = Get-NetTCPConnection -State Listen -LocalPort 18081 -ErrorAction SilentlyContinue
    if ($listener -and $listener.OwningProcess -eq $process.Id) { Write-Output 'Signer tunnel is ready on 127.0.0.1:18081'; return }
    Start-Sleep -Milliseconds 250
} while ([DateTime]::UtcNow -lt $deadline)
if (-not $process.HasExited) { Stop-Process -Id $process.Id }
throw 'Signer tunnel startup timed out'
