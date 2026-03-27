@echo off
setlocal
title MS365 Integration - Start App

cd /d "%~dp0"

echo [MS365] Starting app...
echo [MS365] Folder: %CD%
echo.

start "ms365-integration-dev" cmd /k "cd /d ""%~dp0"" && npm run dev"

echo [MS365] Dev server opened in a new window.
endlocal
