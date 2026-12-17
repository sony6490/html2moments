@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
where node >nul 2>nul || (echo [错误] 未找到 Node.js。请安装 Node 22 或更高版本：https://nodejs.org ，装好后重新双击。& pause & exit /b 1)
echo 将把最近一次「整理文件夹」移走的文件还原到原位置（不会覆盖已存在的同名文件）。
set "OK="
set /p "OK=确认撤销？输入 y 回车；直接回车取消："
if /I "%OK%"=="y" (node "%~dp0html2moments.js" --undo-tidy) else (echo 已取消。)
pause
endlocal
