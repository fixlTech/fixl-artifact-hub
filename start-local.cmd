@echo off
cd /d "%~dp0"
where node >nul 2>&1 || (echo Install Node.js 24+ first. & pause & exit /b 1)
echo Installing dependencies...
call npm ci
if errorlevel 1 (pause & exit /b 1)
echo Building frontend...
call npm run build
if errorlevel 1 (pause & exit /b 1)
echo Open http://127.0.0.1:5050 in your browser after the server starts.
call npm start
pause
