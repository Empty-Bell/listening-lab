@echo off
rem Local server so the web app can convert YouTube links on this PC. Close this window to stop it.
chcp 65001 >nul
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0server.ps1"
