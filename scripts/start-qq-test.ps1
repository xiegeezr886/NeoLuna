param([switch]$Live, [string]$Config = 'config.local.json', [string]$Plan, [switch]$Inbox,
    [string[]]$AllowPrivate, [string[]]$AllowGroup, [string[]]$AllowUser, [switch]$AllowQzone)
$ErrorActionPreference = 'Stop'
$projectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
Push-Location $projectRoot
$previous = [Environment]::GetEnvironmentVariable('NEOLUNA_SIGNER_TOKEN')
try {
    $env:NEOLUNA_SIGNER_TOKEN = (Get-Content -LiteralPath data/signer-env/signer.token -Raw).Trim()
    if ($env:NEOLUNA_SIGNER_TOKEN -notmatch '^[0-9a-f]{64}$') { throw 'Invalid local signer token file' }
    # Plans and designated targets are validated offline as well; the token never is passed on.
    $liveArguments = @('--config', $Config)
    if ($Plan) { $liveArguments += @('--plan', $Plan) }
    if ($Inbox) { $liveArguments += '--inbox' }
    foreach ($target in $AllowPrivate) { $liveArguments += @('--allow-private', $target) }
    foreach ($target in $AllowGroup) { $liveArguments += @('--allow-group', $target) }
    foreach ($target in $AllowUser) { $liveArguments += @('--allow-user', $target) }
    if ($AllowQzone) { $liveArguments += '--allow-qzone' }
    if ($Live) {
        & (Join-Path $PSScriptRoot 'start-signer-vm.ps1')
        & (Join-Path $PSScriptRoot 'start-signer-tunnel.ps1')
        node scripts/check-local-signer.js
        if ($LASTEXITCODE -ne 0) { throw 'Local signer is not ready' }
        node scripts/live-test.js @liveArguments --live
    } else {
        node scripts/live-test.js @liveArguments --check
    }
    $result = $LASTEXITCODE
} finally {
    [Environment]::SetEnvironmentVariable('NEOLUNA_SIGNER_TOKEN', $previous)
    Pop-Location
}
exit $result
