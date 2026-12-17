@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
where node >nul 2>nul || (echo [错误] 未找到 Node.js，请先安装 Node 22 或更高版本：https://nodejs.org & pause & exit /b 1)
node "%~dp0html2moments.js" %*
set "RC=%errorlevel%"
echo.
if "%RC%"=="0" (
  echo [完成] 图片在 output\ 目录，已为你打开。
  if exist "%~dp0output" start "" "%~dp0output"
) else if "%RC%"=="2" (
  echo [提示] input\ 里没有 HTML。请把 HTML 放进 input\ 或直接拖到本图标上。
) else (
  echo [失败] 详情见 .runtime\log.txt
)
pause
endlocal & exit /b %RC%
