param([ValidateSet('whpx','tcg')][string]$Acceleration = 'whpx')
$ErrorActionPreference = 'Stop'
$projectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$runtimeRoot = Join-Path $projectRoot 'data/signer-env'
$qemu = Join-Path $runtimeRoot 'tools/ucrt64/bin/qemu-system-x86_64.exe'
$vm = Join-Path $runtimeRoot 'vm'
if (Test-Path (Join-Path $vm 'qemu.pid')) {
    $existing = Get-Content (Join-Path $vm 'qemu.pid') -Raw
    $process = Get-Process -Id ([int]$existing) -ErrorAction SilentlyContinue
    if ($process -and $process.Path -eq $qemu) { Write-Output "Signer VM already running: PID $existing"; return }
}
foreach ($port in @(22222,22990)) {
    if (Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue) { throw "Local port $port is occupied" }
}
$accelerator = if ($Acceleration -eq 'tcg') { 'tcg,thread=multi' } else { 'whpx' }
$cpu = if ($Acceleration -eq 'tcg') { 'max' } else { 'qemu64' }
$arguments = @('-name','neoluna-signer','-machine','q35','-accel',$accelerator,'-cpu',$cpu,
    '-smp','2','-m','2048','-display','none','-monitor','none',
    '-serial','file:serial.log','-qmp','tcp:127.0.0.1:22990,server=on,wait=off',
    '-drive','file=disk.qcow2,if=virtio,format=qcow2','-drive','file=seed.iso,if=virtio,format=raw,readonly=on',
    '-netdev','user,id=network0,hostfwd=tcp:127.0.0.1:22222-:22','-device','virtio-net-pci,netdev=network0')
$process = Start-Process -FilePath $qemu -ArgumentList $arguments -WorkingDirectory $vm -WindowStyle Hidden -PassThru `
    -RedirectStandardOutput (Join-Path $vm 'qemu.stdout.log') -RedirectStandardError (Join-Path $vm 'qemu.stderr.log')
[IO.File]::WriteAllText((Join-Path $vm 'qemu.pid'), [string]$process.Id)
Write-Output "Started independent signer VM: PID $($process.Id), SSH 127.0.0.1:22222"
