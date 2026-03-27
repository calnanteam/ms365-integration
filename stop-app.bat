@echo off
setlocal
title MS365 Integration - Stop App

set "PORT=3000"
set "FOUND=0"

echo [MS365] Checking port %PORT%...

for /f %%P in ('powershell -NoProfile -Command "$pids = Get-NetTCPConnection -LocalPort 3000 -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique; if ($pids) { $pids | ForEach-Object { Write-Output $_ } }"') do (
  set "FOUND=1"
  echo [MS365] Stopping old app process on port %PORT%...
  taskkill /PID %%P /T /F >nul 2>&1
)

if "%FOUND%"=="0" (
  echo [MS365] Nothing is running on port %PORT%.
) else (
  echo [MS365] Port %PORT% is clear.
)

endlocal
