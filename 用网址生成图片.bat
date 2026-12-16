@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
set "URL="
set /p "URL=请输入要转成图片的网址（http 或 https，直接回车取消）："
if "%URL%"=="" goto :done
if /I not "%URL:~0,7%"=="http://" (
  if /I not "%URL:~0,8%"=="https://" (
    echo [错误] 网址必须以 http:// 或 https:// 开头
    goto :done
  )
)
node "%~dp0html2moments.js" "%URL%"
if errorlevel 1 (
  echo.
  echo [失败] 详情见 运行日志.txt
  pause
)
:done
endlocal
