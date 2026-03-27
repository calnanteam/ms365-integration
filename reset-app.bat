@echo off
setlocal
title MS365 Integration - Reset App

cd /d "%~dp0"

echo [MS365] Reset starting...
echo [MS365] Step 1 of 3: stopping old process
call "%~dp0stop-app.bat"
echo.
echo [MS365] Step 2 of 3: starting app
call "%~dp0start-app.bat"
echo.
echo [MS365] Step 3 of 3: opening assistant
timeout /t 3 /nobreak >nul
start "" "http://localhost:3000/assistant"
echo [MS365] Assistant opened in your browser.

endlocal
