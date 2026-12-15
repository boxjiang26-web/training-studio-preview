@echo off
setlocal
chcp 65001 >nul
set "NODE_EXE="
for /f "delims=" %%i in ('where node 2^>nul') do if not defined NODE_EXE set "NODE_EXE=%%i"
if not defined NODE_EXE if exist "D:\Program Files\nodejs\node.exe" set "NODE_EXE=D:\Program Files\nodejs\node.exe"
if not defined NODE_EXE if exist "C:\Program Files\nodejs\node.exe" set "NODE_EXE=C:\Program Files\nodejs\node.exe"
if not defined NODE_EXE (
  echo 未检测到 Node.js 24，请先安装 Node.js 24 或将其加入 PATH。
  pause
  exit /b 1
)
"%NODE_EXE%" "%~dp0launcher\launch.mjs"
if errorlevel 1 (
  pause
  exit /b 1
)
start "" "http://127.0.0.1:4186/"
endlocal
