@echo off
setlocal
chcp 65001 >nul
set "NODE_EXE="
for /f "delims=" %%i in ('where node 2^>nul') do if not defined NODE_EXE set "NODE_EXE=%%i"
if not defined NODE_EXE if exist "D:\Program Files\nodejs\node.exe" set "NODE_EXE=D:\Program Files\nodejs\node.exe"
if not defined NODE_EXE if exist "C:\Program Files\nodejs\node.exe" set "NODE_EXE=C:\Program Files\nodejs\node.exe"
if not defined NODE_EXE (
  echo 未检测到 Node.js 24。
  pause
  exit /b 1
)
"%NODE_EXE%" "%~dp0launcher\stop.mjs"
pause
endlocal
