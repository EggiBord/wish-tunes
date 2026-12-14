@echo off
rem ---------------------------------------------------------------------------
rem Starts the wish-tunes server in this project folder.
rem Close the window or press Ctrl+C to stop the server.
rem ---------------------------------------------------------------------------
setlocal
cd /d "%~dp0.."

where node >nul 2>nul
if errorlevel 1 (
    echo Node.js was not found. Install Node.js 20 or newer from https://nodejs.org/
    pause
    exit /b 1
)

if not exist ".env" (
    echo No .env found. Copy .env.example to .env and fill in the Spotify values.
    echo.
)

echo Starting wish-tunes from %CD%
echo Guest page:  http://127.0.0.1:3000/
echo Host page:   http://127.0.0.1:3000/admin
echo.
node server.js
echo.
echo The server stopped.
pause
