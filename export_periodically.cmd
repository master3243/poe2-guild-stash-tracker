@echo off
setlocal
cd /d "%~dp0"
title Guild Stash Periodic Export - Enter to sync now - Ctrl+C to stop
where py >nul 2>&1
if errorlevel 1 (
    python -B "%~dp0src-exporter\export_periodically.py"
) else (
    py -3 -B "%~dp0src-exporter\export_periodically.py"
)
set "guild_stash_exit=%errorlevel%"
if not "%guild_stash_exit%"=="0" pause >nul
exit /b %guild_stash_exit%
