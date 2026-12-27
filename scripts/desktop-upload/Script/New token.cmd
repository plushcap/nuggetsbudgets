@echo off
title Upload to Nuggets
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0upload-to-nuggets.ps1" -NewToken
echo.
pause
