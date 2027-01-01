@echo off
setlocal
cd /d "%~dp0"
where py >nul 2>&1
if errorlevel 1 (
    python -B "%~dp0src-exporter\sync_guild_stash.py" --publish
) else (
    py -3 -B "%~dp0src-exporter\sync_guild_stash.py" --publish
)
set "guild_stash_exit=%errorlevel%"
echo.
pause
exit /b %guild_stash_exit%
