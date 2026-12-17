@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
where node >nul 2>nul || (echo [错误] 未找到 Node.js。请安装 Node 22 或更高版本：https://nodejs.org ，装好后重新双击。& pause & exit /b 1)
node "%~dp0html2moments.js" %*
set "RC=%errorlevel%"
echo.
if "%RC%"=="0" (
  echo [完成] 图片在 output\ 目录，已为你打开。
  if exist "%~dp0output" start "" "%~dp0output"
) else if "%RC%"=="2" (
  echo [提示] input\ 里没有 HTML。请把 HTML 放进 input\ 或直接拖到本图标上。
) else if "%RC%"=="1" (
  echo [失败] 原因见上方中文提示；详细记录在 .runtime\log.txt
) else (
  echo [失败] 程序意外退出（退出码 %RC%），上方可能没有中文说明。
  echo        常见原因：Node 版本不兼容、杀毒软件拦截、磁盘已满。
  echo        处理办法：1^) 再运行一次；2^) 双击仍失败，把 .runtime\log.txt 最后 20 行发给维护者。
)
pause
endlocal & exit /b %RC%
