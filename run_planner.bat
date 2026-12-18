@echo off
title Travel Planner Launcher (PC + Mobile)
cd /d "%~dp0"

echo ===================================================
echo   Starting Travel Planner (PC + Mobile Access)...
echo ===================================================

rem Stop any previous server running on port 5173
for /f "tokens=5" %%a in ('netstat -aon ^| findstr ":5173 " ^| findstr "LISTENING"') do (
    taskkill /F /PID %%a >nul 2>&1
)

if not exist "node_modules" (
    echo [Info] Installing packages...
    call npm install
)

echo [Run] Opening PC browser and exposing Network URL for Mobile...
echo [Mobile Tip] Connect your phone to the SAME Wi-Fi and open the 'Network: http://192.168.x.x:5173' URL shown below.
echo.
start "" cmd /c "timeout /t 2 /nobreak >nul && start "" "http://localhost:5173""
npx vite --host --port 5173 --strictPort --bypass-lock
pause
