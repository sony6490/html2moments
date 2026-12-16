@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
echo 预览清理项：
node "%~dp0html2moments.js" --tidy
echo.
set "OK="
set /p "OK=确认执行清理？输入 y 回车；直接回车取消："
if /I "%OK%"=="y" node "%~dp0html2moments.js" --tidy --apply
endlocal
