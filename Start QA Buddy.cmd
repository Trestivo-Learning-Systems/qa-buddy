@echo off
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Install Node.js 22.13 or newer, then reopen Start QA Buddy.
  pause
  exit /b 1
)
node scripts\launch-local.mjs --guided
if errorlevel 1 pause
