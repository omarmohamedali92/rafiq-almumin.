@echo off
setlocal
title Zad Al-Yawm - local server
cd /d "%~dp0"

if not exist "index.html" (
  echo.
  echo ERROR: index.html was not found next to this file.
  echo Put start-zad-al-yawm.bat inside the zad-al-yawm folder, then double-click it again.
  echo.
  pause
  exit /b 1
)

where node >nul 2>nul
if not errorlevel 1 (
  echo Starting Zad Al-Yawm at http://localhost:8080
  echo Keep this window open while you use the app. Close it to stop the server.
  start "" /b cmd /c "timeout /t 2 /nobreak >nul & start http://localhost:8080"
  node tools\serve.mjs
  goto :end
)

where py >nul 2>nul
if not errorlevel 1 (
  echo Starting Zad Al-Yawm at http://localhost:8080
  echo Keep this window open while you use the app. Close it to stop the server.
  start "" /b cmd /c "timeout /t 2 /nobreak >nul & start http://localhost:8080"
  py -m http.server 8080
  goto :end
)

where python >nul 2>nul
if not errorlevel 1 (
  echo Starting Zad Al-Yawm at http://localhost:8080
  echo Keep this window open while you use the app. Close it to stop the server.
  start "" /b cmd /c "timeout /t 2 /nobreak >nul & start http://localhost:8080"
  python -m http.server 8080
  goto :end
)

echo.
echo Neither Node.js nor Python was found on this computer.
echo Install Node.js from https://nodejs.org then double-click this file again.
echo.
pause
exit /b 1

:end
echo.
echo The server stopped. If port 8080 was already in use, close the other server window and try again.
pause
