@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
where node >nul 2>nul || (echo [错误] 未找到 Node.js，请先安装 Node 22 或更高版本：https://nodejs.org & pause & exit /b 1)
set "URL="
set /p "URL=请输入要转成图片的网址（http 或 https，直接回车取消）："
if not defined URL goto :done
rem 去掉首尾空格和用户可能带上的引号
for /f "tokens=* delims= " %%a in ("%URL:"=%") do set "URL=%%a"
if /I not "%URL:~0,7%"=="http://" if /I not "%URL:~0,8%"=="https://" (
  echo [错误] 网址必须以 http:// 或 https:// 开头
  goto :done
)
node "%~dp0html2moments.js" "%URL%"
if errorlevel 1 (echo. & echo [失败] 详情见 .runtime\log.txt) else (echo. & echo [完成] 图片在 output\ 目录。 & start "" "%~dp0output")
:done
pause
endlocal
