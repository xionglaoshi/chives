@echo off
setlocal DisableDelayedExpansion
set "py=%USERPROFILE%\.chives\releases\main-639eef55904dee6b-windows-x64\.venv\Scripts\python.exe"
if not exist "%py%" (
  echo Chives 1.15.0 Windows installation not found.
  pause
  exit /b 1
)
"%py%" -I -X utf8 -u "%~dp0repair_windows_1150.py"
set "result=%errorlevel%"
pause
exit /b %result%
