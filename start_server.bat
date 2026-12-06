@echo off
cd /d "%~dp0"
where py >nul 2>nul && (py server.py & goto :eof)
python server.py
pause
