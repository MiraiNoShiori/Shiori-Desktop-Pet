@echo off
chcp 65001 >nul
title Shiori Live2D Web 参数调试台 (Studio)
setlocal
cd /d "%~dp0"
set "EXE=%~dp0bin\shiori-pet.exe"
if not exist "%EXE%" (
  echo [错误] 未找到可执行文件：%EXE%
  pause
  exit /b 1
)
echo ====================================================
echo   Shiori Live2D Web 参数调试台 (Studio)
echo   默认地址：http://127.0.0.1:1224/?studio=1
echo   关闭本窗口或按 Ctrl+C 即可停止本地调试服务
echo ====================================================
"%EXE%" --studio --port 1224
if errorlevel 1 pause
endlocal
