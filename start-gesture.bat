@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo.
echo   Start local server on port 8099 ...
start "ChristmasTree-Server" /min cmd /c "node serve.mjs . 8099"
timeout /t 2 >nul
start "" "http://127.0.0.1:8099/gesture.html"
echo   Opened gesture.html. Click "开启手势" at bottom-left and allow camera.
echo   Close the minimized server window to stop.