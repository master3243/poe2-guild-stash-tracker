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
if "%guild_stash_exit%"=="0" if exist "%~dp0exported\share-link.txt" (
    echo.
    echo Dashboard share link:
    type "%~dp0exported\share-link.txt"
)
echo.
pause
exit /b %guild_stash_exit%
