@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Narrow Signal requires Node.js 24.12 or newer. Visit https://nodejs.org/
  pause
  exit /b 1
)
node dist\server\cli.js --open %*
if errorlevel 1 pause
