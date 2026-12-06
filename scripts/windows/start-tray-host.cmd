@echo off
rem Starts the NeoLuna tray host without a console window.
rem Double-click this file when the tray icon is missing.
start "" powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "%~dp0tray-host.ps1"
