# NOTE: 本文件必须保存为 UTF-8 with BOM（前三个字节 EF BB BF）。
# PowerShell 5.1 会把无 BOM 的 UTF-8 按 GBK 解析，中文注释与字符串会直接导致解析失败。
#Requires -RunAsAdministrator
<#
.SYNOPSIS
  在本机启用 WSL2 并安装 Ubuntu，供 NeoLuna 的协议 worker 与签名器使用。

.DESCRIPTION
  为什么需要管理员：启用 "Microsoft-Windows-Subsystem-Linux" 可选功能只能由管理员
  执行，且启用后通常需要重启一次。

  为什么必须 WSL2 而不是 WSL1：WSL1 的系统调用被转译到 Windows 内核，协议 TCP 仍由
  Windows 协议栈发出，平台一致性没有改善。本脚本装的是 WSL2。

  为什么选 Ubuntu：`signer/` 的部署脚本与 wrapper.node 的运行库在 Debian 系上验证过，
  Ubuntu 24.04（t64 包名）同时被 bootstrap-neoluna.sh 兼容；发行版本身对 NeoLuna
  不构成约束——只要是真实 Linux 内核即可。

  已经确认过的前提（2026-12-05 检查）：
    - Windows 11 家庭版 26200，winget 1.29 可用；
    - 虚拟机平台（VirtualMachinePlatform）已启用；
    - WSL 可选功能未启用，没有已安装的 WSL 包或发行版；
    - hypervisor 已在运行（WHPX 可用，签名 VM 用的就是它）。

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\scripts\wsl\install-wsl2.ps1
#>
[CmdletBinding()]
param(
    [string]$Distro = 'Ubuntu',
    [switch]$SkipRebootPrompt
)

$ErrorActionPreference = 'Stop'
$script:restartNeeded = $false
function Step($n, $text) { Write-Host "`n[$n] $text" -ForegroundColor Cyan }

if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'This script must run from an elevated PowerShell (Run as administrator).'
}

Step 1 'Enable the WSL optional feature (idempotent)'
$features = @('Microsoft-Windows-Subsystem-Linux', 'VirtualMachinePlatform')
foreach ($feature in $features) {
    $state = (Get-WindowsOptionalFeature -Online -FeatureName $feature).State
    Write-Host ("  {0}: {1}" -f $feature, $state)
    if ($state -ne 'Enabled') {
        Write-Host "  enabling $feature ..."
        $result = Enable-WindowsOptionalFeature -Online -FeatureName $feature -All -NoRestart -WarningAction SilentlyContinue
        Write-Host ("  restart needed: {0}" -f $result.RestartNeeded)
        $script:restartNeeded = $script:restartNeeded -or $result.RestartNeeded
    }
}

if ($script:restartNeeded) {
    Step 2 '重启后才能继续'
    Write-Host '  可选功能已经启用，但 WSL 在重启之前不会生效。'
    Write-Host '  这一步之后若继续跑 wsl --update / wsl --install，只会看到失败或长时间无输出。'
    Write-Host '  重启后重新运行本脚本：已启用的功能会被跳过，直接安装 WSL 与发行版。'
    if (-not $SkipRebootPrompt) {
        $answer = Read-Host '现在重启吗？(y/N)'
        if ($answer -eq 'y') { Restart-Computer }
    }
    exit 0
}

Step 2 'Install / update the WSL2 kernel and the WSL package'
$wsl = Join-Path $env:SystemRoot 'System32\wsl.exe'
& $wsl --update 2>&1 | ForEach-Object { "  $_" }
if ($LASTEXITCODE -ne 0) {
    Write-Host '  wsl --update failed; trying the Store package via winget ...'
    winget install --id Microsoft.WSL -e --accept-package-agreements --accept-source-agreements --disable-interactivity 2>&1 |
        ForEach-Object { "  $_" }
}
& $wsl --set-default-version 2 2>&1 | ForEach-Object { "  $_" }

Step 3 "Install the $Distro distribution (no launch yet)"
& $wsl --list --quiet 2>&1 | ForEach-Object { "  existing: $_" }
$installed = (& $wsl --list --quiet 2>$null) -replace "`0", ''
if ($installed -notcontains $Distro) {
    & $wsl --install -d $Distro --no-launch 2>&1 | ForEach-Object { "  $_" }
}

Step 4 'Create the default Linux user (NeoLuna / admin), sudo, systemd and the default entry'
$provision = Join-Path $PSScriptRoot 'provision-ubuntu.sh'
if (-not (Test-Path -LiteralPath $provision)) { throw "缺少 $provision" }
# `-u root` skips the interactive first-run user creation on current WSL builds,
# which is what makes this step unattended. USER_NAME / USER_PASS can be overridden
# by editing provision-ubuntu.sh.
& $wsl -d $Distro -u root -- sh $provision 2>&1 | ForEach-Object { "  $_" }
if ($LASTEXITCODE -eq 0) {
    # /etc/wsl.conf is read when the distribution starts, so restart it once.
    & $wsl --terminate $Distro 2>&1 | Out-Null
    Write-Host '  /etc/wsl.conf 已应用（systemd + 默认用户），发行版已重启。'
} else {
    Write-Warning ('无法在 ' + $Distro + ' 内自动完成用户创建：该发行版可能还要一次交互式首次启动。')
    Write-Warning ('处理：运行 wsl -d ' + $Distro + ' -u root，然后在该会话里执行：')
    Write-Warning ('  USER_NAME=Neoluna USER_PASS=admin sh ' + $provision)
    Write-Warning '完成后回到 Windows 再运行本脚本，或直接运行 bootstrap-neoluna.sh。'
}

Step 5 'Verify'
& $wsl --status 2>&1 | ForEach-Object { "  $_" }
& $wsl --list --verbose 2>&1 | ForEach-Object { "  $_" }
$who = (& $wsl -d $Distro -- whoami 2>&1) -join ''
Write-Host ("  default user in {0}: {1}" -f $Distro, $who.Trim())
$distroVersion = (& $wsl -d $Distro -- cat /proc/sys/kernel/osrelease 2>&1) -join ''
Write-Host ("  kernel: {0}" -f $distroVersion.Trim())

Write-Host ''
Write-Host '下一步（普通 PowerShell，不需要管理员）：' -ForegroundColor Green
Write-Host "  wsl -d $Distro -- sh /mnt/c/Users/<you>/Documents/NeoLuna/scripts/wsl/bootstrap-neoluna.sh"
