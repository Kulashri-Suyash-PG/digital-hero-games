@echo off
cd /d "%~dp0"
where py >nul 2>nul
if %errorlevel%==0 (
  py server.py
) else (
  python server.py
)
echo.
echo The server has stopped. Read any message above, then press a key to close this window.
pause
