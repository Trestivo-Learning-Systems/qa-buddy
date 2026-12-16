@echo off
setlocal
cd /d "%~dp0\..\.."
node scripts\stage-update.mjs --guided
pause
