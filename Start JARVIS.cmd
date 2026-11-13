@echo off
rem Kept so old shortcuts still work. It hands over to JARVIS.exe, which runs
rem everything in the background, and closes straight away.
cd /d "%~dp0"
if not exist "node_modules\" (
  echo First run in this folder: installing what the project needs. This takes a minute.
  call npm install
  if errorlevel 1 (
    echo The install failed. The messages above say why.
    pause
    exit /b 1
  )
)
start "" "%~dp0JARVIS.exe"
