@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
where node >nul 2>nul || (echo [错误] 未找到 Node.js & pause & exit /b 1)
echo 预览清理项（此时尚未删除任何文件）：
node "%~dp0html2moments.js" --tidy
echo.
set "OK="
set /p "OK=确认执行清理？输入 y 回车；直接回车取消："
if /I "%OK%"=="y" (node "%~dp0html2moments.js" --tidy --apply) else (echo 已取消，未做任何改动。)
pause
endlocal
