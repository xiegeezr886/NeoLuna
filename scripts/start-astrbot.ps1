param([switch]$Check, [switch]$RestartGateway)
$ErrorActionPreference = 'Stop'
$projectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$astrbotRoot = Join-Path $projectRoot 'data/AstrBot'
$pythonExe = Join-Path $astrbotRoot '.venv/Scripts/python.exe'
$previousOneBot = [Environment]::GetEnvironmentVariable('NEOLUNA_ONEBOT_TOKEN')
$previousSigner = [Environment]::GetEnvironmentVariable('NEOLUNA_SIGNER_TOKEN')
$previousUtf8 = [Environment]::GetEnvironmentVariable('PYTHONUTF8')

function Get-ManagedProcess([string]$Name, [string]$Marker) {
    $pidFile = Join-Path $astrbotRoot "$Name.pid"
    if (!(Test-Path -LiteralPath $pidFile)) { return $null }
    $processId = 0
    if (![int]::TryParse((Get-Content -LiteralPath $pidFile -Raw).Trim(), [ref]$processId)) { throw "Invalid $Name PID file" }
    $process = Get-CimInstance Win32_Process -Filter "ProcessId = $processId"
    if ($process -and !($process.CommandLine.Contains($Marker))) { throw "$Name PID belongs to another process" }
    return $process
}

Push-Location $projectRoot
try {
    $env:PYTHONUTF8 = '1'
    $env:NEOLUNA_ONEBOT_TOKEN = (Get-Content -LiteralPath (Join-Path $astrbotRoot 'onebot.token') -Raw).Trim()
    $env:NEOLUNA_SIGNER_TOKEN = (Get-Content -LiteralPath 'data/signer-env/signer.token' -Raw).Trim()
    node src/cli.js --config config.astrbot.local.json --check
    if ($LASTEXITCODE -ne 0) { throw 'NeoLuna configuration check failed' }
    if ($Check) { return }

    & (Join-Path $PSScriptRoot 'start-signer-vm.ps1')
    & (Join-Path $PSScriptRoot 'start-signer-tunnel.ps1')
    node scripts/check-local-signer.js
    if ($LASTEXITCODE -ne 0) { throw 'Local signer is unavailable' }

    $astrbot = Get-ManagedProcess 'astrbot' 'astrbot.cli'
    if (!$astrbot) {
        $astrbot = Start-Process -FilePath $pythonExe -ArgumentList @('-m','astrbot.cli','run') -WorkingDirectory $astrbotRoot -WindowStyle Hidden -RedirectStandardOutput (Join-Path $astrbotRoot 'stdout.log') -RedirectStandardError (Join-Path $astrbotRoot 'stderr.log') -PassThru
        $astrbot.Id | Set-Content -LiteralPath (Join-Path $astrbotRoot 'astrbot.pid')
    }
    $deadline = [DateTime]::UtcNow.AddSeconds(50)
    while (!(Get-NetTCPConnection -LocalAddress '127.0.0.1' -LocalPort 6199 -State Listen -ErrorAction SilentlyContinue)) {
        if ([DateTime]::UtcNow -ge $deadline) { throw 'AstrBot did not open port 6199; inspect data/AstrBot/stderr.log' }
        Start-Sleep -Milliseconds 500
    }
    $neoluna = Get-ManagedProcess 'neoluna' 'config.astrbot.local.json'
    if ($neoluna -and $RestartGateway) {
        Stop-Process -Id $neoluna.ProcessId
        Wait-Process -Id $neoluna.ProcessId -Timeout 5 -ErrorAction SilentlyContinue
        $neoluna = $null
    }
    if (!$neoluna) {
        $nodeExe = (Get-Command node).Source
        $neoluna = Start-Process -FilePath $nodeExe -ArgumentList @('src/cli.js','--config','config.astrbot.local.json','--live') -WorkingDirectory $projectRoot -WindowStyle Hidden -RedirectStandardOutput (Join-Path $astrbotRoot 'neoluna.stdout.log') -RedirectStandardError (Join-Path $astrbotRoot 'neoluna.stderr.log') -PassThru
        $neoluna.Id | Set-Content -LiteralPath (Join-Path $astrbotRoot 'neoluna.pid')
    }
    Write-Output 'AstrBot: http://127.0.0.1:6185/'
    Write-Output 'Login details: data/AstrBot/dashboard-login.txt'
    Write-Output 'Gateway log: data/AstrBot/neoluna.stdout.log (scan the QR if awaiting_user)'
} finally {
    [Environment]::SetEnvironmentVariable('NEOLUNA_ONEBOT_TOKEN', $previousOneBot)
    [Environment]::SetEnvironmentVariable('NEOLUNA_SIGNER_TOKEN', $previousSigner)
    [Environment]::SetEnvironmentVariable('PYTHONUTF8', $previousUtf8)
    Pop-Location
}
