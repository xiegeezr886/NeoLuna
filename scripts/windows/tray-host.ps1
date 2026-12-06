# A tray icon this machine actually shows.
#
# Tauri's own tray registers with the shell and never appears here (no
# NotifyIconSettings entry, nothing in the overflow), while the same icon added
# through WinForms is recorded at once. This host owns the tray and drives the
# app with the two operations that always work: starting the exe again (the
# single-instance handler brings the window forward) and stopping the process.
param(
    [string]$Home = 'C:\Users\OMEN\Documents\NeoLuna'
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing

$exe = Join-Path $Home 'desktop\src-tauri\target\release\neoluna-desktop.exe'
$iconPath = Join-Path $Home 'desktop\src-tauri\icons\icon.png'
$log = Join-Path $Home '_zcode\tray-host.log'

function Note([string]$message) {
    Add-Content -Path $log -Value ('{0} {1}' -f (Get-Date -Format 'HH:mm:ss'), $message) -Encoding UTF8
}

function Show-App {
    Note 'show'
    Start-Process -FilePath $exe -WorkingDirectory $Home
}

function Stop-App {
    Note 'quit'
    Get-Process neoluna-desktop -ErrorAction SilentlyContinue | Stop-Process -Force
}

if (!(Test-Path $exe)) { Note "missing $exe"; exit 1 }

$icon = [System.Drawing.SystemIcons]::Application
if (Test-Path $iconPath) {
    $bitmap = [System.Drawing.Bitmap]::FromFile($iconPath)
    $small = New-Object System.Drawing.Bitmap($bitmap, 32, 32)
    $icon = [System.Drawing.Icon]::FromHandle($small.GetHicon())
}

$tray = New-Object System.Windows.Forms.NotifyIcon
$tray.Icon = $icon
$tray.Text = 'NeoLuna'
$menu = New-Object System.Windows.Forms.ContextMenuStrip
$menu.Items.Add('显示 NeoLuna 控制台').add_Click({ Show-App })
$menu.Items.Add('退出 NeoLuna').add_Click({ Stop-App; $tray.Visible = $false; [System.Windows.Forms.Application]::Exit() })
$tray.ContextMenuStrip = $menu
$tray.add_DoubleClick({ Show-App })
$tray.Visible = $true
Note 'tray host started'

[System.Windows.Forms.Application]::Run()
