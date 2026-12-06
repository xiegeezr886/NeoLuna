@echo off
rem Keeps the WSL distro (and with it every NeoLuna unit) alive without a
rem console window. Run it once after a reboot; see hold-wsl-alive.ps1 for why.
start "" powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "%~dp0hold-wsl-alive.ps1"
