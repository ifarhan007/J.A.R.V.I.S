@echo off
rem Gives the Windows account you are signed in to its normal desktop back.
rem Asks first. (Inside boot mode, Ctrl+Alt+Shift+J does the same.)
start "" "%~dp0JARVIS.exe" --boot-off
