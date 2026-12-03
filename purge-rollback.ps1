# dsh-purge 应急回滚
# 用途：应用补丁后 DeepSeek Harness 起不来时，手动恢复到官方原版。
# 用法：右键「使用 PowerShell 运行」，或在终端执行：
#   powershell -ExecutionPolicy Bypass -File "C:\Users\OMEN\Documents\NeoLuna\purge-rollback.ps1"

$ErrorActionPreference = 'Continue'
$res = 'C:\Users\OMEN\AppData\Local\Programs\DeepSeek Harness\resources'
$exe = 'C:\Users\OMEN\AppData\Local\Programs\DeepSeek Harness\DeepSeek Harness.exe'

Write-Host '=== 1. 结束所有 DeepSeek Harness 进程 ==='
Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue | ForEach-Object {
    Write-Host ("  kill PID {0}" -f $_.Id)
    Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue
}
Start-Sleep -Seconds 3

Write-Host '=== 2. 恢复 app.asar ==='
if (Test-Path "$res\app.asar.bak") {
    if (Test-Path "$res\app.asar") {
        Write-Host '  删除已就位的新 app.asar'
        Remove-Item "$res\app.asar" -Force -ErrorAction SilentlyContinue
    }
    Rename-Item "$res\app.asar.bak" 'app.asar' -ErrorAction SilentlyContinue
    Write-Host '  app.asar.bak -> app.asar  完成'
} else {
    Write-Host '  没有 app.asar.bak（说明未做过解包替换），跳过'
}

Write-Host '=== 3. 挪走解包出来的 resources\app ==='
if (Test-Path "$res\app") {
    $disabled = "$res\app.disabled-$([DateTime]::Now.ToString('yyyyMMdd-HHmmss'))"
    Rename-Item "$res\app" $disabled -ErrorAction SilentlyContinue
    Write-Host "  resources\app -> $disabled"
} else {
    Write-Host '  没有 resources\app，跳过'
}

Write-Host '=== 4. 重新启动客户端 ==='
if (Test-Path $exe) {
    Start-Process -FilePath $exe
    Write-Host '  已启动'
} else {
    Write-Host "  找不到 exe: $exe"
}

Write-Host ''
Write-Host '完成。若仍无法启动，说明原始 app.asar 已损坏，需要重新安装 DeepSeek Harness。'
