@echo off
setlocal DisableDelayedExpansion
set "NoDefaultCurrentDirectoryInExePath=1"
set "KB_RUNTIME=node.exe"
if not defined KB_NODE_EXE goto runtime_check
if not "%KB_NODE_EXE:~1,1%"==":" goto runtime_error
if not "%KB_NODE_EXE:~2,1%"=="\" goto runtime_error
set "KB_RUNTIME=%KB_NODE_EXE%"
:runtime_check
"%KB_RUNTIME%" -e "process.exit(process.versions.node.split('.')[0]==='24'?0:1)" >nul 2>nul
if errorlevel 1 goto runtime_error
"%KB_RUNTIME%" "%~dp0maintenance\tools\start.mjs" %*
exit /b %errorlevel%
:runtime_error
echo Node.js 24.x required. Set KB_NODE_EXE to the absolute path of an approved node.exe. 1>&2
exit /b 5
