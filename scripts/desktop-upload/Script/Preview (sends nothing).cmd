@echo off
title Upload to Nuggets - preview
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0upload-to-nuggets.ps1" -Preview
echo.
pause
