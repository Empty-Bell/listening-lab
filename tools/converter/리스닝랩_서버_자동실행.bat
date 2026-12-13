@echo off
rem Start the Listening Lab server automatically (hidden) when you sign in to Windows, and start it now.
chcp 65001 >nul
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0server.ps1" -InstallStartup
pause
