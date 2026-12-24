@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
set "EXE=%~dp0bin\shiori-pet.exe"
if not exist "%EXE%" (
  echo [错误] 未找到可执行文件：%EXE%
  pause
  exit /b 1
)
start "" "%EXE%"
endlocal
exit /b 0
