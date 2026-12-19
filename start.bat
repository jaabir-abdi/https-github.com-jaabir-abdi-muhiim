@echo off
title Muhiim Site
cd /d "%~dp0"
if not exist "package.json" (
  echo Put start.bat in the site folder, next to package.json.
  pause
  exit /b 1
)
where npm.cmd >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Install it from https://nodejs.org and run this again.
  pause
  exit /b 1
)
if not exist "node_modules" call npm.cmd install
set PORT=8099
start "" /min cmd /c "timeout /t 2 /nobreak >nul & start http://localhost:8099"
echo.
echo Website:      http://localhost:8099
echo Staff system: http://localhost:8099/staff.html
echo Keep this window open. Close it to stop the site.
echo.
call npm.cmd start
echo.
echo Site stopped.
pause
