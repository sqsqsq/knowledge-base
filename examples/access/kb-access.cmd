@echo off
setlocal
if not "%~1"=="" exit /b 2
node "%~dp0kit\kb-access.mjs"
exit /b %errorlevel%
