@echo off
setlocal
node --no-warnings "%~dp0kit\kb.mjs" %*
exit /b %errorlevel%
