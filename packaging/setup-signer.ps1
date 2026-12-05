# NOTE: 本文件必须保存为 UTF-8 with BOM；构建时也会强制写入 BOM。
<#
.SYNOPSIS
  在 WSL2 里安装这个归档内嵌的签名服务。

.DESCRIPTION
  归档只在 x86_64 目标里带了官方模块（signer/module/wrapper.node）。这个脚本把
  归档目录映射成 WSL 路径，然后在里面执行 setup-signer.sh —— 不需要联网。

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\setup-signer.ps1
  powershell -ExecutionPolicy Bypass -File .\setup-signer.ps1 -Distro Ubuntu-24.04
#>
[CmdletBinding()]
param([string]$Distro = 'Ubuntu')

$ErrorActionPreference = 'Stop'
$module = Join-Path $PSScriptRoot 'signer/module/wrapper.node'
if (-not (Test-Path -LiteralPath $module)) {
    throw '这个归档没有内嵌签名模块（arm64 / Android 归档不带），请在有 x86_64 Linux 的机器上运行签名服务。'
}

$wsl = Join-Path $env:SystemRoot 'System32\wsl.exe'
if (-not (Test-Path -LiteralPath $wsl)) { throw '找不到 wsl.exe：先运行 scripts\wsl\install-wsl2.ps1' }

$linux = ((& $wsl -d $Distro -- wslpath -a $PSScriptRoot) -join '').Trim()
if (-not $linux) { throw "无法把 $PSScriptRoot 映射到 WSL 路径；确认发行版 $Distro 存在（wsl -l -v）" }

Write-Host "在 WSL($Distro) 内执行：cd $linux && sh setup-signer.sh"
& $wsl -d $Distro -- sh -lc "cd '$linux' && sh setup-signer.sh"
if ($LASTEXITCODE -ne 0) { throw '签名服务安装失败，见上面的输出' }
Write-Host '完成。NeoLuna 侧用 http://127.0.0.1:8080/ 和打印出来的 token。' -ForegroundColor Green
