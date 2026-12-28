@echo off
title Upload to Nuggets
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0..\upload-to-nuggets.ps1" -Schedule Off
echo.
pause
