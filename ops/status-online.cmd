@echo off
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0online.ps1" status
echo.
pause
