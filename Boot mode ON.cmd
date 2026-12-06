@echo off
rem Makes J.A.R.V.I.S. the screen of the Windows account you are signed in to:
rem from the next sign-in it starts straight into him instead of the desktop
rem and taskbar. Asks first. Run it ONLY while signed in to the JARVIS account.
start "" "%~dp0JARVIS.exe" --boot-on
