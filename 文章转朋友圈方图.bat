@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
where node >nul 2>nul || (echo [错误] 未找到 Node.js。请安装 Node 22 或更高版本：https://nodejs.org ，装好后重新双击。& pause & exit /b 1)
rem Article entry: --paged --min-font 28 (docs/decision-K12-K7.md 9.3)
rem Drag HTML onto this icon, or double-click and paste a URL; Enter = all HTML in input
rem Keep comments ASCII-only: cmd + chcp 65001 mis-reads multibyte lines (K37)
rem Do not put %* inside parentheses: paths with brackets break cmd parsing
if "%~1"=="" goto :ask
node "%~dp0html2moments.js" %* --paged --min-font 28
goto :tail
:ask
set "URL="
set /p "URL=粘贴文章网址后回车（直接回车 = 处理 input\ 里的 HTML）："
if not defined URL goto :inputdir
for /f "tokens=* delims= " %%a in ("%URL:"=%") do set "URL=%%a"
if /I "%URL:~0,7%"=="http://" goto :go
if /I "%URL:~0,8%"=="https://" goto :go
echo [错误] 网址必须以 http:// 或 https:// 开头
pause
exit /b 1
:go
node "%~dp0html2moments.js" "%URL%" --paged --min-font 28
goto :tail
:inputdir
node "%~dp0html2moments.js" --paged --min-font 28
:tail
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
