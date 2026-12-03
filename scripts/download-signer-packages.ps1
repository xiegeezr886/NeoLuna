$ErrorActionPreference = 'Stop'
$planPath = Join-Path $PSScriptRoot '../data/signer-env/package-plan.json'
$downloadRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../data/signer-env/downloads'))
$plan = Get-Content -LiteralPath $planPath -Raw | ConvertFrom-Json
$plan | ForEach-Object -Parallel {
    $ErrorActionPreference = 'Stop'
    $ProgressPreference = 'SilentlyContinue'
    $entry = $_
    $destination = Join-Path $using:downloadRoot $entry.file
    if ((Test-Path -LiteralPath $destination) -and ((Get-FileHash -LiteralPath $destination -Algorithm SHA256).Hash -eq $entry.sha256)) {
        Write-Output "Verified cached $($entry.name)"
        return
    }
    Invoke-WebRequest -Uri $entry.url -OutFile $destination -TimeoutSec 600
    if ((Get-FileHash -LiteralPath $destination -Algorithm SHA256).Hash -ne $entry.sha256) {
        throw "Package hash mismatch: $($entry.name)"
    }
    Write-Output "Downloaded and verified $($entry.name)"
} -ThrottleLimit 4
