@echo off
rem Drag audio/video files onto this file, or double-click and paste a YouTube link.
chcp 65001 >nul
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0convert.ps1" %*
