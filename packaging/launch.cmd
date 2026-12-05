@echo off
setlocal
cd /d "%~dp0" || exit /b 1
if not "%~1"=="" goto cli
"runtime\node.exe" "scripts\doctor.js"
set "rc=%errorlevel%"
if not defined CI pause
exit /b %rc%
:cli
"runtime\node.exe" "src\cli.js" %*
exit /b %errorlevel%
