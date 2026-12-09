@echo off
REM Double-click this ONCE on a new Windows PC after downloading the app from GitHub.
REM It installs what the app needs and builds it. Then put your keys in .env and run "Start Trading App.bat".
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\setup_new_pc.ps1"
pause
