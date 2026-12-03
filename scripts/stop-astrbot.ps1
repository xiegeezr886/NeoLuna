$ErrorActionPreference = 'Stop'
$astrbotRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../data/AstrBot'))
foreach ($item in @(@('neoluna','config.astrbot.local.json'), @('astrbot','astrbot.cli'))) {
    $name, $marker = $item
    $pidFile = Join-Path $astrbotRoot "$name.pid"
    if (!(Test-Path -LiteralPath $pidFile)) { continue }
    $processId = 0
    if (![int]::TryParse((Get-Content -LiteralPath $pidFile -Raw).Trim(), [ref]$processId)) { throw "Invalid $name PID file" }
    $process = Get-CimInstance Win32_Process -Filter "ProcessId = $processId"
    if (!$process) { continue }
    if (!$process.CommandLine.Contains($marker)) { throw "$name PID belongs to another process; refusing to stop it" }
    $descendants = [Collections.Generic.List[int]]::new()
    $queue = [Collections.Generic.Queue[int]]::new()
    $queue.Enqueue($processId)
    while ($queue.Count) {
        $parentId = $queue.Dequeue()
        foreach ($child in @(Get-CimInstance Win32_Process -Filter "ParentProcessId = $parentId")) {
            $descendants.Add([int]$child.ProcessId)
            $queue.Enqueue([int]$child.ProcessId)
        }
    }
    Stop-Process -Id $processId -ErrorAction SilentlyContinue
    foreach ($childId in $descendants) { Stop-Process -Id $childId -ErrorAction SilentlyContinue }
    Write-Output "Stopped $name."
}
