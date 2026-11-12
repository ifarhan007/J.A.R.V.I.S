@echo off
rem Starts JARVIS - the brain and the face - and opens it in your browser.
rem Double-click this file. To stop JARVIS, close this window.
title J.A.R.V.I.S.
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo Node.js was not found on this computer.
  echo Install it from https://nodejs.org and run this file again.
  pause
  exit /b 1
)

if not exist "node_modules\" (
  echo First run in this folder: installing what the project needs. This takes a minute.
  call npm install
  if errorlevel 1 (
    echo.
    echo The install failed. The messages above say why.
    pause
    exit /b 1
  )
)

rem Open the page once the two servers have had a few seconds to come up.
rem It opens in Microsoft Edge as its own window, with no tabs or address bar,
rem and goes full screen on your first click. Edge is also where the
rem natural-sounding voices are. The button in the bottom-right corner (or
rem Esc) leaves full screen; Alt+F4 closes the window.
start "" /min cmd /c "timeout /t 7 /nobreak >nul & start msedge --app=http://localhost:5173/?shell=1 --start-maximized"

call npm start

echo.
echo JARVIS has stopped.
pause
