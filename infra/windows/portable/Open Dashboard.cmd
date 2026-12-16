@echo off
cd /d "%~dp0"
node.exe apps\runner\dashboard-client.mjs
if errorlevel 1 pause
