@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
node "%~dp0html2moments.js" %*
if errorlevel 1 (
  echo.
  echo [失败] 详情见 运行日志.txt
  pause
)
endlocal
