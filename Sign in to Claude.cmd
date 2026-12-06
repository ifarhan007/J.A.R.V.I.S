@echo off
rem Signs this Windows account in to Claude, which is J.A.R.V.I.S.'s brain.
rem Uses the copy of Claude Code that comes with J.A.R.V.I.S., so nothing has
rem to be installed. Follow what it says; once you are signed in, type /exit.
title Sign in to Claude
"%~dp0node_modules\@anthropic-ai\claude-agent-sdk-win32-x64\claude.exe"
pause
